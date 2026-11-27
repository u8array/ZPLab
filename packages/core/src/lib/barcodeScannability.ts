import type { PreflightCtx, PreflightProducerResult } from "../types/preflight";
import { effectiveDpmm } from "../types/LabelConfig";
import type { ZplRotation } from "../registry/rotation";
import type { BoundingBoxDots } from "./objectBounds";
import { mmToUnitExact, unitLabel, type Unit } from "./units";

/** Recommended minimum barcode module / X-dimension in mm for reliable general
 *  scanning, per GS1/AIM guidance (~0.25 mm). Below this the preflight warns.
 *  Shared floor for 1D X-dimension and 2D cell size. */
export const MIN_BARCODE_MODULE_MM = 0.25;

/** Display precision per unit for module sizes and bar heights. */
const MODULE_DECIMALS: Record<Unit, number> = { mm: 2, cm: 3, in: 3 };

function formatLength(mm: number, unit: Unit): string {
  return `${mmToUnitExact(mm, unit).toFixed(MODULE_DECIMALS[unit])} ${unitLabel(unit)}`;
}

/** A `barcodeTooSmall` finding when the module size (dots) is below the minimum
 *  scannable X-dimension at the device density. Used by every 1D and 2D type. */
export function moduleTooSmallFindings(
  moduleDots: number,
  dpmm: number,
  unit: Unit,
  propLabel?: string,
): PreflightProducerResult[] {
  const mm = moduleDots / dpmm;
  if (!(mm < MIN_BARCODE_MODULE_MM)) return []; // also short-circuits NaN/Infinity
  return [{
    kind: "barcodeTooSmall",
    detail: `${propLabel ? `${propLabel}: ` : ""}${formatLength(mm, unit)} (min ${formatLength(MIN_BARCODE_MODULE_MM, unit)})`,
  }];
}

/** Curried registry `preflight` producer: warns when the named module-size prop
 *  (e.g. moduleWidth, magnification, dimension) is below the min X-dimension.
 *  One source for the scannability check every 1D/2D barcode type registers. */
export function moduleTooSmallPreflight<P extends object>(
  prop: keyof P & string,
): (obj: { props: P }, ctx: PreflightCtx) => PreflightProducerResult[] {
  return (obj, ctx) => moduleTooSmallFindings(obj.props[prop] as number, effectiveDpmm(ctx.label), ctx.unit);
}

/** A `barcodeTooShort` finding when the bar height (dots) is below the design's
 *  `minBarHeightMm`. Unset or 0 checks nothing. */
export function barTooShortFindings(heightDots: number, ctx: PreflightCtx): PreflightProducerResult[] {
  const minMm = ctx.label.minBarHeightMm ?? 0;
  if (!(minMm > 0)) return [];
  const mm = heightDots / effectiveDpmm(ctx.label);
  if (!(mm < minMm)) return []; // also short-circuits NaN/Infinity
  return [{ kind: "barcodeTooShort", detail: `${formatLength(mm, ctx.unit)} (min ${formatLength(minMm, ctx.unit)})` }];
}

/** Minimum quiet zone each side of the symbol, in modules. Code 128 (GS1-128
 *  included): 10 modules, ISO/IEC 15417. Other symbologies are not checked. */
export const QUIET_ZONE_MODULES: Readonly<Partial<Record<string, number>>> = { code128: 10 };

/** Half-dot tolerance, as for the off-label edges. */
const QUIET_EDGE_EPS = 0.5;

/** A `barcodeQuietZone` finding when the space between the symbol and its
 *  label's edges is under the minimum. The zones run along the symbol: left and
 *  right for N/I, top and bottom once rotated to R/B. */
export function quietZoneFindings(
  type: string,
  moduleDots: number,
  rotation: ZplRotation,
  box: BoundingBoxDots,
  rect: BoundingBoxDots,
): PreflightProducerResult[] {
  const modules = QUIET_ZONE_MODULES[type];
  if (modules === undefined || !(moduleDots > 0)) return [];
  const vertical = rotation === "R" || rotation === "B";
  const sides: [string, number][] = vertical
    ? [["top", box.y - rect.y], ["bottom", rect.y + rect.height - (box.y + box.height)]]
    : [["left", box.x - rect.x], ["right", rect.x + rect.width - (box.x + box.width)]];
  const short = sides
    .filter(([, dots]) => dots < modules * moduleDots - QUIET_EDGE_EPS)
    .map(([side, dots]) => `${side} ${Math.floor((Math.max(0, dots) / moduleDots) * 10) / 10} modules`);
  return short.length === 0 ? [] : [{ kind: "barcodeQuietZone", detail: `${short.join(", ")} (min ${modules})` }];
}

/** Registry `preflight` for legacy/niche symbologies (Code 49, TLC39): the
 *  module-size check plus a standing "not supported on all printers" warning,
 *  since many printers, especially entry-level, do not implement these. */
export function limitedSupportPreflight<P extends object>(
  ...props: ((keyof P & string) | [prop: keyof P & string, label: string])[]
): (obj: { props: P }, ctx: PreflightCtx) => PreflightProducerResult[] {
  return (obj, ctx) => [
    ...props.flatMap((entry) => {
      const [prop, label]: [keyof P & string, string | undefined] =
        typeof entry === "string" ? [entry, undefined] : entry;
      return moduleTooSmallFindings(
        obj.props[prop] as number,
        effectiveDpmm(ctx.label),
        ctx.unit,
        // Only ambiguous with several width props (TLC39 w1/w2).
        props.length > 1 ? (label ?? prop) : undefined,
      );
    }),
    { kind: "printerSupportLimited" },
  ];
}
