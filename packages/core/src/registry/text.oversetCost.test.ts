import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as Layout from "../lib/zebraTextLayout";
import type { LabelConfig } from "../types/LabelConfig";
import { text, type TextProps } from "./text";

const measured = vi.hoisted(() => ({ characters: 0 }));

vi.mock("../lib/zebraTextLayout", async (original) => {
  const actual = await original<typeof Layout>();
  const blockLineWidthDots: typeof actual.blockLineWidthDots = (line, ...rest) => {
    measured.characters += line.length;
    return actual.blockLineWidthDots(line, ...rest);
  };
  return { ...actual, blockLineWidthDots };
});

const label: LabelConfig = { widthMm: 100, heightMm: 60, dpmm: 8 };
const value = "ab ".repeat(60000);
const MEASURED_PER_LINE = 72;
const kinds = (props: Partial<TextProps>): string[] =>
  (text.valuePreflight?.({ id: "b", type: "text", x: 10, y: 10, rotation: 0, props: { ...text.defaultProps, content: value, ...props } }, { label }) ?? []).map((f) => f.kind);

beforeEach(() => {
  measured.characters = 0;
});

describe("the cost of the check for a cut text block", () => {
  it("wraps a long value of a ^FB block no further than the first line past the cap", () => {
    expect(kinds({ blockWidth: 200, blockLines: 2 })).toEqual(["textOverset"]);
    // The third line is the first past the cap, so the wrap stops there.
    expect(measured.characters).toBeLessThan(4 * MEASURED_PER_LINE);
  });

  it("wraps a long value of a ^TB block no further than the first line past the height", () => {
    expect(kinds({ textMode: "tb", blockWidth: 200, blockHeight: 60 })).toEqual(["textOverset"]);
    expect(measured.characters).toBeLessThan(4 * MEASURED_PER_LINE);
  });

  it("measures a word wider than the block line by line", () => {
    const word = "a".repeat(20000);
    expect(kinds({ content: word, blockWidth: 200, blockLines: word.length })).toEqual([]);
    expect(measured.characters).toBeLessThan(40 * word.length);
  });

  it("measures a paragraph that fits one line in few tries, under a font height below zero", () => {
    const paragraph = "ab ".repeat(6000);
    expect(kinds({ content: paragraph, fontHeight: -10, blockWidth: 200, blockLines: 1 })).toEqual([]);
    expect(measured.characters).toBeLessThan(40 * paragraph.length);
  });
});
