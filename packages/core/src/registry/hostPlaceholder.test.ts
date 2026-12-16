import { describe, it, expect } from "vitest";
import { ObjectRegistry, type LeafType } from "./index";
import { HOST_PLACEHOLDER_REFUSALS, type HostPlaceholderRefusal } from "../lib/hostPlaceholder";
import type { LabelObjectBase } from "../types/LabelObject";

/** What an entry answers for an object with these props over its defaults. */
function answer(type: LeafType, props: object = {}): HostPlaceholderRefusal | null {
  const entry = ObjectRegistry[type];
  const obj = { id: "o", x: 0, y: 0, rotation: 0, props: { ...entry.defaultProps, ...props } } as LabelObjectBase & { props: object };
  return entry.hostPlaceholderRefusal(obj);
}

// Every entry's answer, by what its emitter does with the field data.
const BY_DEFAULT: Record<LeafType, HostPlaceholderRefusal | null> = {
  text: null,
  symbol: null,
  code128: null,
  ean13: null,
  upca: null,
  code39: null,
  interleaved2of5: null,
  gs1databar: null,
  ean8: null,
  upce: "reshapedData",
  upcEanExtension: null,
  code93: null,
  qrcode: null,
  datamatrix: null,
  pdf417: null,
  aztec: null,
  maxicode: null,
  micropdf417: null,
  codablock: null,
  codabar: null,
  logmars: null,
  code49: null,
  tlc39: null,
  postal: null,
  planet: null,
  code11: null,
  msi: null,
  standard2of5: null,
  industrial2of5: null,
  plessey: null,
  box: "noFieldData",
  ellipse: "noFieldData",
  line: "noFieldData",
  image: "noFieldData",
};

describe("whether an object can carry a host placeholder", () => {
  it("has an answer on every registry entry", () => {
    for (const [type, entry] of Object.entries(ObjectRegistry)) {
      expect(typeof entry.hostPlaceholderRefusal, type).toBe("function");
    }
    expect(Object.keys(BY_DEFAULT).sort()).toEqual(Object.keys(ObjectRegistry).sort());
  });

  it.each(Object.entries(BY_DEFAULT) as [LeafType, HostPlaceholderRefusal | null][])("%s answers %s with its default props", (type, expected) => {
    expect(answer(type)).toBe(expected);
  });

  it("says on every registry entry what field data it writes", () => {
    for (const [type, entry] of Object.entries(ObjectRegistry)) {
      expect(typeof entry.fieldData, type).toBe("function");
    }
  });

  it("answers with a listed kind or null", () => {
    for (const type of Object.keys(ObjectRegistry) as LeafType[]) {
      const got = answer(type);
      if (got !== null) expect(HOST_PLACEHOLDER_REFUSALS, type).toContain(got);
    }
  });

  it("refuses a rotated QR code", () => {
    expect(answer("qrcode", { rotation: "N" })).toBeNull();
    for (const rotation of ["R", "I", "B"]) expect(answer("qrcode", { rotation }), rotation).toBe("staticGraphic");
  });

  it("passes Code 128 in plain and automatic modes", () => {
    expect(answer("code128")).toBeNull();
    expect(answer("code128", { mode: "A" })).toBeNull();
  });

  it("passes a GS1-128 that holds only one marker", () => {
    expect(answer("code128", { gs1: true, content: "«gs1»" })).toBeNull();
    expect(answer("code128", { gs1: true, mode: "A", content: "«gs1»" })).toBeNull();
  });

  it.each([
    ["a marker as the value of one AI", "(01)09506000134352(10)«lot»"],
    ["two markers", "«a»«b»"],
    ["a space ahead of the marker", " «gs1»"],
    ["a space behind the marker", "«gs1» "],
    ["a line break behind the marker", "«gs1»\n"],
    ["fixed data", "(01)09506000134352"],
  ])("refuses a GS1-128 that holds %s", (_what, content) => {
    expect(answer("code128", { gs1: true, content })).toBe("gs1Partial");
  });

  it("passes a plain DataMatrix and refuses a GS1 DataMatrix", () => {
    expect(answer("datamatrix", { gs1: false })).toBeNull();
    expect(answer("datamatrix", { gs1: true })).toBe("gs1");
  });

  it("passes GS1 DataBar in every symbology", () => {
    for (const symbology of [1, 2, 3, 4, 5, 6, 7]) expect(answer("gs1databar", { symbology }), String(symbology)).toBeNull();
  });

  it("refuses a serial text and a serial barcode", () => {
    const serial = { increment: 1, zplMode: "SN" };
    expect(answer("text", { content: "001", serial })).toBe("serial");
    expect(answer("code39", { content: "001", serial })).toBe("serial");
    expect(answer("code128", { content: "001", serial: { increment: 1, zplMode: "SF" } })).toBe("serial");
  });

  it("judges a GS1-128 with a dormant serial mode like one without", () => {
    const serial = { increment: 1, zplMode: "SN" };
    expect(answer("code128", { gs1: true, serial, content: "«gs1»" })).toBeNull();
    expect(answer("code128", { gs1: true, serial, content: "(10)«lot»" })).toBe("gs1Partial");
  });

  it("passes text in every block mode", () => {
    expect(answer("text", { blockWidth: 200, blockLines: 2 })).toBeNull();
    expect(answer("text", { textMode: "tb", blockWidth: 200, blockHeight: 60 })).toBeNull();
  });

  it("passes rotated text", () => {
    for (const rotation of ["R", "I", "B"]) expect(answer("text", { rotation }), rotation).toBeNull();
  });

  it("refuses MaxiCode in modes 2 and 3, which need a carrier message, and passes the other modes", () => {
    for (const mode of [2, 3]) expect(answer("maxicode", { mode }), String(mode)).toBe("carrierMessage");
    for (const mode of [4, 5, 6]) expect(answer("maxicode", { mode }), String(mode)).toBeNull();
  });
});
