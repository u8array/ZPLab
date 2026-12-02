import { barcodeEncodeFindingsCore, type EncodeEnv, type EncodeVerdict } from "./barcodeEncodePreflight";
import { markerValueFindings, type PreflightFinding } from "./preflight";
import type { LeafObject } from "../registry";
import type { ColumnMapping } from "../types/Variable";

export interface ValueEnv extends EncodeEnv {
  dataset: { headers: readonly string[]; rows: readonly (readonly string[])[] } | null;
  columnMapping: ColumnMapping | null;
}

/** The findings a value can raise, from the marker values and the encode of the printed value.
 *  Marker findings check every record of the dataset, so the leaves of the design suffice. The encode reads `printed`. */
export function valueFindings(
  leaves: readonly LeafObject[],
  printed: readonly LeafObject[],
  env: ValueEnv,
  encode: (leaf: LeafObject, resolved: LeafObject) => EncodeVerdict,
): PreflightFinding[] {
  return [
    ...markerValueFindings(leaves, { variables: env.variables, dataset: env.dataset, columnMapping: env.columnMapping }),
    ...barcodeEncodeFindingsCore(printed, env, encode),
  ];
}
