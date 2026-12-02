import { describe, it, expect } from "vitest";
import { spanCoveredLines, spanLineRange } from "./emitSpanHighlight";
import { generateMultiPageZplWithMap } from "@zplab/core/lib/zplGenerator";
import type { LabelConfig } from "@zplab/core/types/LabelConfig";
import type { LabelObject, Page } from "@zplab/core/types/Group";

const label: LabelConfig = { widthMm: 70, heightMm: 40, dpmm: 8 };
const text = (id: string, content: string, y = 10): LabelObject =>
  ({
    id, type: "text", x: 10, y, rotation: 0,
    props: { content, fontHeight: 30, fontWidth: 0, rotation: "N" },
  }) as never;

describe("spanLineRange", () => {
  it("gives each page the lines from its first to its ^XZ", () => {
    const pages: Page[] = [{ objects: [text("a", "Alpha")] }, { objects: [text("b", "Beta")] }];
    const out = generateMultiPageZplWithMap(label, pages);
    const lines = out.text.split("\n");
    const ranges = out.blocks.map((block) => spanLineRange(out.text, block));
    expect(ranges.map((r) => lines[r.last])).toEqual(["^XZ", "^XZ"]);
    expect(ranges.map((r) => lines.slice(r.first, r.last + 1).some((l) => l.includes("Beta")))).toEqual([false, true]);
    expect(ranges[1]!.first).toBe(ranges[0]!.last + 1);
  });

  it.each([
    ["a separator of two line breaks", "^XA\n^XZ\n\n^XA\n^XZ", { start: 0, end: 9 }, { first: 0, last: 1 }],
    ["CRLF line breaks", "^XA\r\n^XZ\r\n^XA\r\n^XZ", { start: 10, end: 20 }, { first: 2, last: 3 }],
    ["lines ahead of the ^XA", "~SD15\n^XA\n^XZ\n~SD20\n^XA\n^XZ", { start: 14, end: 28 }, { first: 3, last: 5 }],
  ])("ends on the ^XZ with %s", (_case, source, block, lines) => {
    expect(spanLineRange(source, block)).toEqual(lines);
  });
});

describe("spanCoveredLines", () => {
  it("marks exactly the lines the selected object's span touches", () => {
    const pages: Page[] = [{ objects: [text("a", "Alpha"), text("b", "Beta", 60)] }];
    const out = generateMultiPageZplWithMap(label, pages);
    const lines = out.text.split("\n");
    const covered = spanCoveredLines(out.text, out.spans, new Set(["b"]));
    expect(covered.size).toBeGreaterThan(0);
    for (const [i, line] of lines.entries()) {
      expect(covered.has(i)).toBe(line.includes("Beta"));
    }
  });

  it("covers every line of a multi-line span (^FX comment + field)", () => {
    const pages: Page[] = [
      { objects: [{ ...text("c", "Gamma"), comment: "why" } as never] },
    ];
    const out = generateMultiPageZplWithMap(label, pages);
    const lines = out.text.split("\n");
    const covered = spanCoveredLines(out.text, out.spans, new Set(["c"]));
    const fx = lines.findIndex((l) => l.startsWith("^FXwhy"));
    expect(fx).toBeGreaterThan(-1);
    expect(covered.has(fx)).toBe(true);
    expect(covered.has(fx + 1)).toBe(true);
  });

  it("marks the copies of a repeating group with its leaves", () => {
    const row: LabelConfig = { widthMm: 94, heightMm: 30, dpmm: 8, labelsAcross: { count: 3, gapMm: 2 } };
    const group = { id: "g", type: "group", x: 0, y: 0, rotation: 0, repeat: true, children: [text("a", "Alpha")] } as LabelObject;
    const out = generateMultiPageZplWithMap(row, [{ objects: [group, text("b", "Beta", 60)] }]);
    const covered = spanCoveredLines(out.text, out.spans, new Set(["a"]));
    for (const [i, line] of out.text.split("\n").entries()) {
      expect(covered.has(i)).toBe(line.includes("Alpha"));
    }
    expect(covered.size).toBe(3);
  });

  it("is empty for no selection", () => {
    const pages: Page[] = [{ objects: [text("a", "Alpha")] }];
    const out = generateMultiPageZplWithMap(label, pages);
    expect(spanCoveredLines(out.text, out.spans, new Set()).size).toBe(0);
  });
});
