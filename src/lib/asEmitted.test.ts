import { describe, expect, it } from "vitest";
import { asEmitted, ObjectRegistry, type LeafObject, type LeafType } from "@zplab/core/registry";
import { generateZPL } from "@zplab/core/lib/zplGenerator";
import { resolveForMeasure } from "@zplab/core/lib/barcodeDims";
import { barcodeEncodeFindingsCore, resolveForPreview } from "@zplab/core/lib/barcodeEncodePreflight";
import { getObjectStringContent } from "@zplab/core/lib/variableBinding";
import type { LabelConfig, PageLabel } from "@zplab/core/types/LabelConfig";
import { buildPreviewZpl } from "./printPreview";

const label: LabelConfig = { widthMm: 100, heightMm: 50, dpmm: 8 };
const serial = { increment: 1, zplMode: "SN" };
const code128 = (content: string, extra: object = {}): LeafObject =>
  ({
    id: "bc", type: "code128", x: 10, y: 10, rotation: 0,
    props: { content, height: 80, moduleWidth: 2, printInterpretation: false, checkDigit: false, rotation: "N", ...extra },
  }) as unknown as LeafObject;
const text = (content: string, extra: object = {}): LeafObject =>
  ({ id: "t", type: "text", x: 10, y: 10, rotation: 0, props: { content, fontHeight: 30, fontWidth: 0, rotation: "N", ...extra } }) as unknown as LeafObject;

describe("asEmitted", () => {
  it.each([
    ["a serial barcode", code128("A B-1", { serial }), "^SNAB1,1,Y"],
    ["a serial text", text("A B-1", { serial }), "^SNAB1,1,Y"],
  ])("gives %s the seed the generator writes", (_case, leaf, written) => {
    expect(generateZPL(label, [leaf])).toContain(written);
    expect(getObjectStringContent(asEmitted(leaf))).toBe("AB1");
  });

  it("leaves a non-serial field and a GS1 field alone", () => {
    const plain = code128("A B-1");
    const gs1 = code128("(10)A B", { serial, gs1: true });
    expect(asEmitted(plain)).toBe(plain);
    expect(asEmitted(gs1)).toBe(gs1);
    expect(generateZPL(label, [gs1])).not.toContain("^SN");
  });
});

describe("asEmitted across the registry", () => {
  const seedIn = (zpl: string) => (/\^SN([^,]*),/.exec(zpl) ?? /\^FD([^^]*)\^SF/.exec(zpl))?.[1];
  it.each(Object.keys(ObjectRegistry))("gives %s the seed its emitter writes", (type) => {
    const entry = ObjectRegistry[type as LeafType];
    for (const zplMode of ["SN", "SF"]) {
      for (const content of ["A B", "---", "12"]) {
        const props = { ...(entry.defaultProps as object), content, serial: { increment: 1, zplMode } };
        const leaf = { id: "x", type, x: 10, y: 10, rotation: 0, props } as unknown as LeafObject;
        const written = seedIn(generateZPL(label, [leaf]));
        expect(getObjectStringContent(asEmitted(leaf)), `${zplMode} ${content}`).toBe(written ?? content);
      }
    }
  });
});

describe("a serial seed of spaces", () => {
  const blankSeed = code128(" ", { serial });

  it("measures and encodes a blank seed as empty", () => {
    expect(getObjectStringContent(resolveForMeasure(blankSeed, []))).toBe("");
    expect(getObjectStringContent(resolveForPreview(blankSeed, { variables: [], active: null }))).toBe("");
  });

  it("reports no finding and calls no encoder", () => {
    const findings = barcodeEncodeFindingsCore([blankSeed], { variables: [], active: null }, () => {
      throw new Error("the encoder was asked");
    });
    expect(findings).toEqual([]);
  });

  it("shows the blank sample in the preview overlay", () => {
    const zpl = buildPreviewZpl(label as PageLabel, [blankSeed], [], null, { blankSamples: true });
    expect(zpl).toContain("^SN12345678,1,Y");
  });
});
