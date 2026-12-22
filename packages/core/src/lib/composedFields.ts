import { getEntry, RAW_FD_FORM, type LeafObject } from "../registry";
import { embeddedFieldData } from "../registry/zplHelpers";
import { isGroup, type LabelObject } from "../types/Group";
import type { PageLabel } from "../types/LabelConfig";
import type { FdForm } from "../types/ObjectType";
import type { SlotWrites } from "../types/ZplEmit";
import { baseVariableOf, COMPOSED_SLOTS, composedSlot, composedVariable, defaultVariableName, labelIndexOf, markerOf, plainFieldNumber, type PrintedVariable } from "../types/Variable";
import { emittedAnchorDots } from "./emittedAnchor";
import { hasClockMarkers } from "./fcTemplate";
import { embedPattern, extractTemplateRefs } from "./fnTemplate";
import { fieldHostSlots } from "./hostCommands";
import type { PrintedRow } from "./repeatCopies";
import { embedForms, freeNames, withFormSlots } from "./slotForms";
import { keepsNamedFormat } from "./storedFormat";
import { classifyField, fieldVariableRefs } from "./variableField";
import { getObjectStringContent, resolveVariableValue, type ActiveRow } from "./variableBinding";

/** The finished data of every composed slot for one print, by the number of the slot. */
export type ComposedData = ReadonlyMap<number, (print: ActiveRow | null) => string>;

/** The composed slot of every leaf that reads one, by the id of the leaf. */
export type ComposedSlots = ReadonlyMap<string, number>;

/** A row whose composed fields a recall fills. */
export interface RecallComposed {
  row: PrintedRow;
  data: ComposedData;
  slots: ComposedSlots;
  /** The leaves that still take the slot of a variable. */
  readers: readonly LeafObject[];
}

/** A row whose composed fields hold their data in the block. */
export interface BlockComposed {
  row: PrintedRow;
  /** A slot the block keeps holds finished field data, so it goes out as it is. */
  writes: SlotWrites;
  /** The variables, by number, whose field writes its finished data and names no slot. */
  plain: ReadonlySet<number>;
}

/** A variable a mixed field embeds, with the form its slot holds it in for ^FE. */
interface Embed {
  variable: PrintedVariable;
  form: FdForm;
}

interface MixedField {
  id: string;
  /** The data of the field as it writes it, every embed still in place. */
  payload: string;
  /** The character the field marks its embeds with. */
  embedChar: string;
  /** What the field embeds, by the number of the slot. */
  embeds: ReadonlyMap<number, Embed>;
  labelIndex: number;
  /** Equal keys take equal bytes from every print. */
  key: string;
  /** The key the field has on the first label, the same for its copy on every label. */
  designKey: string;
}

/** What every mixed field of one row is read with. */
interface RowCtx {
  label: PageLabel;
  variables: readonly PrintedVariable[];
  /** The character the fields of the row share for their embeds, where there is one. */
  embedChar: string | undefined;
  asked: ReadonlySet<number>;
  embedOf: ReturnType<typeof embedForms>;
  probe: Pick<PrintedVariable, "id" | "name">;
}

const count = <T,>(all: readonly T[], one: T): number => all.filter((each) => each === one).length;

/** The data of a mixed field for one print: every embed merged as the printer merges it, with the value of the print in the form of its slot. */
function composedData(field: MixedField, print: ActiveRow | null): string {
  return field.payload.replace(embedPattern(field.embedChar), (embedded, slot: string) => {
    const embed = field.embeds.get(Number(slot));
    return embed ? embed.form.write(resolveVariableValue(embed.variable, print)) : embedded;
  });
}

const asLoneBind = (leaf: LeafObject, name: string): LeafObject => ({ ...leaf, props: { ...leaf.props, content: markerOf(name) } }) as LeafObject;

/** The mixed field a job sends as finished data. Undefined for any other leaf. */
function mixedField(leaf: LeafObject, { label, variables, embedChar: ofRow, asked, embedOf, probe }: RowCtx): MixedField | undefined {
  const content = getObjectStringContent(leaf);
  // A counter and a shape write no field data a slot could hold.
  const data = content === undefined ? undefined : getEntry(leaf.type)?.fieldData(leaf, { label, variables });
  if (content === undefined || data === undefined) return undefined;
  const cls = classifyField(content, variables);
  if (cls.kind !== "template" || cls.refs.length === 0) return undefined;
  // The printer fills a clock when it prints.
  if (hasClockMarkers(content)) return undefined;
  // A prompt and ^HV name the slot of the variable, which only a field that reads the slot declares.
  if (cls.refs.some((v) => v.prompt !== undefined || asked.has(v.fnNumber))) return undefined;
  const embedded = embeddedFieldData(data, variables, ofRow);
  if (embedded === undefined) return undefined;
  const { payload, embedChar } = embedded;
  // A writer that rewrites a marker leaves no embed for its value.
  const typed = extractTemplateRefs(content);
  const written = [...payload.matchAll(embedPattern(embedChar))].map((m) => Number(m[1]));
  if (cls.refs.some((v) => count(written, v.fnNumber) !== count(typed, v.name))) return undefined;
  const embeds = new Map(cls.refs.map((variable) => [variable.fnNumber, { variable, form: embedOf(leaf, variable) }]));
  // Equal data can mark its embeds with another character and so take other slots.
  const keyOf = (data: string): string => JSON.stringify([data, ...[...embeds.values()].map((embed) => embed.form.key), embedChar]);
  const onFirstLabel = payload.replace(embedPattern(embedChar), (embedded, slot: string) => {
    const embed = embeds.get(Number(slot));
    return embed ? `${embedChar}${baseVariableOf(embed.variable).fnNumber}${embedChar}` : embedded;
  });
  const field = { id: leaf.id, payload, embedChar, embeds, labelIndex: Math.max(...cls.refs.map(labelIndexOf)), key: keyOf(payload), designKey: keyOf(onFirstLabel) };
  // A rotated QR code is drawn as a graphic once its data encodes, and a graphic reads no slot.
  const lone = asLoneBind(leaf, probe.name);
  const holding = composedVariable(composedSlot(1, field.labelIndex), composedData(field, null), probe);
  return getEntry(lone.type)?.fieldData(lone, { label, variables: [...variables, holding] }) === undefined ? undefined : field;
}

/** How many slots the row writes where no field composes, one for each variable its fields read on each label and one for each form slot. */
function slotsOutsideComposing(label: PageLabel, row: PrintedRow, readers: readonly LeafObject[]): number {
  const read = new Set(readers.flatMap((leaf) => fieldVariableRefs(leaf, row.variables)).map((variable) => variable.fnNumber));
  const inForm = withFormSlots(row, readers, keepsNamedFormat(label)).row.variables.length - row.variables.length;
  return read.size + inForm;
}

/** The mixed fields that compose, as far as `slotsLeft` holds a slot for each on every label. */
function composing(mixed: readonly MixedField[], slotsLeft: number): MixedField[] {
  const slotsOf = new Map<string, Set<string>>();
  for (const field of mixed) slotsOf.set(field.designKey, (slotsOf.get(field.designKey) ?? new Set()).add(field.key));
  const kept = new Set<string>();
  let left = slotsLeft;
  for (const [designKey, keys] of [...slotsOf].sort(([a], [b]) => (a < b ? -1 : 1))) {
    if (keys.size > left) break;
    left -= keys.size;
    kept.add(designKey);
  }
  return mixed.filter((field) => kept.has(field.designKey));
}

/** The mixed fields of the row and the slots ^HV names. */
function mixedFields(label: PageLabel, row: PrintedRow, readers: readonly LeafObject[], embedChar: string | undefined): { mixed: MixedField[]; asked: ReadonlySet<number> } {
  const asked = new Set(fieldHostSlots(label.hostCommands ?? []));
  const ctx: RowCtx = { label, variables: row.variables, embedChar, asked, embedOf: embedForms(row.variables, readers), probe: freeNames(row)("composed", "composed") };
  // Sorted, so a slot stays the same whatever order the objects come in.
  const mixed = readers.flatMap((leaf) => mixedField(leaf, ctx) ?? []).sort((a, b) => a.labelIndex - b.labelIndex || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return { mixed, asked };
}

/** The leaves that read one variable, with its number and the field whose data it holds. */
interface Held {
  field: MixedField;
  ids: readonly string[];
  number: number;
}

/** The row with every held leaf reading the variable that holds its finished data. */
function holdingRow(label: PageLabel, row: PrintedRow, held: readonly Held[]): PrintedRow {
  const free = freeNames(row);
  const reading = new Map<string, PrintedVariable>();
  const holding = held.map(({ field, ids, number }) => {
    const name = defaultVariableName(number);
    const variable = composedVariable(number, composedData(field, null), free(name, name));
    for (const id of ids) reading.set(id, variable);
    return variable;
  });
  const variables = [...row.variables, ...holding];
  const renamed = (objects: LabelObject[]): LabelObject[] =>
    objects.map((o) => {
      if (isGroup(o)) return { ...o, children: renamed(o.children) };
      const variable = reading.get(o.id);
      if (!variable) return o;
      const lone = asLoneBind(o, variable.name);
      // The origin of a field can follow the width of its data.
      const had = emittedAnchorDots(o, { label, variables: row.variables });
      const has = emittedAnchorDots(lone, { label, variables });
      return { ...lone, x: lone.x + had.x - has.x, y: lone.y + had.y - has.y };
    });
  return { objects: renamed(row.objects), variables };
}

/** The row a recall fills: every mixed field the slots hold takes its finished data from a slot, and fields of equal data share one. */
export function composedForRecall(label: PageLabel, row: PrintedRow, readers: readonly LeafObject[], embedChar: string | undefined): RecallComposed {
  const data = new Map<number, (print: ActiveRow | null) => string>();
  const slots = new Map<string, number>();
  const { mixed } = mixedFields(label, row, readers, embedChar);
  if (mixed.length === 0) return { row, data, slots, readers };
  const sharing = new Map<number, Map<string, { field: MixedField; ids: string[] }>>();
  for (const field of composing(mixed, COMPOSED_SLOTS - slotsOutsideComposing(label, row, readers))) {
    const onLabel = sharing.get(field.labelIndex) ?? new Map<string, { field: MixedField; ids: string[] }>();
    const shared = onLabel.get(field.key);
    if (shared) shared.ids.push(field.id);
    else onLabel.set(field.key, { field, ids: [field.id] });
    sharing.set(field.labelIndex, onLabel);
  }
  const held = [...sharing].flatMap(([labelIndex, onLabel]) => [...onLabel.values()].map((shared, at) => ({ ...shared, number: composedSlot(at + 1, labelIndex) })));
  for (const { field, ids, number } of held) {
    data.set(number, (print) => composedData(field, print));
    for (const id of ids) slots.set(id, number);
  }
  return { row: holdingRow(label, row, held), data, slots, readers: readers.filter((leaf) => !slots.has(leaf.id)) };
}

/** The row of a block no recall fills: every mixed field writes its own finished data. `recalled` are the slots the recall of the format fills. */
export function composedForBlock(label: PageLabel, row: PrintedRow, readers: readonly LeafObject[], embedChar: string | undefined, recalled: ComposedSlots): BlockComposed {
  const writes = new Map<number, FdForm>();
  const plain = new Set<number>();
  const { mixed, asked } = mixedFields(label, row, readers, embedChar);
  // A block saves no slot, and the values of a print can give equal fields different data.
  const held = mixed.map((field) => {
    const slot = recalled.get(field.id);
    // A slot ^HV names stays declared once, since the answer reads that slot.
    if (slot !== undefined && asked.has(slot) && !writes.has(slot)) {
      writes.set(slot, RAW_FD_FORM);
      return { field, ids: [field.id], number: slot };
    }
    const number = plainFieldNumber(plain.size + 1);
    plain.add(number);
    return { field, ids: [field.id], number };
  });
  return { row: holdingRow(label, row, held), writes, plain };
}
