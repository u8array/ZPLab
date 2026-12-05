import { describe, it, expect } from "vitest";
import { EditorState } from "@codemirror/state";
import { crlfIndex, isPureCrlf, syncSplices, toDocPos } from "./sourceOffsets";

describe("sourceOffsets", () => {
  it("maps string offsets to editor positions, one per CRLF", () => {
    const idx = crlfIndex("^XA\r\n^FO\r\n^XZ");
    expect(toDocPos(idx, 0)).toBe(0);
    expect(toDocPos(idx, 5)).toBe(4);
    expect(toDocPos(idx, 12)).toBe(10);
  });

  it("splices minimally in LF and CRLF buffers", () => {
    expect(syncSplices("^XA\n^FDa^FS\n^XZ", "^XA\n^FDab^FS\n^XZ", "\n")).toEqual([{ from: 8, to: 8, insert: "b" }]);
    expect(syncSplices("^XA\r\n^FDa^FS\r\n^XZ", "^XA\r\n^FDab^FS\r\n^XZ", "\r\n")).toEqual([{ from: 8, to: 8, insert: "b" }]);
    expect(syncSplices("a\r\nb", "a\r\n\r\nb", "\r\n")).toEqual([{ from: 2, to: 2, insert: "\r\n" }]);
  });

  it("never cuts a CRLF pair, which is one editor position", () => {
    // The common prefix ends between \r and \n; the splice must start before the pair.
    expect(syncSplices("x\r\n", "x\rY\n", "\r\n")).toEqual([{ from: 1, to: 2, insert: "\rY\n" }]);
    // The common suffix starts between \r and \n; the splice must end after the pair.
    expect(syncSplices("a\r\n", "a\n", "\r\n")).toEqual([{ from: 1, to: 2, insert: "\n" }]);
    // The new text closes a pair across the cut, so the cut moves in front of it.
    expect(syncSplices("A\rz\r\nB", "A\r\nB", "\r\n")).toEqual([{ from: 1, to: 4, insert: "\r\n" }]);
  });

  it("leaves an unchanged line between two changed ones alone", () => {
    const old = "^XA\n^FDa^FS\n^GFA,1^FS\n^FDb^FS\n^XZ";
    const next = "^XA\n^FDx^FS\n^GFA,1^FS\n^FDy^FS\n^XZ";
    expect(syncSplices(old, next, "\n")).toEqual([
      { from: 7, to: 8, insert: "x" },
      { from: 25, to: 26, insert: "y" },
    ]);
    const crlf = (text: string) => text.replaceAll("\n", "\r\n");
    expect(syncSplices(crlf(old), crlf(next), "\r\n")).toEqual([
      { from: 7, to: 8, insert: "x" },
      { from: 25, to: 26, insert: "y" },
    ]);
  });

  it("changes each of two neighbouring lines where it differs", () => {
    const old = "^XA\n^FO10,10^FDa^FS\n^FO20,20^GFA,1^FS\n^XZ";
    const next = "^XA\n^FO11,10^FDa^FS\n^FO21,20^GFA,1^FS\n^XZ";
    expect(syncSplices(old, next, "\n")).toEqual([
      { from: 8, to: 9, insert: "1" },
      { from: 24, to: 25, insert: "1" },
    ]);
  });

  it("leaves a last line without a line break alone when a line goes in ahead of it", () => {
    expect(syncSplices("^XA\n^GFA,1^FS", "^XA\n^PW1\n^GFA,1^FS", "\n")).toEqual([{ from: 4, to: 4, insert: "^PW1\n" }]);
  });

  it("reads a CRLF of the new text as the one line break an LF editor holds", () => {
    expect(syncSplices("^XA\n^FO1,1\n^FDa^FS\n^XZ", "^XA\r\n^FO1,1\n^FDb^FS\n^XZ", "\n")).toEqual([{ from: 14, to: 15, insert: "b" }]);
  });

  it("leaves a line alone that repeats between two changes", () => {
    expect(syncSplices("^XA\nB\nB\n^FDa^FS", "^XA\n^PW1\nB\nB\n^FDb^FS", "\n")).toEqual([
      { from: 4, to: 4, insert: "^PW1\n" },
      { from: 11, to: 12, insert: "b" },
    ]);
  });

  it("replaces whole lines when lines are added or removed", () => {
    expect(syncSplices("^XA\n^FDa^FS\n^GFA,1^FS\n^XZ", "^XA\n^FDb^FS\n^XZ", "\n")).toEqual([{ from: 4, to: 22, insert: "^FDb^FS\n" }]);
    expect(syncSplices("a\r\nb", "a\rb", "\r\n")).toEqual([{ from: 0, to: 3, insert: "a\rb" }]);
  });

  it("adds and drops lines after a last line without a line break and leaves that line alone", () => {
    expect(syncSplices("^XA\n^GFA,1^FS", "^XA\n^GFA,1^FS\n^XZ", "\n")).toEqual([{ from: 13, to: 13, insert: "\n^XZ" }]);
    expect(syncSplices("^XA\n^GFA,1^FS\n^XZ", "^XA\n^GFA,1^FS", "\n")).toEqual([{ from: 13, to: 17, insert: "" }]);
  });

  it("leaves the editor as a fresh one holds the new text, in every line-ending mode", () => {
    let seed = 7;
    const random = (below: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed % below;
    };
    const atoms = ["^XA", "^XZ", "^XZ", "", "a", "^FDa^FS", "^FDb^FS", "x\ry"];
    const text = (breaks: string[]) =>
      Array.from({ length: random(9) }, () => `${atoms[random(atoms.length)]}${breaks[random(breaks.length)]}`).join("") + (random(2) ? "^XZ" : "");
    const modes = [
      { crlf: false, old: ["\n"], next: ["\n", "\r\n", "\r"] },
      { crlf: true, old: ["\r\n"], next: ["\r\n"] },
      // A paste in a session can leave a bare LF in a CRLF editor.
      { crlf: true, old: ["\r\n", "\n"], next: ["\r\n", "\n"] },
    ];
    for (const mode of modes) {
      const extensions = mode.crlf ? [EditorState.lineSeparator.of("\r\n")] : [];
      for (let round = 0; round < 2000; round++) {
        const start = EditorState.create({ doc: text(mode.old), extensions });
        const next = text(mode.next);
        const changes = syncSplices(start.doc.sliceString(0, start.doc.length, start.lineBreak), next, start.lineBreak);
        expect(start.update({ changes }).state.doc.toJSON()).toEqual(EditorState.create({ doc: next, extensions }).doc.toJSON());
        expect(changes.every((s, at) => s.from <= s.to && (at === 0 || (changes[at - 1]?.to ?? 0) <= s.from))).toBe(true);
        expect(changes.some((s) => s.from === s.to && s.insert === "")).toBe(false);
      }
    }
  });

  it("pins CRLF only for a buffer with no bare LF", () => {
    expect(isPureCrlf("a\r\nb")).toBe(true);
    expect(isPureCrlf("a\r\nb\nc")).toBe(false);
    expect(isPureCrlf("a\nb")).toBe(false);
  });
});
