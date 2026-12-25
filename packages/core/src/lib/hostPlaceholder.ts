import { markerRe } from "../types/Variable";
import { err, ok, type Result } from "./result";

/** The text a host system looks for around a variable's name. */
export interface HostPlaceholderPattern {
  before: string;
  after: string;
}

export const DEFAULT_HOST_PLACEHOLDER_PATTERN = "{{*}}";

/** The most characters a pattern holds, counted as code points. A longer pattern would stall the export, as every field is searched for both halves. */
export const HOST_PLACEHOLDER_PATTERN_MAX = 64;

export const HOST_PLACEHOLDER_PATTERN_ISSUES = ["tooLong", "star", "bareStar", "commandChar", "controlChar", "halvesOverlap"] as const;
export type HostPlaceholderPatternIssue = (typeof HOST_PLACEHOLDER_PATTERN_ISSUES)[number];

/** Why an object's data cannot go out as a placeholder, as its registry entry answers. */
export const HOST_PLACEHOLDER_REFUSALS = ["noFieldData", "serial", "staticGraphic", "gs1", "gs1Partial", "reshapedData", "carrierMessage"] as const;
export type HostPlaceholderRefusal = (typeof HOST_PLACEHOLDER_REFUSALS)[number];

export type HostPlaceholderNameIssue = "nameCommandChar" | "nameControlChar" | "nameCollides";

const FIELD_NAME_REFUSALS = ["nameCommandChar", "nameControlChar", "nameCollides", "nameEncoded"] as const satisfies readonly (HostPlaceholderNameIssue | "nameEncoded")[];
const FIELD_TEXT_REFUSALS = ["textCollides", "fieldHex", "clockWithVariable", "clockUnarmed"] as const;
export const HOST_PLACEHOLDER_FIELD_REFUSALS = [...FIELD_NAME_REFUSALS, ...FIELD_TEXT_REFUSALS] as const;

/** Why a field's data cannot carry its placeholders. */
export type HostPlaceholderFieldRefusal =
  | { kind: (typeof FIELD_NAME_REFUSALS)[number]; variable: string }
  | { kind: (typeof FIELD_TEXT_REFUSALS)[number] };

const COMMAND_CHAR = /[\^~]/;
// U+2028 and U+2029 break a line without being a control code. A lone surrogate leaves a UTF-8 file as U+FFFD.
// eslint-disable-next-line no-control-regex
const CONTROL_CHAR = /[\x00-\x1F\x7F-\x9F\u2028\u2029\p{Cs}]/u;

/** The two halves of a pattern with one star and text on both sides. */
export function parseHostPlaceholderPattern(pattern: string): Result<HostPlaceholderPattern, HostPlaceholderPatternIssue> {
  // A code point takes two units at most, so the slice settles the count for an input of any length.
  if ([...pattern.slice(0, 2 * HOST_PLACEHOLDER_PATTERN_MAX + 1)].length > HOST_PLACEHOLDER_PATTERN_MAX) return err("tooLong");
  const [before, after, ...more] = pattern.split("*");
  if (before === undefined || after === undefined || more.length > 0) return err("star");
  if (before === "" || after === "") return err("bareStar");
  if (COMMAND_CHAR.test(pattern)) return err("commandChar");
  if (CONTROL_CHAR.test(pattern)) return err("controlChar");
  // A half inside the other would begin where no placeholder has an edge.
  if (before.indexOf(after, 1) !== -1 || after.indexOf(before, 1) !== -1) return err("halvesOverlap");
  return ok({ before, after });
}

export function hostPlaceholderFor(pattern: HostPlaceholderPattern, name: string): string {
  return `${pattern.before}${name}${pattern.after}`;
}

/** Every offset where a half of the pattern starts, overlaps included. */
function edgeStarts(text: string, pattern: HostPlaceholderPattern): Set<number> {
  const starts = new Set<number>();
  for (const edge of [pattern.before, pattern.after]) {
    for (let at = text.indexOf(edge); at !== -1; at = text.indexOf(edge, at + 1)) starts.add(at);
  }
  return starts;
}

/** How many starts a half of the pattern has in a text. */
export function patternEdgeCount(text: string, pattern: HostPlaceholderPattern): number {
  return edgeStarts(text, pattern).size;
}

/** The issue that keeps a host from finding a variable of this name, or null. */
export function hostPlaceholderNameIssue(name: string, pattern: HostPlaceholderPattern): HostPlaceholderNameIssue | null {
  if (COMMAND_CHAR.test(name)) return "nameCommandChar";
  if (CONTROL_CHAR.test(name)) return "nameControlChar";
  const own = [0, pattern.before.length + name.length];
  return [...edgeStarts(hostPlaceholderFor(pattern, name), pattern)].every((at) => own.includes(at)) ? null : "nameCollides";
}

/** The field data with a placeholder for every marker of a variable. A marker of no variable stays text. */
export function hostPlaceholderFd(
  payload: string,
  variables: ReadonlySet<string>,
  pattern: HostPlaceholderPattern,
): Result<string, HostPlaceholderFieldRefusal> {
  const own = new Set<number>();
  const placed = new Map<number, string>();
  let fd = "";
  let last = 0;
  for (const m of payload.matchAll(markerRe())) {
    const name = m[1] ?? "";
    if (!variables.has(name)) continue;
    const issue = hostPlaceholderNameIssue(name, pattern);
    if (issue !== null) return err({ kind: issue, variable: name });
    fd += payload.slice(last, m.index);
    placed.set(fd.length, name);
    own.add(fd.length).add(fd.length + pattern.before.length + name.length);
    fd += hostPlaceholderFor(pattern, name);
    last = m.index + m[0].length;
  }
  fd += payload.slice(last);
  if (![...edgeStarts(fd, pattern)].every((at) => own.has(at))) return err({ kind: "textCollides" });
  // Halves that can stand at either end pair up across fixed text, as in %a%x%b%, where a host would fill %x% too.
  for (const name of variables) {
    const token = hostPlaceholderFor(pattern, name);
    for (let at = fd.indexOf(token); at !== -1; at = fd.indexOf(token, at + 1)) {
      if (placed.get(at) !== name) return err({ kind: "textCollides" });
    }
  }
  return ok(fd);
}
