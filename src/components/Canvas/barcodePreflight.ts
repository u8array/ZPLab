import type { LeafObject } from "@zplab/core/registry";
import type { EncodeVerdict } from "@zplab/core/lib/barcodeEncodePreflight";
import { getObjectStringContent } from "@zplab/core/lib/variableBinding";
import { printEncodeIssue } from "../../lib/printEncode";
import { renderBarcodeCanvas } from "./bwipHelpers";

// Cache encode verdicts per object identity (the store is identity-
// preserving). The RESOLVED content string is the binding-sensitive key: a
// marker-free barcode stays stable across unrelated variable/CSV/clock edits,
// a marker barcode re-encodes exactly when its substituted payload changes.
const encodeCache = new WeakMap<
  LeafObject,
  { scale: number; dpmm: number; content: string } & EncodeVerdict
>();

function cachedEncode(
  leaf: LeafObject,
  resolved: LeafObject,
  scale: number,
  dpmm: number,
): EncodeVerdict {
  const content = getObjectStringContent(resolved) ?? "";
  const hit = encodeCache.get(leaf);
  if (hit && hit.scale === scale && hit.dpmm === dpmm && hit.content === content) {
    return hit;
  }
  // The print check owns the verdict, so badge, print form and report agree. The draw reports only what it approximated.
  const verdict = { error: printEncodeIssue(resolved, dpmm), approximated: renderBarcodeCanvas(resolved, scale, dpmm).approximated === true };
  encodeCache.set(leaf, { scale, dpmm, content, ...verdict });
  return verdict;
}

export const canvasEncoder = (scale: number, dpmm: number) => (leaf: LeafObject, resolved: LeafObject): EncodeVerdict =>
  cachedEncode(leaf, resolved, scale, dpmm);
