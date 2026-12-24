import { exportableLeaves, type LabelObject } from "../types/Group";
import { classifyField } from "./variableField";
import { ctrlParityFor, getEntry, loneBindForm, RAW_FORM, takesSlot, writesField, type LeafObject } from "../registry";
import { resolveControlMarkers } from "../types/controlKey";
import { extractTemplateRefs } from "./fnTemplate";
import { applyBindingToTree, clockCtxFromLabel, getObjectStringContent } from "./variableBinding";
import { fnConsumerBuckets, type FnConsumerBuckets } from "./gs1ModeDFns";
import { layoutReads, sharedLoneForm, type SlotLayout } from "./slotForms";
import { recallSupplies } from "./storedFormat";
import { emittedLeaves, writtenRows, type PageJob, type WrittenRow } from "./zplGenerator";
import { valuesByBlock, type SentValues } from "./sentValues";
import { hasTruncatingByte } from "./zplParser/helpers";
import { resolveTextMode, type TextMode } from "../registry/textMode";
import type { PageLabel } from "../types/LabelConfig";
import type { FdForm } from "../types/ObjectType";
import { baseVariableOf, formSlotOf, labelIndexOf, type PrintedVariable, type Variable } from "../types/Variable";

/** The slot forms a consumer accepts, derived from the raw value. */
type SlotAccepts = (raw: string) => readonly string[];

const RAW: SlotAccepts = (raw) => [raw];
const RAW_OR_BYTES: SlotAccepts = (raw) => [raw, resolveControlMarkers(raw)];

export interface SlotConflicts {
  fns: Set<number>;
  /** Leaves that consume a conflicted slot; findings must not blame others. */
  consumerIds: Set<string>;
}

/** Slots with no form every consumer accepts: the emitting field wins and every
 *  other consumer prints that encoding. Values must be RAW with chips unresolved,
 *  since the consumers resolve them. With `ownData` only a slot a mixed field reads counts. */
export function slotEncodingConflicts(
  objects: readonly LabelObject[],
  variables: readonly Variable[],
  substitutionsOf: (v: Variable) => readonly string[] = (v) => [v.defaultValue],
  ownData = false,
  buckets: FnConsumerBuckets = fnConsumerBuckets(objects, variables),
): SlotConflicts {
  const byName = new Map(variables.map((v) => [v.name, v]));
  const perSlot = new Map<
    number,
    { consumers: SlotAccepts[]; vars: Set<Variable>; leafIds: string[]; embedded: boolean }
  >();
  const note = (v: Variable, accepts: SlotAccepts, leafId: string, embedded: boolean) => {
    const slot =
      perSlot.get(v.fnNumber) ??
      { consumers: [], vars: new Set<Variable>(), leafIds: [], embedded: false };
    slot.consumers.push(accepts);
    slot.vars.add(v);
    slot.leafIds.push(leafId);
    slot.embedded ||= embedded;
    perSlot.set(v.fnNumber, slot);
  };
  for (const leaf of exportableLeaves(objects)) {
    const c = getObjectStringContent(leaf);
    if (c === undefined) continue;
    const entry = getEntry(leaf.type);
    // An unregistered type emits nothing, so it consumes no slot.
    if (!entry) continue;
    if (!takesSlot(leaf, variables)) continue;
    const cls = classifyField(c, variables);
    if (cls.kind === "single") {
      // fdFieldFor encodes the single-bind value, see sharedLoneForm.
      const form = sharedLoneForm(leaf, cls.variable.fnNumber, buckets);
      note(cls.variable, form.key === RAW_FORM ? RAW : (raw) => [form.write(raw)], leaf.id, false);
      continue;
    }
    // A type whose template keeps the byte also accepts it, since a lone bind of its kind writes bytes into the slot.
    const accepts = ctrlParityFor(leaf) === "byte" ? RAW_OR_BYTES : RAW;
    for (const name of extractTemplateRefs(c)) {
      const v = byName.get(name);
      if (v) note(v, accepts, leaf.id, true);
    }
  }
  const fns = new Set<number>();
  const consumerIds = new Set<string>();
  for (const [fn, { consumers, vars, leafIds, embedded }] of perSlot) {
    if (consumers.length < 2) continue;
    if (ownData && !embedded) continue;
    // Exclusive code128-family slots are emit-coordinated: all consumers
    // share the ^BC grammar, so byte differences (>0) decode identically.
    if (buckets.modeDExclusive.has(fn) || buckets.plainExclusive.has(fn)) continue;
    // All-raw readers cannot diverge, so skip the row walk. RAW is the one shared constant.
    if (consumers.every((accepts) => accepts === RAW)) continue;
    const diverges = [...vars].some((v) =>
      substitutionsOf(v).some((val) => {
        const forms = consumers.map((accepts) => accepts(val));
        return !forms.flat().some((form) => forms.every((f) => f.includes(form)));
      }),
    );
    if (diverges) {
      fns.add(fn);
      for (const id of leafIds) consumerIds.add(id);
    }
  }
  return { fns, consumerIds };
}

const MISREAD_KINDS = ["tb", "fb", "foreign", "cut"] as const;

/** One way a text field prints another text than the values it reads. */
export interface TextMisread {
  /** `tb`, `fb`: the block reads some characters of the typed value as its own. `foreign`: the slot holds the value as another field writes it. `cut`: a byte ends the text. */
  kind: (typeof MISREAD_KINDS)[number];
  /** The names the design gives the variables, in the order the field reads them. */
  names: readonly string[];
  /** The characters the block reads as its own, or those the text ends at. None for `foreign`. */
  chars: readonly string[];
}

const writesOwnData = (block: WrittenRow["block"]): boolean => block === "inline" || block === "short";

const textModeOf = (leaf: LeafObject): TextMode => resolveTextMode(leaf.props as Parameters<typeof resolveTextMode>[0]);

/** What a text field prints wrong for the values of one variable. */
interface ValueMisreads {
  /** The bytes that end the text. */
  cut: readonly string[];
  /** Whether the slot holds the value as another field writes it. */
  foreign: boolean;
  /** The characters of the value the block reads as its own. */
  own: readonly string[];
}

const NO_MISREADS: ValueMisreads = { cut: [], foreign: false, own: [] };

/** The misreads of `values` in a text field of `mode` that reads them in `form`. The slot holds them as `written` writes them. */
function valueMisreads(values: readonly string[], written: FdForm, form: FdForm, mode: TextMode): ValueMisreads {
  // ^TB breaks its line at 0A and 0D, where every other text ends.
  const ends = mode !== "tb";
  const sameForm = written.key === form.key;
  if (sameForm && !ends) return NO_MISREADS;
  const cut = new Set<string>();
  const own = new Set<string>();
  let foreign = false;
  for (const value of values) {
    const data = written.write(value);
    if (ends && hasTruncatingByte(data)) for (const char of data) if (hasTruncatingByte(char)) cut.add(char);
    if (sameForm || data === form.write(value)) continue;
    if (mode === "normal" || data !== value) {
      foreign = true;
      continue;
    }
    // A byte that ends the block is told as the cut it makes.
    for (const char of new Set(value)) if (form.write(char) !== char && !(ends && hasTruncatingByte(char))) own.add(char);
  }
  return { cut: [...cut], foreign, own: [...own] };
}

/** The misreads of each text field of the page, in `job` or in any job of the page. With `resolved` every field holds its finished data in its own form. */
export function textMisreads(
  label: PageLabel,
  leaves: readonly LeafObject[],
  variables: readonly PrintedVariable[],
  values: SentValues,
  job: PageJob | undefined,
  resolved = false,
): Map<string, TextMisread[]> {
  const valuesIn = valuesByBlock(values);
  const designed = new Map(leaves.map((leaf) => [leaf.id, leaf]));
  const byName = new Map(variables.map((v) => [v.name, v]));
  // A field that holds its finished data no longer names what it reads, so the leaf of the page tells.
  const readBy = (leaf: LeafObject): PrintedVariable[] =>
    extractTemplateRefs(getObjectStringContent(designed.get(leaf.id) ?? leaf) ?? "").flatMap((name) => byName.get(name) ?? []);
  const found = new Map<string, { order: string[]; noted: Map<TextMisread["kind"], Map<string, Set<string>>> }>();
  const note = (leaf: LeafObject, variable: PrintedVariable, kind: TextMisread["kind"], chars: Iterable<string> = []) => {
    const ofLeaf = found.get(leaf.id) ?? { order: readBy(leaf).map((v) => baseVariableOf(v).name), noted: new Map() };
    const ofKind = ofLeaf.noted.get(kind) ?? new Map<string, Set<string>>();
    const name = baseVariableOf(variable).name;
    const ofName = ofKind.get(name) ?? new Set<string>();
    for (const char of chars) ofName.add(char);
    found.set(leaf.id, ofLeaf);
    ofLeaf.noted.set(kind, ofKind);
    ofKind.set(name, ofName);
  };
  const row = { objects: [...leaves], variables };
  // A field that takes no slot holds its values in its own field as well. With resolved values the fields the writer emits are asked.
  // The origin of a rotated or justified text follows the width of its content, so the writer measures it with the values put in.
  const valued = resolved ? applyBindingToTree(row.objects, variables, null, "preview", clockCtxFromLabel(label), ctrlParityFor) : [];
  const resolvedFields = emittedLeaves(label, { objects: valued, variables: [] }).filter((leaf) => leaf.type === "text" && writesField(leaf, variables));
  for (const { block, layout, finished } of writtenRows(label, row, job)) {
    // The short last print fills its first labels alone, and a field reads the variables of its own label.
    const printed = (v: PrintedVariable): readonly string[] => (block === "short" && labelIndexOf(v) >= values.shortLabels ? [] : valuesIn[block](v));
    // Of a field, only its mode and its two forms enter the result, so the block judges each variable once per triple.
    const judged = new Map<PrintedVariable, Map<string, ValueMisreads>>();
    const misreadsOf = (variable: PrintedVariable, written: FdForm, form: FdForm, mode: TextMode): ValueMisreads => {
      const ofVariable = judged.get(variable) ?? new Map<string, ValueMisreads>();
      judged.set(variable, ofVariable);
      const key = `${mode} ${written.key} ${form.key}`;
      const known = ofVariable.get(key) ?? valueMisreads(printed(variable), written, form, mode);
      ofVariable.set(key, known);
      return known;
    };
    const tell = (leaf: LeafObject, mode: TextMode, of: PrintedVariable, { cut, foreign, own }: ValueMisreads) => {
      if (cut.length > 0) note(leaf, of, "cut", cut);
      if (foreign) note(leaf, of, "foreign");
      if (mode !== "normal" && own.length > 0) note(leaf, of, mode, own);
    };
    // The field wrote its finished data in its own form, so only a byte that ends the text is left to find.
    const tellFinished = (leaf: LeafObject, form: FdForm) => {
      const mode = textModeOf(leaf);
      for (const ref of readBy(leaf)) tell(leaf, mode, ref, misreadsOf(ref, form, form, mode));
    };
    if (resolved) {
      for (const leaf of resolvedFields) tellFinished(leaf, loneBindForm(leaf));
      continue;
    }
    for (const { leaf, variable, lone, form } of layoutReads(layout)) {
      if (leaf.type !== "text") continue;
      if (finished.has(variable.fnNumber)) {
        tellFinished(leaf, form);
        continue;
      }
      const mode = textModeOf(leaf);
      // A stored ^FD keeps the slot a batch does not supply, so a field alone on it prints its own data there as well.
      const ownData = lone && (writesOwnData(block) || (block === "format" && !recallSupplies(label, values.cellsOf(variable) !== undefined)));
      tell(leaf, mode, variable, misreadsOf(variable, ownData ? layout.lone(leaf, variable.fnNumber) : layout.slot(variable), form, mode));
    }
  }
  const misreads = new Map<string, TextMisread[]>();
  for (const [leafId, { order, noted }] of found) {
    misreads.set(leafId, [...noted].sort(([a], [b]) => MISREAD_KINDS.indexOf(a) - MISREAD_KINDS.indexOf(b)).map(([kind, ofKind]) => {
      const read = [...ofKind].sort(([a], [b]) => order.indexOf(a) - order.indexOf(b));
      return { kind, names: read.map(([name]) => name), chars: [...new Set(read.flatMap(([, chars]) => [...chars]))] };
    }));
  }
  return misreads;
}

/** The variables each leaf reads on a slot whose readers encode it differently, in `job` or in any job of the page. */
export function pageSlotConflicts(
  label: PageLabel,
  leaves: readonly LeafObject[],
  variables: readonly PrintedVariable[],
  substitutionsOf: (v: Variable) => readonly string[],
  job: PageJob | undefined,
  buckets: FnConsumerBuckets,
): Map<string, Set<string>> {
  const nameOnRow = new Map(variables.map((v) => [v.fnNumber, v.name]));
  const read = new Map<string, Set<string>>();
  const objects = [...leaves];
  // A job only splits the readers of a slot, so a row whose slots agree as typed has no conflict in any job.
  if (slotEncodingConflicts(objects, variables, substitutionsOf, false, buckets).fns.size === 0) return read;
  const judged = new Set<SlotLayout>();
  for (const { layout, block } of writtenRows(label, { objects, variables }, job)) {
    // A page under a name writes one layout as both of its formats.
    if (judged.has(layout)) continue;
    judged.add(layout);
    const { row } = layout;
    const { fns, consumerIds } = slotEncodingConflicts(row.objects, row.variables, substitutionsOf, writesOwnData(block), row.objects === objects ? buckets : undefined);
    if (fns.size === 0) continue;
    const slotOf = new Map(row.variables.map((v) => [v.name, v.fnNumber]));
    for (const leaf of exportableLeaves(row.objects)) {
      if (!consumerIds.has(leaf.id)) continue;
      for (const ref of extractTemplateRefs(getObjectStringContent(leaf) ?? "")) {
        const slot = slotOf.get(ref);
        if (slot === undefined || !fns.has(slot)) continue;
        const name = nameOnRow.get(formSlotOf(slot)?.rowSlot ?? slot);
        if (name !== undefined) read.set(leaf.id, (read.get(leaf.id) ?? new Set<string>()).add(name));
      }
    }
  }
  return read;
}
