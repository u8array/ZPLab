import { StateEffect, StateField, type ChangeDesc } from "@codemirror/state";
import type { SourceSpan } from "@zplab/core/lib/zplParser/types";
import { crlfIndex, toDocPos } from "./sourceOffsets";

/** One page's stretch of the document, in editor positions. */
export interface PageSpan {
  page: number;
  from: number;
  to: number;
}

/** The page holding `pos`, with a span's end belonging to it unless another span starts there. */
export function pageAt(spans: readonly PageSpan[], pos: number): number | null {
  // A deleted block maps to an empty span, which holds nothing.
  const filled = spans.filter((s) => s.from < s.to);
  const inside = filled.find((s) => s.from <= pos && pos < s.to) ?? filled.find((s) => s.to === pos);
  return inside?.page ?? null;
}

/** The string-offset spans of `text`, one per page, as editor positions. */
export function docPageSpans(spans: readonly SourceSpan[], text: string): PageSpan[] {
  const idx = crlfIndex(text);
  return spans.map((s, page) => ({ page, from: toDocPos(idx, s.start), to: toDocPos(idx, s.end) }));
}

export const samePageSpans = (a: readonly PageSpan[], b: readonly PageSpan[]): boolean =>
  a.length === b.length && a.every((s, i) => s.page === b[i]?.page && s.from === b[i]?.from && s.to === b[i]?.to);

export const setPageSpans = StateEffect.define<readonly PageSpan[]>();

/** Whether a change replaced text on both sides of a page seam. */
function replacesSeam(spans: readonly PageSpan[], changes: ChangeDesc): boolean {
  let hit = false;
  changes.iterChangedRanges((from, to) => {
    hit ||= spans.some((s) => (from < s.from && s.from < to) || (from < s.to && s.to < to));
  });
  return hit;
}

/** The page spans of the last parse, moved along with every edit since. */
export const pageSpansField = StateField.define<readonly PageSpan[]>({
  create: () => [],
  update(spans, tr) {
    for (const e of tr.effects) if (e.is(setPageSpans)) return e.value;
    if (!tr.docChanged) return spans;
    if (replacesSeam(spans, tr.changes)) return [];
    // Both ends lean right, so text typed on a seam joins the earlier page.
    return spans.map((s) => ({ page: s.page, from: tr.changes.mapPos(s.from, 1), to: tr.changes.mapPos(s.to, 1) }));
  },
});
