import { barcodeEncodeFindingsCore, type EncodeEnv, type EncodeVerdict } from "./barcodeEncodePreflight";
import { markerValueFindings, type PreflightFinding } from "./preflight";
import type { LeafObject } from "../registry";
import { recordsRead, type ColumnMapping } from "../types/Variable";

export interface ValueEnv extends EncodeEnv {
  dataset: { headers: readonly string[]; rows: readonly (readonly string[])[] } | null;
  columnMapping: ColumnMapping | null;
}

/** The findings a value can raise, from the marker values and the encode of the printed value.
 *  Marker findings check every record a field prints, `row` names them on a row of separate labels.
 *  `reached` are the leaves of the encoded print, the whole row unless the print stops short. */
export function valueFindings(
  leaves: readonly LeafObject[],
  row: readonly LeafObject[],
  reached: readonly LeafObject[],
  env: ValueEnv,
  encode: (leaf: LeafObject, resolved: LeafObject) => EncodeVerdict,
): PreflightFinding[] {
  return [
    ...markerValueFindings(recordsRead(env.variables) > 1 ? row : leaves, { variables: env.variables, dataset: env.dataset, columnMapping: env.columnMapping }),
    ...barcodeEncodeFindingsCore(reached, env, encode),
  ];
}
