import { barcodeEncodeFindingsCore, type EncodeEnv, type EncodeVerdict } from "./barcodeEncodePreflight";
import { markerValueFindings, type PreflightFinding } from "./preflight";
import type { LeafObject } from "../registry";
import type { ColumnMapping } from "../types/Variable";

export interface ValueEnv extends EncodeEnv {
  dataset: { headers: readonly string[]; rows: readonly (readonly string[])[] } | null;
  columnMapping: ColumnMapping | null;
}

/** The findings a value can raise, from the marker values and the encode of the printed value. */
export function valueFindings(
  leaves: readonly LeafObject[],
  env: ValueEnv,
  encode: (leaf: LeafObject, resolved: LeafObject) => EncodeVerdict,
): PreflightFinding[] {
  return [
    ...markerValueFindings(leaves, { variables: env.variables, dataset: env.dataset, columnMapping: env.columnMapping }),
    ...barcodeEncodeFindingsCore(leaves, env, encode),
  ];
}
