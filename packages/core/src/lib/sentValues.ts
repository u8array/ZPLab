import type { PrintedVariable } from "../types/Variable";
import type { WrittenRow } from "./zplGenerator";

/** The values the prints of a job send for the variables of a page. */
export interface SentValues {
  /** The cells a batch sends for the variable, one for each print that reaches its label. Undefined where no column fills it. */
  cellsOf: (variable: PrintedVariable) => readonly string[] | undefined;
  /** How many prints of the batch fill every label. */
  fullPrints: number;
  /** How many labels the last print of the batch fills, where it fills only some, else 0. */
  shortLabels: number;
}

/** The values each block prints for a variable. */
export function valuesByBlock({ cellsOf, fullPrints, shortLabels }: SentValues): Record<WrittenRow["block"], (v: PrintedVariable) => readonly string[]> {
  const defaults = (v: PrintedVariable): readonly string[] => [v.defaultValue];
  const records = (v: PrintedVariable, from: number, to?: number): readonly string[] => cellsOf(v)?.slice(from, to) ?? defaults(v);
  return {
    inline: defaults,
    // The defaults stand for the values a recall from outside the job sends.
    stored: defaults,
    format: (v) => (fullPrints === 0 ? [] : records(v, 0, fullPrints)),
    short: (v) => (shortLabels > 0 ? records(v, fullPrints) : []),
  };
}
