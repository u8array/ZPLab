import { describe, expect, it } from "vitest";
import { ObjectRegistry, type LeafObject, type LeafType } from "../registry";
import { pageLabelConfig, type LabelObject } from "../types/Group";
import type { DesignVariable } from "../types/Variable";
import { generateBatchZpl, generateMultiPageZPL } from "./zplGenerator";

const label = { widthMm: 100, heightMm: 150, dpmm: 8 };
const leaf = (id: string, type: LeafType, content: string, extra: object = {}, y = 20): LeafObject =>
  ({ id, type, x: 20, y, rotation: 0, positionType: "FO", props: { ...ObjectRegistry[type].defaultProps, content, ...extra } }) as LeafObject;
const tag: DesignVariable = { id: "t", name: "tag", fnNumber: 1, defaultValue: "" };
const qr = leaf("qr", "qrcode", "«tag»");
const txt = leaf("txt", "text", "«tag»", {}, 410);
const QR_FIELD = "^FO20,20^BY,,10^BQN,2,4";
const TEXT_FIELD = "^FO20,415^A0N,30,0";
// A clock keeps a mixed field on ^FE.
const CLOCK = "«clock:Y»";
const ARMED = "^FC%,{,#^FE#";

const batch = (objects: LabelObject[], values: string[], page: Parameters<typeof pageLabelConfig>[1] = {}, variables = [tag], row: object = label): string =>
  generateBatchZpl(pageLabelConfig(row as typeof label, page), objects, variables, { headers: ["asset"], rows: values.map((v) => [v]) }, { bindings: { t: "asset" } });
const blocksOf = (zpl: string): string[][] => zpl.split("\n^XA\n").map((block) => block.split("\n"));

describe("a batch under its own path gives every form of a variable a slot of its own", () => {
  it("gives a QR code and a text field one slot each in its own form", () => {
    const [format, first, second] = blocksOf(batch([qr, txt], ["DE-ASSET-001", "DE-ASSET-002"]));
    expect(format).toContain(`${QR_FIELD}^FN2001^FS`);
    expect(format).toContain(`${TEXT_FIELD}^FN1^FS`);
    expect(first).toEqual(["^XFR:LBL.ZPL", "^FN1^FDDE-ASSET-001^FS", "^FN2001^FDQA,DE-ASSET-001^FS", "^XZ"]);
    expect(second).toEqual(["^XFR:LBL.ZPL", "^FN1^FDDE-ASSET-002^FS", "^FN2001^FDQA,DE-ASSET-002^FS", "^XZ"]);
  });

  it("takes the same slots when the text field comes first", () => {
    const [format, first] = blocksOf(batch([txt, qr], ["DE-ASSET-001"]));
    expect(format).toContain(`${QR_FIELD}^FN2001^FS`);
    expect(format).toContain(`${TEXT_FIELD}^FN1^FS`);
    expect(first).toEqual(["^XFR:LBL.ZPL", "^FN1^FDDE-ASSET-001^FS", "^FN2001^FDQA,DE-ASSET-001^FS", "^XZ"]);
  });

  it("escapes a Code 128 value in the slot of the barcode and writes it raw in the slot of the text", () => {
    const [format, first] = blocksOf(batch([leaf("bc", "code128", "«tag»"), txt], ["A>B"]));
    expect(format).toContain("^FO20,20^BY2^BCN,100,Y,N,N^FN2001^FS");
    expect(first).toEqual(["^XFR:LBL.ZPL", "^FN1^FDA>B^FS", "^FN2001^FDA>0B^FS", "^XZ"]);
  });

  it("writes a GS1 DataBar Expanded on a slot of its own as a lone ^BR writes it inline", () => {
    const value = "(01)09501101530003(10)AB(21)CD";
    const bar = leaf("bar", "gs1databar", "«tag»", { symbology: 6 });
    const BAR_FIELD = "^FO20,20^BY2^BRN,6,2,2,100";
    const inline = "^FD010950110153000310AB#21CD^FS";
    expect(generateMultiPageZPL(label, [{ objects: [bar] }], [{ ...tag, defaultValue: value }])).toContain(`${BAR_FIELD}^FN1${inline}`);
    for (const objects of [[bar, txt], [txt, bar]]) {
      const [format, first] = blocksOf(batch(objects, [value]));
      expect(format).toContain(`${BAR_FIELD}^FN2001^FS`);
      expect(format).toContain(`${TEXT_FIELD}^FN1^FS`);
      expect(first).toEqual(["^XFR:LBL.ZPL", `^FN1^FD${value}^FS`, `^FN2001${inline}`, "^XZ"]);
    }
  });

  it.each<[string, string[]]>([
    ["the name its form would take", ["tag~form1"]],
    ["that name and the next one free", ["tag~form1", "tag~form1_2"]],
  ])("gives the QR code its own slot where a variable of the design holds %s, and that variable keeps its value", (_title, held) => {
    const others = held.map((name, i): DesignVariable => ({ id: name, name, fnNumber: 2 + i, defaultValue: "" }));
    const objects = [qr, txt, ...others.map((v, i) => leaf(v.id, "text", `«${v.name}»`, {}, 500 + 40 * i))];
    const dataset = { headers: ["asset", ...held], rows: [1, 2].map((n) => [`A${n}`, ...held.map((_name, i) => `own${i}-${n}`)]) };
    const bindings = Object.fromEntries([["t", "asset"], ...held.map((name) => [name, name])]);
    const [format, ...rows] = blocksOf(generateBatchZpl(pageLabelConfig(label, {}), objects, [tag, ...others], dataset, { bindings }));
    expect(format).toContain(`${QR_FIELD}^FN2001^FS`);
    expect(format).toContain(`${TEXT_FIELD}^FN1^FS`);
    others.forEach((v, i) => expect(format).toContain(`^FO20,${505 + 40 * i}^A0N,30,0^FN${v.fnNumber}^FS`));
    expect(rows).toEqual([1, 2].map((n) => ["^XFR:LBL.ZPL", `^FN1^FDA${n}^FS`, ...held.map((_name, i) => `^FN${2 + i}^FDown${i}-${n}^FS`), `^FN2001^FDQA,A${n}^FS`, "^XZ"]));
  });

  it("writes the prompt on the slot of the variable alone", () => {
    const [format] = blocksOf(batch([qr, txt], ["V"], {}, [{ ...tag, prompt: "Asset Tag" }]));
    expect(format).toContain(`${QR_FIELD}^FN2001^FS`);
    expect(format).toContain(`${TEXT_FIELD}^FN1"Asset Tag"^FS`);
  });

  it("writes the default of an unmapped variable in each slot in the form of its field", () => {
    const sku: DesignVariable = { id: "s", name: "sku", fnNumber: 2, defaultValue: "S>B" };
    const [format, first] = blocksOf(batch([leaf("bc", "code128", "«sku»"), leaf("skuText", "text", "«sku»", {}, 410)], ["V"], {}, [tag, sku]));
    expect(format).toContain("^FO20,20^BY2^BCN,100,Y,N,N^FN2002^FDS>0B^FS");
    expect(format).toContain(`${TEXT_FIELD}^FN2^FDS>B^FS`);
    expect(first).toEqual(["^XFR:LBL.ZPL", "^XZ"]);
  });

  it("leaves the embed of a clock field on the raw slot and declares that slot", () => {
    const [format, first] = blocksOf(batch([qr, leaf("mix", "text", `ID: «tag» ${CLOCK}`, {}, 410)], ["V1"]));
    expect(format).toContain("^FO32000,32000^FN1^FS");
    expect(format).toContain(`${QR_FIELD}^FN2001^FS`);
    expect(format).toContain(`${TEXT_FIELD}${ARMED}^FDID: #1# %Y^FS`);
    expect(first).toEqual(["^XFR:LBL.ZPL", "^FN1^FDV1^FS", "^FN2001^FDQA,V1^FS", "^XZ"]);
  });

  it("writes the Code 128 embed of a clock field escaped on a slot of its own", () => {
    const [format, first] = blocksOf(batch([leaf("bc", "code128", `x«tag»${CLOCK}`, {}), txt], ["A>B"]));
    expect(format).toContain("^FO32000,32000^FN2001^FS");
    expect(format).toContain(`^FO20,20^BY2^BCN,100,Y,N,N${ARMED}^FDx#2001#%Y^FS`);
    expect(first).toEqual(["^XFR:LBL.ZPL", "^FN1^FDA>B^FS", "^FN2001^FDA>0B^FS", "^XZ"]);
  });

  it("writes a control chip as its byte for a DataMatrix and the embed of a clock field, and as text for the text field", () => {
    const [format, first] = blocksOf(batch([leaf("dm", "datamatrix", "«tag»"), leaf("dmEmbed", "datamatrix", `x«tag»y${CLOCK}`, {}, 300), txt], ["p«ctrl:GS»q"]));
    expect(format).toContain("^FO20,20^BXN,5,200^FN2001^FS");
    expect(format).toContain(`^FO20,300^BXN,5,200${ARMED}^FDx#2001#y%Y^FS`);
    expect(first).toEqual(["^XFR:LBL.ZPL", "^FN1^FDp«ctrl:GS»q^FS", "^FN2001^FH_^FDp_1Dq^FS", "^XZ"]);
  });

  it("gives each label of a row of separate labels its own form slot, and a short row none", () => {
    const row = { widthMm: 40, heightMm: 60, dpmm: 8, labelsAcross: { count: 2, gapMm: 2, separate: true } };
    const [format, full, short] = blocksOf(batch([{ ...qr, repeat: true }, { ...txt, y: 300, repeat: true }], ["R1", "R2", "R3"], {}, [tag], row));
    expect(format).toEqual(expect.arrayContaining([
      `${QR_FIELD}^FN2001^FS`, "^FO188,20^BY,,10^BQN,2,4^FN2101^FS", "^FO20,305^A0N,30,0^FN1^FS", "^FO188,305^A0N,30,0^FN101^FS",
    ]));
    expect(full).toEqual(["^XFR:LBL.ZPL", "^FN1^FDR1^FS", "^FN101^FDR2^FS", "^FN2001^FDQA,R1^FS", "^FN2101^FDQA,R2^FS", "^XZ"]);
    expect(short).toEqual(expect.arrayContaining([`${QR_FIELD}^FN1^FDQA,R3^FS`, "^FO20,305^A0N,30,0^FN1^FDR3^FS"]));
  });

  it("shares the slot of the variable among the forms beyond the third extra one", () => {
    const objects = [
      qr, txt, leaf("bc", "code128", "«tag»", {}, 200), leaf("up", "upce", "«tag»", {}, 700),
      leaf("fb", "text", "«tag»", { blockWidth: 300, blockLines: 2 }, 500), leaf("tb", "text", "«tag»", { textMode: "tb", blockWidth: 300, blockHeight: 60 }, 600),
    ];
    const [format, first] = blocksOf(batch(objects, ["0123456"]));
    expect(format?.filter((line) => line.endsWith("^FN1^FS"))).toHaveLength(3);
    expect(first).toEqual(["^XFR:LBL.ZPL", "^FN1^FD0123456^FS", "^FN2001^FD0123456^FS", "^FN4001^FD0123456^FS", "^FN6001^FDQA,0123456^FS", "^XZ"]);
  });

  it("writes a slot in the form of the field that reads it", () => {
    const sku: DesignVariable = { id: "s", name: "sku", fnNumber: 2, defaultValue: "S>B" };
    const counters = [leaf("sn", "upce", "«tag»", { serial: { increment: 1, zplMode: "SN" } }), leaf("snSku", "upce", "«sku»", { serial: { increment: 1, zplMode: "SN" } }, 600)];
    const barcodes = [leaf("bc", "code128", "«tag»", {}, 200), leaf("bcSku", "code128", "«sku»", {}, 400)];
    for (const objects of [[...counters, ...barcodes], [...barcodes, ...counters]]) {
      const [format, first] = blocksOf(batch(objects, ["A>B"], {}, [tag, sku]));
      expect(format).toContain("^FO20,20^BY2^B9N,100,Y,N^SN0000000,1,Y^FS");
      expect(format).toContain("^FO20,200^BY2^BCN,100,Y,N,N^FN1^FS");
      expect(format).toContain("^FO20,400^BY2^BCN,100,Y,N,N^FN2^FDS>0B^FS");
      expect(first).toEqual(["^XFR:LBL.ZPL", "^FN1^FDA>0B^FS", "^XZ"]);
    }
  });
});

describe("the embed of a clock field in a block text reads its slot in the form of the block", () => {
  const fb = { blockWidth: 300, blockLines: 2 };
  const tb = { textMode: "tb", blockWidth: 300, blockHeight: 60 };
  const FB_FIELD = "^A0N,30,0^FB300,2,0,L,0";
  const TB_FIELD = "^A0N,30,0^TBN,300,60";
  const mixed = (block: object, y?: number, name = "tag"): LeafObject => leaf("mix", "text", `ID: «${name}» ${CLOCK}`, block, y);

  it.each<[string, LabelObject[]]>([
    ["the lone bind first", [leaf("lone", "text", "«tag»", fb), mixed(fb, 410)]],
    ["the embed first", [mixed(fb, 410), leaf("lone", "text", "«tag»", fb)]],
  ])("shares one escaped slot between a ^FB text and a ^FB embed, %s", (_order, objects) => {
    const [format, first] = blocksOf(batch(objects, ["a\\b"]));
    expect(format).toContain(`^FO20,25${FB_FIELD}^FN1^FS`);
    expect(format).toContain(`^FO20,415${FB_FIELD}${ARMED}^FDID: #1# %Y^FS`);
    expect(first).toEqual(["^XFR:LBL.ZPL", "^FN1^FDa\\\\b^FS", "^XZ"]);
  });

  it("shares one escaped slot between a ^TB text and a ^TB embed", () => {
    const [format, first] = blocksOf(batch([leaf("lone", "text", "«tag»", tb), mixed(tb, 410)], ["a<b"]));
    expect(format).toContain(`^FO20,25${TB_FIELD}^FN1^FS`);
    expect(format).toContain(`^FO20,415${TB_FIELD}${ARMED}^FDID: #1# %Y^FS`);
    expect(first).toEqual(["^XFR:LBL.ZPL", "^FN1^FDa<<>b^FS", "^XZ"]);
  });

  it("moves a ^FB embed beside a plain text onto a slot of its own", () => {
    const [format, first] = blocksOf(batch([mixed(fb), txt], ["a\\b"]));
    expect(format).toContain("^FO32000,32000^FN2001^FS");
    expect(format).toContain(`^FO20,25${FB_FIELD}${ARMED}^FDID: #2001# %Y^FS`);
    expect(format).toContain(`${TEXT_FIELD}^FN1^FS`);
    expect(first).toEqual(["^XFR:LBL.ZPL", "^FN1^FDa\\b^FS", "^FN2001^FDa\\\\b^FS", "^XZ"]);
  });

  it("escapes the default of an unmapped variable that only a ^FB embed reads", () => {
    const sku: DesignVariable = { id: "s", name: "sku", fnNumber: 2, defaultValue: "S\\B" };
    const [format, first] = blocksOf(batch([mixed(fb, undefined, "sku")], ["V"], {}, [tag, sku]));
    expect(format).toContain("^FO32000,32000^FN2^FDS\\\\B^FS");
    expect(first).toEqual(["^XFR:LBL.ZPL", "^XZ"]);
  });
});

const HEAD = '^XA\n^DFR:LBL.ZPL\n^FXZPLab:{"dpmm":8,"w":100,"h":150}^FS\n^PW800\n^LL1200\n^CI28\n';

describe("a batch whose variables each have one form keeps one slot per variable", () => {

  it.each<[string, LabelObject[], string, string]>([
    ["a QR code alone", [qr], "DE-ASSET-001", `${HEAD}${QR_FIELD}^FN1^FS\n^XZ\n^XA\n^XFR:LBL.ZPL\n^FN1^FDQA,DE-ASSET-001^FS\n^XZ`],
    ["two text fields", [txt, { ...txt, id: "txt2", y: 500 }], "DE-ASSET-001",
      `${HEAD}${TEXT_FIELD}^FN1^FS\n^FO20,505^A0N,30,0^FN1^FS\n^XZ\n^XA\n^XFR:LBL.ZPL\n^FN1^FDDE-ASSET-001^FS\n^XZ`],
    ["two QR codes of one error correction", [qr, { ...qr, id: "qr2", y: 500 }], "DE-ASSET-001",
      `${HEAD}${QR_FIELD}^FN1^FS\n^FO20,500^BY,,10^BQN,2,4^FN1^FS\n^XZ\n^XA\n^XFR:LBL.ZPL\n^FN1^FDQA,DE-ASSET-001^FS\n^XZ`],
    ["a mixed field with a clock alone", [leaf("mix", "text", `ID: «tag» ${CLOCK}`, {}, 410)], "DE-ASSET-001",
      `${HEAD}^FO32000,32000^FN1^FS\n${TEXT_FIELD}${ARMED}^FDID: #1# %Y^FS\n^XZ\n^XA\n^XFR:LBL.ZPL\n^FN1^FDDE-ASSET-001^FS\n^XZ`],
    ["a DataMatrix lone bind beside the DataMatrix embed of a clock field", [leaf("dm", "datamatrix", "«tag»"), leaf("dmEmbed", "datamatrix", `x«tag»y${CLOCK}`, {}, 410)], "p«ctrl:GS»q",
      `${HEAD}^FO20,20^BXN,5,200^FN1^FS\n^FO20,410^BXN,5,200${ARMED}^FDx#1#y%Y^FS\n^XZ\n^XA\n^XFR:LBL.ZPL\n^FN1^FH_^FDp_1Dq^FS\n^XZ`],
  ])("%s", (_title, objects, value, onMain) => {
    expect(batch(objects, [value])).toBe(onMain);
  });
});

describe("a variable that only the embed of a clock field in a block text reads", () => {
  it("a ^FB embed alone writes the block escapes into its slot", () => {
    const mix = leaf("mix", "text", `ID: «tag» ${CLOCK}`, { blockWidth: 300, blockLines: 2 }, 410);
    const sending = (fd: string) => `${HEAD}^FO32000,32000^FN1^FS\n^FO20,415^A0N,30,0^FB300,2,0,L,0${ARMED}^FDID: #1# %Y^FS\n^XZ\n^XA\n^XFR:LBL.ZPL\n^FN1^FD${fd}^FS\n^XZ`;
    expect(batch([mix], ["DE-ASSET-001"])).toBe(sending("DE-ASSET-001"));
    expect(batch([mix], ["a\\b"])).toBe(sending("a\\\\b"));
  });
});

describe("a QR code and a text field on one variable outside a batch that stores its format", () => {
  it("recalls a slot for each field where the printer holds the format", () => {
    expect(batch([qr, txt], ["DE-ASSET-001"], { storedFormatPath: "E:LBL.ZPL", storedFormatDelivery: "printer", storedFormatSlots: "forms" })).toBe("^XA\n^XFE:LBL.ZPL\n^FN1^FDDE-ASSET-001^FS\n^FN2001^FDQA,DE-ASSET-001^FS\n^XZ");
  });

  it("keeps both fields on the slot of the variable in the document export", () => {
    expect(generateMultiPageZPL(label, [{ objects: [qr, txt] }], [tag])).toBe(
      `^XA\n^FXZPLab:{"dpmm":8,"w":100,"h":150}^FS\n^PW800\n^LL1200\n^CI28\n${QR_FIELD}^FN1^FDQA,^FS\n${TEXT_FIELD}^FN1^FD^FS\n^XZ`,
    );
  });
});
