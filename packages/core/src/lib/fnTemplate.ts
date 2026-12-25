import { isLoneMarker, markerOf, markerRe, type Variable } from "../types/Variable";
import { isControlBody, resolveControlMarkers } from "../types/controlKey";
import { FIELD_EMBED_CHARS, PAGE_EMBED_CHARS } from "../types/embedChar";
import { clockBodyLength, markersToTokens, type ClockChars } from "./fcTemplate";
import { escapeRegExp } from "./escapeRegExp";

// ^FE embeds (#n#) <-> «name» markers. Recognition grammar lives in
// types/Variable next to markerOf so the two can't drift.

/** Replace every `«name»` marker with a literal `replacement` (identity-
 *  preserving on no match). Used when a variable is deleted so its template
 *  fields keep the last-known value as literal text, not an orphan marker. */
export function substituteTemplateMarker(
  content: string,
  name: string,
  replacement: string,
): string {
  let touched = false;
  const next = content.replace(markerRe(), (full, n: string) => {
    if (n !== name) return full;
    touched = true;
    return replacement;
  });
  return touched ? next : content;
}

/** Identity-preserving on no-match. */
export function renameTemplateMarker(
  content: string,
  oldName: string,
  newName: string,
): string {
  if (oldName === newName) return content;
  let touched = false;
  const next = content.replace(markerRe(), (full, name: string) => {
    if (name !== oldName) return full;
    touched = true;
    return markerOf(newName);
  });
  return touched ? next : content;
}

/** Rename many markers in ONE pass, looking each up against the ORIGINAL name.
 *  Order-independent and collision-safe: a swap (`a→b`, `b→a`) or chain can't
 *  cascade the way sequential single renames would. Identity on no match. */
export function renameTemplateMarkers(
  content: string,
  renames: ReadonlyMap<string, string>,
): string {
  if (renames.size === 0) return content;
  let touched = false;
  const next = content.replace(markerRe(), (full, name: string) => {
    const to = renames.get(name);
    if (to === undefined) return full;
    touched = true;
    return markerOf(to);
  });
  return touched ? next : content;
}

/** True when `content` carries at least one `«…»` marker. */
export function hasTemplateMarkers(content: string): boolean {
  return markerRe().test(content);
}


/** Printed length of `content` with markers resolved: a variable marker
 *  inherits its defaultValue's length, a clock marker its fixed token width,
 *  and an unknown marker counts as its literal characters (matching emit,
 *  where unresolved markers stay literal). A control-key chip counts one byte
 *  only when `ctrlAsByte` (the field's emitter resolves chips); elsewhere it
 *  stays literal at emit and counts its full marker text. A bound value's
 *  chips count as bytes only on a lone bind. */
export function resolvedContentLength(
  content: string,
  variables: readonly Variable[],
  ctrlAsByte = false,
): number {
  const loneBind = ctrlAsByte && isLoneMarker(content);
  const byName = new Map(variables.map((v) => [v.name, v.defaultValue]));
  const boundLength = (body: string): number | undefined => {
    const value = byName.get(body);
    return value === undefined ? undefined : (loneBind ? resolveControlMarkers(value) : value).length;
  };
  let len = 0;
  let last = 0;
  for (const m of content.matchAll(markerRe())) {
    len += (m.index ?? 0) - last;
    const body = m[1] ?? "";
    len += clockBodyLength(body)
      ?? (ctrlAsByte && isControlBody(body) ? 1 : undefined)
      ?? boundLength(body)
      ?? m[0].length;
    last = (m.index ?? 0) + m[0].length;
  }
  return len + (content.length - last);
}

/** A length cap truncates only a purely-literal payload: cutting around a
 *  marker would split the atomic `«…»` token. Marker-aware enforcement is
 *  the insert gate's job (literalInsertRoom). */
export function capLiteralLength(value: string, maxLength: number | undefined): string {
  if (maxLength === undefined || hasTemplateMarkers(value)) return value;
  return value.length > maxLength ? value.slice(0, maxLength) : value;
}

/** Characters of `insertion` that may replace `selection` inside `value`
 *  under a length cap, with markers counted at their resolved width. An
 *  insertion carrying a marker is atomic: it fits whole (`Infinity`) or not
 *  at all (0). */
export function literalInsertRoom(
  value: string,
  selection: string,
  maxLength: number | undefined,
  variables: readonly Variable[],
): number {
  if (maxLength === undefined) return Infinity;
  // The value's existing markers count at their resolved width; the pasted
  // insertion is plain text (a marker in it is literal, not an atomic token).
  const base = resolvedContentLength(value, variables) - resolvedContentLength(selection, variables);
  return Math.max(0, maxLength - base);
}

/** Apply `fn` to literal spans only, passing `«…»` markers through verbatim:
 *  an atomic token must survive to print-time substitution unchanged. Marker
 *  bodies are opaque; a variable name containing an encoding delimiter is not
 *  defended against. */
export function mapLiteralSpans(content: string, fn: (literal: string) => string): string {
  let out = "";
  let last = 0;
  for (const m of content.matchAll(markerRe())) {
    out += fn(content.slice(last, m.index ?? 0)) + m[0];
    last = (m.index ?? 0) + m[0].length;
  }
  return out + fn(content.slice(last));
}

/** Source order with duplicates (caller dedupes). */
export function extractTemplateRefs(content: string): string[] {
  return [...content.matchAll(markerRe())]
    .map((m) => m[1])
    .filter((n): n is string => n !== undefined);
}

/** Unresolved markers stay literal. */
export function resolveTemplateMarkers(
  content: string,
  resolve: (name: string) => string | undefined,
): string {
  return content.replace(markerRe(), (full, name: string) => {
    const v = resolve(name);
    return v !== undefined ? v : full;
  });
}

/** The one grammar for `#n#` / `#n,a,x,y#` embeds (spec p.191); group 2 is
 *  the substring-insert range. The parser's bootstrap scan and the marker
 *  substitution both read it, so they cannot disagree on what an embed is. */
export function embedPattern(embedChar: string): RegExp {
  const e = escapeRegExp(embedChar);
  return new RegExp(`${e}(\\d+)(,[^${e}]*)?${e}`, "g");
}

/** Unknown FN numbers stay literal; substring slice args dropped (lossy,
 *  reported by the parser as partial ^FE). */
export function embedsToMarkers(
  payload: string,
  embedChar: string,
  fnToName: ReadonlyMap<number, string>,
): string {
  return payload.replace(embedPattern(embedChar), (full, digits: string) => {
    const n = parseInt(digits, 10);
    const name = fnToName.get(n);
    return name !== undefined ? markerOf(name) : full;
  });
}

/** Unknown markers fall through literal; returns referenced fnNumbers
 *  so generator can emit matching ^FN headers. */
export function markersToEmbeds(
  content: string,
  variables: readonly Variable[],
  embedChar: string,
): { payload: string; referencedFnNumbers: ReadonlySet<number> } {
  const byName = new Map(variables.map((v) => [v.name, v]));
  const referenced = new Set<number>();
  const payload = content.replace(markerRe(), (full, name: string) => {
    const v = byName.get(name);
    if (!v) return full;
    referenced.add(v.fnNumber);
    return `${embedChar}${v.fnNumber}${embedChar}`;
  });
  return { payload, referencedFnNumbers: referenced };
}

/** The character every field of a page can arm ^FE with, null where their data leaves none free. */
export function pickEmbedChar(payloads: readonly string[]): string | null {
  for (const c of PAGE_EMBED_CHARS) {
    if (payloads.every((p) => !p.includes(c))) return c;
  }
  return null;
}

/** The steps the writer takes on the data of a field behind its variables: a token for each clock the field arms with `clocks`, then a byte for each chip the field resolves.
 *  A step taken ahead of its turn can complete the marker of a variable. */
export function clocksThenChips(text: string, clocks: ClockChars | null, resolvesCtrl: boolean): string {
  const armed = clocks ? markersToTokens(text, clocks) : text;
  return resolvesCtrl ? resolveControlMarkers(armed) : armed;
}

/** The data of a field without the markers whose text reaches no printer: a `known` variable, a chip the field resolves, and a clock the field arms with `clocks`, whose token stands in the result. */
function typedText(content: string, known: (name: string) => boolean, resolvesCtrl: boolean, clocks: ClockChars | null): string {
  const typed = content.replace(markerRe(), (full, name: string) => (known(name) ? "" : full));
  return clocksThenChips(typed, clocks, resolvesCtrl);
}

/** The character the writer picks by itself for the ^FE of one field, undefined where its typed data holds every candidate. */
export function ownEmbedChar(content: string, known: (name: string) => boolean, resolvesCtrl: boolean, clocks: ClockChars | null): string | undefined {
  const text = typedText(content, known, resolvesCtrl, clocks);
  return FIELD_EMBED_CHARS.find((c) => !text.includes(c));
}

/** Whether the typed data of one field holds `c` nowhere. */
export function leavesEmbedCharFree(c: string, content: string, known: (name: string) => boolean, resolvesCtrl: boolean, clocks: ClockChars | null): boolean {
  return !typedText(content, known, resolvesCtrl, clocks).includes(c);
}

/** Whether the data of a field holds every character the writer picks its own ^FE from. */
export const mayLackEmbedChar = (content: string): boolean => FIELD_EMBED_CHARS.every((c) => content.includes(c));
