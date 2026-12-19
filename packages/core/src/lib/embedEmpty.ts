import { takesSlot, type LeafObject } from "../registry";
import { exportableLeaves } from "../types/Group";
import type { PageLabel } from "../types/LabelConfig";
import { baseVariableOf, type PrintedVariable } from "../types/Variable";
import type { PrintedRow } from "./repeatCopies";
import { getObjectStringContent } from "./variableBinding";
import { classifyField } from "./variableField";
import { embedCharOf, writtenRows, type PageJob, type WrittenRow } from "./zplGenerator";

interface EmbedValues {
  /** The cells a batch sends for the variable, one for each print that reaches its label. Undefined where no column fills it. */
  cellsOf: (variable: PrintedVariable) => readonly string[] | undefined;
  /** How many prints of the batch fill every label. */
  fullPrints: number;
  /** How many labels the last print of the batch fills, where it fills only some, else 0. */
  shortLabels: number;
}

/** The variables a field of the row reads through ^FE. */
function embedded(row: PrintedRow): { leaf: LeafObject; refs: PrintedVariable[] }[] {
  return exportableLeaves(row.objects).flatMap((leaf) => {
    const content = getObjectStringContent(leaf);
    if (content === undefined || !takesSlot(leaf, row.variables)) return [];
    const cls = classifyField(content, row.variables);
    return cls.kind === "template" && cls.refs.length > 0 ? [{ leaf, refs: cls.refs }] : [];
  });
}

/** The variables each leaf embeds that a print of `job` can send empty, in any job of the page where none is named. */
export function emptyEmbedRefs(
  label: PageLabel,
  leaves: readonly LeafObject[],
  variables: readonly PrintedVariable[],
  { cellsOf, fullPrints, shortLabels }: EmbedValues,
  job: PageJob | undefined,
): Map<string, Set<string>> {
  const empty = new Map<string, Set<string>>();
  const objects = [...leaves];
  // A job only renames what a field reads, so a row whose fields read no empty value has none in any job.
  const everEmpty = (v: PrintedVariable) => v.defaultValue === "" || (cellsOf(v)?.includes("") ?? false);
  if (![...new Set(embedded({ objects, variables }).flatMap(({ refs }) => refs))].some(everEmpty)) return empty;
  const batchSends = (v: PrintedVariable, from: number, to?: number): readonly string[] => cellsOf(v)?.slice(from, to) ?? [v.defaultValue];
  const valuesIn: Record<WrittenRow["block"], (v: PrintedVariable) => readonly string[]> = {
    inline: (v) => [v.defaultValue],
    // A format recalled outside a batch sends the defaults.
    format: (v) => [...(job === "batch" ? [] : [v.defaultValue]), ...(job === "inline" || fullPrints === 0 ? [] : batchSends(v, 0, fullPrints))],
    short: (v) => (shortLabels > 0 ? batchSends(v, fullPrints) : []),
  };
  for (const { row, block } of writtenRows(label, { objects, variables }, job, shortLabels || undefined)) {
    if (embedCharOf(label, row) === undefined) continue;
    const sendsEmpty = new Map<PrintedVariable, boolean>();
    for (const { leaf, refs } of embedded(row)) {
      for (const v of refs) {
        if (!sendsEmpty.has(v)) sendsEmpty.set(v, valuesIn[block](v).includes(""));
        if (sendsEmpty.get(v)) empty.set(leaf.id, (empty.get(leaf.id) ?? new Set<string>()).add(baseVariableOf(v).name));
      }
    }
  }
  return empty;
}
