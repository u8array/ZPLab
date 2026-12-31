import { describe, expect, it } from "vitest";
import { computePreflight, markerValueFindings, suppressPristineEmpty, type PreflightFinding } from "@zplab/core/lib/preflight";
import { getEntry } from "@zplab/core/registry";
import { lineGapDots } from "@zplab/core/registry/text";
import { FIELD_EMBED_CHARS } from "@zplab/core/types/embedChar";
import type { ObjectBoundsCtx } from "@zplab/core/lib/objectBounds";
import type { LabelObject } from "@zplab/core/types/Group";
import type { LeafObject } from "@zplab/core/registry";
import type { PageLabel } from "@zplab/core/types/LabelConfig";

const label = { widthMm: 100, heightMm: 50, dpmm: 8 } as PageLabel; // printable 800 x 400
const ctx: ObjectBoundsCtx = { label };
const pctx = { label, unit: "mm" } as const;

function box(id: string, x: number, y: number, width: number, height: number): LeafObject {
  return {
    id,
    type: "box",
    x,
    y,
    rotation: 0,
    props: { width, height, thickness: 2, filled: false, color: "B", rounding: 0 },
  } as LabelObject as LeafObject;
}

describe('tlc39 scannability covers both module widths', () => {
  it('warns when only the MicroPDF module width is under the 0.25 mm floor', () => {
    const leaf = {
      id: 't1', type: 'tlc39', x: 0, y: 0, rotation: 0,
      props: { content: '123456,SXYZ789', moduleWidth: 2, wideRatio: 2, height: 60,
               microPdfModuleWidth: 1, microPdfRowHeight: 4, rotation: 'N' },
    } as never;
    const findings = computePreflight([leaf], { label }, 'mm');
    expect(findings.some((f) => f.kind === 'barcodeTooSmall')).toBe(true);
  });
});

describe("computePreflight (off-label producer)", () => {
  it("measures the box at the whole dot the origin rounds to", () => {
    const kinds = (leaf: LeafObject) => computePreflight([leaf], { label }, "mm").map((f) => f.kind);
    expect(kinds(box("a", 700.4, 10, 100, 50))).toEqual([]);
    expect(kinds(box("a", 700.5, 10, 100, 50))).toEqual(["offLabelClipped"]);
  });

  it("measures a ^FT box from its rounded bottom edge", () => {
    // Bottom edge 240.6 rounds to 241 on a 240-dot label.
    const low = { widthMm: 100, heightMm: 30, dpmm: 8 } as PageLabel;
    const leaf = { ...box("a", 10, 190.3, 100, 50.3), positionType: "FT" } as LeafObject;
    expect(computePreflight([leaf], { label: low }, "mm").map((f) => f.kind)).toEqual(["offLabelClipped"]);
  });

  it("measures a text from its own rounded anchor", () => {
    // Cap-top anchor 375.12 rounds down, so the 30-dot box ends at 400.38 on a 400-dot label.
    const leaf = { id: "t", type: "text", x: 10, y: 370.5, rotation: 0, props: { content: "Hg", fontHeight: 30, fontWidth: 0, rotation: "N" } } as LabelObject as LeafObject;
    expect(computePreflight([leaf], { label }, "mm")).toEqual([]);
  });

  it("reports a leaf over a label edge as clipped and one in a gap as outside", () => {
    // 100 mm in two with a gap of 4 mm: labels of 384 dots at 0 and 416.
    const row = { label: { ...label, labelsAcross: { count: 2, gapMm: 4 } } };
    const kinds = (leaf: LeafObject) => computePreflight([leaf], row, "mm").map((f) => f.kind);
    expect(kinds(box("a", 10, 10, 100, 50))).toEqual([]);
    expect(kinds(box("a", 500, 10, 100, 50))).toEqual([]);
    expect(kinds(box("a", 350, 10, 100, 50))).toEqual(["offLabelClipped"]);
    expect(kinds(box("a", 390, 10, 20, 50))).toEqual(["offLabelOutside"]);
  });

  it("returns no findings when every leaf is inside", () => {
    expect(computePreflight([box("a", 10, 10, 100, 50)], ctx, "mm")).toEqual([]);
  });

  it("flags a clipped leaf as a warning", () => {
    expect(computePreflight([box("a", 750, 10, 100, 50)], ctx, "mm")).toEqual([
      { objectId: "a", kind: "offLabelClipped", severity: "warning" },
    ]);
  });

  it("treats a lowercase-only font-H field as printing nothing", () => {
    // Printed-blank flags emptyContent instead of being judged off-label
    // by its placeholder box.
    const t = {
      id: "h", type: "text", x: 790, y: 10, rotation: 0,
      props: { content: "abc", fontHeight: 21, fontWidth: 0, rotation: "N", fontId: "H" },
    } as unknown as LeafObject;
    const findings = computePreflight([t], ctx, "mm");
    expect(findings.some((f) => f.kind.startsWith("offLabel"))).toBe(false);
    expect(findings.some((f) => f.kind === "emptyContent")).toBe(true);
  });

  it("judges a device-font text by its snapped cell height, not the raw height", () => {
    // ^AG h=84 prints a 60-dot cell: at y=340 on a 400-dot label the field
    // fits exactly; the raw height (bottom 424) would falsely flag clipping.
    const t = {
      id: "t", type: "text", x: 50, y: 340, rotation: 0,
      props: { content: "M", fontHeight: 84, fontWidth: 0, rotation: "N", fontId: "G" },
    } as unknown as LeafObject;
    expect(computePreflight([t], ctx, "mm")).toEqual([]);
  });

  it("flags a fully-outside leaf as an error", () => {
    expect(computePreflight([box("a", 900, 10, 50, 50)], ctx, "mm")).toEqual([
      { objectId: "a", kind: "offLabelOutside", severity: "error" },
    ]);
  });

  const ftBarcode = (id: string, x: number, y: number, barH: number): LeafObject =>
    ({
      id,
      type: "code128",
      x,
      y,
      rotation: 0,
      positionType: "FT",
      props: { content: "X", height: barH, moduleWidth: 2, printInterpretation: false, checkDigit: false, rotation: "N" },
    }) as LabelObject as LeafObject;
  const measuredFor = (id: string, w: number, h: number) =>
    new Map([[id, { width: w, height: h, uprightBarWDots: w, uprightBarHDots: h }]]) as ObjectBoundsCtx["measured"];

  it("classifies on the bbox for far edges; the ^FT anchor stays inside", () => {
    const bc = ftBarcode("bc", 100, 350, 100);
    // ^FT N anchors the bar BOTTOM at (100,350); measured dims put the visual
    // bbox at y 250..350, fully inside, and the emitted anchor (100,350) is on label.
    expect(computePreflight([bc], { label, measured: measuredFor("bc", 200, 100) }, "mm")).toEqual([]);
  });

  it("does not flag an ^FT barcode whose bars extend above the top (valid positive anchor)", () => {
    // Regression: ^FT60,80 with 120-dot bars -> visual bbox top = 80-120 = -40,
    // but the emitted ^FT origin (60,80) is on-label, the field prints (top
    // clipped). Must NOT be the hard offLabelOutside (was, when keyed on the bbox).
    const bc = ftBarcode("bc", 60, 80, 120);
    expect(computePreflight([bc], { label, measured: measuredFor("bc", 200, 120) }, "mm")).toEqual([]);
  });

  it("treats a negative-origin left crossing as outside, not clipped", () => {
    // Regression: a ^FO-50 field straddles x=0, so the bbox still reaches onto
    // the label, but the emitted origin is negative (off the printable area) ->
    // error, not the softer clipped warning.
    expect(computePreflight([box("a", -50, 10, 200, 50)], ctx, "mm")).toEqual([
      { objectId: "a", kind: "offLabelOutside", severity: "error" },
    ]);
  });

  it("flags an ^FO line that runs off the left edge as outside", () => {
    // angle 180 line from x=50, length 200 emits ^FO at x=-150 (the bbox top-left),
    // a negative origin. Keyed on obj.x (50) it would be missed.
    const line = {
      id: "ln",
      type: "line",
      x: 50,
      y: 100,
      rotation: 0,
      props: { angle: 180, length: 200, thickness: 4, color: "B" },
    } as LabelObject as LeafObject;
    expect(computePreflight([line], ctx, "mm")).toEqual([
      { objectId: "ln", kind: "offLabelOutside", severity: "error" },
    ]);
  });

  it("flags an ^FO N text with a negative emitted origin as outside", () => {
    // The user's case: ^FO-118,245 ^A0N text. The N transform leaves x at the
    // model coord, so the emitted ^FO x is -118 -> offLabelOutside.
    const txt = {
      id: "t",
      type: "text",
      x: -118,
      y: 216,
      rotation: 0,
      positionType: "FO",
      props: { content: "Text", fontHeight: 188, fontWidth: 188, rotation: "N" },
    } as LabelObject as LeafObject;
    expect(computePreflight([txt], ctx, "mm")).toEqual([
      { objectId: "t", kind: "offLabelOutside", severity: "error" },
    ]);
  });

  it("does not flag a blank text field off-label (placeholder is drawn, not printed)", () => {
    // Empty single-line text near the right edge: objectBounds returns the
    // placeholder footprint (4*fontHeight wide) so the action bar centers, but
    // an empty ^FD prints nothing, so off-label must stay silent. Only the
    // emptyContent signal fires.
    const blank = {
      id: "t", type: "text", x: 780, y: 10, rotation: 0, positionType: "FO",
      props: { content: "", fontHeight: 40, fontWidth: 0, rotation: "N" },
    } as LabelObject as LeafObject;
    expect(computePreflight([blank], ctx, "mm")).toEqual([
      { objectId: "t", kind: "emptyContent", severity: "warning" },
    ]);
  });

  it("reports one finding per offending leaf and skips the inside one", () => {
    const findings = computePreflight(
      [box("in", 10, 10, 50, 50), box("clip", 760, 10, 80, 50), box("out", -200, 0, 50, 50)],
      ctx,
      "mm",
    );
    expect(findings.map((f) => [f.objectId, f.kind])).toEqual([
      ["clip", "offLabelClipped"],
      ["out", "offLabelOutside"],
    ]);
  });
});

describe("emptyContent producer", () => {
  const text = (id: string, content: string, extraProps: object = {}): LeafObject =>
    ({
      id,
      type: "text",
      x: 10,
      y: 10,
      rotation: 0,
      props: { content, fontHeight: 30, fontWidth: 0, rotation: "N", ...extraProps },
    }) as LabelObject as LeafObject;

  it("flags a blank text field as a warning, and only that", () => {
    expect(computePreflight([text("t", "")], ctx, "mm")).toEqual([
      { objectId: "t", kind: "emptyContent", severity: "warning" },
    ]);
  });

  it("flags whitespace-only content (prints a gap all the same)", () => {
    expect(computePreflight([text("t", "  ")], ctx, "mm")).toEqual([
      { objectId: "t", kind: "emptyContent", severity: "warning" },
    ]);
  });

  const code128 = (content: string): LeafObject =>
    ({
      id: "bc",
      type: "code128",
      x: 10,
      y: 10,
      rotation: 0,
      props: { content, height: 80, moduleWidth: 2, printInterpretation: false, checkDigit: false, rotation: "N" },
    }) as LabelObject as LeafObject;

  it("flags an empty barcode field", () => {
    expect(computePreflight([code128("")], ctx, "mm")).toEqual([
      { objectId: "bc", kind: "emptyContent", severity: "warning" },
    ]);
  });

  it("takes a barcode of spaces as content", () => {
    expect(computePreflight([code128(" ")], ctx, "mm")).toEqual([]);
  });

  const serialCode128 = (content: string, extra: object = {}): LeafObject => {
    const seeded = code128(content);
    return { ...seeded, props: { ...seeded.props, serial: { increment: 1, zplMode: "SN" }, ...extra } } as LeafObject;
  };

  it("flags a serial barcode whose seed prints empty", () => {
    expect(computePreflight([serialCode128(" ")], ctx, "mm")).toEqual([
      { objectId: "bc", kind: "emptyContent", severity: "warning" },
    ]);
  });

  it("flags a serial text whose filtered seed is empty", () => {
    const serialText = text("s", "-", { serial: { increment: 1, zplMode: "SN" } });
    expect(computePreflight([serialText], ctx, "mm")).toEqual([
      { objectId: "s", kind: "emptyContent", severity: "warning" },
    ]);
  });

  it("keeps a GS1 barcode out of the seed filter", () => {
    const kinds = computePreflight([serialCode128("!", { gs1: true })], ctx, "mm").map((f) => f.kind);
    expect(kinds).not.toContain("emptyContent");
  });

  it("reports the NBSP in a barcode", () => {
    expect(computePreflight([code128(" ")], ctx, "mm")).toEqual([
      { objectId: "bc", kind: "suspiciousChars", severity: "warning", detail: "NBSP x1" },
    ]);
  });

  it("flags a serial field whose seed is blank (prints nothing to increment)", () => {
    const serial = text("s", "", { serial: { increment: 1, zplMode: "SN" } });
    expect(computePreflight([serial], ctx, "mm")).toEqual([
      { objectId: "s", kind: "emptyContent", severity: "warning" },
    ]);
  });

  it("does not fire on marker content: bound fields are configured even when a row resolves blank", () => {
    expect(computePreflight([text("t", "«batch»")], ctx, "mm")).toEqual([]);
  });

  it("reports hidden-char-only content as suspiciousChars, not emptyContent", () => {
    // NBSP-only content trims to empty but carries invisible ink: the specific
    // 'NBSP x2' diagnostic must win over the generic 'field is empty'.
    expect(computePreflight([text("t", "  ")], ctx, "mm")).toEqual([
      { objectId: "t", kind: "suspiciousChars", severity: "warning", detail: "NBSP x2" },
    ]);
  });

  it("does not fire on types without a content field", () => {
    expect(computePreflight([box("b", 10, 10, 50, 50)], ctx, "mm")).toEqual([]);
  });
});

describe("unknownType producer", () => {
  it("flags a leaf whose type is not in the registry", () => {
    const leaf = {
      id: "u",
      type: "not-a-real-type",
      x: 10,
      y: 10,
      rotation: 0,
      props: {},
    } as unknown as LeafObject;
    expect(computePreflight([leaf], ctx, "mm")).toEqual([
      { objectId: "u", kind: "unknownType", severity: "error" },
    ]);
  });
});

describe("suppressPristineEmpty", () => {
  const empty = (id: string): PreflightFinding => ({ objectId: id, kind: "emptyContent", severity: "warning" });
  const outside = (id: string): PreflightFinding => ({ objectId: id, kind: "offLabelOutside", severity: "error" });

  it("drops only emptyContent findings of pristine ids, everything else passes", () => {
    const findings = [empty("a"), outside("a"), empty("b")];
    expect(suppressPristineEmpty(findings, ["a"])).toEqual([outside("a"), empty("b")]);
  });

  it("is the identity when nothing is pristine", () => {
    const findings = [empty("a")];
    expect(suppressPristineEmpty(findings, [])).toBe(findings);
  });
});

describe("per-type producers (registry preflight capability)", () => {
  const textLeaf = (props: object): LeafObject =>
    ({ id: "t", type: "text", x: 0, y: 0, rotation: 0, props } as LabelObject as LeafObject);
  const bar = (moduleWidth: number): LeafObject =>
    ({
      id: "bc", type: "code128", x: 100, y: 100, rotation: 0,
      props: { content: "X", height: 50, moduleWidth, printInterpretation: false, checkDigit: false, rotation: "N" },
    } as LabelObject as LeafObject);

  it("text: a block narrower than one glyph cell flags blockTooNarrow", () => {
    const narrow = getEntry("text")!.preflight!(textLeaf({ content: "X", fontHeight: 30, fontWidth: 0, blockWidth: 2 }), pctx);
    expect(narrow).toEqual([{ kind: "blockTooNarrow" }]);
  });

  it("text: a wide block and a plain (normal) field flag nothing", () => {
    const wide = getEntry("text")!.preflight!(textLeaf({ content: "X", fontHeight: 30, fontWidth: 0, blockWidth: 200 }), pctx);
    const normal = getEntry("text")!.preflight!(textLeaf({ content: "X", fontHeight: 30, fontWidth: 0 }), pctx);
    expect(wide).toEqual([]);
    expect(normal).toEqual([]);
  });

  it("barcode: a module below the min X-dimension flags barcodeTooSmall", () => {
    // moduleWidth 1 @ 8 dpmm = 0.125 mm < 0.25 mm.
    const small = getEntry("code128")!.preflight!(bar(1), pctx);
    expect(small).toEqual([{ kind: "barcodeTooSmall", detail: "0.13 mm (min 0.25 mm)" }]);
  });

  it("barcode: a module at/above the min X-dimension flags nothing", () => {
    // moduleWidth 2 @ 8 dpmm = 0.25 mm.
    expect(getEntry("code128")!.preflight!(bar(2), pctx)).toEqual([]);
  });

  it("computePreflight stamps objectId + severity from a producer finding", () => {
    expect(computePreflight([bar(1)], ctx, "mm")).toContainEqual({
      objectId: "bc", kind: "barcodeTooSmall", severity: "warning", detail: "0.13 mm (min 0.25 mm)",
    });
  });

  it("2D: a QR magnification below the min cell size flags barcodeTooSmall", () => {
    const qr = (magnification: number): LeafObject =>
      ({ id: "q", type: "qrcode", x: 0, y: 0, rotation: 0,
         props: { content: "x", magnification, errorCorrection: "Q", model: 2, rotation: "N" } } as LabelObject as LeafObject);
    // magnification 1 @ 8 dpmm = 0.125 mm < 0.25; magnification 2 = 0.25 mm (ok).
    expect(getEntry("qrcode")!.preflight!(qr(1), pctx)).toEqual([
      { kind: "barcodeTooSmall", detail: "0.13 mm (min 0.25 mm)" },
    ]);
    expect(getEntry("qrcode")!.preflight!(qr(2), pctx)).toEqual([]);
  });

  it("renders the module detail in the active display unit", () => {
    expect(getEntry("code128")!.preflight!(bar(1), { label, unit: "in" })).toEqual([
      { kind: "barcodeTooSmall", detail: "0.005 in (min 0.010 in)" },
    ]);
    expect(getEntry("code128")!.preflight!(bar(1), { label, unit: "cm" })).toEqual([
      { kind: "barcodeTooSmall", detail: "0.013 cm (min 0.025 cm)" },
    ]);
  });

  it("text: ^FB content wrapping past the line cap flags textOverset", () => {
    const fb = textLeaf({ content: "AAA BBB CCC", fontHeight: 30, fontWidth: 0, blockWidth: 40, blockLines: 1 });
    expect(getEntry("text")!.valuePreflight!(fb, pctx)).toEqual([{ kind: "textOverset" }]);
  });

  it("text: ^TB content taller than the block height flags textOverset", () => {
    const tb = textLeaf({ content: "AAA", fontHeight: 30, fontWidth: 0, blockWidth: 200, blockHeight: 10, textMode: "tb" });
    expect(getEntry("text")!.valuePreflight!(tb, pctx)).toEqual([{ kind: "textOverset" }]);
  });

  it("text: a line break that stacks ^TB content past the block height flags textOverset", () => {
    const tb = textLeaf({ content: "AAA\nBBB", fontHeight: 30, fontWidth: 0, blockWidth: 200, blockHeight: 40, textMode: "tb" });
    expect(getEntry("text")!.valuePreflight!(tb, pctx)).toEqual([{ kind: "textOverset" }]);
  });

  it("text: an empty last line of ^TB content flags nothing, an empty first line flags textOverset", () => {
    const tb = (content: string) => textLeaf({ content, fontHeight: 30, fontWidth: 0, blockWidth: 200, blockHeight: 30, textMode: "tb" });
    expect(getEntry("text")!.valuePreflight!(tb("AAA\n"), pctx)).toEqual([]);
    expect(getEntry("text")!.valuePreflight!(tb("\nAAA"), pctx)).toEqual([{ kind: "textOverset" }]);
  });

  it("text: a last line of ^TB content that prints nothing flags nothing", () => {
    const tb = (content: string) => textLeaf({ content, fontHeight: 21, fontWidth: 0, blockWidth: 200, blockHeight: 30, textMode: "tb", fontId: "H" });
    expect(getEntry("text")!.valuePreflight!(tb("A\nabc"), pctx)).toEqual([]);
    expect(getEntry("text")!.valuePreflight!(tb("abc\nA"), pctx)).toEqual([{ kind: "textOverset" }]);
    expect(getEntry("text")!.valuePreflight!(tb("A\nB"), pctx)).toEqual([{ kind: "textOverset" }]);
  });

  describe("text: the ^FP gap in the wrap of a block", () => {
    const flags = (props: object) =>
      getEntry("text")!.valuePreflight!(textLeaf({ content: "AA AA", fontHeight: 30, fontWidth: 0, blockWidth: 100, blockHeight: 30, textMode: "tb", ...props }), pctx);

    it("wraps a ^TB block by the gap between its characters, under every field direction", () => {
      expect(flags({})).toEqual([]);
      for (const fpDirection of [undefined, "V", "R"]) expect(flags({ fpCharGap: 30, fpDirection })).toEqual([{ kind: "textOverset" }]);
    });

    it("counts the gap behind the last character of a line", () => {
      expect(flags({ blockWidth: 120, fpCharGap: 10 })).toEqual([{ kind: "textOverset" }]);
      expect(flags({ blockWidth: 130, fpCharGap: 10 })).toEqual([]);
    });

    it("takes a gap below zero as none", () => {
      expect(flags({ blockWidth: 70, fpCharGap: -10 })).toEqual([{ kind: "textOverset" }]);
    });

    it("counts no gap into a line of a ^FB block", () => {
      expect(flags({ textMode: undefined, blockHeight: undefined, blockLines: 1, fpCharGap: 30 })).toEqual([]);
    });

    it("counts a character once, whatever it takes in code units, and none the font does not print", () => {
      const tb = { textMode: "tb" as const, blockWidth: 100, fpCharGap: 10 };
      expect(lineGapDots(tb, "😀")).toBe(10);
      expect(lineGapDots(tb, "Ab", "H")).toBe(10);
    });
  });

  it("text: ^TB overset judges device fonts by the snapped pitch", () => {
    // Font G h=84 snaps to 60: three 'MMM' lines stack 180 <= 200, so no
    // overset; the raw pitch (2*105+84 = 294) would falsely warn.
    const tb = textLeaf({ content: "MMM MMM MMM", fontHeight: 84, fontWidth: 0,
      blockWidth: 250, blockHeight: 200, textMode: "tb", fontId: "G" });
    expect(getEntry("text")!.valuePreflight!(tb, pctx)).toEqual([]);
  });

  it("text: ^FB wrap judges device fonts by cell advances, not Font-0 widths", () => {
    // Font A h=20 (mag 2): 6 cells of 12 dots fit blockWidth 80 on one
    // line; the Font-0 table (~90.6 dots) would falsely wrap and warn.
    const fb = textLeaf({ content: "MMMMMM", fontHeight: 20, fontWidth: 0,
      blockWidth: 80, blockLines: 1, fontId: "A" });
    expect(getEntry("text")!.valuePreflight!(fb, pctx)).toEqual([]);
  });

  it("text: a block with room to spare flags nothing", () => {
    const ok = textLeaf({ content: "AAA", fontHeight: 30, fontWidth: 0, blockWidth: 400, blockLines: 5 });
    expect(getEntry("text")!.valuePreflight!(ok, pctx)).toEqual([]);
  });

  it("image: no resolvable bytes flags imageMissing; rawGf resolves", () => {
    const img = (props: object): LeafObject =>
      ({ id: "i", type: "image", x: 0, y: 0, rotation: 0, props } as LabelObject as LeafObject);
    expect(getEntry("image")!.preflight!(img({ imageId: "nope", widthDots: 200, threshold: 128 }), pctx)).toEqual([
      { kind: "imageMissing" },
    ]);
    expect(getEntry("image")!.preflight!(img({ imageId: "nope", widthDots: 200, threshold: 128, rawGf: "^GFA,1,1,1,00" }), pctx)).toEqual([]);
  });
});

describe("computePreflight (suspicious-chars producer)", () => {
  const NBSP = String.fromCharCode(0xa0);
  const dm = (id: string, content: string): LeafObject =>
    ({
      id,
      type: "datamatrix",
      x: 10,
      y: 10,
      rotation: 0,
      props: { content, dimension: 5, quality: 200, rotation: "N", gs1: false },
    }) as LabelObject as LeafObject;

  it("flags NBSP padding smuggled into barcode content", () => {
    const findings = computePreflight([dm("a", "0104" + NBSP + NBSP)], ctx, "mm");
    expect(findings).toContainEqual({
      objectId: "a",
      kind: "suspiciousChars",
      severity: "warning",
      detail: "NBSP x2",
    });
  });

  it("does not flag clean content", () => {
    const findings = computePreflight([dm("a", "01042601194549961726013110")], ctx, "mm");
    expect(findings.some((f) => f.kind === "suspiciousChars")).toBe(false);
  });

  it("is cross-cutting: also flags a plain text leaf, not just barcodes", () => {
    const txt = {
      id: "t",
      type: "text",
      x: 10,
      y: 10,
      rotation: 0,
      props: { content: "Hi" + NBSP, fontHeight: 30, fontWidth: 0, rotation: "N" },
    } as LabelObject as LeafObject;
    const findings = computePreflight([txt], ctx, "mm");
    expect(findings).toContainEqual({
      objectId: "t",
      kind: "suspiciousChars",
      severity: "warning",
      detail: "NBSP x1",
    });
  });

  // GS1 content chains AIs with a structural GS separator (0x1D); it's valid
  // data, not smuggled, so it must not trip the suspicious-chars badge.
  const GS = String.fromCharCode(0x1d);
  const gs1Dm = (content: string): LeafObject =>
    ({
      id: "g",
      type: "datamatrix",
      x: 10,
      y: 10,
      rotation: 0,
      props: { content, dimension: 5, quality: 200, rotation: "N", gs1: true },
    }) as LabelObject as LeafObject;

  it("does not flag the GS separator in GS1 content", () => {
    const findings = computePreflight([gs1Dm("10ABC" + GS + "21XYZ")], ctx, "mm");
    expect(findings.some((f) => f.kind === "suspiciousChars")).toBe(false);
  });

  it("flags a raw ^BC invocation sequence in plain code128 content", () => {
    const bc = (id: string, content: string, extra: object = {}): LeafObject =>
      ({ id, type: "code128", x: 10, y: 10, rotation: 0,
         props: { content, height: 100, moduleWidth: 2, printInterpretation: false,
                  printInterpretationAbove: false, checkDigit: false, rotation: "N", ...extra },
       } as LabelObject as LeafObject);
    // `>5` is emitted verbatim (escaping would corrupt imported streams) and
    // the firmware reads a CODE C switch, so the user must see the trade.
    const findings = computePreflight([bc("a", "A>5B")], ctx, "mm");
    const f = findings.find((x) => x.kind === "suspiciousChars");
    expect(f?.detail).toContain('">5"');
    // Escaped/plain `>` forms, GS1 mode, serial and other types stay quiet.
    expect(computePreflight([bc("b", "A>B")], ctx, "mm")
      .some((x) => x.kind === "suspiciousChars")).toBe(false);
    expect(computePreflight([bc("c", "10A>5B", { gs1: true })], ctx, "mm")
      .some((x) => x.kind === "suspiciousChars")).toBe(false);
    expect(computePreflight([bc("d", "A>5B", { serial: { start: 1 } })], ctx, "mm")
      .some((x) => x.kind === "suspiciousChars")).toBe(false);

    // Control bytes (chips or raw) alongside another marker keep the lossy
    // ^FH path (emitter gate), so the drop must badge; an encodable
    // chips-only or raw-byte field stays quiet.
    const chipTemplate = computePreflight([bc("e", "A«ctrl:TAB»B«sku»")], ctx, "mm")
      .find((x) => x.kind === "suspiciousChars");
    expect(chipTemplate?.detail).toContain("control bytes");
    expect(computePreflight([bc("f", "A«ctrl:TAB»B")], ctx, "mm")
      .some((x) => x.kind === "suspiciousChars")).toBe(false);
    // A byte beside a character no subset carries loses the invocation plan
    // and falls to ^FH: badge that too, chip or raw alike.
    const chipUnencodable = computePreflight([bc("g", "Ä«ctrl:TAB»B")], ctx, "mm")
      .find((x) => x.kind === "suspiciousChars");
    expect(chipUnencodable?.detail).toContain("cannot encode");
    const rawUnencodable = computePreflight([bc("h", "Ä\tB")], ctx, "mm")
      .find((x) => x.kind === "suspiciousChars");
    expect(rawUnencodable?.detail).toContain("cannot encode");
    // Whole-field content the invocation form protects stays quiet: `>`
    // sequences encode as symbol values, they are never read as invocations.
    expect(computePreflight([bc("i", "A>8\tB")], ctx, "mm")
      .some((x) => x.detail?.includes("invocation"))).toBe(false);
    // DEL ships as a raw byte on the ^FH path, never a drop warning.
    expect(computePreflight([bc("j", "A\x7FB«sku»")], ctx, "mm")
      .some((x) => x.detail?.includes("dropped"))).toBe(false);
  });

  it("still flags a control char in a non-GS1 field", () => {
    const findings = computePreflight([dm("a", "10ABC" + GS + "21XYZ")], ctx, "mm");
    expect(findings.some((f) => f.kind === "suspiciousChars")).toBe(true);
  });

  it("warns when static GS1 content does not segment", () => {
    const c128gs1 = (content: string): LeafObject =>
      ({ id: "g", type: "code128", x: 0, y: 0, rotation: 0,
         props: { content, height: 100, moduleWidth: 2, printInterpretation: false,
                  printInterpretationAbove: false, checkDigit: false, rotation: "N", gs1: true },
       } as LabelObject as LeafObject);
    const bad = computePreflight([c128gs1("0112345")], ctx, "mm")
      .find((f) => f.kind === "gs1ContentUnparsed");
    expect(bad?.detail).toContain("unparsed");
    expect(computePreflight([c128gs1("0112345678901231")], ctx, "mm")
      .some((f) => f.kind === "gs1ContentUnparsed")).toBe(false);
    // Template content is owned by markerValueFindings.
    expect(computePreflight([c128gs1("01«gtin»")], ctx, "mm")
      .some((f) => f.kind === "gs1ContentUnparsed")).toBe(false);
    // DM excluded: its _1 codec encodes FNC1 positions exactly, nothing ships
    // verbatim there.
    const gs = String.fromCharCode(0x1d);
    const dmGs1 = { id: "d", type: "datamatrix", x: 10, y: 10, rotation: 0,
      props: { content: `0112345${gs}10ABC`, gs1: true, dimension: 20, quality: 200, rotation: "N" },
    } as LabelObject as LeafObject;
    expect(computePreflight([dmGs1], ctx, "mm")
      .some((f) => f.kind === "gs1ContentUnparsed")).toBe(false);
  });

  it("does not flag the GS separator on expanded GS1 DataBar (symbology IS the GS1 flag)", () => {
    const dbar = (symbology: number): LeafObject =>
      ({ id: "r", type: "gs1databar", x: 0, y: 0, rotation: 0,
         props: { content: "10ABC" + GS + "21XYZ", symbology, magnification: 3, rotation: "N" },
       } as unknown as LeafObject);
    expect(computePreflight([dbar(6)], ctx, "mm")
      .some((f) => f.kind === "suspiciousChars")).toBe(false);
    // Non-expanded variants carry a plain GTIN; a GS there IS suspicious.
    expect(computePreflight([dbar(1)], ctx, "mm")
      .some((f) => f.kind === "suspiciousChars")).toBe(true);
  });

  // The mode 2/3 carrier message is GS-delimited by spec; requiring the
  // separator and warning about it at the same time would be contradictory.
  const maxi = (mode: number, content: string): LeafObject =>
    ({ id: "m", type: "maxicode", x: 0, y: 0, rotation: 0, props: { mode, content } }) as LabelObject as LeafObject;

  it("does not flag the GS separator in a MaxiCode carrier message", () => {
    const findings = computePreflight([maxi(2, "12345" + GS + "840" + GS + "001")], ctx, "mm");
    expect(findings.some((f) => f.kind === "suspiciousChars")).toBe(false);
  });

  it("still flags GS in a mode 4 MaxiCode (plain data, no carrier message)", () => {
    const findings = computePreflight([maxi(4, "AB" + GS + "CD")], ctx, "mm");
    expect(findings.some((f) => f.kind === "suspiciousChars")).toBe(true);
  });

  it("still flags GS in a mode 5 MaxiCode (EEC data has no carrier message)", () => {
    // bwip encodes mode 5 with GS successfully, so without this flag a hidden
    // GS would pass both suspiciousChars and renderFailed silently.
    const findings = computePreflight([maxi(5, "AB" + GS + "CD")], ctx, "mm");
    expect(findings.some((f) => f.kind === "suspiciousChars")).toBe(true);
  });
});

describe("markerValueFindings (typed-content marker values)", () => {
  const qr = (id: string, content: string, extra: object = {}): LeafObject =>
    ({ id, type: "qrcode", x: 0, y: 0, rotation: 0,
       props: { content, magnification: 3, errorCorrection: "M", model: 2, rotation: "N", ...extra } } as LabelObject as LeafObject);
  const plainText = (id: string, extra: object = {}): LeafObject =>
    ({ id, type: "text", x: 0, y: 100, rotation: 0,
       props: { content: "«ssid»", fontHeight: 30, fontWidth: 0, rotation: "N", reverse: false, ...extra } } as LabelObject as LeafObject);
  const bcPlain = (id: string, extra: object = {}): LeafObject =>
    ({ id, type: "code128", x: 0, y: 200, rotation: 0,
       props: { content: "«ssid»", height: 80, moduleWidth: 2, rotation: "N",
         printInterpretation: false, checkDigit: false, ...extra } } as LabelObject as LeafObject);
  const vars = [{ id: "s", name: "ssid", fnNumber: 1, defaultValue: "A;B" }];
  const deps = { label, variables: vars, dataset: null, columnMapping: null };
  const withDefault = (dv: string) =>
    ({ ...deps, variables: [{ id: "s", name: "ssid", fnNumber: 1, defaultValue: dv }] });
  const sharing = <D extends { label: PageLabel }>(given: D): D => ({ ...given, label: { ...given.label, storedFormatPath: "E:LBL.ZPL" } });
  const conflictOn = (fs: ReturnType<typeof markerValueFindings>) =>
    fs.filter((f) => f.detail?.includes("encode it differently")).map((f) => f.objectId);

  it("warns about an unsafe link value on every carrier, an Aztec included", () => {
    const lot = { ...deps, variables: [{ id: "l", name: "lot", fnNumber: 1, defaultValue: "A/B?C" }] };
    const link = "https://id.gs1.org/01/09506000134352/10/«lot»";
    const aztec = { ...qr("a", link), type: "aztec" } as LeafObject;
    for (const leaf of [qr("a", link), aztec]) {
      expect(markerValueFindings([leaf], lot)).toEqual([
        { objectId: "a", kind: "markerValueUnsafe", severity: "warning", detail: "ais: / ?" },
      ]);
    }
  });

  it("keeps a field's finding when another variable changes", () => {
    const leaf = qr("a", "WIFI:T:WPA;S:«ssid»;;");
    const other = { id: "o", name: "other", fnNumber: 2, defaultValue: "x" };
    const [first] = markerValueFindings([leaf], { ...deps, variables: [...vars, other] });
    const [second] = markerValueFindings([leaf], { ...deps, variables: [{ ...vars[0]! }, { ...other, defaultValue: "y" }] });
    expect(first).toBeDefined();
    expect(second).toBe(first);
  });

  it("recomputes a field when a variable named in its decoded payload changes", () => {
    const leaf = qr("a", "mailto:x@y?subject=«a+b»");
    const named = { id: "p", name: "a+b", fnNumber: 1, defaultValue: "ok" };
    const read = (defaultValue: string) => ({ ...deps, variables: [named, { id: "r", name: "a b", fnNumber: 2, defaultValue }] });
    expect(markerValueFindings([leaf], read("%"))).toHaveLength(1);
    expect(markerValueFindings([leaf], read("ok"))).toEqual([]);
  });

  it("recomputes a field when its own variable's default changes", () => {
    const leaf = qr("a", "WIFI:T:WPA;S:«ssid»;;");
    expect(markerValueFindings([leaf], deps)).toHaveLength(1);
    expect(markerValueFindings([leaf], withDefault("AB"))).toEqual([]);
  });

  it("flags a WiFi payload whose marker default carries a structural char", () => {
    const out = markerValueFindings([qr("a", "WIFI:T:WPA;S:«ssid»;;")], deps);
    expect(out).toEqual([
      { objectId: "a", kind: "markerValueUnsafe", severity: "warning", detail: "ssid: ;" },
    ]);
  });

  it("flags a dirty CSV cell after a re-import even when the default is clean", () => {
    const clean = [{ id: "s", name: "ssid", fnNumber: 1, defaultValue: "SafeNet" }];
    const dataset = { headers: ["net"], rows: [["A;B"]] };
    const columnMapping = { bindings: { s: "net" }, headerSnapshot: ["net"] };
    const out = markerValueFindings([qr("a", "WIFI:T:WPA;S:«ssid»;;")], { label, variables: clean, dataset, columnMapping });
    expect(out).toHaveLength(1);
  });

  it("warns when a single-bind QR and a text field share a slot", () => {
    const shared = markerValueFindings([qr("a", "«ssid»"), plainText("t")], sharing(deps));
    expect(shared.some((f) => f.objectId === "a" && f.kind === "markerValueUnsafe")).toBe(true);
    expect(conflictOn(markerValueFindings([qr("a", "«ssid»")], sharing(deps)))).toEqual([]);
  });

  it("warns when two QRs disagree on the slot encoding (different EC)", () => {
    const out = markerValueFindings([qr("a", "«ssid»"), qr("b", "«ssid»", { errorCorrection: "L" })], sharing(deps));
    expect(out.some((f) => f.kind === "markerValueUnsafe")).toBe(true);
  });

  it("stays quiet for a rotated QR: it emits ^GFA and claims no slot", () => {
    const out = markerValueFindings([qr("a", "«ssid»", { rotation: "R" }), plainText("t")], sharing(deps));
    expect(out.some((f) => f.kind === "markerValueUnsafe")).toBe(false);
  });

  it("warns for a rotated QR whose empty default falls back to ^BQ+^FN", () => {
    const out = markerValueFindings([qr("rot", "«ssid»", { rotation: "R" }), plainText("t")], sharing(withDefault("")));
    expect(conflictOn(out)).toContain("rot");
  });

  it("stays quiet for a template QR sharing its slot (the slot stays raw)", () => {
    const out = markerValueFindings([qr("a", "WIFI:T:WPA;S:«ssid»;;"), plainText("t")], deps);
    expect(conflictOn(out)).toEqual([]);
  });

  it("warns when a single-bind QR and a plain ^BC share a slot", () => {
    const out = markerValueFindings([qr("a", "«ssid»"), bcPlain("c")], sharing(deps));
    expect(out.some((f) => f.objectId === "a" && f.kind === "markerValueUnsafe")).toBe(true);
  });

  it("blames only leaves that consume the conflicted slot", () => {
    // 'rot' ships as ^GFA; the real conflict is between 'n' and 't'.
    const out = markerValueFindings(
      [qr("rot", "«ssid»", { rotation: "R" }), qr("n", "«ssid»", { errorCorrection: "L" }), plainText("t")],
      sharing(withDefault("W")));
    expect(conflictOn(out).sort()).toEqual(["n", "t"]);
  });

  it("catches a row-dependent conflict the defaults hide (^FB escape on a CSV row)", () => {
    const fb = plainText("f", { blockWidth: 200 });
    const columnMapping = { bindings: { s: "net" }, headerSnapshot: ["net"] };
    const row = (cell: string) => ({
      label, variables: [{ id: "s", name: "ssid", fnNumber: 1, defaultValue: "safe" }], columnMapping,
      dataset: { headers: ["net"], rows: [[cell]] } });
    expect(conflictOn(markerValueFindings([fb, plainText("t")], sharing(row("a\nb"))))).not.toEqual([]);
    // A clean row encodes to itself on both sides.
    expect(conflictOn(markerValueFindings([fb, plainText("t")], sharing(row("also safe"))))).toEqual([]);
  });

  it("no encoding conflict for a shared plain ^BC: the emit degrades it to raw", () => {
    const out = markerValueFindings([bcPlain("c"), plainText("t")], sharing(withDefault("a\x1db")));
    expect(conflictOn(out)).toEqual([]);
  });

  it("warns when the degraded ^BC resolves a chip the text ships literally", () => {
    const out = markerValueFindings([bcPlain("c"), plainText("t")], sharing(withDefault("a«ctrl:GS»b")));
    expect(conflictOn(out).sort()).toEqual(["c", "t"]);
  });

  it("stays quiet on a chip-only difference both consumers ship literally", () => {
    const out = markerValueFindings([plainText("f", { blockWidth: 200 }), plainText("t")], sharing(withDefault("a«ctrl:LF»b")));
    expect(conflictOn(out)).toEqual([]);
  });

  it("same-carrier lone bind and template are emit-coordinated: quiet", () => {
    const out = markerValueFindings([bcPlain("c"), bcPlain("c2", { content: "PRE«ssid»" })], withDefault("A>B"));
    expect(conflictOn(out)).toEqual([]);
  });

  it("a serial field emits ^SN, not ^FN: no phantom conflict", () => {
    const serial = bcPlain("s", { serial: { start: 1, increment: 1, leadingZeros: true } });
    const out = markerValueFindings([serial, qr("q", "«ssid»")], sharing(deps));
    expect(conflictOn(out)).toEqual([]);
  });

  it("an unregistered type consumes no slot", () => {
    const ghost = { id: "z", type: "doesnotexist", x: 0, y: 0, rotation: 0,
      props: { content: "«ssid»" } } as unknown as LeafObject;
    const out = markerValueFindings([qr("a", "«ssid»"), ghost], sharing(deps));
    expect(conflictOn(out)).toEqual([]);
  });

  it("stays quiet for text payloads and marker-free content", () => {
    expect(markerValueFindings([qr("a", "hello «ssid»")], deps)).toEqual([]);
    expect(markerValueFindings([qr("b", "WIFI:T:WPA;S:literal;;")], deps)).toEqual([]);
  });

  it("flags a row whose empty cell blanks a required field (incomplete payload)", () => {
    const clean = [{ id: "s", name: "ssid", fnNumber: 1, defaultValue: "SafeNet" }];
    const dataset = { headers: ["net"], rows: [["ok"], [""]] };
    const columnMapping = { bindings: { s: "net" }, headerSnapshot: ["net"] };
    const out = markerValueFindings([qr("a", "WIFI:T:WPA;S:«ssid»;;")], { label, variables: clean, dataset, columnMapping });
    expect(out).toEqual([
      { objectId: "a", kind: "markerValueUnsafe", severity: "warning", detail: "incomplete rows: 2" },
    ]);
  });

  it("flags an empty default when no CSV is bound (defaults print)", () => {
    const empty = [{ id: "s", name: "ssid", fnNumber: 1, defaultValue: "" }];
    const out = markerValueFindings([qr("a", "WIFI:T:WPA;S:«ssid»;;")], { label, variables: empty, dataset: null, columnMapping: null });
    expect(out).toEqual([
      { objectId: "a", kind: "markerValueUnsafe", severity: "warning", detail: "incomplete with defaults" },
      { objectId: "a", kind: "embedSlotEmpty", severity: "warning", detail: "ssid" },
    ]);
  });

  const bc = (id: string, content: string): LeafObject =>
    ({ id, type: "code128", x: 0, y: 0, rotation: 0,
       props: { content, gs1: true, height: 100, moduleWidth: 2, printInterpretation: false, checkDigit: false, rotation: "N" } } as LabelObject as LeafObject);
  const gtin14 = "09501101530003";

  it("flags a GS1 template whose variable widths no longer parse (raw-fallback emit)", () => {
    const fits = [{ id: "g", name: "gtin", fnNumber: 1, defaultValue: gtin14 }];
    const short = [{ id: "g", name: "gtin", fnNumber: 1, defaultValue: "123" }];
    expect(markerValueFindings([bc("a", "01«gtin»")], { label, variables: fits, dataset: null, columnMapping: null })).toEqual([]);
    expect(markerValueFindings([bc("b", "01«gtin»")], { label, variables: short, dataset: null, columnMapping: null })).toEqual([
      { objectId: "b", kind: "gs1ValueInvalid", severity: "warning", detail: "defaults: (01) exactLength" },
    ]);
    expect(markerValueFindings([bc("d", "01«gtin»95")], { label, variables: short, dataset: null, columnMapping: null })).toEqual([
      { objectId: "d", kind: "gs1ValueInvalid", severity: "warning", detail: "variable widths no longer fit the AI structure" },
    ]);
    // Single-bind lone marker is the encode badge's job, not this check's.
    expect(markerValueFindings([bc("c", "«gtin»")], { label, variables: short, dataset: null, columnMapping: null })).toEqual([]);
  });

  it("flags CSV rows whose substitution breaks an AI (length or charset), by row number", () => {
    const gvars = [{ id: "g", name: "gtin", fnNumber: 1, defaultValue: gtin14 }];
    // Variable-length AI (10): row 2 empty (real error per-row), row 3 fine.
    const lvars = [{ id: "l", name: "lot", fnNumber: 1, defaultValue: "AB12" }];
    const dataset = { headers: ["lot"], rows: [["OK1"], [""], ["OK2"]] };
    const columnMapping = { bindings: { l: "lot" }, headerSnapshot: ["lot"] };
    const out = markerValueFindings([bc("a", "10«lot»")], { label, variables: lvars, dataset, columnMapping });
    expect(out).toEqual([
      { objectId: "a", kind: "gs1ValueInvalid", severity: "warning", detail: "row 2: (10) empty" },
    ]);
    // Fixed AI: a row with wrong width flags exactLength for that row.
    const gDataset = { headers: ["ean"], rows: [[gtin14], ["1234"]] };
    const gMapping = { bindings: { g: "ean" }, headerSnapshot: ["ean"] };
    const out2 = markerValueFindings([bc("b", "01«gtin»")], { label, variables: gvars, dataset: gDataset, columnMapping: gMapping });
    expect(out2).toEqual([
      { objectId: "b", kind: "gs1ValueInvalid", severity: "warning", detail: "row 2: (01) exactLength" },
    ]);
  });

  it("validates every row of a SINGLE-BIND GS1 field (encode badge covers only the active row)", () => {
    const gvars = [{ id: "g", name: "gtin", fnNumber: 1, defaultValue: "0109501101530003" }];
    const dataset = { headers: ["pay"], rows: [["0109501101530003"], ["01123"]] };
    const columnMapping = { bindings: { g: "pay" }, headerSnapshot: ["pay"] };
    const out = markerValueFindings([bc("a", "«gtin»")], { label, variables: gvars, dataset, columnMapping });
    expect(out).toEqual([
      { objectId: "a", kind: "gs1ValueInvalid", severity: "warning", detail: "row 2: does not parse as GS1" },
    ]);
    const clean = markerValueFindings([bc("b", "«gtin»")], { label, variables: gvars, dataset: null, columnMapping: null });
    expect(clean).toEqual([]);
  });

  it("flags block-control chars in the values a ^TB/^FB text field reads where another field holds the slot with the value unchanged", () => {
    const txt = (id: string, content: string, extra: object): LeafObject =>
      ({ id, type: "text", x: 0, y: 0, rotation: 0,
         props: { content, fontHeight: 30, fontWidth: 0, rotation: "N", ...extra } } as LabelObject as LeafObject);
    const tbDirty = [{ id: "v", name: "note", fnNumber: 1, defaultValue: "a<b" }];
    const fbDirty = [{ id: "v", name: "note", fnNumber: 1, defaultValue: "a\\b" }];
    const deps0 = (variables: typeof tbDirty) => ({ label, variables, dataset: null, columnMapping: null });
    // A plain text holds the slot as typed.
    const holder = txt("p", "«note»", {});
    expect(markerValueFindings([txt("a", "x«note»y", { textMode: "tb", blockWidth: 200 }), holder], deps0(tbDirty))).toEqual([
      { objectId: "a", kind: "markerValueUnsafe", severity: "warning", detail: '"<" in note breaks the ^TB block' },
    ]);
    expect(markerValueFindings([txt("b", "x«note»y", { textMode: "fb", blockWidth: 200 }), holder], deps0(fbDirty))).toEqual([
      { objectId: "b", kind: "markerValueUnsafe", severity: "warning", detail: '"\\" in note breaks the ^FB block' },
    ]);
    // A block that reads its slot alone gets the value in its own form.
    expect(markerValueFindings([txt("e", "x«note»y", { textMode: "tb", blockWidth: 200 })], deps0(tbDirty))).toEqual([]);
    // A plain text reads no `<` as its own, and a block alone on its slot writes its value through fdForm.
    expect(markerValueFindings([txt("c", "x«note»y", {})], deps0(tbDirty))).toEqual([]);
    expect(markerValueFindings([txt("d", "«note»", { textMode: "tb", blockWidth: 200 })], deps0(tbDirty))).toEqual([]);
  });

  it("flags the ^BX escape char in substituted values for GS1 DataMatrix only", () => {
    const dm = (id: string, content: string): LeafObject =>
      ({ id, type: "datamatrix", x: 0, y: 0, rotation: 0,
         props: { content, gs1: true, dimension: 20, quality: 200, rotation: "N" } } as LabelObject as LeafObject);
    const dirty = [{ id: "l", name: "lot", fnNumber: 1, defaultValue: "LOT_1" }];
    expect(markerValueFindings([dm("a", "10«lot»")], { label, variables: dirty, dataset: null, columnMapping: null })).toEqual([
      { objectId: "a", kind: "gs1ValueInvalid", severity: "warning", detail: 'defaults: (10) "_" collides with the ^BX escape character' },
    ]);
    const clean = [{ id: "l", name: "lot", fnNumber: 1, defaultValue: "LOT1" }];
    expect(markerValueFindings([dm("b", "10«lot»")], { label, variables: clean, dataset: null, columnMapping: null })).toEqual([]);
    // GS1-128 has no ^BX escape char; underscore values are fine there.
    expect(markerValueFindings([bc("c", "10«lot»")], { label, variables: dirty, dataset: null, columnMapping: null })).toEqual([]);
    // Single-bind runs through the carrier transform (doubling), so no finding.
    expect(markerValueFindings([dm("d", "«lot»")], { label, variables: dirty, dataset: null, columnMapping: null })).toEqual([]);
  });

  it("validates the defaults' charset when no CSV is bound", () => {
    // Same length as a valid lot but with a char outside CSET 82 would be a
    // charset error; here an empty default in a variable AI is runtime-legal
    // at authoring but prints empty, so the defaults row flags it.
    const empty = [{ id: "l", name: "lot", fnNumber: 1, defaultValue: "" }];
    const out = markerValueFindings([bc("a", "10«lot»")], { label, variables: empty, dataset: null, columnMapping: null });
    expect(out).toEqual([
      { objectId: "a", kind: "gs1ValueInvalid", severity: "warning", detail: "defaults: (10) empty" },
      { objectId: "a", kind: "embedSlotEmpty", severity: "warning", detail: "lot" },
    ]);
  });
});

describe("markerValueFindings (mode-D shared ^FN slot)", () => {
  const code128 = (id: string, content: string, gs1: boolean): LeafObject =>
    ({ id, type: "code128", x: 0, y: 0, rotation: 0,
       props: { content, height: 100, moduleWidth: 2, printInterpretation: false,
                printInterpretationAbove: false, checkDigit: false, rotation: "N", gs1 } } as LabelObject as LeafObject);
  const text = (id: string, content: string): LeafObject =>
    ({ id, type: "text", x: 0, y: 0, rotation: 0,
       props: { content, fontHeight: 30, fontWidth: 0, rotation: "N" } } as LabelObject as LeafObject);
  const vars = [{ id: "v", name: "batch", fnNumber: 1, defaultValue: "A>B" }];
  const deps = { label, variables: vars, dataset: null, columnMapping: null };
  const gs1Content = "0104012345678901" + "10«batch»";

  it("warns when a > value feeds a slot shared with a non-GS1 field", () => {
    const out = markerValueFindings(
      [code128("c", gs1Content, true), text("t", "lot «batch» end")], deps);
    expect(out).toEqual([
      { objectId: "c", kind: "markerValueUnsafe", severity: "warning",
        detail: '">" in batch prints as an invocation code (slot shared with a non-GS1 field)' },
    ]);
  });

  it("stays quiet for an exclusive slot (the emit escape handles it)", () => {
    expect(markerValueFindings([code128("c", gs1Content, true)], deps)).toEqual([]);
  });

  it("stays quiet for a shared slot without > in any printing value", () => {
    const clean = [{ id: "v", name: "batch", fnNumber: 1, defaultValue: "LOT7" }];
    const out = markerValueFindings(
      [code128("c", gs1Content, true), text("t", "lot «batch» end")],
      { label, variables: clean, dataset: null, columnMapping: null });
    expect(out).toEqual([]);
  });

  it("warns on the plain-^BC twin: >/^/~ in a slot shared with a text field", () => {
    const dirty = [{ id: "v", name: "batch", fnNumber: 1, defaultValue: "X^Y" }];
    const out = markerValueFindings(
      [code128("c", "A«batch»B", false), text("t", "lot «batch» end")],
      { label, variables: dirty, dataset: null, columnMapping: null });
    expect(out).toEqual([
      { objectId: "c", kind: "markerValueUnsafe", severity: "warning",
        detail: '">", "^" or "~" in batch corrupts the symbol (shared ^FN slot emits unescaped)' },
    ]);
    // Exclusive slot: the header escape handles it, no warning.
    expect(markerValueFindings(
      [code128("c", "A«batch»B", false)],
      { label, variables: dirty, dataset: null, columnMapping: null })).toEqual([]);
  });

  const besideCrowded = (field: (crowded: string) => LeafObject, other: LeafObject = code128("c", "A«batch»B", false)): string[] => {
    const dirty = [{ id: "v", name: "batch", fnNumber: 1, defaultValue: "X~Y" }];
    const leaves = [other, field(FIELD_EMBED_CHARS.join(""))];
    return markerValueFindings(leaves, { label, variables: dirty, dataset: null, columnMapping: null }).map((f) => `${f.objectId} ${f.kind}`);
  };

  it("stays quiet at a Code 128 beside a field whose data leaves no ^FE character", () => {
    expect(besideCrowded((crowded) => text("t", `${crowded} «batch»`))).toEqual(["t markerArmFailed"]);
  });

  it("warns at a Code 128 beside such a field that kept the character of its source", () => {
    expect(besideCrowded((crowded) => ({ ...text("t", `${crowded} «batch» x-`), embedChar: "-" }))).toEqual(["c markerValueUnsafe", "t markerArmFailed"]);
  });

  it("stays quiet at a QR code bound alone beside a field whose data leaves no ^FE character", () => {
    const qr = { id: "q", type: "qrcode", x: 0, y: 0, rotation: 0, props: { content: "«batch»", magnification: 3, errorCorrection: "M", model: 2, rotation: "N" } } as LabelObject as LeafObject;
    expect(besideCrowded((crowded) => text("t", `${crowded} «batch»`), qr)).toEqual(["t markerArmFailed"]);
  });

  it("flags a > before an invocation char too (unfixable by escaping)", () => {
    // code128PlainFd leaves `>5` alone, but the firmware still reads it as a
    // CODE C switch; the warning must not use the escape delta as its test.
    const dirty = [{ id: "v", name: "batch", fnNumber: 1, defaultValue: "A>5B" }];
    const out = markerValueFindings(
      [code128("c", "A«batch»B", false), text("t", "lot «batch» end")],
      { label, variables: dirty, dataset: null, columnMapping: null });
    expect(out).toHaveLength(1);
    expect(out[0]?.kind).toBe("markerValueUnsafe");
  });

  it("flags control bytes in a template-consumed plain slot, not in a lone bind", () => {
    const dirty = [{ id: "v", name: "batch", fnNumber: 1, defaultValue: "A\tB" }];
    const deps = { label, variables: dirty, dataset: null, columnMapping: null };
    const out = markerValueFindings([code128("c", "X«batch»Y", false)], deps);
    expect(out).toHaveLength(1);
    expect(out[0]?.detail).toContain("control bytes");
    expect(markerValueFindings([code128("c", "«batch»", false)], deps)).toEqual([]);
    const shared = markerValueFindings(
      [code128("c", "«batch»", false), text("t", "L «batch» R")], deps);
    expect(shared.some((f) => f.detail?.includes("control bytes"))).toBe(true);
    // Exclusive lone bind loses too when the value defeats the invocation
    // plan (a byte no subset carries forces the ^FH fallback), whether the
    // byte arrives raw or as a chip marker in the default.
    for (const dv of ["ä\tB", "Ä«ctrl:TAB»B"]) {
      const unencodable = [{ id: "v", name: "batch", fnNumber: 1, defaultValue: dv }];
      const out2 = markerValueFindings(
        [code128("c", "«batch»", false)],
        { label, variables: unencodable, dataset: null, columnMapping: null });
      expect(out2.some((f) => f.detail?.includes("control bytes")), JSON.stringify(dv)).toBe(true);
    }
  });

  it("warns at the field whose data holds every ^FC candidate of a clock", () => {
    // `~` escapes to `>=` on a plain ^BC, so %$*+ plus ~ consume all five
    // date candidates; export then arms no ^FC and ships the marker as text.
    const deps = { label, variables: [], dataset: null, columnMapping: null };
    const out = markerValueFindings([code128("c", "%$*+~Y«clock:m»", false)], deps);
    expect(out.some((f) => f.kind === "markerArmFailed")).toBe(true);
    // One candidate left: quiet.
    expect(markerValueFindings([code128("c", "%$*+Y«clock:m»", false)], deps)
      .some((f) => f.kind === "markerArmFailed")).toBe(false);
    const beside = markerValueFindings(
      [code128("c", "«clock:Y»", false), text("t", "%$*+= «clock:m»")], deps);
    expect(beside.filter((f) => f.kind === "markerArmFailed").map((f) => f.objectId)).toEqual(["t"]);
    // A chips-only payload arms no ^FE: its literals neither exhaust the
    // embed pick nor warn (it exports as a Code 128 invocation).
    const chips = markerValueFindings([code128("c", "#@|%&?!«ctrl:TAB»", false)], deps);
    expect(chips.some((f) => f.kind === "markerArmFailed")).toBe(false);
  });

  it("warns at the mixed field whose own data leaves no ^FE character and at no other field", () => {
    const crowded = FIELD_EMBED_CHARS.join("");
    const out = markerValueFindings([text("a", `${crowded} «batch»`), text("b", "#@|%&?! «batch»")], deps);
    expect(out.filter((f) => f.kind === "markerArmFailed").map((f) => f.objectId)).toEqual(["a"]);
  });

  it("warns at the mixed field whose clocks take the last ^FE characters its data leaves free", () => {
    const rest = FIELD_EMBED_CHARS.filter((c) => !"%{#".includes(c)).join("");
    const out = markerValueFindings([text("a", `${rest} «clock:Y» «clock2:H» «clock3:M» «batch»`), text("b", `${rest} «batch»`)], deps);
    expect(out.filter((f) => f.kind === "markerArmFailed").map((f) => f.objectId)).toEqual(["a"]);
  });

  it("stays quiet at a field that kept a ^FE character from its source", () => {
    const crowded = FIELD_EMBED_CHARS.join("");
    const out = markerValueFindings([{ ...text("a", `${crowded} «batch»`), embedChar: "<" }], deps);
    expect(out.some((f) => f.kind === "markerArmFailed")).toBe(false);
  });

  it("stays quiet at a rotated QR code whose data holds every ^FE character", () => {
    const crowded = FIELD_EMBED_CHARS.join("");
    const rotated = { id: "q", type: "qrcode", x: 0, y: 0, rotation: 0, props: { content: `${crowded} «batch»`, magnification: 3, errorCorrection: "M", model: 2, rotation: "R" } } as LabelObject as LeafObject;
    expect(markerValueFindings([rotated], deps).some((f) => f.kind === "markerArmFailed")).toBe(false);
  });

  it("stays quiet at a field with a clock that names no variable", () => {
    const out = markerValueFindings([text("a", ")]};/.'\"` «clock:Y»")], deps);
    expect(out.some((f) => f.kind === "markerArmFailed")).toBe(false);
  });

  it("stays quiet when the whole-field emit protects the value (plan modes)", () => {
    // Lone bind with encodable C0 plus >5: whole mode encodes everything as
    // invocation symbols, so neither loss channel may fire.
    const dirty = [{ id: "v", name: "batch", fnNumber: 1, defaultValue: "A\t>5B" }];
    const deps = { label, variables: dirty, dataset: null, columnMapping: null };
    expect(markerValueFindings([code128("c", "«batch»", false)], deps)).toEqual([]);
    // The same value on a TEMPLATE consumer loses both ways and must warn.
    const out = markerValueFindings([code128("c", "X«batch»Y", false)], deps);
    expect(out.some((f) => f.detail?.includes("invocation"))).toBe(true);
    expect(out.some((f) => f.detail?.includes("control bytes"))).toBe(true);
  });

  it("flags > before an invocation char in an EXCLUSIVE plain slot", () => {
    // The exclusive-slot escape protects a bare `>`, `^` and `~`, but leaves
    // `>5`/`>8`/`>:` verbatim; the value channel must surface that residue.
    const dirty = [{ id: "v", name: "batch", fnNumber: 1, defaultValue: ">5" }];
    const out = markerValueFindings(
      [code128("c", "A«batch»B", false)],
      { label, variables: dirty, dataset: null, columnMapping: null });
    expect(out).toHaveLength(1);
    expect(out[0]?.detail).toContain("invocation");
    // A bare `>` in an exclusive slot is fully handled by the escape: quiet.
    const safe = [{ id: "v", name: "batch", fnNumber: 1, defaultValue: "A>B" }];
    expect(markerValueFindings(
      [code128("c", "A«batch»B", false)],
      { label, variables: safe, dataset: null, columnMapping: null })).toEqual([]);
  });
});

describe("markerValueFindings (GS1 activity is the entry's own predicate)", () => {
  const br = (symbology: number, content: string): LeafObject =>
    ({ id: "r", type: "gs1databar", x: 0, y: 0, rotation: 0,
       props: { content, symbology, magnification: 3, rotation: "N" },
     } as unknown as LeafObject);

  it("does not GS1-validate a non-expanded DataBar (plain GTIN, no AI structure)", () => {
    // A valid GTIN-13 parsed as an element string would flag "(12) dateMonth".
    const vars = [{ id: "g", name: "gtin", fnNumber: 1, defaultValue: "1234567890128" }];
    const dataset = { headers: ["gtin"], rows: [["1234567890128"]] };
    const columnMapping = { bindings: { g: "gtin" }, headerSnapshot: ["gtin"] };
    expect(markerValueFindings([br(1, "«gtin»")], { label, variables: vars, dataset, columnMapping })
      .filter((f) => f.kind === "gs1ValueInvalid")).toEqual([]);
    expect(markerValueFindings([br(1, "0«gtin»")], { label, variables: vars, dataset: null, columnMapping: null })
      .filter((f) => f.kind === "gs1ValueInvalid")).toEqual([]);
  });

  it("still GS1-validates the expanded variants", () => {
    const dirty = [{ id: "b", name: "batch", fnNumber: 1, defaultValue: "" }];
    expect(markerValueFindings([br(6, "10«batch»")], { label, variables: dirty, dataset: null, columnMapping: null })
      .some((f) => f.kind === "gs1ValueInvalid")).toBe(true);
  });
});

describe("barcode quiet zone", () => {
  // Bars 300 dots long with a 2-dot module.
  const code128At = (x: number, y: number, rotation = "N", type = "code128", content = "12345678"): LeafObject =>
    ({
      id: "bc", type, x, y, rotation: 0,
      props: { content, height: 80, moduleWidth: 2, printInterpretation: false, checkDigit: false, rotation },
    } as LabelObject as LeafObject);
  const measuredCtx = (leaf: LeafObject, l: PageLabel = label): ObjectBoundsCtx => {
    const { rotation, height } = leaf.props as { rotation: string; height: number };
    const upright = rotation === "R" || rotation === "B";
    return { label: l, measured: new Map([["bc", upright ? { width: height, height: 300 } : { width: 300, height }]]) };
  };
  const find = (leaf: LeafObject, kind: string, l: PageLabel = label) =>
    computePreflight([leaf], measuredCtx(leaf, l), "mm").find((f) => f.kind === kind);

  it("warns when the code sits on the left edge of the label", () => {
    expect(find(code128At(0, 100), "barcodeQuietZone")).toEqual({
      objectId: "bc", kind: "barcodeQuietZone", severity: "warning", detail: "left 0 modules (min 10)",
    });
  });

  it("is quiet with 10 modules or more on each side", () => {
    expect(computePreflight([code128At(40, 100)], measuredCtx(code128At(40, 100)), "mm")).toEqual([]);
    expect(computePreflight([code128At(20, 100)], measuredCtx(code128At(20, 100)), "mm")).toEqual([]);
    expect(computePreflight([code128At(480, 100)], measuredCtx(code128At(480, 100)), "mm")).toEqual([]);
  });

  it("measures at the whole dot the origin rounds to", () => {
    expect(find(code128At(19.6, 100), "barcodeQuietZone")).toBeUndefined();
    expect(find(code128At(19.4, 100), "barcodeQuietZone")?.detail).toBe("left 9.5 modules (min 10)");
    expect(find(code128At(480.5, 100), "barcodeQuietZone")?.detail).toBe("right 9.5 modules (min 10)");
    expect(find(code128At(100, 80.5, "R"), "barcodeQuietZone")?.detail).toBe("bottom 9.5 modules (min 10)");
  });

  it("warns on the right edge too", () => {
    // 6 dots = 3 modules between the bars and the 800-dot edge.
    expect(find(code128At(800 - 300 - 6, 100), "barcodeQuietZone")?.detail).toBe("right 3 modules (min 10)");
  });

  it("measures top and bottom once the code is rotated", () => {
    expect(find(code128At(100, 0, "R"), "barcodeQuietZone")?.detail).toBe("top 0 modules (min 10)");
    expect(find(code128At(100, 90, "B"), "barcodeQuietZone")?.detail).toBe("bottom 5 modules (min 10)");
    expect(find(code128At(0, 50, "R"), "barcodeQuietZone")).toBeUndefined();
    expect(find(code128At(0, 100, "I"), "barcodeQuietZone")?.detail).toBe("left 0 modules (min 10)");
  });

  it("measures against the label the code sits on, across a liner", () => {
    // 100 mm in two with a gap of 4 mm: labels of 384 dots at 0 and 416.
    const row = { ...label, labelsAcross: { count: 2, gapMm: 4 } };
    expect(find(code128At(420, 100), "barcodeQuietZone", row)?.detail).toBe("left 2 modules (min 10)");
    expect(find(code128At(440, 100), "barcodeQuietZone", row)).toBeUndefined();
  });

  it("measures from the bars when the HRI is wider", () => {
    // Bars 80 dots wide, HRI 120 wide and centred: the box starts 20 dots left of the bars.
    const withHri = (x: number): LeafObject =>
      ({ ...code128At(x, 100), props: { ...code128At(x, 100).props, printInterpretation: true } } as LeafObject);
    const hriCtx: ObjectBoundsCtx = {
      label,
      measured: new Map([["bc", { width: 120, height: 40, uprightBarWDots: 80, uprightBarHDots: 20, barLeftDots: 20 }]]),
    };
    const qz = (x: number) => computePreflight([withHri(x)], hriCtx, "mm").find((f) => f.kind === "barcodeQuietZone");
    expect(qz(20)).toBeUndefined();
    expect(qz(18)?.detail).toBe("left 9 modules (min 10)");
  });

  it("checks a code of spaces, which prints bars", () => {
    expect(find(code128At(0, 100, "N", "code128", " "), "barcodeQuietZone")?.detail).toBe("left 0 modules (min 10)");
  });

  it("leaves out a code measured from sample bars and a code with an estimated box", () => {
    const sampled: ObjectBoundsCtx = { label, measured: new Map([["bc", { width: 300, height: 80, sample: true }]]) };
    for (const content of ["", "12345678"]) {
      const findings = computePreflight([code128At(0, 100, "N", "code128", content)], sampled, "mm");
      expect(findings.find((f) => f.kind === "barcodeQuietZone")).toBeUndefined();
    }
    const unmeasured = computePreflight([code128At(0, 100)], { label }, "mm");
    expect(unmeasured.find((f) => f.kind === "barcodeQuietZone")).toBeUndefined();
  });

  it("leaves a symbology without the rule alone", () => {
    expect(find(code128At(0, 100, "N", "code39"), "barcodeQuietZone")).toBeUndefined();
    expect(find(code128At(0, 100, "N", "interleaved2of5"), "barcodeQuietZone")).toBeUndefined();
  });

  it("checks an Interleaved 2 of 5 in ITF-14 mode", () => {
    const plain = code128At(0, 100, "N", "interleaved2of5", "15400141288763");
    const itf14 = { ...plain, props: { ...plain.props, itf14: true } } as LeafObject;
    expect(find(itf14, "barcodeQuietZone")?.detail).toBe("left 0 modules (min 10)");
  });
});
