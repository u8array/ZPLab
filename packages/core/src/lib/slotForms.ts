import { embedForm, getEntry, loneBindForm, RAW_FORM, usesPlainCode128Escape, type LeafObject } from "../registry";
import { isGroup, type LabelObject } from "../types/Group";
import type { FdForm } from "../types/ObjectType";
import { FORM_BANDS, variableInForm, type PrintedVariable } from "../types/Variable";
import { isModeDLeaf } from "./gs1ModeDFns";
import type { PrintedRow } from "./repeatCopies";
import { renameLeafMarkers } from "./templateObjects";
import { classifyField } from "./variableField";
import { getObjectStringContent } from "./variableBinding";

/** How each slot writes its value, by the number of the slot. */
export type SlotWrites = ReadonlyMap<number, FdForm["write"]>;

/** The form a field reads its slot in. A GS1-128 embed and a Code 128 embed that escapes its data name no write. */
type ReadForm = Pick<FdForm, "key"> & Partial<FdForm>;

interface SlotRead {
  leaf: LeafObject;
  variable: PrintedVariable;
  lone?: FdForm;
}

function slotReads(leaf: LeafObject, variables: readonly PrintedVariable[]): SlotRead[] {
  const content = getObjectStringContent(leaf);
  if (content === undefined) return [];
  if (getEntry(leaf.type)?.serialSeedOf?.(leaf.props) !== undefined) return [];
  const cls = classifyField(content, variables);
  if (cls.kind === "single") return [{ leaf, variable: cls.variable, lone: loneBindForm(leaf) }];
  return cls.kind === "template" ? cls.refs.map((variable) => ({ leaf, variable })) : [];
}

function embedReadForm(leaf: LeafObject, loneKeys: ReadonlySet<string>): ReadForm {
  if (isModeDLeaf(leaf)) return { key: "gs1Embed" };
  if (usesPlainCode128Escape(getEntry(leaf.type), leaf.props)) return { key: "c128Embed" };
  return embedForm(leaf, loneKeys);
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

export interface FormSlots {
  row: PrintedRow;
  /** The write of every slot whose readers share one form with a write. */
  writes: SlotWrites;
}

/** The row with a slot for each form its fields write a variable in. `readers` are the leaves that take a slot. */
export function withFormSlots(row: PrintedRow, readers: readonly LeafObject[]): FormSlots {
  const reads = new Map<PrintedVariable, SlotRead[]>();
  for (const read of readers.flatMap((leaf) => slotReads(leaf, row.variables))) reads.set(read.variable, [...(reads.get(read.variable) ?? []), read]);
  const inForm: PrintedVariable[] = [];
  const renames = new Map<string, Map<string, string>>();
  const writes = new Map<number, FdForm["write"]>();
  // A field binds by name, so a variable in a form takes a name and an id the row has free.
  const ids = new Set(row.variables.map((v) => v.id));
  const names = new Set(row.variables.map((v) => v.name));
  const free = (variable: PrintedVariable, form: number) => ({ id: claim(`${variable.id}~form${form}`, ids), name: claim(`${variable.name}~form${form}`, names) });
  for (const variable of row.variables) {
    const ofVariable = reads.get(variable) ?? [];
    const loneKeys = new Set(ofVariable.flatMap((read) => read.lone?.key ?? []));
    const formed = ofVariable.map((read) => ({ leaf: read.leaf, form: read.lone ?? embedReadForm(read.leaf, loneKeys) }));
    const formOf = new Map(formed.map(({ form }) => [form.key, form]));
    const forms = extraForms(new Set(formOf.keys()));
    const derived = new Map([...forms].map(([key, form]) => [key, variableInForm(variable, form, free(variable, form))]));
    inForm.push(...derived.values());
    for (const [key, reading] of derived) {
      const write = formOf.get(key)?.write;
      if (write) writes.set(reading.fnNumber, write);
    }
    const [kept, ...sharing] = [...formOf.values()].filter((form) => !derived.has(form.key));
    if (kept?.write && sharing.length === 0) writes.set(variable.fnNumber, kept.write);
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
