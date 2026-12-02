import type { BoundingBoxDots } from "./objectBounds";
import { isAxisSwapped, type ZplRotation } from "../registry/rotation";
import type { PreflightProducerResult } from "../types/preflight";

/** A `barcodeQuietZone` finding when the bars sit closer than `modules` modules to an edge of their label.
 *  The zone runs along the symbol, so a code turned to R or B is measured at its top and bottom. */
export function quietZoneFindings(
  bars: BoundingBoxDots,
  label: BoundingBoxDots,
  rotation: ZplRotation,
  modules: number,
  moduleDots: number,
): PreflightProducerResult[] {
  if (!(moduleDots > 0)) return [];
  const sides: [string, number][] = isAxisSwapped(rotation)
    ? [["top", bars.y - label.y], ["bottom", label.y + label.height - (bars.y + bars.height)]]
    : [["left", bars.x - label.x], ["right", label.x + label.width - (bars.x + bars.width)]];
  const short = sides
    .filter(([, dots]) => dots < modules * moduleDots)
    .map(([side, dots]) => `${side} ${Math.floor((Math.max(0, dots) / moduleDots) * 10) / 10} modules`);
  return short.length === 0 ? [] : [{ kind: "barcodeQuietZone", detail: `${short.join(", ")} (min ${modules})` }];
}
