import { getEntry, type LeafObject } from "../registry";
import { graphicAnchorUnrounded, textAnchorUnrounded, wholeDot } from "../registry/zplHelpers";
import type { ObjectBoundsCtx } from "./objectBounds";
import { printerAnchoredX } from "./printerAnchor";

/** The leaf shifted by the difference between its rounded and unrounded origin, so a box measured from it sits where the printer prints. */
export function atEmittedOrigin<T extends LeafObject>(obj: T, ctx: ObjectBoundsCtx): T {
  const raw = anchorUnrounded(obj, ctx);
  const dx = wholeDot(raw.x) - raw.x;
  const dy = wholeDot(raw.y) - raw.y;
  return dx === 0 && dy === 0 ? obj : { ...obj, x: obj.x + dx, y: obj.y + dy };
}

/** The ^FO/^FT origin in dots the generator emits for this leaf.
 *  The off-label preflight and the home shift read it, so neither drifts from what prints. */
export function emittedAnchorDots(
  obj: LeafObject,
  ctx: ObjectBoundsCtx,
): { x: number; y: number } {
  const a = anchorUnrounded(obj, ctx);
  return { x: wholeDot(a.x), y: wholeDot(a.y) };
}

function anchorUnrounded(obj: LeafObject, ctx: ObjectBoundsCtx): { x: number; y: number } {
  if (obj.type === "text") {
    return textAnchorUnrounded(obj as Parameters<typeof textAnchorUnrounded>[0], ctx.label, ctx.variables);
  }
  const anchorBox = getEntry(obj.type)?.anchorBox;
  if (anchorBox) {
    const b = anchorBox(obj as Parameters<typeof anchorBox>[0]);
    return graphicAnchorUnrounded(b.x, b.y, b.width, b.height, obj.positionType, obj.fieldJustify);
  }
  const ax = printerAnchoredX(obj, ctx.label, ctx.variables ?? []);
  return { x: ax ?? obj.x, y: obj.y };
}
