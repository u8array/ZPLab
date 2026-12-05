// String offsets of the store buffer vs CodeMirror positions: CM counts a \r\n
// as ONE position under either line-separator facet, so every seam crossing
// from one to the other derives the mapping here.
import { countBefore } from "@zplab/core/lib/sortedCount";

/** Pure-CRLF test for the editor's lineSeparator facet: only a buffer with no
 *  bare \n may pin CRLF, else the LF parts collapse into one editor line. The
 *  facet is fixed at mount, so the mount key and the mount read MUST agree. */
export const isPureCrlf = (text: string): boolean => /\r\n/.test(text) && !/(?<!\r)\n/.test(text);

/** Sorted string offsets of every \r\n. */
export function crlfIndex(text: string): number[] {
  const idx: number[] = [];
  for (let i = text.indexOf("\r\n"); i !== -1; i = text.indexOf("\r\n", i + 2)) idx.push(i);
  return idx;
}

/** Editor position of a string offset; `idx` is the crlfIndex of the same text. */
export const toDocPos = (idx: readonly number[], offset: number): number => offset - countBefore(idx, offset);

/** A stretch of the old text and the stretch of the new text replacing it, in string offsets. */
interface Stretch {
  oldFrom: number;
  oldTo: number;
  newFrom: number;
  newTo: number;
}

const isEmpty = (s: Stretch): boolean => s.oldFrom === s.oldTo && s.newFrom === s.newTo;

function withoutCommonEnds(old: string, next: string, { oldFrom, oldTo, newFrom, newTo }: Stretch): Stretch {
  while (oldFrom < oldTo && newFrom < newTo && old.charCodeAt(oldFrom) === next.charCodeAt(newFrom)) {
    oldFrom++;
    newFrom++;
  }
  while (oldTo > oldFrom && newTo > newFrom && old.charCodeAt(oldTo - 1) === next.charCodeAt(newTo - 1)) {
    oldTo--;
    newTo--;
  }
  return { oldFrom, oldTo, newFrom, newTo };
}

const atLineStart = (text: string, at: number): boolean => at === 0 || text[at - 1] === "\n";

const holdsLineBreak = (text: string, from: number, to: number): boolean => {
  const at = text.indexOf("\n", from);
  return at !== -1 && at < to;
};

/** The stretch grown to whole lines of both texts. */
function wholeLined(old: string, next: string, { oldFrom, oldTo, newFrom, newTo }: Stretch): Stretch {
  while (oldFrom > 0 && !(atLineStart(old, oldFrom) && atLineStart(next, newFrom))) {
    const before = oldFrom - (atLineStart(old, oldFrom) ? 2 : 1);
    const lineStart = before < 0 ? 0 : old.lastIndexOf("\n", before) + 1;
    newFrom -= oldFrom - lineStart;
    oldFrom = lineStart;
  }
  while (oldTo < old.length && !(atLineStart(old, oldTo) && atLineStart(next, newTo))) {
    const lineEnd = old.indexOf("\n", oldTo) + 1 || old.length;
    newTo += lineEnd - oldTo;
    oldTo = lineEnd;
  }
  return { oldFrom, oldTo, newFrom, newTo };
}

/** Start and end offset of each whole line in the stretch, line break included. The stretch starts at a line start. */
function linesIn(text: string, from: number, to: number): [number, number][] {
  const lines: [number, number][] = [];
  for (let start = from; start < to; ) {
    const end = Math.min(to, text.indexOf("\n", start) + 1 || to);
    lines.push([start, end]);
    start = end;
  }
  return lines;
}

/** Start offset of each whole line in the stretch by its text, line break included. A text that repeats maps to -1. */
function startByLine(text: string, from: number, to: number): Map<string, number> {
  const starts = new Map<string, number>();
  for (const [start, end] of linesIn(text, from, to)) {
    const line = text.slice(start, end);
    starts.set(line, starts.has(line) ? -1 : start);
  }
  return starts;
}

/** The lines both stretches hold exactly once, in the order both share. */
function sharedLines(old: string, next: string, within: Stretch): Stretch[] {
  const oldStarts = startByLine(old, within.oldFrom, within.oldTo);
  const shared: Stretch[] = [];
  let oldReached = within.oldFrom;
  for (const [line, newFrom] of startByLine(next, within.newFrom, within.newTo)) {
    const oldFrom = oldStarts.get(line) ?? -1;
    if (newFrom < 0 || oldFrom < oldReached) continue;
    oldReached = oldFrom + line.length;
    shared.push({ oldFrom, oldTo: oldReached, newFrom, newTo: newFrom + line.length });
  }
  return shared;
}

/** Past this many line pairs a gap is not searched for lines that repeat, as each pair costs one step. */
const MAX_LINE_PAIRS = 250_000;

/** The longest run of lines both lists share in order, as pairs of indexes. */
function longestShared(oldIds: readonly number[], newIds: readonly number[]): [number, number][] {
  const width = newIds.length + 1;
  // The length of the longest shared run from each pair of indexes on.
  const lengths = new Uint16Array((oldIds.length + 1) * width);
  for (let o = oldIds.length - 1; o >= 0; o--) {
    for (let n = newIds.length - 1; n >= 0; n--) {
      const skipped = Math.max(lengths[(o + 1) * width + n] ?? 0, lengths[o * width + n + 1] ?? 0);
      lengths[o * width + n] = oldIds[o] === newIds[n] ? (lengths[(o + 1) * width + n + 1] ?? 0) + 1 : skipped;
    }
  }
  const pairs: [number, number][] = [];
  for (let o = 0, n = 0; o < oldIds.length && n < newIds.length; ) {
    if (oldIds[o] === newIds[n]) pairs.push([o++, n++]);
    else if ((lengths[(o + 1) * width + n] ?? 0) >= (lengths[o * width + n + 1] ?? 0)) o++;
    else n++;
  }
  return pairs;
}

/** What differs between two stretches of whole lines. */
function differingIn(old: string, next: string, gap: Stretch): Stretch[] {
  const oldLines = linesIn(old, gap.oldFrom, gap.oldTo);
  const newLines = linesIn(next, gap.newFrom, gap.newTo);
  const ids = new Map<string, number>();
  const idOf = (line: string): number => ids.get(line) ?? ids.set(line, ids.size).size - 1;
  const oldIds = oldLines.map(([from, to]) => idOf(old.slice(from, to)));
  const newIds = newLines.map(([from, to]) => idOf(next.slice(from, to)));
  // A line that repeats next to a kept line stays with it.
  const fewer = Math.min(oldIds.length, newIds.length);
  let head = 0;
  while (head < fewer && oldIds[head] === newIds[head]) head++;
  let tail = 0;
  while (tail < fewer - head && oldIds[oldIds.length - 1 - tail] === newIds[newIds.length - 1 - tail]) tail++;
  const oldRest = oldIds.slice(head, oldIds.length - tail);
  const newRest = newIds.slice(head, newIds.length - tail);
  const kept = oldRest.length * newRest.length <= MAX_LINE_PAIRS ? longestShared(oldRest, newRest) : [];
  const differing: Stretch[] = [];
  let reached: [number, number] = [head, head];
  for (const [oldAt, newAt] of [...kept.map(([o, n]): [number, number] => [head + o, head + n]), [oldIds.length - tail, newIds.length - tail] as [number, number]]) {
    const [oldFrom, newFrom] = reached;
    reached = [oldAt + 1, newAt + 1];
    if (oldAt - oldFrom !== newAt - newFrom) {
      // Lines that come or go are replaced whole, so no fold keeps a rest of one.
      differing.push({
        oldFrom: oldLines[oldFrom]?.[0] ?? gap.oldTo,
        oldTo: oldLines[oldAt]?.[0] ?? gap.oldTo,
        newFrom: newLines[newFrom]?.[0] ?? gap.newTo,
        newTo: newLines[newAt]?.[0] ?? gap.newTo,
      });
      continue;
    }
    for (let line = 0; line < oldAt - oldFrom; line++) {
      const [from, to] = oldLines[oldFrom + line] as [number, number];
      const [nextFrom, nextTo] = newLines[newFrom + line] as [number, number];
      const within = withoutCommonEnds(old, next, { oldFrom: from, oldTo: to, newFrom: nextFrom, newTo: nextTo });
      if (!isEmpty(within)) differing.push(within);
    }
  }
  return differing;
}

function differing(text: string, target: string): Stretch[] {
  const cut = withoutCommonEnds(text, target, { oldFrom: 0, oldTo: text.length, newFrom: 0, newTo: target.length });
  // A drag rewrites a coordinate each frame, and the payload behind it may run to megabytes.
  if (!holdsLineBreak(text, cut.oldFrom, cut.oldTo) && !holdsLineBreak(target, cut.newFrom, cut.newTo)) return isEmpty(cut) ? [] : [cut];
  // A line break behind both texts lets a last line without one count as a whole line.
  const old = `${text}\n`;
  const next = `${target}\n`;
  const changed = wholeLined(old, next, cut);
  const end: Stretch = { oldFrom: changed.oldTo, oldTo: changed.oldTo, newFrom: changed.newTo, newTo: changed.newTo };
  const gaps: Stretch[] = [];
  let reached = { old: changed.oldFrom, next: changed.newFrom };
  for (const kept of [...sharedLines(old, next, changed), end]) {
    gaps.push(...differingIn(old, next, { oldFrom: reached.old, oldTo: kept.oldFrom, newFrom: reached.next, newTo: kept.newFrom }));
    reached = { old: kept.oldTo, next: kept.newTo };
  }
  const last = gaps.at(-1);
  if (last && last.oldTo > text.length) {
    // The gap ends on the added line break and drops it. Where one side has nothing to drop, the gap moves one
    // place ahead, behind the line break both sides share.
    const ahead = last.oldFrom < last.oldTo && last.newFrom < last.newTo ? 0 : 1;
    gaps[gaps.length - 1] = { oldFrom: last.oldFrom - ahead, oldTo: last.oldTo - 1, newFrom: last.newFrom - ahead, newTo: last.newTo - 1 };
  }
  return gaps;
}

/** Replacements turning `old` into `next`, in editor positions of the old doc and in order;
 *  `lineBreak` is the editor's. Under CRLF a boundary never falls inside a pair. */
export function syncSplices(old: string, next: string, lineBreak: string): { from: number; to: number; insert: string }[] {
  if (lineBreak !== "\r\n") {
    // The editor reads a lone `\r` as a line break, so one set before a kept `\n` would open a line of its own.
    const text = next.includes("\r") ? next.replace(/\r\n?/g, "\n") : next;
    return differing(old, text).map((gap) => ({ from: gap.oldFrom, to: gap.oldTo, insert: text.slice(gap.newFrom, gap.newTo) }));
  }
  const insidePair = (text: string, at: number): boolean => text[at - 1] === "\r" && text[at] === "\n";
  const idx = crlfIndex(old);
  return differing(old, next).map((gap) => {
    const lead = insidePair(old, gap.oldFrom) || insidePair(next, gap.newFrom) ? 1 : 0;
    const tail = insidePair(old, gap.oldTo) || insidePair(next, gap.newTo) ? 1 : 0;
    return { from: toDocPos(idx, gap.oldFrom - lead), to: toDocPos(idx, gap.oldTo + tail), insert: next.slice(gap.newFrom - lead, gap.newTo + tail) };
  });
}
