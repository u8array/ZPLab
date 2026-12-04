import { describe, expect, it } from "vitest";
import { EditorState } from "@codemirror/state";
import { blockPageSpans, generateMultiPageZplWithMap } from "@zplab/core/lib/zplGenerator";
import { importZplText } from "@zplab/core/lib/zplImportService";
import { ObjectRegistry, type LeafObject } from "@zplab/core/registry";
import type { LabelConfig } from "@zplab/core/types/LabelConfig";
import { docPageSpans, pageAt, pageSpansField, setPageSpans, type PageSpan } from "./zplCmPages";

const pageSpansOf = (state: EditorState) => state.field(pageSpansField);

const spans: PageSpan[] = [
  { page: 0, from: 0, to: 15 },
  { page: 1, from: 15, to: 33 },
];

describe("pageAt", () => {
  it("gives a seam to the page that starts there", () => {
    expect(pageAt(spans, 0)).toBe(0);
    expect(pageAt(spans, 14)).toBe(0);
    expect(pageAt(spans, 15)).toBe(1);
    expect(pageAt(spans, 33)).toBe(1);
    expect(pageAt(spans, 34)).toBeNull();
  });

  it("gives the gap after a block to that block", () => {
    const gapped: PageSpan[] = [{ page: 0, from: 0, to: 10 }, { page: 1, from: 11, to: 20 }];
    expect(pageAt(gapped, 10)).toBe(0);
    expect(pageAt(gapped, 11)).toBe(1);
  });

  it("gives no page for an empty span", () => {
    expect(pageAt([{ page: 0, from: 0, to: 15 }, { page: 1, from: 15, to: 15 }], 15)).toBe(0);
    expect(pageAt([{ page: 0, from: 0, to: 10 }, { page: 1, from: 20, to: 20 }], 20)).toBeNull();
    expect(pageAt([], 0)).toBeNull();
  });
});

describe("pageSpansField", () => {
  const start = (doc: string) => {
    const state = EditorState.create({ doc, extensions: [pageSpansField] });
    return state.update({ effects: setPageSpans.of(spans) }).state;
  };
  const doc = "^XA\n^FDone^FS\n^XZ\n^XA\n^FDtwo^FS\n^XZ";

  it("moves the spans with an edit and keeps text typed at a seam in the earlier page", () => {
    const typed = start(doc).update({ changes: { from: 15, insert: "^A" } }).state;
    expect(pageSpansOf(typed)).toEqual([{ page: 0, from: 0, to: 17 }, { page: 1, from: 17, to: 35 }]);
    const appended = start(doc).update({ changes: { from: 33, insert: "\n" } }).state;
    expect(pageAt(pageSpansOf(appended), 34)).toBe(1);
  });

  it("leaves a deleted block empty", () => {
    const cut = start(doc).update({ changes: { from: 15, to: 33 } }).state;
    expect(pageAt(pageSpansOf(cut), 15)).toBe(0);
  });

  it("holds no spans once a change replaces text on both sides of a seam", () => {
    const retyped = start(doc).update({ changes: { from: 0, to: doc.length, insert: "^" } }).state;
    expect(pageSpansOf(retyped)).toEqual([]);
    const withinOne = start(doc).update({ changes: { from: 4, to: 12, insert: "^FDx^FS" } }).state;
    expect(pageSpansOf(withinOne)).toHaveLength(2);
  });

  it("prefers a fresh set to the mapped one", () => {
    const fresh = [{ page: 0, from: 0, to: 4 }];
    const next = start(doc).update({ changes: { from: 0, to: 29 }, effects: setPageSpans.of(fresh) }).state;
    expect(pageSpansOf(next)).toEqual(fresh);
  });
});

describe("generator blocks and parser spans", () => {
  const label: LabelConfig = { widthMm: 100, heightMm: 60, dpmm: 8 };
  const text = (id: string, content: string): LeafObject =>
    ({ id, type: "text", x: 40, y: 40, props: { ...(ObjectRegistry.text.defaultProps as object), content } }) as LeafObject;
  const pages = [{ objects: [text("a", "one")] }, { objects: [] }, { objects: [text("b", "two")] }];

  it("name the same page on the lines a block sends ahead of its ^XA", () => {
    const emitted = generateMultiPageZplWithMap({ ...label, instantDarkness: 10 }, pages, []);
    expect(emitted.text.indexOf("~SD10", 1)).toBeGreaterThan(0);
    expect(blockPageSpans(emitted.blocks, emitted.text.length)).toEqual(importZplText(emitted.text, 8).pageSources.map((s) => s.span));
  });

  it("name the same page on the lines a recalled page sends ahead of its ^XA", () => {
    const recalled = { objects: [text("b", "two")], hostCommands: ["~HS"], storedFormatPath: "R:NEW.ZPL", storedFormatDelivery: "printer" as const };
    const emitted = generateMultiPageZplWithMap(label, [pages[0]!, recalled], []);
    expect(emitted.text).toMatch(/~HS\n\^XA\n\^XFR:NEW\.ZPL/);
    expect(emitted.text.split("~HS")).toHaveLength(2);
    expect(blockPageSpans(emitted.blocks, emitted.text.length)).toEqual(importZplText(emitted.text, 8).pageSources.map((s) => s.span));
  });

  it("puts the ^XA of a replayed block behind the upload it ships ahead", () => {
    const imported = importZplText("^XA\n^FO10,10^A0N,30,30^FDone^FS\n^XZ\n~DGR:A.GRF,8,1,FFFFFFFFFFFFFFFF\n^XA\n^FO10,10^XGR:A.GRF,1,1^FS\n^XZ", 8);
    // The first page regenerates without its upload, so the second ships that upload ahead of its bytes.
    const edited = imported.pages.map((p, i) => (i === 0 ? { ...p, overlay: undefined } : p));
    const emitted = generateMultiPageZplWithMap({ ...label, ...imported.labelConfig }, edited, imported.variables);
    expect(emitted.blocks[1]?.formatStart).toBe(emitted.text.lastIndexOf("^XA"));
    expect(blockPageSpans(emitted.blocks, emitted.text.length)).toEqual(importZplText(emitted.text, 8).pageSources.map((s) => s.span));
  });

  it.each([
    ["a command between two blocks", "^XA\n^FO10,10^A0N,30,30^FDone^FS\n^XZ\n~SD12\n^XA\n^FO10,10^A0N,30,30^FDtwo^FS\n^XZ\n"],
    ["CRLF", "^XA\r\n^FO10,10^A0N,30,30^FDone^FS\r\n^XZ\r\n~SD12\r\n^XA\r\n^FO10,10^A0N,30,30^FDtwo^FS\r\n^XZ\r\n"],
    ["a graphic upload ahead of the second block", "^XA\n^FO10,10^A0N,30,30^FDone^FS\n^XZ\n~DGR:A.GRF,8,1,FFFFFFFFFFFFFFFF\n^XA\n^FO10,10^XGR:A.GRF,1,1^FS\n^XZ"],
    ["three blocks on one line", "~SD9\n^XA^FO1,1^GB5,5,5^FS^XZ^XA^FO1,1^GB5,5,5^FS^XZ^XA\n^FO10,10^A0N,30,30^FDthree^FS\n^XZ"],
  ])("cut an imported document with %s alike, replayed and regenerated", (_name, source) => {
    const imported = importZplText(source, 8);
    for (const pages of [imported.pages, imported.pages.map((p) => ({ ...p, overlay: undefined }))]) {
      const emitted = generateMultiPageZplWithMap({ ...label, ...imported.labelConfig }, pages, imported.variables);
      expect(blockPageSpans(emitted.blocks, emitted.text.length)).toEqual(importZplText(emitted.text, 8).pageSources.map((s) => s.span));
    }
  });

  it.each([["LF", (s: string) => s], ["CRLF", (s: string) => s.replace(/\n/g, "\r\n")]])("name the same page at every position of a %s export", (_name, endings) => {
    const emitted = generateMultiPageZplWithMap(label, pages, []);
    const zpl = endings(emitted.text);
    // An editor position counts a CRLF as one.
    const parsed = docPageSpans(importZplText(zpl, 8).pageSources.map((s) => s.span), zpl);
    const blocks = docPageSpans(blockPageSpans(emitted.blocks, emitted.text.length), emitted.text);
    expect(parsed).toHaveLength(3);
    const length = emitted.text.length;
    for (let pos = 0; pos <= length; pos++) expect([pos, pageAt(parsed, pos)]).toEqual([pos, pageAt(blocks, pos)]);
  });
});
