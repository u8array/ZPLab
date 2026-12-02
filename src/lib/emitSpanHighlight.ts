import type { EmitSpan } from "@zplab/core/lib/zplGenerator";
import { designIdOf } from "@zplab/core/lib/repeatCopyId";
import type { SourceSpan } from "@zplab/core/lib/zplParser/types";

export interface LineRange {
  first: number;
  last: number;
}

/** Zero-based first and last line of `text` the span touches. */
export function spanLineRange(text: string, span: SourceSpan): LineRange {
  let end = span.end;
  // A replayed block carries the separator to the next one, and that is no line of the page.
  while (end > span.start && (text[end - 1] === "\n" || text[end - 1] === "\r")) end--;
  let first = 0;
  let last = 0;
  for (let at = text.indexOf("\n"); at >= 0 && at < end; at = text.indexOf("\n", at + 1)) {
    if (at < span.start) first++;
    last++;
  }
  return { first, last };
}

/** Zero-based line indices of `text` that the given objects' spans touch. */
export function spanCoveredLines(
  text: string,
  spans: readonly EmitSpan[],
  leafIds: ReadonlySet<string>,
): Set<number> {
  const covered = new Set<number>();
  // Ascending and non-overlapping by the emit map's contract.
  const picked = spans.filter((s) => leafIds.has(designIdOf(s.objectId)));
  if (picked.length === 0) return covered;
  let lineStart = 0;
  let line = 0;
  let r = 0;
  while (lineStart <= text.length && r < picked.length) {
    let lineEnd = text.indexOf("\n", lineStart);
    if (lineEnd < 0) lineEnd = text.length;
    while (r < picked.length && (picked[r]?.end ?? 0) <= lineStart) r++;
    const span = picked[r];
    if (span && span.start < lineEnd && span.end > lineStart) covered.add(line);
    lineStart = lineEnd + 1;
    line++;
  }
  return covered;
}
