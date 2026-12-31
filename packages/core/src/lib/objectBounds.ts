// Pure single-source-of-truth for an object's axis-aligned model-space
// bounding box in DOTS. Replaces scattered render-time Konva getClientRect
// usage so align/distribute can reason about geometry without a stage.
//
// Rotation note (verified, not guessed): the numeric `LabelObjectBase.rotation`
// is never read by any renderer (only a store default of 0). What actually
// drives rendered orientation is the per-type `props.rotation` ("N"|"R"|"I"|"B")
// for text/symbol and every barcode. box/ellipse/image carry NO rotation
// at all and their renderers never rotate the node, so their bbox is the raw
// prop footprint. line orientation lives in `props.angle`; its bbox comes from
// the two endpoints.

import type { LabelObject } from "../types/Group";
import { getAllLeaves, isGroup } from "../types/Group";
import type { LeafObject } from "../registry";
import { gfaHeaderDims, headerByteSource, type ImageProps } from "../registry/image";
import { BARCODE_1D_TYPES, GRAPHIC_ANCHOR_TYPES, STACKED_2D_TYPES, getEntry } from "../registry";
import type { PageLabel } from "../types/LabelConfig";
import { resolveDeviceFontId } from "./customFonts";
import type { Variable } from "../types/Variable";
import { effectiveDpmm } from "../types/LabelConfig";
import { isAxisSwapped, objectRotation, type ZplRotation } from "../registry/rotation";
import { resolveTextMode } from "../registry/text";
import { blockBoundsDots, blockLineWidthDots, EMPTY_TEXT_PLACEHOLDER_GLYPHS, isBlankText, isPrintedBlank, rotatedLineOffset, tbBoundsDots } from "./zebraTextLayout";
import { effectiveFontHeightDots } from "./labelGeometry/deviceFonts";
import { resolveDefaultSizeDots } from "./resolveDefaultSize";
import { mmToDots } from "./coordinates";
import { acrossLayoutDots } from "./labelsAcross";
import { QR_FT_MODULE_OFFSET } from "./bwipConstants";
import { qrByHeight } from "./qrBy";

export interface BoundingBoxDots {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ObjectBoundsCtx {
  label: PageLabel;
  /** Lets the emitted-anchor preflight resolve a single-bind marker the way
   *  emission does; absent, the marker text itself is measured. */
  variables?: readonly Variable[];
  /** Measured footprints (dots) published by the render layer for types whose
   *  size isn't purely computable (barcodes, single-line text). Keyed by obj.id.
   *  The FT anchor uses uprightBar*Dots; barHeightDots is the legacy fallback. */
  measured?: ReadonlyMap<string, MeasuredFootprint>;
  /** Upright drop sizes (dots) of palette entries that outgrow the size of their type, keyed by obj.id. */
  dropSizes?: ReadonlyMap<string, { width: number; height: number }>;
}

/** One measured footprint, in dots, already rotated. Single shape for every
 *  producer and carrier (canvas cache, /design-response wire schema), so a field
 *  one of them learns cannot be dropped by another. */
export interface MeasuredFootprint {
  width: number;
  height: number;
  /** Rotation-aware bar sub-rect height (barcodes only), mirroring the
   *  renderer's FT anchor shift for R/B rotations. */
  barHeightDots?: number;
  /** Text-zone offset from the bbox top-left to the bars, non-zero when the
   *  HRI zone sits left of or above the bars. */
  barLeftDots?: number;
  barTopDots?: number;
  /** Upright (unrotated) bar-rect size for the rotation-aware ^FT anchor:
   *  the ^FT origin (bar base, left edge) rotates with the field. */
  uprightBarWDots?: number;
  uprightBarHDots?: number;
  /** Measured from the symbology's sample, not the field's own content. */
  sample?: boolean;
}

/** Swap width/height for the quarter-turn rotations. Mirrors how every
 *  rotation-aware renderer derives its rotated footprint from the upright one. */
export function rotatedFootprint(
  width: number,
  height: number,
  rotation: ZplRotation,
): { width: number; height: number } {
  return isAxisSwapped(rotation)
    ? { width: height, height: width }
    : { width, height };
}

/** Registry fallback footprint for a type when no measured size is published
 *  (object not yet rendered). Spec-fixed symbols carry mm; the rest carry dots. */
function fallbackSizeDots(
  obj: LeafObject,
  label: PageLabel,
): { width: number; height: number } {
  const def = getEntry(obj.type)?.defaultSize;
  return def ? resolveDefaultSizeDots(def, label) : { width: 0, height: 0 };
}

/** Single-line text/serial footprint estimate from props when no measured
 *  size exists. Width is the Font-0 calibrated advance sum; height is the
 *  font height. Rotation swaps the axes. Empty content takes the canvas
 *  placeholder's footprint, else the selection chrome (action bar, align,
 *  snap) would center on a zero-width box left of what is drawn. */
function singleLineEstimate(
  obj: LeafObject & { props: { content: string; fontHeight: number; fontWidth: number; rotation: ZplRotation } },
  deviceFontId?: string,
): { width: number; height: number } {
  const { content, fontHeight, fontWidth, rotation } = obj.props;
  // Blank keeps the raw-height placeholder the canvas draws (prints nothing,
  // and the off-label check skips it); printed content uses the effective
  // cell so device fonts don't over-report by the snap delta.
  if (isPrintedBlank(content, deviceFontId)) {
    return rotatedFootprint(fontHeight * EMPTY_TEXT_PLACEHOLDER_GLYPHS, fontHeight, rotation);
  }
  return rotatedFootprint(
    blockLineWidthDots(content, fontHeight, fontWidth, deviceFontId),
    effectiveFontHeightDots(deviceFontId, fontHeight),
    rotation,
  );
}

/** True when a QR emits as a rotated ^GFA (no ^BQ firmware shifts, plain
 *  bottom-left anchor) rather than a ^BQ barcode. */
export function qrPrintsAsGraphic(obj: { type: string; props: object }): boolean {
  return obj.type === "qrcode" && objectRotation(obj.props) !== "N";
}

/** Visual-top-left offset of a ^FT barcode from its typeset anchor (bar base,
 *  left edge), per rotation, using the upright bar-rect size. The ^FT anchor
 *  rotates with the field, so R/I/B differ from N. Mirrors the verified ^FO
 *  render path; derived to match Labelary (verify there when touching). */
export function barcodeFtAnchorOffset(
  rotation: ZplRotation,
  uprightBarW: number,
  uprightBarH: number,
): { x: number; y: number } {
  switch (rotation) {
    case "R": return { x: 0, y: 0 };
    case "I": return { x: -uprightBarW, y: 0 };
    case "B": return { x: -uprightBarH, y: -uprightBarW };
    case "N":
    default: return { x: 0, y: -uprightBarH };
  }
}

/** Visual bbox top-left for a barcode: the ^FT typeset anchor shifted by the
 *  rotation-aware offset, or ^FO at the field origin (QR adds its firmware Y
 *  artifacts). barLeft/barTop mirror the render's HRI-zone shift. Uses the same
 *  barcodeFtAnchorOffset path as BarcodeObject so render and bounds agree even
 *  before the renderer publishes the upright dims (width 0 then, like render). */
function barcodeTopLeft(
  obj: LeafObject,
  fallbackHeight: number,
  fallbackWidth: number,
  measured:
    | {
        barHeightDots?: number;
        barLeftDots?: number;
        barTopDots?: number;
        uprightBarWDots?: number;
        uprightBarHDots?: number;
      }
    | undefined,
): { x: number; y: number } {
  const barLeft = measured?.barLeftDots ?? 0;
  const barTop = measured?.barTopDots ?? 0;
  if (obj.positionType === "FT") {
    const upH =
      measured?.uprightBarHDots ??
      measured?.barHeightDots ??
      (BARCODE_1D_TYPES.has(obj.type)
        ? (obj.props as { height?: number }).height ?? fallbackHeight
        : 0);
    // Pre-publish (no measured dims) the width-dependent I/B anchors fall back to
    // the same footprint width the bbox uses, so the returned box stays self-
    // consistent (else x is offset as if width 0 while width = the fallback).
    const graphicQr = qrPrintsAsGraphic(obj);
    const off = barcodeFtAnchorOffset(
      graphicQr ? "N" : objectRotation(obj.props),
      measured?.uprightBarWDots ?? fallbackWidth,
      upH,
    );
    const qrShift =
      obj.type === "qrcode" && !graphicQr
        ? QR_FT_MODULE_OFFSET * (obj.props as { magnification: number }).magnification
        : 0;
    return { x: obj.x + off.x - barLeft, y: obj.y + off.y - qrShift - barTop };
  }
  if (obj.type === "qrcode" && !qrPrintsAsGraphic(obj)) {
    return { x: obj.x - barLeft, y: obj.y + qrByHeight(obj.props) - barTop };
  }
  return { x: obj.x - barLeft, y: obj.y - barTop };
}

// All barcode types route through the measured cache. Composed from the registry
// sets so adding a symbology there can't silently leave it on the unknown fallback.
const BARCODE_TYPES = new Set<string>([
  ...BARCODE_1D_TYPES,
  ...STACKED_2D_TYPES,
  "tlc39",
  "qrcode",
  "datamatrix",
  "aztec",
  "maxicode",
]);
export function isBarcode(obj: { type: string }): boolean {
  return BARCODE_TYPES.has(obj.type);
}

function imageHeaderBounds(p: ImageProps): { width: number; height: number } | null {
  return gfaHeaderDims(headerByteSource(p));
}

/** True when objectBoundsDots estimates this leaf headlessly: barcode registry
 *  footprint, single-line-text font estimate, image-without-heightDots square
 *  guess. Everything else, and any leaf with a `measured` footprint that is not a sample, is exact. */
export function boundsAreApprox(
  obj: LabelObject,
  measured?: ObjectBoundsCtx["measured"],
): boolean {
  const m = measured?.get(obj.id);
  if (m && !m.sample) return false;
  if (isBarcode(obj)) return true;
  if (obj.type === "image") {
    return obj.props.heightDots === undefined && imageHeaderBounds(obj.props) === null;
  }
  if (obj.type !== "text") return false;
  const p = obj.props;
  return !(resolveTextMode(p) !== "normal" && !!p.blockWidth && p.blockWidth > 0);
}

/** Axis-aligned model-space bbox (dots) for one object, the reserved footprint.
 *  Always the VISUAL top-left regardless of FO/FT, so edges compare directly. */
export function objectBoundsDots(obj: LabelObject, ctx: ObjectBoundsCtx): BoundingBoxDots {
  const box = objectBoxDots(obj, ctx);
  const shift = rightAnchorShiftDots(obj, box.width);
  return shift === 0 ? box : { ...box, x: box.x - shift };
}

/** Rotated box width for a right-anchored field; null (unmeasurable) is distinct from a real zero shift. */
export function rightAnchorBoxWidthDots(
  obj: LeafObject,
  measuredBoxWidthDots?: number,
): number | null {
  if (measuredBoxWidthDots !== undefined && measuredBoxWidthDots > 0) return measuredBoxWidthDots;
  if (obj.type === "symbol") return (obj.props as { width: number }).width;
  if (obj.type === "text") {
    const p = obj.props as { content: string; fontHeight: number; rotation: ZplRotation };
    if (isBlankText(p.content)) {
      return rotatedFootprint(p.fontHeight * EMPTY_TEXT_PLACEHOLDER_GLYPHS, p.fontHeight, p.rotation).width;
    }
  }
  return null;
}

/** Whether the printed box sits left of obj.x; 1D barcodes/graphics convert on emit, text/2D symbols do not. */
export function isRightAnchoredField(obj: LabelObject): boolean {
  if (isGroup(obj) || obj.fieldJustify !== "R") return false;
  if (BARCODE_1D_TYPES.has(obj.type) || GRAPHIC_ANCHOR_TYPES.has(obj.type)) return false;
  // A block carries its own width and the firmware justifies inside it; that is
  // a different question from the field anchor. Same mode decision the bounds
  // use, so a serial field with dormant block props still counts as single line.
  if (obj.type === "text") {
    const p = obj.props;
    if (resolveTextMode(p) !== "normal" && (p.blockWidth ?? 0) > 0) return false;
  }
  return true;
}

/** How far left of `obj.x` the ink starts (see isRightAnchoredField).
 *  ZD230-measured (^IS preview, all four rotations): the firmware shifts along
 *  x by the ROTATED box width, never along the field direction. */
export function rightAnchorShiftDots(obj: LabelObject, widthDots: number): number {
  return isRightAnchoredField(obj) ? widthDots : 0;
}

/** True when ink runs left of the emitted anchor (right-justified text/symbol/2D, or right-justified ^FT graphic). */
export function inkRunsLeftOfAnchor(obj: LabelObject): boolean {
  if (isRightAnchoredField(obj)) return true;
  return (
    !isGroup(obj) &&
    GRAPHIC_ANCHOR_TYPES.has(obj.type) &&
    obj.positionType === "FT" &&
    obj.fieldJustify === "R"
  );
}

function objectBoxDots(obj: LabelObject, ctx: ObjectBoundsCtx): BoundingBoxDots {
  if (isGroup(obj)) return groupBounds(obj, ctx);

  switch (obj.type) {
    case "box":
    case "ellipse": {
      const p = obj.props;
      return { x: obj.x, y: obj.y, width: p.width, height: p.height };
    }
    case "image": {
      const p = obj.props;
      // Cached PNGs derive height from aspect at render, so consult the measured
      // cache first (already the rotated footprint the renderer published). The
      // fallback rotates the upright prop dims itself for R/B.
      const m = ctx.measured?.get(obj.id);
      if (m) return { x: obj.x, y: obj.y, width: m.width, height: m.height };
      const header = imageHeaderBounds(p);
      if (header) {
        return {
          x: obj.x, y: obj.y,
          width: header.width,
          height: header.height,
        };
      }
      // storedAs/rawGf stay upright (rot='N'), so their fallback footprint isn't
      // swapped. (Pure path: no cache check, but a no-cache image is empty and
      // inconsequential.)
      const rot = p.storedAs || p.rawGf ? "N" : objectRotation(p);
      const fp = rotatedFootprint(p.widthDots, p.heightDots ?? p.widthDots, rot);
      return { x: obj.x, y: obj.y, width: fp.width, height: fp.height };
    }
    case "line":
      return lineBounds(obj);
    case "symbol": {
      // Zebra rotates only the glyph; the symbol bbox stays at (w, h).
      const p = obj.props;
      return { x: obj.x, y: obj.y, width: p.width, height: p.height };
    }
    case "text": {
      const p = obj.props;
      // Single source for the mode decision: a serial field resolves to 'normal'
      // (its block props lie dormant), so it takes the single-line path instead
      // of computing block bounds from a stale blockWidth.
      const mode = resolveTextMode(p);
      if (mode !== "normal" && p.blockWidth && p.blockWidth > 0) {
        // ^TB extent is width x clip-height; ^FB stacks blockLines rows.
        const b =
          mode === "tb"
            ? tbBoundsDots(p.blockWidth, p.blockHeight ?? p.fontHeight, p.rotation)
            : blockBoundsDots({
                blockWidthDots: p.blockWidth,
                blockLines: p.blockLines ?? 1,
                blockLineSpacing: p.blockLineSpacing ?? 0,
                fontHeight: p.fontHeight,
                deviceFontId: resolveDeviceFontId(p.fontId, p.printerFontName, ctx.label),
                rotation: p.rotation,
              });
        // bounds are field-anchor-relative (can be negative for R/I/B);
        // shift into absolute model space.
        return { x: obj.x + b.x, y: obj.y + b.y, width: b.width, height: b.height };
      }
      // Measured is the already-rotated footprint (the producer rotates it); the
      // fallback estimate computes upright and rotates itself.
      const fp =
        ctx.measured?.get(obj.id) ??
        singleLineEstimate(obj, resolveDeviceFontId(p.fontId, p.printerFontName, ctx.label));
      const off = rotatedLineOffset(p.rotation, fp.width, fp.height);
      return { x: obj.x + off.x, y: obj.y + off.y, width: fp.width, height: fp.height };
    }
    default: {
      if (isBarcode(obj)) {
        const m = ctx.measured?.get(obj.id);
        // The fallback is the upright registry footprint; rotate it so a rotated
        // barcode's bbox swaps axes like the measured (already-rotated) path and
        // like singleLineEstimate. barcodeTopLeft keeps the upright dims (its FT
        // anchor math is upright-relative), only the returned bbox is rotated.
        const up = m ?? ctx.dropSizes?.get(obj.id) ?? fallbackSizeDots(obj, ctx.label);
        const fp = m ?? rotatedFootprint(up.width, up.height, objectRotation(obj.props));
        const { x, y } = barcodeTopLeft(obj, up.height, up.width, m);
        return { x, y, width: fp.width, height: fp.height };
      }
      // Unknown leaf: fall back to its registry footprint at the origin.
      const fp = fallbackSizeDots(obj, ctx.label);
      return { x: obj.x, y: obj.y, width: fp.width, height: fp.height };
    }
  }
}

/** Optical line bbox (the rendered band, not just the endpoints). Mirrors the
 *  LineObject render: x2 = x + len*cos, y2 = y + len*sin in dot space. */
function lineBounds(obj: LeafObject & { type: "line" }): BoundingBoxDots {
  const { angle, length, thickness } = obj.props;
  const rad = (angle * Math.PI) / 180;
  const x2 = obj.x + length * Math.cos(rad);
  const y2 = obj.y + length * Math.sin(rad);
  const dx = Math.abs(x2 - obj.x);
  const dy = Math.abs(y2 - obj.y);
  const minX = Math.min(obj.x, x2);
  const minY = Math.min(obj.y, y2);
  // Axis-aligned emits ^GB (plain band): thickness fills the thin axis.
  if (dx < 0.5 || dy < 0.5) {
    return { x: minX, y: minY, width: Math.max(dx, thickness), height: Math.max(dy, thickness) };
  }
  // Diagonal emits ^GD, which shears the band horizontally by thickness (see
  // diagonalPolygonPoints): the optical box is (w + t) wide, h tall.
  return { x: minX, y: minY, width: dx + thickness, height: dy };
}

export type BoxOf = (obj: LabelObject, ctx: ObjectBoundsCtx) => BoundingBoxDots;

/** Union of every leaf descendant. Group children are absolute-coordinated,
 *  so each leaf's own bbox already lands in model space. */
function groupBounds(obj: LabelObject, ctx: ObjectBoundsCtx, boxOf: BoxOf = objectBoundsDots): BoundingBoxDots {
  const leaves = isGroup(obj) ? getAllLeaves(obj.children) : [];
  const union = unionOf(leaves.map((l) => boxOf(l, ctx)));
  return union ?? { x: obj.x, y: obj.y, width: 0, height: 0 };
}

/** The bars without the HRI zone, so the text cannot pull the symbol's centre.
 *  The renderer's record placed that zone, so read it rather than recompute it.
 *  A non-barcode and a barcode without measured bar dims both fall back to the full box. */
export function barBoxDots(obj: LabelObject, ctx: ObjectBoundsCtx): BoundingBoxDots {
  if (isGroup(obj)) return groupBounds(obj, ctx, barBoxDots);
  const box = objectBoundsDots(obj, ctx);
  const m = isBarcode(obj) ? ctx.measured?.get(obj.id) : undefined;
  if (!m?.uprightBarWDots || !m.uprightBarHDots) return box;
  const bars = rotatedFootprint(m.uprightBarWDots, m.uprightBarHDots, objectRotation(obj.props));
  return { x: box.x + (m.barLeftDots ?? 0), y: box.y + (m.barTopDots ?? 0), ...bars };
}

/** Enclosing box of the inputs, null when there are none. */
export function unionOf(boxes: BoundingBoxDots[]): BoundingBoxDots | null {
  if (boxes.length === 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const b of boxes) {
    minX = Math.min(minX, b.x);
    minY = Math.min(minY, b.y);
    maxX = Math.max(maxX, b.x + b.width);
    maxY = Math.max(maxY, b.y + b.height);
  }
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

/** Union bbox of a selection. A group id resolves to one bbox via boxOf.
 *  Returns null for an empty selection or no matches. */
export function selectionUnionDots(
  objects: LabelObject[],
  ids: readonly string[],
  ctx: ObjectBoundsCtx,
  boxOf: BoxOf = objectBoundsDots,
): BoundingBoxDots | null {
  const byId = new Map<string, LabelObject>();
  const index = (nodes: LabelObject[]) => {
    for (const n of nodes) {
      byId.set(n.id, n);
      if (isGroup(n)) index(n.children);
    }
  };
  index(objects);
  const boxes: BoundingBoxDots[] = [];
  for (const id of ids) {
    const node = byId.get(id);
    if (node) boxes.push(boxOf(node, ctx));
  }
  return unionOf(boxes);
}

/** Printable-area rect (dots) in object space. ^LS shifts content LEFT by
 *  labelShift (ZPL spec + Labelary-verified): a field at model x prints at
 *  x-labelShift, so the visible model window is [labelShift, labelShift+width].
 *  Single source for the drag-snap boundary and the out-of-bounds check. */
export function printableRectDots(label: PageLabel): BoundingBoxDots {
  const shift = label.labelShift ?? 0;
  return {
    x: shift,
    y: 0,
    width: mmToDots(label.widthMm, effectiveDpmm(label)),
    height: mmToDots(label.heightMm, effectiveDpmm(label)),
  };
}

/** The rects objects are laid out in: every label of a row across the liner, else the printable area alone. */
export function labelRectsDots(label: PageLabel): BoundingBoxDots[] {
  const liner = printableRectDots(label);
  const labels = acrossLayoutDots(label)?.labelsDots;
  return labels ? labels.map((l) => ({ ...liner, x: liner.x + l.x, width: l.width })) : [liner];
}

/** The area two boxes share, null where they share no dot. */
export function boxIntersection(a: BoundingBoxDots, b: BoundingBoxDots): BoundingBoxDots | null {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  const width = Math.min(a.x + a.width, b.x + b.width) - x;
  const height = Math.min(a.y + a.height, b.y + b.height) - y;
  return width > 0 && height > 0 ? { x, y, width, height } : null;
}

/** The one of them a box belongs to: the label its centre lies on, else the nearest. */
export function ownLabelRectDots(label: PageLabel, box: BoundingBoxDots): BoundingBoxDots {
  const centre = box.x + box.width / 2;
  const off = (r: BoundingBoxDots) => Math.max(r.x - centre, centre - (r.x + r.width), 0);
  return labelRectsDots(label).reduce((own, r) => (off(r) < off(own) ? r : own));
}

/** Half-dot tolerance for the edge checks so an object resting exactly on an edge isn't flagged. */
export const EDGE_EPS = 0.5;

export type OffLabel = "clipped" | "outside";

/** Where a box on the liner misses the labels of a row. Over a label edge it is clipped,
 *  in a gap it is outside. Null inside one label and without a row. */
function offRowLabels(box: BoundingBoxDots, label: PageLabel): OffLabel | null {
  const labels = labelRectsDots(label);
  if (labels.length < 2) return null;
  const right = box.x + box.width;
  const touched = labels.filter((l) => right > l.x + EDGE_EPS && box.x < l.x + l.width - EDGE_EPS);
  const [only] = touched;
  if (!only) return "outside";
  const inside = touched.length === 1 && box.x >= only.x - EDGE_EPS && right <= only.x + only.width + EDGE_EPS;
  return inside ? null : "clipped";
}

/** Off-label placement of a field vs the printable rect, or null when inside.
 *  Asymmetric on purpose, and the two edges read DIFFERENT inputs:
 *  - near edges (left/top) test the emitted ^FO/^FT `anchor` (see
 *    emittedAnchorDots). A negative origin is off the printable area on the home
 *    side / out of ZPL's coordinate range, so nothing prints -> `outside`. Using
 *    the anchor (not the bbox) is what lets a field with a valid positive origin
 *    whose rotated/sized body extends back over the near edge stay un-flagged,
 *    matching what the printer renders.
 *  - far edges (right/bottom) test the visual `box`: content past ^PW/^LL is
 *    clipped (part still prints), or fully past = nothing prints -> `outside`. */
export function offLabelPlacement(
  anchor: { x: number; y: number },
  box: BoundingBoxDots,
  label: PageLabel,
  /** Ink runs LEFT of the anchor then, so the anchor tests say nothing about
   *  it and a field hanging off the home edge would report clean. */
  rightAnchored = false,
): OffLabel | null {
  const r = printableRectDots(label);
  if (anchor.x < r.x - EDGE_EPS || anchor.y < r.y - EDGE_EPS) return "outside";
  // The home edge is a far edge for a right-anchored field (its ink runs left),
  // tested alongside right/bottom so a field off the bottom is not downgraded.
  const overLeft = rightAnchored && box.x < r.x - EDGE_EPS;
  const overRight = box.x + box.width > r.x + r.width + EDGE_EPS;
  const overBottom = box.y + box.height > r.y + r.height + EDGE_EPS;
  if (!overLeft && !overRight && !overBottom) return offRowLabels(box, label);
  // Real overlap in both axes = part still prints (clipped); no overlap = gone.
  const onLabel =
    box.x + box.width > r.x + EDGE_EPS &&
    box.x < r.x + r.width - EDGE_EPS &&
    box.y + box.height > r.y + EDGE_EPS &&
    box.y < r.y + r.height - EDGE_EPS;
  // What the liner still holds can lie in a gap of a row, on no label at all.
  return onLabel && offRowLabels(box, label) !== "outside" ? "clipped" : "outside";
}
