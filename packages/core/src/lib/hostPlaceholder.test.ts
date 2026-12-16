import { describe, it, expect } from "vitest";
import {
  DEFAULT_HOST_PLACEHOLDER_PATTERN,
  hostPlaceholderFd,
  hostPlaceholderFor,
  hostPlaceholderNameIssue,
  parseHostPlaceholderPattern,
  patternEdgeCount,
  type HostPlaceholderPattern,
} from "./hostPlaceholder";

function pattern(text: string): HostPlaceholderPattern {
  const parsed = parseHostPlaceholderPattern(text);
  if (!parsed.ok) throw new Error(`fixture pattern ${text}: ${parsed.error}`);
  return parsed.value;
}

const braces = pattern(DEFAULT_HOST_PLACEHOLDER_PATTERN);
const known = (...names: string[]) => new Set(names);

describe("the placeholder pattern", () => {
  it("splits at the single star", () => {
    expect(parseHostPlaceholderPattern("{{*}}")).toEqual({ ok: true, value: { before: "{{", after: "}}" } });
    expect(parseHostPlaceholderPattern("${*}")).toEqual({ ok: true, value: { before: "${", after: "}" } });
    expect(parseHostPlaceholderPattern("%*%")).toEqual({ ok: true, value: { before: "%", after: "%" } });
  });

  it.each(["", "{{}}", "{{*}}*", "**"])("refuses %j, which has not exactly one star", (text) => {
    expect(parseHostPlaceholderPattern(text)).toEqual({ ok: false, error: "star" });
  });

  it.each(["*", "*}}", "{{*"])("refuses %j, whose star stands at an edge", (text) => {
    expect(parseHostPlaceholderPattern(text)).toEqual({ ok: false, error: "bareStar" });
  });

  it.each(["^*^", "{{*~}", "{^FD*}"])("refuses %j, which carries a command prefix", (text) => {
    expect(parseHostPlaceholderPattern(text)).toEqual({ ok: false, error: "commandChar" });
  });

  it.each(["{\n*}", "{*\r}", "{\t*}", "{\u0000*}", "{*\u007f}", "{\u0085*}", "{*\u2028}", "{\u2029*}"])(
    "refuses %j, which carries a control character or a line break",
    (text) => {
      expect(parseHostPlaceholderPattern(text)).toEqual({ ok: false, error: "controlChar" });
    },
  );

  it.each(["%%*%", "%*%%", "ab*b", "a*ba"])("refuses %j, where one half lies inside the other", (text) => {
    expect(parseHostPlaceholderPattern(text)).toEqual({ ok: false, error: "halvesOverlap" });
  });

  it("refuses a pattern past 64 characters", () => {
    expect(parseHostPlaceholderPattern(`${"{".repeat(32)}*${"}".repeat(31)}`).ok).toBe(true);
    expect(parseHostPlaceholderPattern(`${"{".repeat(32)}*${"}".repeat(32)}`)).toEqual({ ok: false, error: "tooLong" });
  });

  it("counts a character outside the basic plane once", () => {
    expect(parseHostPlaceholderPattern(`${"\u{1F642}".repeat(32)}*${"\u{1F600}".repeat(31)}`).ok).toBe(true);
    expect(parseHostPlaceholderPattern(`${"\u{1F642}".repeat(32)}*${"\u{1F600}".repeat(32)}`)).toEqual({ ok: false, error: "tooLong" });
    expect(parseHostPlaceholderPattern(`${"\u{1F642}".repeat(1_000_000)}*}`)).toEqual({ ok: false, error: "tooLong" });
  });

  it.each(["%x*%", "%*%x", "ab*ab", "ab*a", "a*ab"])("takes %j, where one half only starts like the other", (text) => {
    expect(parseHostPlaceholderPattern(text).ok).toBe(true);
    expect(hostPlaceholderNameIssue("lot", pattern(text))).toBeNull();
  });

  it("refuses a lone surrogate", () => {
    expect(parseHostPlaceholderPattern("\uD83D*\uDE42")).toEqual({ ok: false, error: "controlChar" });
    expect(parseHostPlaceholderPattern("\uD83D\uDE42*\uD83D\uDE42").ok).toBe(true);
  });

  it("writes the name between the halves", () => {
    expect(hostPlaceholderFor(braces, "lot")).toBe("{{lot}}");
    expect(hostPlaceholderFor(pattern("%*%"), "object.lot_id.name")).toBe("%object.lot_id.name%");
  });
});

describe("a variable name against the pattern", () => {
  it("passes a plain name with dots and underscores", () => {
    expect(hostPlaceholderNameIssue("object.lot_id.name", braces)).toBeNull();
    expect(hostPlaceholderNameIssue("a", pattern("%*%"))).toBeNull();
  });

  it.each(["a^b", "a~b"])("refuses %j, which would force ^FH onto the field", (name) => {
    expect(hostPlaceholderNameIssue(name, braces)).toBe("nameCommandChar");
  });

  it.each(["a\tb", "a\u0000b", "a\u2028b"])("refuses %j, which carries a control character", (name) => {
    expect(hostPlaceholderNameIssue(name, braces)).toBe("nameControlChar");
  });

  it("refuses a name that contains a half of the pattern", () => {
    expect(hostPlaceholderNameIssue("a}}b", braces)).toBe("nameCollides");
    expect(hostPlaceholderNameIssue("a{{b", braces)).toBe("nameCollides");
    expect(hostPlaceholderNameIssue("50%", pattern("%*%"))).toBe("nameCollides");
  });

  it("refuses a name that completes a half of the pattern at its edge", () => {
    expect(hostPlaceholderNameIssue("a}", braces)).toBe("nameCollides");
    expect(hostPlaceholderNameIssue("{a", braces)).toBe("nameCollides");
  });

  it("passes a name with a single brace of a two-character half", () => {
    expect(hostPlaceholderNameIssue("a{b}c", braces)).toBeNull();
  });
});

describe("field data with placeholders", () => {
  it("writes a lone marker as a placeholder", () => {
    expect(hostPlaceholderFd("«lot»", known("lot"), braces)).toEqual({ ok: true, value: "{{lot}}" });
  });

  it("joins fixed text and placeholders in source order", () => {
    expect(hostPlaceholderFd("Lot: «lot» / «sku»", known("lot", "sku"), braces)).toEqual({ ok: true, value: "Lot: {{lot}} / {{sku}}" });
  });

  it("leaves a marker of no variable as text", () => {
    expect(hostPlaceholderFd("«gone» «lot»", known("lot"), braces)).toEqual({ ok: true, value: "«gone» {{lot}}" });
  });

  it("passes text without a marker through", () => {
    expect(hostPlaceholderFd("plain", known("lot"), braces)).toEqual({ ok: true, value: "plain" });
  });

  it("sets placeholders side by side", () => {
    expect(hostPlaceholderFd("«a»«b»", known("a", "b"), braces)).toEqual({ ok: true, value: "{{a}}{{b}}" });
    expect(hostPlaceholderFd("«a»«b»", known("a", "b"), pattern("%*%"))).toEqual({ ok: true, value: "%a%%b%" });
  });

  it("reports the variable whose name the pattern cannot carry", () => {
    expect(hostPlaceholderFd("x «a^b»", known("a^b"), braces)).toEqual({ ok: false, error: { kind: "nameCommandChar", variable: "a^b" } });
    expect(hostPlaceholderFd("«a}}b»", known("a}}b"), braces)).toEqual({ ok: false, error: { kind: "nameCollides", variable: "a}}b" } });
  });

  it("refuses fixed text that holds a half of the pattern", () => {
    expect(hostPlaceholderFd("a {{ b «lot»", known("lot"), braces)).toEqual({ ok: false, error: { kind: "textCollides" } });
    expect(hostPlaceholderFd("«lot» }} c", known("lot"), braces)).toEqual({ ok: false, error: { kind: "textCollides" } });
    expect(hostPlaceholderFd("50% «lot»", known("lot"), pattern("%*%"))).toEqual({ ok: false, error: { kind: "textCollides" } });
  });

  it("refuses fixed text that looks like a placeholder", () => {
    expect(hostPlaceholderFd("{{lot}} «lot»", known("lot"), braces)).toEqual({ ok: false, error: { kind: "textCollides" } });
    expect(hostPlaceholderFd("{{net}}", known("lot"), braces)).toEqual({ ok: false, error: { kind: "textCollides" } });
  });

  it("refuses fixed text that completes a half next to a placeholder", () => {
    expect(hostPlaceholderFd("a{«lot»", known("lot"), braces)).toEqual({ ok: false, error: { kind: "textCollides" } });
    expect(hostPlaceholderFd("«lot»}", known("lot"), braces)).toEqual({ ok: false, error: { kind: "textCollides" } });
  });

  it("passes fixed text with a single brace of a two-character half", () => {
    expect(hostPlaceholderFd("a { b } «lot»", known("lot"), braces)).toEqual({ ok: true, value: "a { b } {{lot}}" });
  });

  it("refuses fixed text that two placeholders of like halves turn into a third", () => {
    const percent = pattern("%*%");
    expect(hostPlaceholderFd("«lot»x«sku»", known("lot", "sku", "x"), percent)).toEqual({ ok: false, error: { kind: "textCollides" } });
    expect(hostPlaceholderFd("«lot»x«sku»", known("lot", "sku"), percent)).toEqual({ ok: true, value: "%lot%x%sku%" });
    expect(hostPlaceholderFd("«lot»x«sku»", known("lot", "sku", "x"), braces)).toEqual({ ok: true, value: "{{lot}}x{{sku}}" });
  });

  it("reports the name where the pattern repeats a character of the name", () => {
    expect(hostPlaceholderFd("«a»", known("a"), pattern("aa*aa"))).toEqual({ ok: false, error: { kind: "nameCollides", variable: "a" } });
  });
});

describe("the halves of the pattern in a text", () => {
  it("counts overlapping starts", () => {
    expect(patternEdgeCount("{{lot}}", braces)).toBe(2);
    expect(patternEdgeCount("{{{lot}}", braces)).toBe(3);
    expect(patternEdgeCount("^FO1,2^FDplain^FS", braces)).toBe(0);
  });

  it("counts a half once when both halves are the same", () => {
    expect(patternEdgeCount("%a%", pattern("%*%"))).toBe(2);
  });
});
