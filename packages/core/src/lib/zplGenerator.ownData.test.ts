import { describe, expect, it } from "vitest";
import { ObjectRegistry, type LeafObject, type LeafType } from "../registry";
import { pageLabelConfig, type LabelObject } from "../types/Group";
import type { LabelConfig } from "../types/LabelConfig";
import type { DesignVariable } from "../types/Variable";
import { generateBatchZpl, generateMultiPageZPL, generateZPL, planFieldEmission } from "./zplGenerator";

type PageFields = Parameters<typeof pageLabelConfig>[1];

const label: LabelConfig = { widthMm: 100, heightMm: 150, dpmm: 8 };
const leaf = (id: string, type: LeafType, content: string, y: number, extra: object = {}): LeafObject =>
  ({ id, type, x: 20, y, rotation: 0, positionType: "FO", props: { ...ObjectRegistry[type].defaultProps, content, ...extra } }) as LeafObject;
const note: DesignVariable = { id: "n", name: "note", fnNumber: 2, defaultValue: "a<b" };
const block = leaf("tb", "text", "ID «note»", 300, { textMode: "tb", blockWidth: 300, blockHeight: 100 });
const lines = leaf("fb", "text", "To: «note»", 450, { blockWidth: 300, blockLines: 3 });
const plain = leaf("plain", "text", "«note»", 600);
const SHARED: PageFields = { storedFormatPath: "E:LBL.ZPL" };

const document = (objects: LabelObject[], page: PageFields = {}, variables = [note], on = label): string => generateMultiPageZPL(on, [{ objects, ...page }], variables);
/** The data each field of the block holds on a slot, as the slot number and the data. */
const held = (zpl: string): string[] => [...zpl.matchAll(/\^FN(\d+)(?:\^FH.)?\^FD([^^]*)\^FS/g)].map((m) => `${m[1]} ${m[2]}`);

describe("a slot only mixed block texts read, in a block no recall fills", () => {
  it("holds the value as the block writes it", () => {
    expect(held(document([block]))).toEqual(["2 a<<>b"]);
    expect(held(document([lines], {}, [{ ...note, defaultValue: "a\\b" }]))).toEqual(["2 a\\\\b"]);
  });

  it("holds a line break of the value as the block writes it", () => {
    expect(held(document([lines], {}, [{ ...note, defaultValue: "Main St 1\nSpringfield" }]))).toEqual(["2 Main St 1\\&Springfield"]);
  });

  it("holds a line break of the value as the hex byte a ^TB block writes, in the batch too", () => {
    const address = "Main St 1\nSpringfield";
    expect(document([block], {}, [{ ...note, defaultValue: address }])).toContain("^FN2^FH_^FDMain St 1_0ASpringfield^FS");
    const batch = generateBatchZpl(pageLabelConfig(label, {}), [block], [note], { headers: ["note"], rows: [[address]] }, { bindings: { n: "note" } });
    expect(batch).toContain("^FN8001^FH_^FDID Main St 1_0ASpringfield^FS");
  });

  it("holds the data the batch sends inside the composed field", () => {
    expect(document([block])).toContain("^FN2^FDa<<>b^FS");
    expect(document([block])).toContain("^FE#^FDID #2#^FS");
    const batch = generateBatchZpl(pageLabelConfig(label, {}), [block], [note], { headers: ["note"], rows: [["a<b"]] }, { bindings: { n: "note" } });
    expect(batch).toContain("^FN8001^FDID a<<>b^FS");
  });

  it.each(["E:VERYLONGNAME12.ZPL", "E:LBL.GRF"])("holds it that way under the name %s, which ^XF cannot recall", (storedFormatPath) => {
    expect(held(document([block], { storedFormatPath }))).toEqual(["2 a<<>b"]);
  });

  it("holds the value as the block writes it in a copy of the selection and in a single block", () => {
    expect(planFieldEmission(pageLabelConfig(label, {}), [block], [note]).headerLines).toEqual(["^FO32000,32000^FN2^FDa<<>b^FS"]);
    expect(held(generateZPL(label, [block], [note]))).toEqual(["2 a<<>b"]);
  });

  // Two labels of 312 dots, 16 dots apart.
  const row: LabelConfig = { widthMm: 80, heightMm: 150, dpmm: 8, labelsAcross: { count: 2, gapMm: 2, separate: true } };
  const narrow = (leaf: LeafObject, x = leaf.x): LeafObject => ({ ...leaf, x, props: { ...leaf.props, blockWidth: 200 } }) as LeafObject;

  it("holds the value as the block writes it on every label of a row of separate labels", () => {
    expect(held(document([{ ...narrow(block), repeat: true }], {}, [note], row))).toEqual(["2 a<<>b", "102 a<<>b"]);
  });

  it("holds the value on each label of a row as the block of that label writes it, in the single print as in the batch", () => {
    const fields = [narrow(block), narrow(lines, 348)];
    expect(held(document(fields, {}, [{ ...note, defaultValue: "a<b\\c" }], row))).toEqual(["2 a<<>b\\c", "102 a<b\\\\c"]);
    const batch = generateBatchZpl(pageLabelConfig(row, {}), fields, [note], { headers: ["note"], rows: [["a<b\\c"], ["a<b\\c"]] }, { bindings: { n: "note" } });
    expect(batch).toContain("^FDID a<<>b\\c^FS");
    expect(batch).toContain("^FDTo: a<b\\\\c^FS");
  });
});

describe("a slot a block no recall fills leaves as the shared layout writes it", () => {
  it("is one a plain text holds beside the block text", () => {
    expect(held(document([block, plain]))).toEqual(["2 a<b"]);
  });

  it("is one that two kinds of block read", () => {
    expect(held(document([block, lines]))).toEqual(["2 a<b"]);
  });
});

describe("a page under a name ^XF recalls, in the shared layout", () => {
  it("holds the value unescaped in its format", () => {
    expect(held(document([block], SHARED))).toEqual(["2 a<b"]);
  });

  it("holds the value unescaped in a copy of the selection and in a single block", () => {
    expect(planFieldEmission(pageLabelConfig(label, SHARED), [block], [note]).headerLines).toEqual(["^FO32000,32000^FN2^FDa<b^FS"]);
    expect(held(generateZPL({ ...label, ...SHARED }, [block], [note]))).toEqual(["2 a<b"]);
  });
});
