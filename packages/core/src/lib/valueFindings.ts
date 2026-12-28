import { barcodeEncodeFindingsCore, resolveForPreview, type EncodeEnv, type EncodeVerdict } from "./barcodeEncodePreflight";
import { gs1HostDefaultFindings, markerValueFindings, PREFLIGHT_SEVERITY, type OutputImage, type PreflightFinding } from "./preflight";
import { getEntry, type LeafObject } from "../registry";
import { getAllLeaves, type LabelObject } from "../types/Group";
import type { PageLabel } from "../types/LabelConfig";
import type { PageJob } from "./zplGenerator";
import { recordsRead, type ColumnMapping } from "../types/Variable";
import { labelsReached } from "./labelsAcross";
import { inPrintOrder, type RepeatCtx } from "./repeatCopies";
import { designIdOf } from "./repeatCopyId";
import { boundColumnIndex } from "./variableBinding";
import { fieldVariableRefs } from "./variableField";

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

/** Whether the content of a leaf reads a cell of the previewed record. */
function readsRecord(leaf: LeafObject, { variables, active }: EncodeEnv): boolean {
  return active !== null && fieldVariableRefs(leaf, variables).some((v) => boundColumnIndex(v, active, active.mapping) !== -1);
}

/** The leaves of `row` the previewed print judges. It judges the leaves it reaches, and past them each leaf that reads no record. */
function judgedLeaves(row: readonly LeafObject[], reached: readonly LeafObject[], env: EncodeEnv): LeafObject[] {
  const inReach = new Set(reached.map((leaf) => leaf.id));
  return [...reached, ...row.filter((leaf) => !inReach.has(leaf.id) && !readsRecord(leaf, env))];
}

/** The leaf of the design with `id` and its copies, as the previewed print judges them. */
export function previewedLeaves(objects: LabelObject[], id: string, ctx: RepeatCtx, env: EncodeEnv): LeafObject[] {
  const leavesOf = (reach?: number): LeafObject[] => getAllLeaves(inPrintOrder(objects, ctx, reach).objects);
  const row = leavesOf();
  const reach = labelsReached(ctx.label, env.active);
  const judged = judgedLeaves(row, reach === undefined ? row : leavesOf(reach), env);
  return judged.flatMap((leaf) => (designIdOf(leaf.id) === id ? [resolveForPreview(leaf, env)] : []));
}

function printedValueFindings(judged: readonly LeafObject[], env: ValueEnv): PreflightFinding[] {
  return judged.flatMap((leaf) =>
    (getEntry(leaf.type)?.valuePreflight?.(resolveForPreview(leaf, env), { label: env.label }) ?? []).map((r) => ({
      objectId: leaf.id,
      kind: r.kind,
      severity: PREFLIGHT_SEVERITY[r.kind],
      detail: r.detail,
    })),
  );
}

/** The findings a value can raise from the marker values, the check of each type and the encode of the printed value.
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
  const judged = judgedLeaves(row, reached, env);
  const encoded = barcodeEncodeFindingsCore(judged, env, encode);
  // The encode error already names a default value the encoder refuses.
  const refused = new Set(encoded.filter((f) => f.kind === "renderFailed").map((f) => f.objectId));
  return [
    ...markerValueFindings(markerLeaves, { label: env.label, job: env.job, variables: env.variables, dataset: env.dataset, columnMapping: env.columnMapping, slotless: env.slotless, image: env.image }),
    ...(env.slotless ? gs1HostDefaultFindings(markerLeaves, env.variables).filter((f) => !refused.has(f.objectId)) : []),
    ...printedValueFindings(judged, env),
    ...encoded,
  ];
}
