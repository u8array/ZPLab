import type { LeafObject } from "@zplab/core/registry";
import type { EncodeVerdict } from "@zplab/core/lib/barcodeEncodePreflight";
import { getObjectStringContent } from "@zplab/core/lib/variableBinding";
import { designIdOf } from "@zplab/core/lib/repeatCopyId";
import { printEncodeIssue } from "../../lib/printEncode";
import { renderBarcodeCanvas } from "./bwipHelpers";

type CachedVerdict = { scale: number; dpmm: number; content: string } & EncodeVerdict;

// Keyed by the design leaf and the id it prints under. A verdict holds while its resolved content does.
const encodeCache = new WeakMap<LeafObject, Map<string, CachedVerdict>>();

function cachedEncode(
  design: LeafObject,
  leaf: LeafObject,
  resolved: LeafObject,
  scale: number,
  dpmm: number,
): EncodeVerdict {
  const content = getObjectStringContent(resolved) ?? "";
  const known = encodeCache.get(design);
  const verdicts = known ?? new Map<string, CachedVerdict>();
  if (!known) encodeCache.set(design, verdicts);
  const hit = verdicts.get(leaf.id);
  if (hit && hit.scale === scale && hit.dpmm === dpmm && hit.content === content) {
    return hit;
  }
  // The print check owns the verdict, so badge, print form and report agree. The draw reports only what it approximated.
  const verdict = { error: printEncodeIssue(resolved, dpmm), approximated: renderBarcodeCanvas(resolved, scale, dpmm).approximated === true };
  verdicts.set(leaf.id, { scale, dpmm, content, ...verdict });
  return verdict;
}

/** `designLeaves` are the leaves of the design the checked ones derive from. */
export function canvasEncoder(scale: number, dpmm: number, designLeaves: readonly LeafObject[]) {
  const byId = new Map(designLeaves.map((leaf) => [leaf.id, leaf]));
  return (leaf: LeafObject, resolved: LeafObject): EncodeVerdict => cachedEncode(byId.get(designIdOf(leaf.id)) ?? leaf, leaf, resolved, scale, dpmm);
}
