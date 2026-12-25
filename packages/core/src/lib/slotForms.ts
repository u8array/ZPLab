import { embedForm, getEntry, loneBindForm, RAW_FD_FORM, RAW_FORM, usesPlainCode128Escape, type LeafObject } from "../registry";
import { getAllLeaves, isGroup, type LabelObject } from "../types/Group";
import type { FdForm } from "../types/ObjectType";
import { baseVariableOf, FORM_BANDS, labelIndexOf, variableInForm, type PrintedVariable, type Variable } from "../types/Variable";
import type { SlotWrites } from "../types/ZplEmit";
import { planCode128Fd } from "./code128Plan";
import { escapeGs1FdValue } from "./gs1";
import { extractTemplateRefs } from "./fnTemplate";
import { fnConsumerBuckets, isModeDLeaf, type FnConsumerBuckets } from "./gs1ModeDFns";
import type { PrintedRow } from "./repeatCopies";
import { renameLeafMarkers } from "./templateObjects";
import { singleBinds } from "./variableField";
import { getObjectStringContent } from "./variableBinding";

export const NO_SLOT_WRITES: SlotWrites = new Map();

interface SlotRead {
  leaf: LeafObject;
  variable: PrintedVariable;
  lone?: FdForm;
}

/** The reads of classifyField for every leaf, over one index of the names. */
function slotReadsOf(variables: readonly PrintedVariable[]): (leaf: LeafObject) => SlotRead[] {
  const boundOf = singleBinds(variables);
  const byName = new Map(variables.map((v) => [v.name, v]));
  return (leaf) => {
    const content = getObjectStringContent(leaf);
    if (content === undefined) return [];
    const lone = boundOf(content);
    if (lone) return [{ leaf, variable: lone, lone: loneBindForm(leaf) }];
    const refs = new Map<string, PrintedVariable>();
    for (const name of extractTemplateRefs(content)) {
      const v = byName.get(name);
      if (v && !refs.has(v.id)) refs.set(v.id, v);
    }
    return [...refs.values()].map((variable) => ({ leaf, variable }));
  };
}

const GS1_EMBED: FdForm = { key: "gs1Embed", write: escapeGs1FdValue };
const C128_EMBED: FdForm = { key: "c128Embed", write: (payload) => planCode128Fd(payload, "templateValue").fd };
const C128_SHARED: FdForm = { key: "c128Shared", write: (payload) => planCode128Fd(payload, "sharedRaw").fd };

function embedReadForm(leaf: LeafObject, loneKeys: ReadonlySet<string>): FdForm {
  if (isModeDLeaf(leaf)) return GS1_EMBED;
  if (usesPlainCode128Escape(getEntry(leaf.type), leaf.props)) return C128_EMBED;
  return embedForm(leaf, loneKeys);
}

/** The form a lone bind of `leaf` writes into slot `fn` where the forms of a variable share its slot.
 *  A plain Code 128 leaves its escape out there, since the escape would corrupt another kind of field on the slot. */
export function sharedLoneForm(leaf: LeafObject, fn: number, buckets: FnConsumerBuckets): FdForm {
  return usesPlainCode128Escape(getEntry(leaf.type), leaf.props) && buckets.plainShared.has(fn) ? C128_SHARED : loneBindForm(leaf);
}

/** The form a slot takes where the forms of a variable share it, from its first lone bind or the escape of the one barcode kind that reads it. */
function sharedForm(lone: LeafObject | undefined, fn: number, buckets: FnConsumerBuckets): FdForm {
  const form = lone && sharedLoneForm(lone, fn, buckets);
  if (form && form.key !== RAW_FORM) return form;
  if (buckets.modeDExclusive.has(fn)) return GS1_EMBED;
  return buckets.plainExclusive.has(fn) ? C128_EMBED : RAW_FD_FORM;
}

function readsByVariable(variables: readonly PrintedVariable[], readers: readonly LeafObject[]): Map<PrintedVariable, SlotRead[]> {
  const reads = new Map<PrintedVariable, SlotRead[]>();
  for (const read of readers.flatMap(slotReadsOf(variables))) {
    const ofVariable = reads.get(read.variable);
    if (ofVariable) ofVariable.push(read);
    else reads.set(read.variable, [read]);
  }
  return reads;
}

const loneKeysOf = (reads: readonly SlotRead[]): Set<string> => new Set(reads.flatMap((read) => read.lone?.key ?? []));

/** Each read of one variable with the form its field writes or reads the slot in. */
function formsRead(reads: readonly SlotRead[]): { leaf: LeafObject; lone: boolean; form: FdForm }[] {
  const loneKeys = loneKeysOf(reads);
  return reads.map((read) => ({ leaf: read.leaf, lone: read.lone !== undefined, form: read.lone ?? embedReadForm(read.leaf, loneKeys) }));
}

function firstLoneBinds(variables: readonly PrintedVariable[], readers: readonly LeafObject[]): Map<PrintedVariable, LeafObject> {
  const boundOf = singleBinds(variables);
  const lone = new Map<PrintedVariable, LeafObject>();
  for (const leaf of readers) {
    const variable = boundOf(getObjectStringContent(leaf) ?? "");
    if (variable && !lone.has(variable)) lone.set(variable, leaf);
  }
  return lone;
}

/** The form a block writes each slot in, for a declaration and a recall. */
export function slotFormOf(planned: SlotWrites, variables: readonly PrintedVariable[], readers: readonly LeafObject[], buckets: FnConsumerBuckets): (variable: PrintedVariable) => FdForm {
  let lone: Map<PrintedVariable, LeafObject> | undefined;
  const loneOf = (variable: PrintedVariable) => (lone ??= firstLoneBinds(variables, readers)).get(variable);
  return (variable) => planned.get(variable.fnNumber) ?? sharedForm(loneOf(variable), variable.fnNumber, buckets);
}

/** The forms a block writes the slot data of a row in, in one slot layout. */
export interface SlotLayout {
  /** The row as the layout writes it, with a variable for each slot. */
  row: PrintedRow;
  readers: readonly LeafObject[];
  /** The form of a slot for a declaration and a recall. */
  slot: (variable: PrintedVariable) => FdForm;
  /** The form a lone bind of `leaf` writes into slot `fn`. */
  lone: (leaf: LeafObject, fn: number) => FdForm;
}

/** The objects of a row as its writer emits them, with the leaves among them that read a slot. */
export interface RowAsWritten {
  objects: readonly LabelObject[];
  readers: readonly LeafObject[];
}

/** The slot layout of a row whose block writes the slots in `writes` in their planned form. */
export function slotLayout(row: PrintedRow, { objects, readers }: RowAsWritten, writes: SlotWrites): SlotLayout {
  const buckets = fnConsumerBuckets(objects, row.variables);
  return { row, readers, slot: slotFormOf(writes, row.variables, readers, buckets), lone: (leaf, fn) => writes.get(fn) ?? sharedLoneForm(leaf, fn, buckets) };
}

/** Each read of a slot in the layout, with the form its field reads the slot in. */
export function layoutReads({ row, readers }: SlotLayout): { leaf: LeafObject; variable: PrintedVariable; lone: boolean; form: FdForm }[] {
  return [...readsByVariable(row.variables, readers)].flatMap(([variable, reads]) => formsRead(reads).map((read) => ({ ...read, variable })));
}

/** A row of a named format in both slot layouts. */
export function slotLayouts(row: PrintedRow, writtenOf: (row: PrintedRow) => RowAsWritten): { shared: SlotLayout; inForms: SlotLayout } {
  const written = writtenOf(row);
  const formed = withFormSlots(row, written.readers, true);
  return { shared: slotLayout(row, written, NO_SLOT_WRITES), inForms: slotLayout(formed.row, writtenOf(formed.row), formed.writes) };
}

/** The form of every slot whose readers share one form, in a block no recall fills.
 *  A slot that fields read in several forms stays shared there, since nothing in such a block proves a form slot to the import. */
export function ownDataWrites(row: PrintedRow, readers: readonly LeafObject[]): SlotWrites {
  const writes = new Map<number, FdForm>();
  for (const [variable, reads] of readsByVariable(row.variables, readers)) {
    const [form, ...others] = new Map(formsRead(reads).map(({ form }) => [form.key, form])).values();
    if (form && others.length === 0) writes.set(variable.fnNumber, form);
  }
  return writes;
}

/** A row of a block no recall fills, in the shared layout and in the layout of that block. */
export function ownDataLayouts(row: PrintedRow, written: RowAsWritten): { shared: SlotLayout; ownData: SlotLayout } {
  return { shared: slotLayout(row, written, NO_SLOT_WRITES), ownData: slotLayout(row, written, ownDataWrites(row, written.readers)) };
}

/** The variables whose slot a leaf that reads them gets written in another form once each form takes its own slot. */
export function variablesReformedByOwnSlots({ shared, inForms }: { shared: SlotLayout; inForms: SlotLayout }): Variable[] {
  const onRow = new Map<Variable, Map<number, PrintedVariable>>();
  for (const v of shared.row.variables) onRow.set(baseVariableOf(v), (onRow.get(baseVariableOf(v)) ?? new Map<number, PrintedVariable>()).set(labelIndexOf(v), v));
  const reformed = new Set<Variable>();
  for (const { variable } of inForms.readers.flatMap(slotReadsOf(inForms.row.variables))) {
    const base = baseVariableOf(variable);
    const before = onRow.get(base)?.get(labelIndexOf(variable));
    if (before && shared.slot(before).key !== inForms.slot(variable).key) reformed.add(base);
  }
  return [...reformed].sort((a, b) => a.fnNumber - b.fnNumber);
}

/** The value `target` writes to the bytes `value` has in `written`, undefined where `target` writes those bytes from no value. */
export function valueInForm(written: FdForm, target: FdForm, value: string): string | undefined {
  const data = written.write(value);
  if (target.write(value) === data) return value;
  const payload = target.read?.(data);
  return payload !== undefined && target.write(payload) === data ? payload : undefined;
}

/** The form a mixed field reads each of its variables in, the one its slot holds for ^FE. */
export function embedForms(variables: readonly PrintedVariable[], readers: readonly LeafObject[]): (leaf: LeafObject, variable: PrintedVariable) => FdForm {
  const reads = readsByVariable(variables, readers);
  return (leaf, variable) => embedReadForm(leaf, loneKeysOf(reads.get(variable) ?? []));
}

/** The extra form each key of a variable takes, none for the key that keeps the slot of the variable. Keys beyond the bands share that slot. */
function extraForms(keys: ReadonlySet<string>): ReadonlyMap<string, number> {
  const sorted = [...keys].sort();
  // The prompt and ^HV stay on the slot of the variable, so the raw form keeps that slot where a field reads it.
  const kept = keys.has(RAW_FORM) ? RAW_FORM : sorted[0];
  return new Map(sorted.filter((key) => key !== kept).slice(0, FORM_BANDS).map((key, i) => [key, i + 1]));
}

/** `base`, or `base` with the lowest count behind it that leaves it free. */
function claim(base: string, taken: Set<string>): string {
  let free = base;
  for (let n = 2; taken.has(free); n++) free = `${base}_${n}`;
  taken.add(free);
  return free;
}

/** Gives a variable the row derives an id and a name the row has free. A field binds by name, so a name a field types is taken. */
export function freeNames({ objects, variables }: PrintedRow): (id: string, name: string) => Pick<PrintedVariable, "id" | "name"> {
  const ids = new Set(variables.map((v) => v.id));
  const typed = getAllLeaves(objects).flatMap((leaf) => extractTemplateRefs(getObjectStringContent(leaf) ?? ""));
  const names = new Set([...variables.map((v) => v.name), ...typed]);
  return (id, name) => ({ id: claim(id, ids), name: claim(name, names) });
}

export interface FormSlots {
  row: PrintedRow;
  /** The form of every slot whose readers share one form. */
  writes: SlotWrites;
}

const NO_EXTRA_FORMS: ReadonlyMap<string, number> = new Map();

/** The row with a slot for each form its fields write a variable in. `readers` are the leaves that take a slot.
 *  A format under the name of the page asks a prompt at the printer, so a variable with a prompt keeps one slot. */
export function withFormSlots(row: PrintedRow, readers: readonly LeafObject[], named: boolean): FormSlots {
  const reads = readsByVariable(row.variables, readers);
  const inForm: PrintedVariable[] = [];
  const renames = new Map<string, Map<string, string>>();
  const writes = new Map<number, FdForm>();
  const freeIn = freeNames(row);
  const free = (variable: PrintedVariable, form: number) => freeIn(`${variable.id}~form${form}`, `${variable.name}~form${form}`);
  for (const variable of row.variables) {
    const formed = formsRead(reads.get(variable) ?? []);
    const formOf = new Map(formed.map(({ form }) => [form.key, form]));
    const forms = named && baseVariableOf(variable).prompt !== undefined ? NO_EXTRA_FORMS : extraForms(new Set(formOf.keys()));
    const derived = new Map([...forms].map(([key, form]) => [key, variableInForm(variable, form, free(variable, form))]));
    inForm.push(...derived.values());
    for (const [key, reading] of derived) {
      const form = formOf.get(key);
      if (form) writes.set(reading.fnNumber, form);
    }
    const [kept, ...sharing] = [...formOf.values()].filter((form) => !derived.has(form.key));
    if (kept && sharing.length === 0) writes.set(variable.fnNumber, kept);
    for (const { leaf, form } of formed) {
      const reading = derived.get(form.key);
      if (!reading) continue;
      const ofLeaf = renames.get(leaf.id) ?? new Map<string, string>();
      renames.set(leaf.id, ofLeaf.set(variable.name, reading.name));
    }
  }
  if (inForm.length === 0) return { row, writes };
  const renamed = (objects: LabelObject[]): LabelObject[] =>
    objects.map((o) => {
      if (isGroup(o)) return { ...o, children: renamed(o.children) };
      const ofLeaf = renames.get(o.id);
      return ofLeaf ? renameLeafMarkers(o, ofLeaf) : o;
    });
  return { row: { objects: renamed(row.objects), variables: [...row.variables, ...inForm] }, writes };
}
