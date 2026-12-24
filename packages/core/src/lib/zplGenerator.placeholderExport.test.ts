import { describe, it, expect } from "vitest";
import { generateMultiPageZPL, generatePlaceholderZpl, type PlaceholderExportRefusal } from "./zplGenerator";
import { parseHostPlaceholderPattern, DEFAULT_HOST_PLACEHOLDER_PATTERN } from "./hostPlaceholder";
import { toLabelObject, type ObjectInput } from "./designInput";
import { importZplText } from "./zplImportService";
import { ObjectRegistry, type LeafType } from "../registry";
import type { LabelConfig } from "../types/LabelConfig";
import type { LabelObject, Page } from "../types/Group";
import { markerOf, type DesignVariable } from "../types/Variable";

const label: LabelConfig = { widthMm: 100, heightMm: 60, dpmm: 8 };
const lot: DesignVariable = { id: "v-lot", name: "lot", fnNumber: 1, defaultValue: "A1" };
const sku: DesignVariable = { id: "v-sku", name: "sku", fnNumber: 2, defaultValue: "4006381333931" };

function obj(type: string, id: string, props: Record<string, unknown>, rest: Partial<ObjectInput> = {}): LabelObject {
  return toLabelObject({ type, x: 20, y: 30, props, ...rest }, id, label);
}

interface Given {
  variables?: readonly DesignVariable[];
  pattern?: string;
  label?: LabelConfig;
  keepMetadata?: boolean;
}

function exportOf(pages: Page[], given: Given = {}) {
  const pattern = parseHostPlaceholderPattern(given.pattern ?? DEFAULT_HOST_PLACEHOLDER_PATTERN);
  if (!pattern.ok) throw new Error(`fixture pattern: ${pattern.error}`);
  return generatePlaceholderZpl(given.label ?? label, pages, given.variables ?? [lot, sku], pattern.value, given.keepMetadata);
}

const exported = (objects: LabelObject[], given?: Given) => exportOf([{ objects }], given);

function zplOf(objects: LabelObject[], given?: Given): string {
  const out = exported(objects, given);
  if (!out.ok) throw new Error(`refused: ${JSON.stringify(out.error)}`);
  return out.value;
}

function refusalsOf(objects: LabelObject[], given?: Given): PlaceholderExportRefusal[] {
  const out = exported(objects, given);
  if (out.ok) throw new Error(`not refused: ${out.value}`);
  return out.error;
}

const SLOT_COMMANDS = /\^F[NE]/;

describe("a placeholder export of text", () => {
  it("writes a lone variable as its placeholder in a plain ^FD", () => {
    const zpl = zplOf([obj("text", "t", { content: markerOf("lot") })]);
    expect(zpl).toContain("^A0N,30,0^FD{{lot}}^FS");
    expect(zpl).not.toMatch(SLOT_COMMANDS);
  });

  it("joins fixed text and placeholders in one ^FD", () => {
    const zpl = zplOf([obj("text", "t", { content: "Lot: «lot» / «sku»" })]);
    expect(zpl).toContain("^FDLot: {{lot}} / {{sku}}^FS");
    expect(zpl).not.toMatch(SLOT_COMMANDS);
  });

  it("parks no declaration for a variable only a mixed field reads", () => {
    const zpl = zplOf([obj("text", "t", { content: "Lot: «lot»" })], { variables: [lot] });
    expect(zpl).not.toContain("^FO32000");
    expect(zpl.match(/\^FD/g)).toHaveLength(1);
  });

  it("writes the name into the pattern the caller gave", () => {
    expect(zplOf([obj("text", "t", { content: "«lot»" })], { pattern: "%*%" })).toContain("^FD%lot%^FS");
    expect(zplOf([obj("text", "t", { content: "«lot»" })], { pattern: "${*}" })).toContain("^FD${lot}^FS");
  });

  it("leaves a field without a variable as the normal export writes it", () => {
    const objects = [obj("text", "t", { content: "plain" }), obj("code128", "b", { content: "12345" }, { y: 90 })];
    expect(zplOf(objects)).toBe(generateMultiPageZPL(label, [{ objects }], [lot, sku]).replace(/\^FXZPLab:[^^]*\^FS\n/, ""));
  });

  it("keeps a marker of no variable as text", () => {
    expect(zplOf([obj("text", "t", { content: "«gone» «lot»" })])).toContain("^FD«gone» {{lot}}^FS");
  });

  it("keeps the line breaks of a field block around a placeholder", () => {
    const zpl = zplOf([obj("text", "t", { content: "«lot»\nsecond", blockWidth: 300, blockLines: 2 })]);
    expect(zpl).toContain("^FD{{lot}}\\&second^FS");
  });

  it("writes a placeholder into a text block", () => {
    const zpl = zplOf([obj("text", "t", { content: "a < «lot»", textMode: "tb", blockWidth: 300, blockHeight: 60 })]);
    expect(zpl).toContain("^FDa <<> {{lot}}^FS");
  });

  it("judges the fixed text as the block encoding writes it", () => {
    const block = { textMode: "tb", blockWidth: 300, blockHeight: 60 };
    expect(refusalsOf([obj("text", "t", { content: "a < «lot»", ...block })], { pattern: "<<*>>" })).toEqual([{ pageIndex: 0, objectId: "t", kind: "textCollides" }]);
    expect(refusalsOf([obj("text", "t", { content: "a\n«lot»", blockWidth: 300, blockLines: 2 })], { pattern: "&*&" })).toEqual([{ pageIndex: 0, objectId: "t", kind: "textCollides" }]);
  });

  it("anchors a rotated field where the normal export anchors it", () => {
    const objects = [obj("text", "t", { content: "«lot»", rotation: "I" }), obj("text", "u", { content: "«lot»", rotation: "B" }, { y: 200 })];
    const anchors = (zpl: string) => zpl.match(/\^FO\d+,\d+/g);
    expect(anchors(zplOf(objects))).toEqual(anchors(generateMultiPageZPL(label, [{ objects }], [lot, sku])));
  });
});

describe("a placeholder export asks every registry entry", () => {
  const types = Object.keys(ObjectRegistry) as LeafType[];

  it.each(types)("%s carries the placeholder untouched or is refused with its entry's kind", (type) => {
    const entry = ObjectRegistry[type];
    const bound = obj(type, "o", { content: markerOf("lot") });
    const refusal = entry.hostPlaceholderRefusal(bound as never);
    const out = exported([bound]);
    if (refusal !== null) {
      expect(out).toEqual({ ok: false, error: [{ pageIndex: 0, objectId: "o", kind: refusal }] });
      return;
    }
    if (!out.ok) throw new Error(`${type} refused: ${JSON.stringify(out.error)}`);
    expect(out.value, type).toContain("{{lot}}^FS");
    expect(out.value, type).not.toMatch(/\^F[NEH]/);
  });
});

describe("a placeholder export judges the field data of every registry entry", () => {
  it.each(Object.keys(ObjectRegistry) as LeafType[])("%s is refused where the data it writes reads as a placeholder", (type) => {
    const fixed = obj(type, "o", { content: "{{net}}" });
    if (!generateMultiPageZPL(label, [{ objects: [fixed] }], [lot, sku]).includes("{{net}}")) return;
    expect(exported([fixed])).toEqual({ ok: false, error: [{ pageIndex: 0, objectId: "o", kind: "textCollides" }] });
  });
});

describe("a placeholder export of barcodes", () => {
  it("keeps the switches of an upright QR code ahead of the placeholder", () => {
    expect(zplOf([obj("qrcode", "q", { content: "«lot»" })])).toContain("^FDQA,{{lot}}^FS");
    expect(zplOf([obj("qrcode", "q", { content: "id=«lot»", errorCorrection: "H" })])).toContain("^FDHA,id={{lot}}^FS");
  });

  it("refuses a rotated QR code as a static graphic", () => {
    expect(refusalsOf([obj("qrcode", "q", { content: "«lot»", rotation: "R" })])).toEqual([{ pageIndex: 0, objectId: "q", kind: "staticGraphic" }]);
  });

  it("exports a rotated QR code that holds no variable", () => {
    expect(zplOf([obj("qrcode", "q", { content: "fixed", rotation: "R" })])).toContain("^GFA");
  });

  it("writes a plain Code 128 placeholder without the escape its data would get", () => {
    const odd: DesignVariable = { id: "v-odd", name: "a>b", fnNumber: 3, defaultValue: "x>y" };
    const zpl = zplOf([obj("code128", "b", { content: markerOf("a>b") })], { variables: [odd] });
    expect(zpl).toContain("^FD{{a>b}}^FS");
  });

  it("escapes the fixed text of a plain Code 128 and leaves the placeholder alone", () => {
    const zpl = zplOf([obj("code128", "b", { content: "A>B«lot»" })]);
    expect(zpl).toContain("^FDA>0B{{lot}}^FS");
  });

  it("writes a Code 128 placeholder in automatic mode", () => {
    expect(zplOf([obj("code128", "b", { content: "«lot»", mode: "A" })])).toMatch(/\^BCN,[^^]*,A\^FD\{\{lot\}\}\^FS/);
  });

  it("refuses a GS1-128 whose variable is the value of one AI, and a GS1 DataMatrix", () => {
    const objects = [obj("code128", "b", { content: "(10)«lot»", gs1: true }), obj("datamatrix", "d", { content: "«lot»", gs1: true }, { y: 200 })];
    expect(refusalsOf(objects)).toEqual([
      { pageIndex: 0, objectId: "b", kind: "gs1Partial" },
      { pageIndex: 0, objectId: "d", kind: "gs1" },
    ]);
  });

  const gs1Line = (zpl: string) => zpl.split("\n").find((line) => line.includes("^BC"));

  it("writes a GS1-128 that holds only a variable as its placeholder in mode D", () => {
    expect(gs1Line(zplOf([obj("code128", "b", { content: "«lot»", gs1: true })]))).toBe("^FO20,30^BY2^BCN,100,Y,N,N,D^FD{{lot}}^FS");
  });

  it.each([
    ["a dormant serial counter", { serial: { increment: 1, zplMode: "SN" } }, "^BCN,100,Y,N,N,D"],
    ["the check digit option", { checkDigit: true }, "^BCN,100,Y,N,Y,D"],
    ["a rotation", { rotation: "B" }, "^BCB,100,Y,N,N,D"],
    ["no interpretation line", { printInterpretation: false }, "^BCN,100,N,N,N,D"],
    ["the interpretation line above", { printInterpretationAbove: true }, "^BCN,100,Y,Y,N,D"],
  ])("writes the placeholder of a GS1-128 with %s", (_what, props, command) => {
    expect(gs1Line(zplOf([obj("code128", "b", { content: "«lot»", gs1: true, ...props })]))).toBe(`^FO20,30^BY2${command}^FD{{lot}}^FS`);
  });

  it.each([["a>b"], ["(10)x"], ["01"], [">8"], ["a b"]])("writes the placeholder of a GS1-128 whose variable is named %s", (name) => {
    const named: DesignVariable = { id: "v-n", name, fnNumber: 3, defaultValue: "(01)09506000134352" };
    expect(gs1Line(zplOf([obj("code128", "b", { content: markerOf(name), gs1: true })], { variables: [named] }))).toContain(`^FD{{${name}}}^FS`);
  });

  it.each([
    ["a second variable", "«lot»«sku»"],
    ["the variable twice", "«lot»«lot»"],
    ["a space ahead of the variable", " «lot»"],
    ["a space behind the variable", "«lot» "],
    ["a fixed AI ahead of the variable", "(01)09506000134352(10)«lot»"],
  ])("refuses a GS1-128 that holds %s", (_what, content) => {
    expect(refusalsOf([obj("code128", "b", { content, gs1: true })])).toEqual([{ pageIndex: 0, objectId: "b", kind: "gs1Partial" }]);
  });

  it.each([
    ["the marker of no variable", "«gone»", "^FD«gone»^FS"],
    ["a control key", "«ctrl:GS»", "^FD«ctrl:GS»^FS"],
    ["fixed data", "(01)09506000134352(10)A1", "^FD(01)09506000134352(10)A1^FS"],
  ])("writes a GS1-128 that holds only %s as the normal export does", (_what, content, field) => {
    const objects = [obj("code128", "b", { content, gs1: true })];
    expect(gs1Line(zplOf(objects))).toContain(field);
    expect(gs1Line(zplOf(objects))).toBe(gs1Line(generateMultiPageZPL(label, [{ objects }], [lot, sku])));
  });

  it("arms the clock of a GS1-128 that holds only a clock", () => {
    expect(gs1Line(zplOf([obj("code128", "b", { content: "«clock:Y»", gs1: true })]))).toMatch(/\^FC%,.,#\^FD%Y\^FS$/);
  });

  it("writes the same placeholder into a GS1-128 and into a text field that reads one variable", () => {
    const zpl = zplOf([obj("code128", "b", { content: "«lot»", gs1: true }), obj("text", "t", { content: "«lot»" }, { y: 300 })]);
    expect(zpl.match(/\^FD\{\{lot\}\}\^FS/g)).toHaveLength(2);
  });

  it.each([["(*)", "(lot)"], ["( * )", "( lot )"], [">8*>8", ">8lot>8"]])("writes the pattern %s into a GS1-128 as into any field, since the host replaces the whole field data", (pattern, placeholder) => {
    expect(gs1Line(zplOf([obj("code128", "b", { content: "«lot»", gs1: true })], { pattern }))).toContain(`^FD${placeholder}^FS`);
  });

  const brLine = (zpl: string) => zpl.split("\n").find((line) => line.includes("^BR"));
  const data: DesignVariable = { id: "v-data", name: "data", fnNumber: 4, defaultValue: "(01)09506000134352(10)A1(21)S7" };

  it.each([[6, ""], [7, ",22"]])("refuses a GS1 DataBar Expanded of symbology %i that holds only a variable, since the normal export derives its data from the value", (symbology, segments) => {
    const objects = [obj("gs1databar", "r", { content: "«data»", symbology })];
    expect(brLine(generateMultiPageZPL(label, [{ objects }], [data]))).toBe(`^FO20,30^BY2^BRN,${symbology},2,2,100${segments}^FN4^FD010950600013435210A1#21S7^FS`);
    expect(refusalsOf(objects, { variables: [data] })).toEqual([{ pageIndex: 0, objectId: "r", kind: "gs1" }]);
  });

  it.each([1, 2, 3, 4, 5])("writes the placeholder of a GS1 DataBar of symbology %i, whose data the normal export writes as the value stands", (symbology) => {
    const objects = [obj("gs1databar", "r", { content: "«data»", symbology })];
    expect(brLine(generateMultiPageZPL(label, [{ objects }], [data]))).toBe(`^FO20,30^BY2^BRN,${symbology},2,2,100^FN4^FD(01)09506000134352(10)A1(21)S7^FS`);
    expect(brLine(zplOf(objects, { variables: [data] }))).toBe(`^FO20,30^BY2^BRN,${symbology},2,2,100^FD{{data}}^FS`);
  });

  it.each([[6, ""], [7, ",22"]])("writes a variable next to fixed content in a GS1 DataBar Expanded of symbology %i", (symbology, segments) => {
    expect(brLine(zplOf([obj("gs1databar", "r", { content: "(10)«lot»(21)X", symbology })]))).toBe(`^FO20,30^BY2^BRN,${symbology},2,2,100${segments}^FD10{{lot}}#21X^FS`);
  });

  it.each([2, 3])("refuses a MaxiCode in mode %i, whose carrier message the normal export writes through ^FH", (mode) => {
    const message: DesignVariable = { id: "v-msg", name: "msg", fnNumber: 4, defaultValue: "[)>\x1e01\x1d96841706672\x1d840\x1d001" };
    const objects = [obj("maxicode", "m", { content: "«msg»", mode })];
    expect(generateMultiPageZPL(label, [{ objects }], [message])).toContain(`^BD${mode},1,1^FN4^FH_^FD[)>_1E01_1D96841706672_1D840_1D001^FS`);
    expect(refusalsOf(objects, { variables: [message] })).toEqual([{ pageIndex: 0, objectId: "m", kind: "carrierMessage" }]);
    expect(refusalsOf([obj("maxicode", "m", { content: "841706672«lot»", mode })])).toEqual([{ pageIndex: 0, objectId: "m", kind: "carrierMessage" }]);
  });

  it.each([4, 5, 6])("writes a MaxiCode placeholder in mode %i, which needs no carrier message", (mode) => {
    expect(zplOf([obj("maxicode", "m", { content: "«lot»", mode })])).toContain(`^BD${mode},1,1^FD{{lot}}^FS`);
  });

  it("writes a MaxiCode of mode 2 that holds no variable", () => {
    expect(zplOf([obj("maxicode", "m", { content: "841706672", mode: 2 }), obj("text", "t", { content: "«lot»" })])).toContain("^BD2,1,1^FD841706672^FS");
  });

  it("writes a plain DataMatrix placeholder", () => {
    expect(zplOf([obj("datamatrix", "d", { content: "«lot»" })])).toContain("^FD{{lot}}^FS");
  });

  it("refuses UPC-E, whose data the export compacts", () => {
    expect(refusalsOf([obj("upce", "u", { content: "«sku»" })])).toEqual([{ pageIndex: 0, objectId: "u", kind: "reshapedData" }]);
  });

  it("writes an EAN-13 placeholder", () => {
    expect(zplOf([obj("ean13", "e", { content: "«sku»" })])).toContain("^FD{{sku}}^FS");
  });

  it("keeps a right-justified barcode where the normal export puts it", () => {
    const across: LabelConfig = { ...label, emit1dZJustify: true };
    const objects = [obj("code39", "b", { content: "«lot»" }, { fieldJustify: "R" })];
    const anchors = (zpl: string) => zpl.match(/\^F[OT]\d+,\d+(,\d)?/g);
    expect(anchors(zplOf(objects, { label: across }))).toEqual(anchors(generateMultiPageZPL(across, [{ objects }], [lot, sku])));
  });
});

describe("a placeholder export of a serial field", () => {
  const serial = { increment: 1, zplMode: "SN" };

  it("refuses a counter whose seed names a variable", () => {
    expect(refusalsOf([obj("text", "t", { content: "«lot»", serial })])).toEqual([{ pageIndex: 0, objectId: "t", kind: "serial" }]);
    expect(refusalsOf([obj("code39", "b", { content: "«lot»", serial: { increment: 1, zplMode: "SF" } })])).toEqual([{ pageIndex: 0, objectId: "b", kind: "serial" }]);
  });

  it("exports a counter that holds no variable", () => {
    expect(zplOf([obj("text", "t", { content: "0001", serial })])).toContain("^SN0001,1,Y^FS");
  });
});

describe("a field that would need ^FH", () => {
  it("is refused where its fixed text holds a command prefix", () => {
    expect(refusalsOf([obj("text", "t", { content: "a^b «lot»" })])).toEqual([{ pageIndex: 0, objectId: "t", kind: "fieldHex" }]);
    expect(refusalsOf([obj("text", "t", { content: "~«lot»" })])).toEqual([{ pageIndex: 0, objectId: "t", kind: "fieldHex" }]);
  });

  it("is refused where a control key sits next to the variable", () => {
    expect(refusalsOf([obj("datamatrix", "d", { content: "«ctrl:TAB»«lot»" })])).toEqual([{ pageIndex: 0, objectId: "d", kind: "fieldHex" }]);
  });

  it("is refused where a line break sits in a single-line text", () => {
    expect(refusalsOf([obj("text", "t", { content: "a\n«lot»" })])).toEqual([{ pageIndex: 0, objectId: "t", kind: "fieldHex" }]);
  });

  it("is refused where a line break sits in the fixed text of a text block", () => {
    const block = obj("text", "t", { content: "a\n«lot»", textMode: "tb", blockWidth: 300, blockHeight: 100 });
    expect(refusalsOf([block])).toEqual([{ pageIndex: 0, objectId: "t", kind: "fieldHex" }]);
  });

  it("exports as before where it holds no variable", () => {
    expect(zplOf([obj("text", "t", { content: "a^b" })])).toContain("^FH_^FDa_5Eb^FS");
  });
});

describe("text that reads as a placeholder", () => {
  it("is refused next to a variable", () => {
    expect(refusalsOf([obj("text", "t", { content: "{{net}} «lot»" })])).toEqual([{ pageIndex: 0, objectId: "t", kind: "textCollides" }]);
  });

  it("is refused in a field without a variable", () => {
    expect(refusalsOf([obj("text", "t", { content: "{{net}}" })])).toEqual([{ pageIndex: 0, objectId: "t", kind: "textCollides" }]);
    expect(refusalsOf([obj("code128", "b", { content: "50%" })], { pattern: "%*%" })).toEqual([{ pageIndex: 0, objectId: "b", kind: "textCollides" }]);
  });

  it("is refused in the comment of an object, with a kind of its own", () => {
    const commented = { ...obj("text", "t", { content: "«lot»" }), comment: "see {{docs}}" };
    expect(refusalsOf([commented])).toEqual([{ pageIndex: 0, objectId: "t", kind: "commentCollides" }]);
    const both = { ...obj("text", "t", { content: "{{net}}" }), comment: "see {{docs}}" };
    expect(refusalsOf([both])).toEqual([
      { pageIndex: 0, objectId: "t", kind: "commentCollides" },
      { pageIndex: 0, objectId: "t", kind: "textCollides" },
    ]);
  });

  it("is judged by the field data alone, so the letters of ^FD and ^FS count as the ZPL around it", () => {
    expect(refusalsOf([obj("text", "t", { content: "plain" })], { pattern: "D*S" })).toEqual([{ kind: "patternInZpl" }]);
    expect(refusalsOf([obj("text", "t", { content: "a^b" })], { pattern: "H_*S" })).toEqual([{ kind: "patternInZpl" }]);
    expect(refusalsOf([obj("text", "t", { content: "D to S" })], { pattern: "D*S" })).toEqual([{ pageIndex: 0, objectId: "t", kind: "textCollides" }]);
  });

  it("is judged as ^FH writes it", () => {
    expect(refusalsOf([obj("text", "t", { content: "a^b" })], { pattern: "_5*b" })).toEqual([{ pageIndex: 0, objectId: "t", kind: "textCollides" }]);
  });

  it("is refused between two placeholders where it completes a third", () => {
    const x: DesignVariable = { id: "v-x", name: "x", fnNumber: 9, defaultValue: "X" };
    const objects = [obj("text", "t", { content: "«lot»x«sku»" })];
    expect(refusalsOf(objects, { pattern: "%*%", variables: [lot, sku, x] })).toEqual([{ pageIndex: 0, objectId: "t", kind: "textCollides" }]);
    expect(zplOf(objects, { pattern: "%*%" })).toContain("^FD%lot%x%sku%^FS");
  });
});

describe("a pattern that occurs outside the fields", () => {
  const objects = [obj("text", "t", { content: "«lot»" })];

  it("names the kept metadata where only the metadata holds the pattern", () => {
    expect(zplOf(objects, { pattern: "{*}" })).toContain("^FD{lot}^FS");
    expect(refusalsOf(objects, { pattern: "{*}", keepMetadata: true })).toEqual([{ kind: "patternInMetadata" }]);
    expect(zplOf(objects, { keepMetadata: true })).toContain("^FXZPLab:");
  });

  it("names the ZPL where a command holds the pattern, whether or not the metadata stays", () => {
    expect(refusalsOf(objects, { pattern: "FO*%" })).toEqual([{ kind: "patternInZpl" }]);
    expect(refusalsOf(objects, { pattern: "FO*%", keepMetadata: true })).toEqual([{ kind: "patternInZpl" }]);
  });

  it("names both places where a command and the kept metadata hold it", () => {
    expect(refusalsOf(objects, { pattern: "{*O" })).toEqual([{ kind: "patternInZpl" }]);
    expect(refusalsOf(objects, { pattern: "{*O", keepMetadata: true })).toEqual([{ kind: "patternInZpl" }, { kind: "patternInMetadata" }]);
  });

  it("names the kept metadata that a rotated QR code carries", () => {
    const qr = obj("qrcode", "q", { content: "fixed", rotation: "R" });
    expect(zplOf([qr], { pattern: '"mag*%' })).toContain("^GFA");
    expect(refusalsOf([qr], { pattern: '"mag*%', keepMetadata: true })).toEqual([{ kind: "patternInMetadata" }]);
  });
});

describe("a variable name the pattern cannot carry", () => {
  const named = (name: string): DesignVariable => ({ id: "v-x", name, fnNumber: 5, defaultValue: "x" });

  it("is refused with the name, for a command prefix", () => {
    expect(refusalsOf([obj("text", "t", { content: markerOf("a^b") })], { variables: [named("a^b")] })).toEqual([
      { pageIndex: 0, objectId: "t", kind: "nameCommandChar", variable: "a^b" },
    ]);
  });

  it("is refused with the name, for a half of the pattern", () => {
    expect(refusalsOf([obj("text", "t", { content: `x ${markerOf("a}}b")}` })], { variables: [named("a}}b")] })).toEqual([
      { pageIndex: 0, objectId: "t", kind: "nameCollides", variable: "a}}b" },
    ]);
  });

  it("is refused with the name where the encoding of a field block rewrites it", () => {
    const refusals = refusalsOf([obj("text", "t", { content: markerOf("a\\b"), blockWidth: 300, blockLines: 2 })], { variables: [named("a\\b")] });
    expect(refusals).toEqual([{ pageIndex: 0, objectId: "t", kind: "nameEncoded", variable: "a\\b" }]);
  });

  it("is refused where the encoding of a text block rewrites one of its two markers", () => {
    const block = { textMode: "tb", blockWidth: 300, blockHeight: 60 };
    const refusals = refusalsOf([obj("text", "t", { content: "«a<b»c> «a<b»", ...block })], { variables: [named("a<b")] });
    expect(refusals).toEqual([{ pageIndex: 0, objectId: "t", kind: "nameEncoded", variable: "a<b" }]);
    expect(zplOf([obj("text", "t", { content: "«a<b»c>", ...block })], { variables: [named("a<b")] })).toContain("^FD{{a<b}}c>^FS");
  });

  it("is refused where the encoding of a text block turns the marker of no variable into its marker", () => {
    const block = { textMode: "tb", blockWidth: 300, blockHeight: 60 };
    expect(refusalsOf([obj("text", "t", { content: "x «a<b»", ...block })], { variables: [named("a<<>b")] })).toEqual([
      { pageIndex: 0, objectId: "t", kind: "nameEncoded", variable: "a<<>b" },
    ]);
    expect(refusalsOf([obj("text", "t", { content: "«a<b» «a<<>b»", ...block })], { variables: [named("a<<>b")] })).toEqual([
      { pageIndex: 0, objectId: "t", kind: "nameEncoded", variable: "a<<>b" },
    ]);
    expect(zplOf([obj("text", "t", { content: "x «a<b» «lot»", ...block })])).toContain("^FDx «a<<>b» {{lot}}^FS");
  });

  it.each([6, 7])("is kept in a GS1 DataBar Expanded of symbology %i when it holds an AI, which the writer reads only outside a marker", (symbology) => {
    const objects = [obj("gs1databar", "r", { content: "(10)«x(21)y»(21)Z", symbology })];
    expect(zplOf(objects, { variables: [named("x(21)y")] })).toContain("^FD10{{x(21)y}}#21Z^FS");
  });

  it("is kept in a GS1 DataBar Expanded whose writer leaves it alone", () => {
    expect(zplOf([obj("gs1databar", "r", { content: "(10)«x#y»(21)Z", symbology: 6 })], { variables: [named("x#y")] })).toContain("^FD10{{x#y}}#21Z^FS");
  });

  it.each(["x(21)y", "(10)x", ">8", "a>b", "01"])("is kept as %j in a Code 128 template, whose writer escapes only the fixed text", (name) => {
    expect(zplOf([obj("code128", "b", { content: `A>${markerOf(name)}B` })], { variables: [named(name)] })).toContain(`^FDA>0{{${name}}}B^FS`);
  });

  it("never reaches the writer of a GS1-128 template or of a GS1 DataMatrix, which the entry refuses first", () => {
    const variables = [named("x(21)y")];
    expect(refusalsOf([obj("code128", "b", { content: "(10)«x(21)y»(21)Z", gs1: true })], { variables })).toEqual([{ pageIndex: 0, objectId: "b", kind: "gs1Partial" }]);
    expect(refusalsOf([obj("datamatrix", "d", { content: "(10)«x(21)y»(21)Z", gs1: true })], { variables })).toEqual([{ pageIndex: 0, objectId: "d", kind: "gs1" }]);
  });

  const GS1_VARIANTS: [string, Record<string, unknown>][] = [["gs1databar", { symbology: 6 }], ["gs1databar", { symbology: 7 }], ["code128", { gs1: true }], ["datamatrix", { gs1: true }]];
  const everyWriter: [string, Record<string, unknown>][] = [...(Object.keys(ObjectRegistry) as LeafType[]).map((type): [string, Record<string, unknown>] => [type, {}]), ...GS1_VARIANTS];

  it.each(everyWriter)("stands whole in the field of a %s with %j, or the field is refused", (type, props) => {
    for (const name of ["x(21)y", "(10)x", "a>b", "a#b", "a_b", "01"]) {
      for (const content of [`(10)${markerOf(name)}(21)Z`, `k${markerOf(name)}`]) {
        const out = exported([obj(type, "o", { content, ...props })], { variables: [named(name)] });
        if (out.ok) expect(out.value, `${name} in ${content}`).toContain(`{{${name}}}`);
      }
    }
  });

  it("is refused on an object of a type the registry does not know", () => {
    const unknown = { id: "u", type: "nope", x: 10, y: 10, rotation: 0, props: { content: "«lot»" } } as unknown as LabelObject;
    expect(refusalsOf([unknown])).toEqual([{ pageIndex: 0, objectId: "u", kind: "unknownType" }]);
  });

  it("keeps noFieldData for a known type that prints no field", () => {
    expect(refusalsOf([obj("box", "b", { content: "«lot»" })])).toEqual([{ pageIndex: 0, objectId: "b", kind: "noFieldData" }]);
  });

  it("passes while no exported field reads the variable", () => {
    expect(zplOf([obj("text", "t", { content: "«lot»" })], { variables: [lot, named("a^b")] })).toContain("{{lot}}");
  });
});

describe("every step between a marker and the finished ZPL", () => {
  const named = (name: string): DesignVariable => ({ id: `v-${name}`, name, fnNumber: 5, defaultValue: "x" });
  const fb = { blockWidth: 300, blockLines: 2 };
  const tb = { textMode: "tb", blockWidth: 300, blockHeight: 60 };

  it.each([
    ["the ^FB encoding, around a backslash in the fixed text", "text", { content: "a\\b «lot»", ...fb }, "^FDa\\\\b {{lot}}^FS"],
    ["the ^FB encoding, around a soft hyphen in the fixed text", "text", { content: "ab\u00ADcd «lot»", ...fb }, "^FDab\\-cd {{lot}}^FS"],
    ["the ^TB encoding, around an escape of the block", "text", { content: "<2C>«lot»", ...tb }, "^FD<2C>{{lot}}^FS"],
    ["the literal escape of a plain Code 128", "code128", { content: "A>B«a>b»>" }, "^FDA>0B{{a>b}}>0^FS"],
    ["Code 128 in automatic mode", "code128", { content: "A>B«a>b»", mode: "A" }, "^FDA>B{{a>b}}^FS"],
    ["the switches of a QR code", "qrcode", { content: "«a>b»" }, "^FDQA,{{a>b}}^FS"],
    ["a plain DataMatrix", "datamatrix", { content: "_«a>b»_" }, "^FD_{{a>b}}_^FS"],
    ["a control key that a text leaves as its marker", "text", { content: "«ctrl:TAB»«lot»" }, "^FD«ctrl:TAB»{{lot}}^FS"],
    ["a symbol", "symbol", { content: "«lot»" }, "^FD{{lot}}^FS"],
  ])("leaves the placeholder as it is through %s", (_step, type, props, field) => {
    expect(zplOf([obj(type, "o", props)], { variables: [lot, named("a>b")] })).toContain(field);
  });

  it.each([
    ["the ^FB encoding rewrites a backslash in the name", "text", { content: "x «a\\b»", ...fb }, "a\\b"],
    ["the ^FB encoding rewrites a soft hyphen in the name", "text", { content: "«a\u00ADb»", ...fb }, "a\u00ADb"],
    ["the ^TB encoding rewrites an angle bracket in the name", "text", { content: "«a<b» x", ...tb }, "a<b"],
  ])("refuses with the name where %s", (_step, type, props, name) => {
    expect(refusalsOf([obj(type, "o", props)], { variables: [lot, named(name)] })).toEqual([{ pageIndex: 0, objectId: "o", kind: "nameEncoded", variable: name }]);
  });

  it.each([
    ["a control key resolves to its byte in a plain Code 128", "code128", { content: "«ctrl:GS»«lot»" }],
    ["a control key resolves to its byte in a QR code", "qrcode", { content: "«lot»«ctrl:TAB»" }],
  ])("refuses the field where %s", (_step, type, props) => {
    expect(refusalsOf([obj(type, "o", props)])).toEqual([{ pageIndex: 0, objectId: "o", kind: "fieldHex" }]);
  });

  it("leaves the placeholder as it is where a font path becomes its alias", () => {
    const fonts: LabelConfig = { ...label, customFonts: [{ alias: "Q", path: "E:FONT.TTF" }] };
    const zpl = zplOf([obj("text", "t", { content: "E:FONT.TTF «lot»", printerFontName: "E:FONT.TTF" })], { label: fonts });
    expect(zpl).toContain("^AQN,30,0^FDE:FONT.TTF {{lot}}^FS");
  });
});

describe("a clock in a placeholder export", () => {
  it("is refused next to a variable", () => {
    expect(refusalsOf([obj("text", "t", { content: "«clock:Y» «lot»" })])).toEqual([{ pageIndex: 0, objectId: "t", kind: "clockWithVariable" }]);
  });

  it("exports where the field holds the clock alone", () => {
    expect(zplOf([obj("text", "t", { content: "«clock:Y»" }), obj("text", "u", { content: "«lot»" }, { y: 90 })])).toMatch(/\^FC[^^]+\^FD/);
  });

  it("is refused where the pattern takes the last free clock character", () => {
    const objects = [obj("text", "t", { content: "«clock:H»" }), obj("text", "u", { content: "«lot»" }, { y: 90 })];
    expect(refusalsOf(objects, { pattern: "{<[(?*x" })).toEqual([{ pageIndex: 0, objectId: "t", kind: "clockUnarmed" }]);
  });

  it("is refused with the same kind where the data of the field leaves its clock no character", () => {
    const full = obj("text", "t", { content: "«clock:H» %$*+=" });
    expect(generateMultiPageZPL(label, [{ objects: [full] }], [lot, sku])).not.toContain("^FC");
    expect(refusalsOf([full, obj("text", "u", { content: "«lot»" }, { y: 90 })])).toEqual([{ pageIndex: 0, objectId: "t", kind: "clockUnarmed" }]);
  });

  it("is refused at no field with a clock beside the one whose data leaves its clock no character", () => {
    const full = obj("text", "t", { content: "«clock:H» %$*+=" });
    const objects = [full, obj("text", "c", { content: "«clock:Y»" }, { y: 60 }), obj("text", "u", { content: "«lot»" }, { y: 90 })];
    expect(refusalsOf(objects)).toEqual([{ pageIndex: 0, objectId: "t", kind: "clockUnarmed" }]);
  });

  it.each(["%*%", "{*}", "#*#"])("arms the clock with characters outside the pattern %j", (pattern) => {
    const zpl = zplOf([obj("text", "t", { content: "«clock:Y»-«clock:m» «clock:H»" }), obj("text", "u", { content: "«lot»" }, { y: 90 })], { pattern });
    const armed = /\^FC([^^]+)\^FD/.exec(zpl)?.[1] ?? "";
    expect(armed).not.toBe("");
    for (const edge of [pattern[0], pattern[2]]) expect(armed).not.toContain(edge);
  });
});

describe("pages a placeholder export cannot write", () => {
  const field = obj("text", "t", { content: "«lot»" });

  it("refuses a row whose labels each read their own record", () => {
    const row: LabelConfig = { ...label, labelsAcross: { count: 2, gapMm: 2, separate: true } };
    expect(refusalsOf([{ ...field, repeat: true } as LabelObject], { label: row })).toEqual([{ pageIndex: 0, kind: "separateLabels" }]);
  });

  it("writes the same placeholder on every label of a shared row", () => {
    const row: LabelConfig = { ...label, labelsAcross: { count: 2, gapMm: 2 } };
    expect(zplOf([{ ...field, repeat: true } as LabelObject], { label: row }).match(/\^FD\{\{lot\}\}\^FS/g)).toHaveLength(2);
  });

  it("reports a refused object once though every label of the row repeats it", () => {
    const row: LabelConfig = { ...label, labelsAcross: { count: 2, gapMm: 2 } };
    const serial = { ...obj("text", "s", { content: "«lot»", serial: { increment: 1, zplMode: "SN" } }), repeat: true } as LabelObject;
    expect(refusalsOf([serial], { label: row })).toEqual([{ pageIndex: 0, objectId: "s", kind: "serial" }]);
  });

  it("refuses a page that recalls a stored format", () => {
    const out = exportOf([{ objects: [field], storedFormatPath: "E:LBL.ZPL", storedFormatDelivery: "printer" }]);
    expect(out).toEqual({ ok: false, error: [{ pageIndex: 0, kind: "recallPage" }] });
  });

  it("refuses a page that stores its format", () => {
    const out = exportOf([{ objects: [field] }, { objects: [field], storedFormatPath: "E:LBL.ZPL" }]);
    expect(out).toEqual({ ok: false, error: [{ pageIndex: 1, kind: "storedFormat" }] });
  });

  it("refuses a page that asks the printer for a field by its slot", () => {
    const out = exportOf([{ objects: [field], hostCommands: ["^HV1,8,,,"] }]);
    expect(out).toEqual({ ok: false, error: [{ pageIndex: 0, kind: "hostVerification" }] });
  });

  it("names every refused object of every page", () => {
    const out = exportOf([
      { objects: [obj("upce", "u", { content: "«sku»" }), field] },
      { objects: [obj("qrcode", "q", { content: "«lot»", rotation: "B" })] },
    ]);
    expect(out).toEqual({
      ok: false,
      error: [
        { pageIndex: 0, objectId: "u", kind: "reshapedData" },
        { pageIndex: 1, objectId: "q", kind: "staticGraphic" },
      ],
    });
  });

  it("refuses a field the label home or the label top pushes off the label", () => {
    const home: LabelConfig = { ...label, labelHomeX: 100, labelHomeY: 100 };
    expect(refusalsOf([obj("text", "t", { content: "«lot»" }, { x: 20, y: 30 })], { label: home })).toEqual([{ pageIndex: 0, objectId: "t", kind: "droppedField" }]);
    expect(refusalsOf([obj("text", "t", { content: "«lot»" }, { x: 20, y: 30 })], { label: { ...label, labelTop: 100 } })).toEqual([{ pageIndex: 0, objectId: "t", kind: "droppedField" }]);
    expect(zplOf([obj("text", "t", { content: "fixed" }, { x: 20, y: 30 }), obj("text", "u", { content: "«lot»" }, { x: 200, y: 200 })], { label: home })).toContain("{{lot}}");
  });

  it("passes over an object the export leaves out", () => {
    const hidden = { ...obj("upce", "u", { content: "«sku»" }), includeInExport: false } as LabelObject;
    expect(zplOf([hidden, field])).toContain("{{lot}}");
  });
});

describe("a placeholder export of an imported page", () => {
  it("regenerates an imported page", () => {
    const imported = importZplText("^XA\n^FO10,10^A0N,20,20^FN1^FDdef^FS\n^XZ", 8);
    const out = generatePlaceholderZpl(label, imported.pages, imported.variables as DesignVariable[], { before: "{{", after: "}}" });
    if (!out.ok) throw new Error(JSON.stringify(out.error));
    expect(out.value).toContain("^FD{{field_1}}^FS");
    expect(out.value).not.toMatch(SLOT_COMMANDS);
  });
});
