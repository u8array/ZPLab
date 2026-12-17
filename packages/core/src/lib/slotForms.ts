import { embedForm, getEntry, loneBindForm, RAW_FORM, usesPlainCode128Escape, type LeafObject } from "../registry";
import { getAllLeaves, isGroup, type LabelObject } from "../types/Group";
import type { FdForm } from "../types/ObjectType";
import { baseVariableOf, FORM_BANDS, variableInForm, type PrintedVariable } from "../types/Variable";
import type { SlotWrites } from "../types/ZplEmit";
import { planCode128Fd } from "./code128Plan";
import { escapeGs1FdValue } from "./gs1";
import { extractTemplateRefs } from "./fnTemplate";
import { isModeDLeaf } from "./gs1ModeDFns";
import type { PrintedRow } from "./repeatCopies";
import { renameLeafMarkers } from "./templateObjects";
import { classifyField } from "./variableField";
import { getObjectStringContent } from "./variableBinding";

interface SlotRead {
  leaf: LeafObject;
  variable: PrintedVariable;
  lone?: FdForm;
}

function slotReads(leaf: LeafObject, variables: readonly PrintedVariable[]): SlotRead[] {
  const content = getObjectStringContent(leaf);
  if (content === undefined) return [];
  const cls = classifyField(content, variables);
  if (cls.kind === "single") return [{ leaf, variable: cls.variable, lone: loneBindForm(leaf) }];
  return cls.kind === "template" ? cls.refs.map((variable) => ({ leaf, variable })) : [];
}

function embedReadForm(leaf: LeafObject, loneKeys: ReadonlySet<string>): FdForm {
  if (isModeDLeaf(leaf)) return { key: "gs1Embed", write: escapeGs1FdValue };
  if (usesPlainCode128Escape(getEntry(leaf.type), leaf.props)) return { key: "c128Embed", write: (payload) => planCode128Fd(payload, "templateValue").fd };
  return embedForm(leaf, loneKeys);
}

function readsByVariable(variables: readonly PrintedVariable[], readers: readonly LeafObject[]): Map<PrintedVariable, SlotRead[]> {
  const reads = new Map<PrintedVariable, SlotRead[]>();
  for (const read of readers.flatMap((leaf) => slotReads(leaf, variables))) reads.set(read.variable, [...(reads.get(read.variable) ?? []), read]);
  return reads;
}

const loneKeysOf = (reads: readonly SlotRead[]): Set<string> => new Set(reads.flatMap((read) => read.lone?.key ?? []));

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
  /** The write of every slot whose readers share one form. */
  writes: SlotWrites;
}

const NO_EXTRA_FORMS: ReadonlyMap<string, number> = new Map();

/** The row with a slot for each form its fields write a variable in. `readers` are the leaves that take a slot.
 *  A format under the name of the page asks a prompt at the printer, so a variable with a prompt keeps one slot. */
export function withFormSlots(row: PrintedRow, readers: readonly LeafObject[], named: boolean): FormSlots {
  const reads = readsByVariable(row.variables, readers);
  const inForm: PrintedVariable[] = [];
  const renames = new Map<string, Map<string, string>>();
  const writes = new Map<number, FdForm["write"]>();
  const freeIn = freeNames(row);
  const free = (variable: PrintedVariable, form: number) => freeIn(`${variable.id}~form${form}`, `${variable.name}~form${form}`);
  for (const variable of row.variables) {
    const ofVariable = reads.get(variable) ?? [];
    const loneKeys = loneKeysOf(ofVariable);
    const formed = ofVariable.map((read) => ({ leaf: read.leaf, form: read.lone ?? embedReadForm(read.leaf, loneKeys) }));
    const formOf = new Map(formed.map(({ form }) => [form.key, form]));
    const forms = named && baseVariableOf(variable).prompt !== undefined ? NO_EXTRA_FORMS : extraForms(new Set(formOf.keys()));
    const derived = new Map([...forms].map(([key, form]) => [key, variableInForm(variable, form, free(variable, form))]));
    inForm.push(...derived.values());
    for (const [key, reading] of derived) {
      const form = formOf.get(key);
      if (form) writes.set(reading.fnNumber, form.write);
    }
    const [kept, ...sharing] = [...formOf.values()].filter((form) => !derived.has(form.key));
    if (kept && sharing.length === 0) writes.set(variable.fnNumber, kept.write);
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
