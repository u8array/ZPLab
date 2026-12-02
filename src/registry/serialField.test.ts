import { describe, it, expect } from "vitest";
import { getEntry, ObjectRegistry, propsOnRow, type LeafObject } from "@zplab/core/registry";
import { rowSerialProps, serialDisablePatch, serialEnablePatch, serialFieldData, sfIncrementValue, SERIAL_DEFAULT, type SerialMode } from "@zplab/core/registry/serialField";
import { generateZPL } from "@zplab/core/lib/zplGenerator";
import type { LabelObject } from "@zplab/core/types/Group";

describe("serialisable capability (matches what the emitter actually emits)", () => {
  it("is set for text and free-data 1D symbologies", () => {
    for (const type of ["text", "code128", "code39", "code93", "interleaved2of5"]) {
      expect(getEntry(type)?.serialisable).toBe(true);
    }
  });

  it("is off for EAN/UPC (fixed check digit)", () => {
    for (const type of ["ean13", "ean8", "upca", "upce"]) {
      expect(getEntry(type)?.serialisable).toBeFalsy();
    }
  });

  it("is off for 2D/stacked and structured symbologies (emitters ignore ^SN/^SF)", () => {
    for (const type of ["qrcode", "datamatrix", "pdf417", "aztec", "micropdf417", "codablock", "code49", "gs1databar", "maxicode", "tlc39"]) {
      expect(getEntry(type)?.serialisable).toBeFalsy();
    }
  });
});

describe("serialEnablePatch / serialDisablePatch (checkbox props patches)", () => {
  it("on: defaults the mode, filters the seed, snapshots the raw template", () => {
    expect(serialEnablePatch("«sku»-7", "AB-12 34")).toEqual({
      serial: { ...SERIAL_DEFAULT },
      content: "AB1234",
      preSerialContent: "«sku»-7",
    });
  });

  it("on: intersects with the symbology charset", () => {
    expect(serialEnablePatch("AB1234", "AB1234", { charset: "0-9" }).content).toBe("1234");
  });

  it("off: restores the snapshot and clears it", () => {
    expect(serialDisablePatch({ preSerialContent: "«sku»-7" })).toEqual({
      serial: undefined,
      preSerialContent: undefined,
      content: "«sku»-7",
    });
  });

  it("off without a snapshot (parser import) keeps the seed", () => {
    expect(serialDisablePatch({})).toEqual({ serial: undefined, preSerialContent: undefined });
  });
});

const sf = (increment: number): SerialMode => ({ increment, zplMode: "SF" });

describe("serialFieldData for ^SF", () => {
  it("writes a plain number while it lands on digit positions", () => {
    expect(serialFieldData("001", sf(1))).toBe("^FD001^SFddd,1^FS");
    expect(serialFieldData("A0090", sf(12))).toBe("^FDA0090^SFAdddd,12^FS");
  });

  it("writes the increment in the radix of the positions it lands on", () => {
    expect(serialFieldData("AB", sf(1))).toBe("^FDAB^SFAA,B^FS");
    expect(serialFieldData("A9", sf(12))).toBe("^FDA9^SFAd,B2^FS");
    expect(serialFieldData("1a", sf(27))).toBe("^FD1a^SFda,1b^FS");
  });

  it("counts down with the complement", () => {
    expect(serialFieldData("010", sf(-1))).toBe("^FD010^SFddd,999^FS");
  });

  it("keeps the plain number on an empty seed", () => {
    expect(serialFieldData("", sf(1))).toBe("^FD^SF,1^FS");
  });
});

describe("sfIncrementValue", () => {
  it("reads the increment back against the classes of the data", () => {
    expect(sfIncrementValue("001", "ddd", "1")).toBe(1);
    expect(sfIncrementValue("AB", "AA", "B")).toBe(1);
    expect(sfIncrementValue("A9", "Ad", "B2")).toBe(12);
    expect(sfIncrementValue("1a", "da", "1b")).toBe(27);
  });

  it("counts a character that does not belong to its position as nothing", () => {
    expect(sfIncrementValue("A9", "Ad", "12")).toBe(2);
    expect(sfIncrementValue("010", "ddd", "-1")).toBe(1);
  });

  it("reads only the characters that lie over the data", () => {
    expect(sfIncrementValue("5", "d", "-1")).toBe(1);
    expect(sfIncrementValue("m1h6", "adad", "90006")).toBe(6);
  });

  it("skips a % position and what lies left of a shorter mask", () => {
    expect(sfIncrementValue("xN", "a%", "O")).toBe(0);
    expect(sfIncrementValue("1234", "dd", "100")).toBe(0);
    expect(sfIncrementValue("ABCD1000EFGH", "%%%%dddd%%%%", "10000")).toBe(26 ** 4);
  });

  it("gives a character the export drops no position of its own", () => {
    expect(sfIncrementValue("BL00-0", "AAdd%d", "1%1")).toBe(11);
    expect(sfIncrementValue("C10 ", "Add%", "51%")).toBe(51);
  });

  it("counts a surrogate pair as one position, as the export does", () => {
    expect(sfIncrementValue("1😀2", "d%d", "1%1")).toBe(11);
  });

  it("puts an empty increment's one in the last position the mask counts", () => {
    expect(sfIncrementValue("007", "ddd", "")).toBe(1);
    expect(sfIncrementValue("12X", "dd%", "")).toBe(26);
    expect(sfIncrementValue("12X", "", "")).toBe(0);
  });

  it("reads a string that counts nowhere as zero", () => {
    expect(sfIncrementValue("AB", "AA", "A")).toBe(0);
    expect(sfIncrementValue("AA", "AA", "1")).toBe(0);
    expect(sfIncrementValue("q", "a", "T")).toBe(0);
  });
});

const SN: SerialMode = { increment: 1, zplMode: "SN" };
const SF: SerialMode = { increment: 1, zplMode: "SF" };

const field = (type: string, props: object) => ({ type, props: { content: "012345", ...props } });

/** The start values of a counter on a row of three labels. */
const row = (seed: string, serial: SerialMode) =>
  [0, 1, 2].map((labelIndex) => rowSerialProps({ content: seed, serial }, seed, labelIndex, 3).content);

describe("rowSerialProps", () => {
  it.each<[string, string, SerialMode, string[]]>([
    ["counts on from label to label", "007", SN, ["007", "008", "009"]],
    ["counts by the field's own step", "007", { ...SN, increment: 2 }, ["007", "009", "011"]],
    ["counts the digits ahead of trailing letters", "AB098CD", SN, ["AB098CD", "AB099CD", "AB100CD"]],
    ["counts only the last run of digits", "12AB34", SN, ["12AB34", "12AB35", "12AB36"]],
    ["counts the twelve right-most digits of a longer run", "9999999999999", SN, ["9999999999999", "9000000000000", "9000000000001"]],
    ["drops the carry at the width of the start value", "99", SN, ["99", "00", "01"]],
    ["counts down", "100", { ...SN, increment: -1 }, ["100", "099", "098"]],
    ["wraps below zero at the width of the start value", "1", { ...SN, increment: -1 }, ["1", "0", "9"]],
    ["carries into letters as ^SF does", "AZ9", SF, ["AZ9", "BA0", "BA1"]],
    ["keeps the case of an ^SF letter", "aZ9", SF, ["aZ9", "bA0", "bA1"]],
  ])("%s", (_title, content, serial, starts) => {
    expect(row(content, serial)).toEqual(starts);
  });

  it("steps every label by the whole row", () => {
    expect(rowSerialProps({ content: "007", serial: { ...SN, increment: 2 } }, "007", 1, 3).serial).toEqual({ ...SN, increment: 6 });
  });

  it.each<[string, { content: string; serial?: SerialMode }]>([
    ["an ^SN start value without a digit", { content: "AB", serial: SN }],
    ["an empty ^SN start value", { content: "", serial: SN }],
    ["an empty ^SF start value", { content: "", serial: SF }],
    ["a step of zero", { content: "007", serial: { ...SN, increment: 0 } }],
    ["props without a counter", { content: "007" }],
  ])("returns the same props for %s", (_title, props) => {
    expect(rowSerialProps(props, props.content, 1, 3)).toBe(props);
  });

  it("returns the same props on a liner with one label", () => {
    const props = { content: "007", serial: SN };
    expect(rowSerialProps(props, "007", 0, 1)).toBe(props);
  });

  it("returns the same props for a field that writes no seed", () => {
    const props = { content: "007", serial: SN };
    expect(rowSerialProps(props, undefined, 1, 3)).toBe(props);
  });
});

describe("propsOnRow", () => {
  const leaf = (type: string, props: object) => ({ id: type, x: 0, y: 0, rotation: 0, ...field(type, props) }) as LeafObject;

  it("counts on the start value the emitter writes", () => {
    expect(propsOnRow(leaf("text", { content: "A-12", serial: SN }), 1, 3)).toMatchObject({ content: "A13", serial: { ...SN, increment: 3 } });
  });

  it("returns the same props for a UPC-E, a field in GS1 mode and a 2D type", () => {
    for (const fixed of [leaf("upce", { content: "123", serial: SN }), leaf("code128", { serial: SN, gs1: true }), leaf("qrcode", { serial: SN })]) {
      expect(propsOnRow(fixed, 1, 3), fixed.type).toBe(fixed.props);
    }
  });
});

describe("a type that offers a counter", () => {
  it("writes its start value as the seed filter leaves it", () => {
    const offering = Object.entries(ObjectRegistry).filter(([, entry]) => entry.serialisable);
    for (const [type, entry] of offering) {
      const props = { ...entry.defaultProps, content: "A1-2", serial: SN };
      const zpl = generateZPL({ widthMm: 100, heightMm: 50, dpmm: 8 }, [{ id: type, type, x: 10, y: 10, rotation: 0, props } as LabelObject]);
      expect(zpl, type).toContain(serialFieldData("A1-2", SN));
    }
  });
});
