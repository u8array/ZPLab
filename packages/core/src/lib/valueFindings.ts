import { barcodeEncodeFindingsCore, type EncodeEnv, type EncodeVerdict } from "./barcodeEncodePreflight";
import { gs1HostDefaultFindings, markerValueFindings, type OutputImage, type PreflightFinding } from "./preflight";
import type { LeafObject } from "../registry";
import type { PageLabel } from "../types/LabelConfig";
import type { PageJob } from "./zplGenerator";
import { recordsRead, type ColumnMapping } from "../types/Variable";

export interface ValueEnv extends EncodeEnv {
  label: PageLabel;
  /** The job the findings are for, every job of the page where unset. */
  job?: PageJob;
  dataset: { headers: readonly string[]; rows: readonly (readonly string[])[] } | null;
  columnMapping: ColumnMapping | null;
  /** The export writes no ^FN slot and no ^FE. */
  slotless?: boolean;
  /** The output is an image of the label, and no printer gets ZPL with slots to fill. */
  image?: OutputImage;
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
  const markerLeaves = recordsRead(env.variables) > 1 ? row : leaves;
  const encoded = barcodeEncodeFindingsCore(reached, env, encode);
  // The encode error already names a default value the encoder refuses.
  const refused = new Set(encoded.filter((f) => f.kind === "renderFailed").map((f) => f.objectId));
  return [
    ...markerValueFindings(markerLeaves, { label: env.label, job: env.job, variables: env.variables, dataset: env.dataset, columnMapping: env.columnMapping, slotless: env.slotless, image: env.image }),
    ...(env.slotless ? gs1HostDefaultFindings(markerLeaves, env.variables).filter((f) => !refused.has(f.objectId)) : []),
    ...encoded,
  ];
}
