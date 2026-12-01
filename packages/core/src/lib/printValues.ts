import { exportableLeaves, pageLabelConfig, type LabelObject, type Page } from "../types/Group";
import type { LabelConfig } from "../types/LabelConfig";
import { stripMarkerDelimiters, type ColumnMapping, type Variable } from "../types/Variable";
import { dropPageOverlays } from "./pageOverlay";
import { pageWithRepeatCopies } from "./repeatCopies";
import { boundColumnIndex } from "./variableBinding";
import { countBindings } from "./variableField";
import { recallOnlyPath } from "./storedFormat";
import { storedFormatSlots } from "./zplGenerator";

type Dataset = { headers: readonly string[]; rows: readonly unknown[] } | null;
type Mapping = Pick<ColumnMapping, "bindings"> | null;

/** A value typed at print, valid only while the default it was typed over stands. */
interface TypedValue {
  value: string;
  over: string;
}

export type TypedValues = Readonly<Record<string, TypedValue>>;

function asksAtPrint(variable: Variable, dataset: Dataset, columnMapping: Mapping): boolean {
  if (!variable.prompt) return false;
  return !dataset || dataset.rows.length === 0 || boundColumnIndex(variable, dataset, columnMapping) === -1;
}

export function askedVariables(
  variables: readonly Variable[],
  pages: readonly { objects: LabelObject[] }[],
  dataset: Dataset,
  columnMapping: Mapping,
): readonly Variable[] {
  const printedBy = countBindings(pages.map((page) => ({ objects: exportableLeaves(page.objects) })), variables);
  return variables.filter((v) => printedBy.has(v.id) && asksAtPrint(v, dataset, columnMapping));
}

export function askedByZplJob(
  variables: readonly Variable[],
  pages: readonly Page[],
  label: LabelConfig,
  dataset: Dataset,
  columnMapping: Mapping,
): readonly Variable[] {
  const filled = new Set<Variable>();
  for (const page of pages) {
    const pageLabel = pageLabelConfig(label, page);
    const slots = recallOnlyPath(pageLabel) === undefined ? undefined : storedFormatSlots(pageLabel, page.objects, variables);
    for (const v of askedVariables(variables, [page], dataset, columnMapping)) {
      if (!slots || slots.has(v.fnNumber)) filled.add(v);
    }
  }
  return variables.filter((v) => filled.has(v));
}

export function typedEntry(variable: Variable, value: string): TypedValue | undefined {
  const typed = stripMarkerDelimiters(value);
  return typed === variable.defaultValue ? undefined : { value: typed, over: variable.defaultValue };
}

export function printVariables(
  variables: readonly Variable[],
  pages: readonly { objects: LabelObject[] }[],
  typedValues: TypedValues,
  dataset: Dataset,
  columnMapping: Mapping,
): readonly Variable[] {
  const typedOver = (v: Variable) => {
    const typed = typedValues[v.id];
    return typed?.over === v.defaultValue ? typed : undefined;
  };
  // The canvas calls this on every edit, and the asked set spans every page.
  if (!variables.some((v) => typedOver(v))) return variables;
  const asked = new Set(askedVariables(variables, pages, dataset, columnMapping));
  let applied = false;
  const printed = variables.map((v) => {
    const typed = typedOver(v);
    if (!typed || !asked.has(v)) return v;
    applied = true;
    return { ...v, defaultValue: typed.value };
  });
  return applied ? printed : variables;
}

export function printDocument<P extends Page>(
  doc: { variables: readonly Variable[]; pages: P[] },
  label: LabelConfig,
  typedValues: TypedValues,
  dataset: Dataset,
  columnMapping: Mapping,
): { variables: readonly Variable[]; pages: P[] } {
  const variables = printVariables(doc.variables, doc.pages, typedValues, dataset, columnMapping);
  if (variables === doc.variables) return doc;
  // A page that replayed its import keeps its copies where they printed, which a regenerated page cannot tell.
  const settled = doc.pages.map((p) => (p.overlay ? pageWithRepeatCopies(p, label, variables) : p));
  return { variables, pages: dropPageOverlays(settled) };
}
