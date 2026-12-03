import { effectiveDpmm, type LabelConfig } from "../types/LabelConfig";
import { mmToDots } from "./coordinates";
import { variableOnLabel, type DesignVariable, type PrintedVariable } from "../types/Variable";

type LabelsAcross = NonNullable<LabelConfig["labelsAcross"]>;

export type AcrossLabel = Pick<LabelConfig, "widthMm" | "dpmm" | "jmDensity" | "labelsAcross">;

const ACROSS_DEFAULT_GAP_MM = 2;

/** The setting at a new count. A count of 1 keeps the rest of the setting, so typing through it loses nothing. */
export function labelsAcrossWithCount(across: LabelsAcross | undefined, count: number): LabelsAcross {
  return { gapMm: ACROSS_DEFAULT_GAP_MM, ...across, count: Math.round(count) };
}

/** Width in mm of one label of the liner's row, null for a single label or a label under one dot. */
export function acrossWidthMm(label: AcrossLabel): number | null {
  const across = label.labelsAcross;
  if (!across || across.count < 2) return null;
  const width = (label.widthMm - (across.count - 1) * across.gapMm) / across.count;
  // Unrounded, as a width that rounds up to a dot can fall between two dots.
  return width * effectiveDpmm(label) >= 1 ? width : null;
}

/** The gap in mm that yields labels of this width, 0 when the liner cannot hold them. */
export function acrossGapForWidthMm(label: AcrossLabel, widthMm: number): number {
  const count = label.labelsAcross?.count ?? 1;
  return count < 2 ? 0 : Math.max(0, (label.widthMm - count * widthMm) / (count - 1));
}

export interface AcrossLayout {
  /** Left edge and width of each label, from the liner edge. */
  labelsDots: readonly { x: number; width: number }[];
  /** The gaps between the labels, empty when they meet. */
  gapsDots: readonly { x: number; width: number }[];
}

/** Where the labels of the liner's row sit, in dots. */
export function acrossLayoutDots(label: AcrossLabel): AcrossLayout | null {
  const widthMm = acrossWidthMm(label);
  if (widthMm === null || !label.labelsAcross) return null;
  const { count, gapMm } = label.labelsAcross;
  const dpmm = effectiveDpmm(label);
  // Each edge rounds on its own, so no rounding carries across the row and labels without a gap meet on one dot.
  const labelsDots = Array.from({ length: count }, (_, k) => {
    const startMm = k * (widthMm + gapMm);
    const x = mmToDots(startMm, dpmm);
    return { x, width: mmToDots(startMm + widthMm, dpmm) - x };
  });
  const gapsDots = labelsDots.slice(1).flatMap((next, k) => {
    const prev = labelsDots[k];
    const x = prev ? prev.x + prev.width : next.x;
    return next.x > x ? [{ x, width: next.x - x }] : [];
  });
  return { labelsDots, gapsDots };
}

/** The records one print of the page reads: one for every label of a row where each label is its own, else one. */
export function recordsPerPrint(label: AcrossLabel): number {
  return label.labelsAcross?.separate ? acrossLayoutDots(label)?.labelsDots.length ?? 1 : 1;
}

/** The index of the first record of the print that reads the record at `index`. */
export function printStart(index: number, perPrint: number): number {
  return index - (index % perPrint);
}

/** The index of the first record of every print of `total` records. */
export function printStarts(total: number, perPrint: number): number[] {
  return Array.from({ length: Math.ceil(total / perPrint) }, (_, i) => i * perPrint);
}

/** The records of the print that starts at `first`. */
export function recordsOfPrint<R>(records: readonly R[], first: number, perPrint: number): R[] {
  return records.slice(first, first + perPrint);
}

/** The records grouped by the print that reads them. */
export function printsOf<R>(records: readonly R[], perPrint: number): R[][] {
  return printStarts(records.length, perPrint).map((first) => recordsOfPrint(records, first, perPrint));
}

/** The first and last record number of the print holding the record at `index`, counted from one. */
export function printSpan(index: number, total: number, perPrint: number): { first: number; last: number } {
  const start = printStart(index, perPrint);
  return { first: start + 1, last: Math.min(start + perPrint, total) };
}

/** Whether a print reads more than one record. */
export function spansRecords(span: { first: number; last: number }): boolean {
  return span.last > span.first;
}

/** The record numbers of a print, a range where it reads more than one. */
export function printSpanText(span: { first: number; last: number }): string {
  return spansRecords(span) ? `${span.first}–${span.last}` : String(span.first);
}

/** Whether a change of the row renumbers slots, which a row of separate labels does. */
export function movesRowSlots(before: AcrossLabel, after: AcrossLabel): boolean {
  const [a, b] = [before.labelsAcross, after.labelsAcross];
  const same = a?.count === b?.count && a?.gapMm === b?.gapMm && a?.separate === b?.separate;
  return !same && (a?.separate === true || b?.separate === true);
}

/** How many labels a short print reaches, undefined where the row is full or there is no print. */
export function labelsReached(label: AcrossLabel, print: { records: readonly unknown[] } | null): number | undefined {
  return print && print.records.length < recordsPerPrint(label) ? print.records.length : undefined;
}

/** The variables a print of the page holds, one set for every label of a separate row. */
export function variablesOnRow(label: AcrossLabel, variables: readonly DesignVariable[]): readonly PrintedVariable[] {
  const labels = recordsPerPrint(label);
  return labels === 1 ? variables : Array.from({ length: labels }, (_, k) => variables.map((v) => variableOnLabel(v, k))).flat();
}
