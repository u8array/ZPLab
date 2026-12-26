import { describe, expect, it, vi } from "vitest";
import { ObjectRegistry, type LeafObject, type LeafType } from "../registry";
import { getAllLeaves, pageLabelConfig, type LabelObject } from "../types/Group";
import type { LabelConfig } from "../types/LabelConfig";
import type { DesignVariable } from "../types/Variable";
import { getObjectStringContent } from "./variableBinding";
import { generateBatchZpl, generateMultiPageZPL } from "./zplGenerator";
import { FIELD_EMBED_CHARS } from "../types/embedChar";
import { importZplText, type ZplImportResult } from "./zplImportService";
import { zplForExport } from "./zplLabelMeta";

const label: LabelConfig = { widthMm: 100, heightMm: 150, dpmm: 8 };
// Two labels of 312 dots, 16 dots apart.
const rowOfTwo: LabelConfig = { widthMm: 80, heightMm: 150, dpmm: 8, labelsAcross: { count: 2, gapMm: 2, separate: true } };
const leaf = (id: string, type: LeafType, content: string, extra: object = {}, y = 20): LeafObject =>
  ({ id, type, x: 20, y, rotation: 0, positionType: "FO", props: { ...ObjectRegistry[type].defaultProps, content, ...extra } }) as LeafObject;
const tag: DesignVariable = { id: "t", name: "tag", fnNumber: 1, defaultValue: "" };
const qr = leaf("qr", "qrcode", "«tag»");
const txt = leaf("txt", "text", "«tag»", {}, 410);
const GS1_VALUE = "(01)09501101530003(10)AB(21)CD";

const batchOf = (objects: LabelObject[], values: string[], variables = [tag], row: LabelConfig = label): string =>
  generateBatchZpl(pageLabelConfig(row, {}), objects, variables, { headers: ["asset"], rows: values.map((v) => [v]) }, { bindings: { t: "asset" } });

function batchAgain(imported: ZplImportResult, row: LabelConfig = label): string {
  const [page] = imported.pages;
  if (!page || !imported.batch) throw new Error("fixture");
  return generateBatchZpl(pageLabelConfig({ ...row, ...imported.labelConfig }, page), page.objects, imported.variables, imported.batch.dataset, imported.batch.columnMapping);
}

const slots = (imported: ZplImportResult) => imported.variables.map((v) => [v.fnNumber, v.defaultValue]);
const contents = (imported: ZplImportResult, page = 0) => getAllLeaves(imported.pages[page]?.objects ?? []).map(getObjectStringContent);
const kinds = (imported: ZplImportResult) => imported.report.findings.map((f) => `${f.kind} ${f.command}`);
const renumbered = (imported: ZplImportResult) => kinds(imported).filter((kind) => kind.startsWith("rowSlotRenumbered"));
/** The document of the import with every page written anew. */
const written = (imported: ZplImportResult, on: LabelConfig = label): string =>
  generateMultiPageZPL({ ...on, ...imported.labelConfig }, imported.pages.map((page) => ({ ...page, overlay: undefined })), imported.variables);
const asWritten = (imported: ZplImportResult) => imported.report.findings.filter((f) => f.loss === "fnValueAsWritten").map((f) => `${f.kind} ${f.pageIndex} ${f.command}`);
const redrawn = (imported: ZplImportResult) => imported.report.findings.filter((f) => f.loss === "fnQrRedrawn").map((f) => `${f.kind} ${f.pageIndex} ${f.command}`);
/** A rotated QR code that reads «field_2», as the writer drew it for `value` on the design `on`. */
function codeDrawnFrom(value: string, x = 20, y = 200, on: LabelConfig = label, content = "«field_2»"): { field: string; graphic: string } {
  const code: LeafObject = { ...leaf("qr", "qrcode", content, { rotation: "R" }, y), x };
  const field = generateMultiPageZPL(on, [{ objects: [code] }], [{ id: "f", name: "field_2", fnNumber: 2, defaultValue: value }]).split("\n").find((line) => line.includes("^GFA"));
  const graphic = field?.match(/\^GFA[^^]*/)?.[0];
  if (!field || !graphic) throw new Error("fixture");
  return { field, graphic };
}

const TEXT_ON_1 = "^FO20,415^A0N,30,0^FN1^FDx^FS";
const QR_ON_2001 = "^FO20,20^BQN,2,4^FN2001^FDQA,x^FS";
const FOLDED = "lossyEdit a form slot folded onto its variable";
const STORED = "^XA^DFR:F.ZPL^FS";
const RECALL = "^XA^XFR:F.ZPL^FS";
const recalled = (fields: string, fill = ""): string => `${STORED}\n${fields}\n^XZ\n${RECALL}${fill}^XZ`;
const filled = (...slotValues: [number, string][]): string => slotValues.map(([slot, value]) => `^FN${slot}^FD${value}^FS`).join("");

describe("a form slot of a lone bound field folds back onto its variable", () => {
  it.each<[string, LabelObject[]]>([
    ["the QR code first", [qr, txt]],
    ["the text first", [txt, qr]],
  ])("reads a QR code and a text of a batch as one variable, %s", (_order, objects) => {
    const job = batchOf(objects, ["DE-ASSET-001", "DE-ASSET-002"]);
    const imported = importZplText(job, 8);
    expect(slots(imported)).toEqual([[1, ""]]);
    const [name = ""] = imported.variables.map((v) => v.name);
    expect(contents(imported)).toEqual([`«${name}»`, `«${name}»`]);
    expect(renumbered(imported)).toEqual([]);
    expect(imported.batch?.dataset.rows).toEqual([["DE-ASSET-001"], ["DE-ASSET-002"]]);
    expect(batchAgain(imported)).toBe(job);
    const plain = zplForExport(job);
    expect(plain).not.toContain("^FX");
    const fromPlain = importZplText(plain, 8);
    expect(slots(fromPlain)).toEqual([[1, ""]]);
    expect(zplForExport(batchAgain(fromPlain))).toBe(plain);
  });

  it.each<[string, LabelObject, string]>([
    ["a Code 128 with a value the barcode escapes", leaf("bc", "code128", "«tag»"), "A>B"],
    ["a GS1 DataMatrix", leaf("dm", "datamatrix", "«tag»", { gs1: true }), GS1_VALUE],
    ["a GS1 DataBar Expanded", leaf("bar", "gs1databar", "«tag»", { symbology: 6 }), GS1_VALUE],
    ["a GS1-128", leaf("g128", "code128", "«tag»", { gs1: true }), GS1_VALUE],
    ["a text in a block", leaf("fb", "text", "«tag»", { blockWidth: 300, blockLines: 2 }), "a\\b"],
  ])("reads %s beside a text as one variable and writes the same batch again", (_title, barcode, value) => {
    for (const objects of [[barcode, txt], [txt, barcode]]) {
      const job = batchOf(objects, [value]);
      const imported = importZplText(job, 8);
      expect(slots(imported)).toEqual([[1, ""]]);
      expect(renumbered(imported)).toEqual([]);
      expect(imported.batch?.dataset.rows).toEqual([[value]]);
      expect(batchAgain(imported)).toBe(job);
    }
  });

  it("folds the default of an unmapped variable that each field wrote in its own form", () => {
    const sku: DesignVariable = { id: "s", name: "sku", fnNumber: 2, defaultValue: "S>B" };
    const job = batchOf([leaf("bc", "code128", "«sku»"), leaf("skuText", "text", "«sku»", {}, 410)], ["V"], [tag, sku]);
    expect(job).toContain("^FN2002^FDS>0B^FS");
    const imported = importZplText(job, 8);
    expect(slots(imported)).toEqual([[2, "S>B"]]);
    expect(kinds(imported)).toEqual([FOLDED]);
  });

  it("folds every form of a variable and keeps the slot an embed reads", () => {
    const objects = [qr, leaf("mix", "text", "ID: «tag» «clock:Y»", {}, 410), leaf("bc", "code128", "«tag»", {}, 200), leaf("fb", "text", "«tag»", { blockWidth: 300, blockLines: 2 }, 500)];
    const job = batchOf(objects, ["a\\b"]);
    expect(job.match(/\^FN\d+\^FD/g)).toEqual(["^FN1^FD", "^FN2001^FD", "^FN4001^FD", "^FN6001^FD"]);
    const imported = importZplText(job, 8);
    expect(slots(imported)).toEqual([[1, ""]]);
    expect(batchAgain(imported)).toBe(job);
  });

  it("folds the form slot of each label of a row of separate labels", () => {
    const row: LabelConfig = { widthMm: 40, heightMm: 60, dpmm: 8, labelsAcross: { count: 2, gapMm: 2, separate: true } };
    const job = batchOf([{ ...qr, repeat: true }, { ...txt, y: 300, repeat: true }], ["R1", "R2", "R3", "R4"], [tag], row);
    expect(job).toContain("^FN2101^FDQA,R2^FS");
    const imported = importZplText(job, 8, row);
    expect(slots(imported)).toEqual([[1, ""]]);
    expect(renumbered(imported)).toEqual([]);
    expect(imported.batch?.dataset.rows).toEqual([["R1"], ["R2"], ["R3"], ["R4"]]);
  });

  it("folds the values a format holds where its recall fills no slot", () => {
    const imported = importZplText(recalled(`${TEXT_ON_1}\n${QR_ON_2001}`), 8);
    expect(slots(imported)).toEqual([[1, "x"]]);
    expect(imported.batch?.dataset.rows).toEqual([["x"]]);
  });

  it.each<[string, string, string]>([
    ["one name stands on both fields", "^FXTag^FS", "^FXTag^FS"],
    ["only the field of the variable has a name", "^FXTag^FS", ""],
  ])("folds where %s", (_title, onVariable, onForm) => {
    const format = `${STORED}\n${onVariable}^FO20,415^A0N,30,0^FN1^FS\n${onForm}^FO20,20^BQN,2,4^FN2001^FS\n^XZ`;
    const imported = importZplText(`${format}\n${RECALL}${filled([1, "a"], [2001, "QA,a"])}^XZ`, 8);
    expect(slots(imported)).toEqual([[1, ""]]);
    expect(imported.batch?.dataset.rows).toEqual([["a"]]);
  });

  it("folds where the field of the form carries a comment the parser reads as no name", () => {
    const format = `${STORED}\n^FO20,415^A0N,30,0^FN1^FS\n^FXclock:Y^FS^FO20,20^BQN,2,4^FN2001^FS\n^XZ`;
    const imported = importZplText(`${format}\n${RECALL}${filled([1, "a"], [2001, "QA,a"])}^XZ`, 8);
    expect(slots(imported)).toEqual([[1, ""]]);
  });

  it("folds a named form slot the open design knows as a form", () => {
    const format = `${STORED}\n^FO20,415^A0N,30,0^FN1^FS\n^FXTrackingCode^FS^FO20,20^BQN,2,4^FN2001^FS\n^XZ`;
    const known = new Map([["R:F.ZPL", new Set([2001])]]);
    const imported = importZplText(`${format}\n${RECALL}${filled([1, "a"], [2001, "QA,a"])}^XZ`, 8, undefined, known);
    expect(slots(imported)).toEqual([[1, ""]]);
  });

  it("folds the format of another writer whose rows hold one value in both slots and name neither, a case left ambiguous on purpose", () => {
    const format = `${STORED}\n^FO20,20^A0N,30,0^FN1^FS\n^FO20,100^BCN,80,Y,N,N^FN2001^FS\n^XZ`;
    const rows = ["A1", "B2"].map((value) => `${RECALL}${filled([1, value], [2001, value])}^XZ`);
    const imported = importZplText([format, ...rows].join("\n"), 8);
    expect(slots(imported)).toEqual([[1, ""]]);
    expect(imported.batch?.dataset.rows).toEqual([["A1"], ["B2"]]);
  });
});

describe("a page whose form slot folded", () => {
  const job = batchOf([leaf("bc", "code128", "«tag»"), txt], ["A>B"]);
  const [format = ""] = job.split("\n^XA\n");

  it("replays its bytes while no field is edited", () => {
    const imported = importZplText(job, 8);
    expect(imported.pages[0]?.overlay?.regenSafe).toBe(false);
    expect(generateMultiPageZPL({ ...label, ...imported.labelConfig }, imported.pages, imported.variables)).toBe(`${format}\n`);
  });

  it("writes every field anew on the slot of its form at the first edit", () => {
    const imported = importZplText(job, 8);
    const [page] = imported.pages;
    if (!page) throw new Error("fixture");
    const edited = { ...page, objects: page.objects.map((o) => (o.type === "text" ? { ...o, dirty: true } : o)) };
    const zpl = generateMultiPageZPL({ ...label, ...imported.labelConfig }, [edited], imported.variables);
    expect(zpl.match(/\^FN\d+/g)).toEqual(["^FN2001", "^FN1"]);
  });

  it("reports the finding that a form slot folded onto its variable", () => {
    expect(kinds(importZplText(job, 8))).toEqual([FOLDED]);
  });

  it("reports no slot where the form slot of a barcode and the slot of a text hold one value with a tab", () => {
    const lot: DesignVariable = { id: "l", name: "lot", fnNumber: 2, defaultValue: "A1\tB2" };
    const own = batchOf([leaf("code", "qrcode", "«lot»"), leaf("lot", "text", "«lot»", {}, 410), leaf("asset", "text", "«tag»", {}, 600)], ["R1", "R2"], [tag, lot]);
    const imported = importZplText(own, 8, label);
    expect(slots(imported)).toEqual([[2, "A1\tB2"], [1, ""]]);
    expect(asWritten(imported)).toEqual([]);
  });

  it("reports the reason the page already had where an edit rewrote it before the fold", () => {
    const imported = importZplText(recalled("^BY2^FO20,20^A0N,30,0^FN1^FD12345^FS^FO20,100^BCN,50^FN2001^FD12345^FS"), 8);
    expect(slots(imported)).toEqual([[1, "12345"]]);
    expect(imported.pages[0]?.overlay?.regenSafe).toBe(false);
    expect(kinds(imported)).toEqual(["lossyEdit a barcode without an in-field ^BY"]);
  });
});

describe("the slot layout an imported page remembers", () => {
  const NAMED = { storedFormatPath: "E:LBL.ZPL" };
  const filledTag = { ...tag, defaultValue: "A1" };
  const namedBatch = (page: object): string => generateBatchZpl(pageLabelConfig(label, page), [qr, txt], [tag], { headers: ["asset"], rows: [["R1"], ["R2"]] }, { bindings: { t: "asset" } });

  it("sets the layout of forms where a form slot folds under the name of the page", () => {
    const job = namedBatch({ ...NAMED, storedFormatSlots: "forms" });
    const imported = importZplText(job, 8);
    expect(imported.pages.map((p) => p.storedFormatSlots)).toEqual(["forms"]);
    expect(batchAgain(imported)).toBe(job);
  });

  it("sets no layout where both forms share the slot of the variable", () => {
    const stored = generateMultiPageZPL(label, [{ objects: [txt, qr], ...NAMED }, { objects: [txt, qr], ...NAMED, storedFormatDelivery: "printer" }], [filledTag]);
    const imported = importZplText(stored, 8);
    const [page] = imported.pages;
    if (!page || imported.pages.length !== 1) throw new Error("fixture");
    expect(page).not.toHaveProperty("storedFormatSlots");
    const printed = { ...label, ...imported.labelConfig };
    expect(stored.startsWith(generateMultiPageZPL(printed, imported.pages, imported.variables))).toBe(true);
    const edited = { ...page, objects: page.objects.map((o) => (o.type === "text" ? { ...o, dirty: true } : o)) };
    const slotsOf = (zpl: string) => [...new Set(zpl.match(/\^FN\d+/g))];
    expect(slotsOf(generateMultiPageZPL(printed, [edited], imported.variables))).toEqual(["^FN1"]);
    expect(slotsOf(generateMultiPageZPL(printed, [{ ...edited, storedFormatDelivery: "printer" }], imported.variables))).toEqual(["^FN1"]);
  });

  it("sets no layout on a batch that shares the slot under the name of the page", () => {
    const imported = importZplText(namedBatch(NAMED), 8);
    expect(imported.pages).toHaveLength(1);
    expect(imported.pages[0]).not.toHaveProperty("storedFormatSlots");
  });
});

describe("a batch under its own path with a prompt on a variable written in two forms", () => {
  const asked: DesignVariable = { ...tag, prompt: "Scan tag" };
  const job = batchOf([txt, qr], ["v1", "v2"], [asked]);

  it("writes the QR code in its own form again after the import", () => {
    expect(job).toContain('^FN1"Scan tag"^FS');
    expect(job).toContain("^FN1^FDv1^FS\n^FN2001^FDQA,v1^FS");
    const imported = importZplText(job, 8);
    expect(imported.pages[0]).not.toHaveProperty("storedFormatSlots");
    expect(imported.variables.map((v) => [v.fnNumber, v.prompt])).toEqual([[1, "Scan tag"], [2, undefined]]);
    expect(renumbered(imported)).toEqual(["rowSlotRenumbered ^FN2001 → ^FN2"]);
    const again = batchAgain(imported);
    expect(again).toBe(job.replaceAll("^FN2001", "^FN2"));
    expect(batchAgain(importZplText(again, 8))).toBe(again);
  });
});

describe("a slot in a form band that stays a variable of its own", () => {
  const twoVariables = (zpl: string, open?: LabelConfig) => {
    const imported = importZplText(zpl, 8, open);
    expect(imported.variables).toHaveLength(2);
    expect(renumbered(imported)).toHaveLength(1);
    expect(kinds(imported)).not.toContain(FOLDED);
    return imported;
  };

  it("keeps a slot in a form band a variable of its own where no block recalls the page", () => {
    twoVariables(`^XA\n${TEXT_ON_1}\n${QR_ON_2001}\n^XZ`);
    const named = importZplText("^XA^FXDescription^FO20,20^A0N,30,0^FN1^FD^FS^FXTrackingCode^FO20,100^BCN,80,Y,N,N^FN2001^FD^FS^XZ", 8);
    expect(named.variables.map((v) => v.name)).toEqual(["Description", "TrackingCode"]);
  });

  it("keeps a slot in a form band a variable of its own where every recall holds an empty value", () => {
    const format = `${STORED}\n^FO20,415^A0N,30,0^FN1^FS\n^FO20,20^BQN,2,4^FN2001^FS\n^XZ`;
    const imported = twoVariables(`${format}\n${RECALL}${filled([1, ""], [2001, ""])}^XZ\n${RECALL}${filled([1, ""], [2001, ""])}^XZ`);
    expect(imported.batch?.dataset.rows).toEqual([["", ""], ["", ""]]);
  });

  it("keeps a slot in a form band a variable of its own where the source names the field of the variable apart from its own", () => {
    const format = `${STORED}\n^FXDescription^FS^FO20,20^A0N,30,0^FN1^FS\n^FXTrackingCode^FS^FO20,100^BCN,80,Y,N,N^FN2001^FS\n^XZ`;
    const rows = ["A1", "B2"].map((value) => `${RECALL}${filled([1, value], [2001, value])}^XZ`);
    const imported = twoVariables([format, ...rows].join("\n"));
    expect(imported.variables.map((v) => v.name)).toEqual(["Description", "TrackingCode"]);
    expect(imported.batch?.dataset.rows).toEqual([["A1", "A1"], ["B2", "B2"]]);
  });

  it.each<[string, string[]]>([
    ["one recall", ["A1"]],
    ["two recalls", ["A1", "B2"]],
  ])("keeps a slot in a form band a variable of its own where only its field has a name, with %s", (_title, values) => {
    const format = `${STORED}\n^FO20,415^A0N,30,0^FN1^FS\n^FXTrackingCode^FS^FO20,20^BQN,2,4^FN2001^FS\n^XZ`;
    const rows = values.map((value) => `${RECALL}${filled([1, value], [2001, `QA,${value}`])}^XZ`);
    const imported = twoVariables([format, ...rows].join("\n"));
    expect(imported.variables.map((v) => v.name)).toEqual(["field_1", "TrackingCode"]);
    expect(imported.batch?.dataset.headers).toEqual(["field_1", "TrackingCode"]);
    expect(imported.batch?.dataset.rows).toEqual(values.map((value) => [value, value]));
  });

  it("keeps a slot in a form band a variable of its own where the 99 slots leave its format no column", () => {
    const taken = Array.from({ length: 99 }, (_, n) => `^FO20,${30 + n}^A0N,10,10^FN${n + 1}^FDv${n + 1}^FS`).join("");
    const recall = `^XA^XFR:F.ZPL${filled([1, "X"], [2001, "QA,X"])}^XZ`;
    const job = `^XA${taken}^XZ\n${STORED}^FO20,415^A0N,30,0^FN1^FS^FO20,20^BQN,2,4^FN2001^FS^XZ\n${recall}`;
    const imported = importZplText(job, 8);
    expect(imported.batch).toBeUndefined();
    expect(imported.pages).toHaveLength(3);
    expect(contents(imported, 1)).toEqual(["«field_1»", ""]);
    expect(imported.pages[1]).not.toHaveProperty("storedFormatSlots");
    expect(kinds(imported)).not.toContain(FOLDED);
    expect(kinds(imported).filter((kind) => kind.includes("^FN2001"))).toEqual(["partial ^FN2001", "partial ^FN2001"]);
    expect(generateMultiPageZPL({ ...label, ...imported.labelConfig }, imported.pages, imported.variables)).toBe(job);
  });

  it("leaves a value of the format as written where the 99 slots leave its form slot no column", () => {
    const taken = Array.from({ length: 98 }, (_, n) => `^FO20,${30 + n}^A0N,10,10^FN${n + 1}^FDv${n + 1}^FS`).join("");
    const format = `${STORED}^FO32000,32000^FN2^FDa<<>b^FS^FO20,600^A0N,30,0^TBN,150,100^FE#^FDID #2#^FS^FO20,415^A0N,30,0^FN1^FS^FO20,20^BQN,2,4^FN2001^FS^XZ`;
    const imported = importZplText(`^XA${taken}^XZ\n${format}\n^XA^XFR:F.ZPL${filled([1, "X"], [2001, "QA,X"])}^XZ`, 8);
    expect(imported.pages[1]).not.toHaveProperty("storedFormatSlots");
    expect(imported.variables.find((v) => v.fnNumber === 99)?.defaultValue).toBe("a<<>b");
  });

  it("keeps a slot in a form band a variable of its own where the page declares no slot it could be a form of", () => {
    const imported = twoVariables(recalled(`^FO20,415^A0N,30,0^FN2^FDx^FS\n${QR_ON_2001}`));
    expect(renumbered(imported)).toEqual(["rowSlotRenumbered ^FN2001 → ^FN1"]);
  });

  it("keeps a slot in a form band a variable of its own where a field embeds it", () => {
    twoVariables(recalled(`${TEXT_ON_1}\n${QR_ON_2001}\n^FO20,600^A0N,30,0^FE#^FDID #2001#^FS`));
  });

  it("keeps a slot in a form band a variable of its own where its default is another value than the default of the variable", () => {
    twoVariables(recalled(`${TEXT_ON_1}\n^FO20,20^BQN,2,4^FN2001^FDQA,y^FS`));
  });

  it("keeps a slot in a form band a variable of its own where a recall fills it with another value than the slot of the variable", () => {
    const format = "^XA^DFR:F.ZPL^FS\n^FO20,415^A0N,30,0^FN1^FS\n^FO20,20^BQN,2,4^FN2001^FS\n^XZ";
    const imported = twoVariables(`${format}\n^XA^XFR:F.ZPL^FN1^FDa^FS^FN2001^FDQA,a^FS^XZ\n^XA^XFR:F.ZPL^FN1^FDb^FS^FN2001^FDQA,c^FS^XZ`);
    expect(imported.batch?.dataset.rows).toEqual([["a", "a"], ["b", "c"]]);
  });

  it("keeps a slot in a form band a variable of its own where a recall that stays a page fills it with another value", () => {
    const format = "^XA^DFR:F.ZPL^FS\n^FO20,415^A0N,30,0^FN1^FS\n^FO20,20^BQN,2,4^FN2001^FS\n^XZ";
    const imported = importZplText(`${format}\n^XA^XFR:F.ZPL^FO5,5^A0N,20,20^FDown^FS^FN1^FDa^FS^FN2001^FDQA,b^FS^XZ`, 8);
    expect(imported.batch).toBeUndefined();
    expect(new Set(contents(imported)).size).toBe(2);
    expect(renumbered(imported)).toEqual(["rowSlotRenumbered ^FN2001 → ^FN2"]);
  });

  it("keeps a slot in a form band a variable of its own where its field writes the form of the field on the slot of the variable", () => {
    const imported = twoVariables(recalled("^FO20,20^A0N,30,0^FN1^FS^FO20,100^A0N,30,0^FN2001^FS", filled([1, "v"], [2001, "v"])));
    expect(new Set(contents(imported)).size).toBe(2);
  });

  it("keeps every slot in a form band a variable of its own where three texts read the slot of the variable and two of its bands", () => {
    const imported = importZplText(recalled("^FO20,20^A0N,30,0^FN1^FS^FO20,100^A0N,30,0^FN2001^FS^FO20,180^A0N,30,0^FN4001^FS", filled([1, "v"], [2001, "v"], [4001, "v"])), 8);
    expect(imported.variables).toHaveLength(3);
    expect(renumbered(imported)).toHaveLength(2);
    expect(kinds(imported)).not.toContain(FOLDED);
  });

  it("keeps a slot in a form band a variable of its own where a text and a QR code both read it", () => {
    const imported = twoVariables(recalled("^FO20,20^A0N,30,0^FN1^FS^FO20,100^A0N,30,0^FN2001^FS^FO20,200^BQN,2,4^FN2001^FS", filled([1, "v"], [2001, "v"])));
    const [first, second, third] = contents(imported);
    expect(second).toBe(third);
    expect(second).not.toBe(first);
  });

  it("keeps a slot in a form band a variable of its own where a ^HV asks for it, and the question follows it", () => {
    const imported = twoVariables(recalled(`${TEXT_ON_1}\n${QR_ON_2001}\n^HV2001,8^FS`));
    expect(imported.pages[0]?.hostCommands).toEqual(["^HV2,8"]);
  });

  it("keeps a slot in a form band a variable of its own where a block that recalls the page stays a page", () => {
    const recall = "^XA^XFR:F.ZPL^FO5,5^A0N,20,20^FDown^FS^FN1^FDX^FS^FN2001^FDQA,X^FS^XZ";
    const job = `^XA^DFR:F.ZPL^FS^FO20,415^A0N,30,0^FN1^FS^FO20,20^BQN,2,4^FN2001^FS^XZ\n${recall}`;
    const imported = importZplText(job, 8);
    expect(imported.batch).toBeUndefined();
    expect(slots(imported)).toEqual([[1, "X"], [2, "QA,X"]]);
    expect(new Set(contents(imported)).size).toBe(2);
    const config = { ...label, ...imported.labelConfig };
    expect(generateMultiPageZPL(config, imported.pages, imported.variables)).toBe(job);
    const [page, ...rest] = imported.pages;
    if (!page) throw new Error("fixture");
    const edited = { ...page, objects: page.objects.map((o) => (o.type === "text" ? { ...o, dirty: true } : o)) };
    const [format = "", replayed] = generateMultiPageZPL(config, [edited, ...rest], imported.variables).split("\n^XZ\n");
    expect(format.match(/\^FN\d+/g)).toEqual(["^FN1", "^FN2"]);
    expect(replayed).toBe(recall);
  });

  it("keeps a slot in a form band a variable of its own where it asks a prompt of its own", () => {
    twoVariables(recalled(`${TEXT_ON_1}\n^FO20,20^BQN,2,4^FN2001"Tag"^FDQA,x^FS`));
  });

  it("keeps a slot in a form band a variable of its own where it lies in the last band", () => {
    twoVariables(recalled(`${TEXT_ON_1}\n^FO20,20^BQN,2,4^FN8000^FDQA,x^FS`));
  });
});

describe("a format the design knows in the layout of forms at the limit of 99 slots", () => {
  const first = (count: number): string => `^XA${Array.from({ length: count }, (_, n) => `^FO20,${30 + n}^A0N,10,10^FN${n + 1}^FD${n === 1 ? "a<b" : `v${n + 1}`}^FS`).join("")}^XZ\n`;
  const known = new Map([["E:LBL.ZPL", new Set([2101])]]);
  // Slot 101 lies above the slots of a design. Slot 2101 folds onto it only where a slot is free.
  const BLOCK_ON_2 = "^FO32000,32000^FN2^FDa<<>b^FS^FO20,600^A0N,30,0^TBN,150,100^FE#^FDID #2#^FS";
  const ON_101 = "^FO20,415^A0N,30,0^FN101^FDX^FS^FO20,20^BQN,2,4^FN2101^FDQA,X^FS";
  // Slot 3 is read in two forms, which disproves the layout the design knew.
  const DISPROVES = "^FO20,700^A0N,30,0^FN3^FDv3^FS^FO300,20^BQN,2,4^FN3^FDQA,v3^FS";

  it("shares the variable of a page that reads the same text and keeps the format in the layout of forms where one of its slots finds no slot", () => {
    const imported = importZplText(`${first(99)}^XA^DFE:LBL.ZPL^FS${BLOCK_ON_2}${ON_101}^XZ`, 8, undefined, known);
    expect(imported.pages[1]?.storedFormatSlots).toBe("forms");
    expect(contents(imported, 1)).toContain(`ID «${imported.variables.find((v) => v.fnNumber === 2)?.name}»`);
    expect(kinds(imported)).not.toContain("fnDefaultDropped ^FN2");
  });

  it("keeps the layout of forms where the block text joins a page by the text it reads, and leaves the last free slot to slot 101", () => {
    const imported = importZplText(`${first(98)}^XA^DFE:LBL.ZPL^FS${BLOCK_ON_2}${ON_101}${DISPROVES}^XZ`, 8, undefined, known);
    expect(imported.pages[1]?.storedFormatSlots).toBe("forms");
    expect(renumbered(imported)).toEqual(["rowSlotRenumbered ^FN101 → ^FN99"]);
  });

  it("folds a form slot onto the variable of another page where every slot is taken", () => {
    const format = "^XA^DFE:LBL.ZPL^FS^FO20,415^A0N,30,0^FN5^FDX^FS^FO20,20^BQN,2,4^FN2005^FDQA,X^FS^XZ";
    const imported = importZplText(`${first(99)}${format}`, 8, undefined, new Map([["E:LBL.ZPL", new Set([2005])]]));
    expect(kinds(imported)).toContain("fnDefaultDropped ^FN5");
    expect(kinds(imported)).not.toContain("partial ^FN2005");
  });

  it("reports the default it drops where the page ends in the shared layout", () => {
    const TAKES_THE_LAST_FREE_SLOT = "^FO20,800^A0N,30,0^FN5^FDother^FS";
    const imported = importZplText(`${first(98)}^XA^DFE:LBL.ZPL^FS${TAKES_THE_LAST_FREE_SLOT}${BLOCK_ON_2}${ON_101}${DISPROVES}^XZ`, 8, undefined, known);
    expect(imported.pages[1]).not.toHaveProperty("storedFormatSlots");
    expect(kinds(imported)).toContain("fnDefaultDropped ^FN2");
  });
});

describe("the slot of a composed field comes back as a variable of its own", () => {
  const COMPOSED = (from: number, to: number) => `composedSlot ^FN${from} → ^FN${to}`;

  it("reports the field as composed and replays the format", () => {
    const b: DesignVariable = { id: "b", name: "b", fnNumber: 2, defaultValue: "" };
    const job = generateBatchZpl(pageLabelConfig(label, {}), [leaf("mix", "text", "Tag: «tag» / «b»")], [tag, b],
      { headers: ["asset", "b"], rows: [["a1", "b1"], ["a2", ""]] }, { bindings: { t: "asset", b: "b" } });
    const [format = ""] = job.split("\n^XA\n");
    const imported = importZplText(job, 8);
    expect(kinds(imported)).toEqual([COMPOSED(8001, 1)]);
    expect(slots(imported)).toEqual([[1, ""]]);
    expect(contents(imported)).toEqual(["«field_8001»"]);
    expect(imported.batch?.dataset.rows).toEqual([["Tag: a1 / b1"], ["Tag: a2 / "]]);
    expect(generateMultiPageZPL({ ...label, ...imported.labelConfig }, imported.pages, imported.variables)).toBe(`${format}\n`);
  });

  it("still folds the form slot of a QR code beside a text and a mixed field", () => {
    const job = batchOf([txt, qr, leaf("mix", "text", "ID: «tag»", {}, 600)], ["x1", "x2"]);
    expect(job.match(/\^FN\d+\^FD/g)?.slice(0, 3)).toEqual(["^FN1^FD", "^FN8001^FD", "^FN2001^FD"]);
    const imported = importZplText(job, 8);
    expect(slots(imported)).toEqual([[1, ""], [2, ""]]);
    const [name = ""] = imported.variables.map((v) => v.name);
    expect(contents(imported)).toEqual([`«${name}»`, `«${name}»`, "«field_8001»"]);
    expect(kinds(imported)).toContain(COMPOSED(8001, 2));
    expect(renumbered(imported)).toEqual([]);
    expect(imported.batch?.dataset.rows).toEqual([["x1", "ID: x1"], ["x2", "ID: x2"]]);
  });

  it("folds the composed slot of a later label onto the slot of the first label", () => {
    const across: LabelConfig = { widthMm: 80, heightMm: 150, dpmm: 8, labelsAcross: { count: 2, gapMm: 2, separate: true } };
    const b: DesignVariable = { id: "b", name: "b", fnNumber: 2, defaultValue: "" };
    const job = generateBatchZpl(pageLabelConfig(across, {}), [{ ...leaf("mix", "text", "Tag: «tag» / «b»"), repeat: true }], [tag, b],
      { headers: ["asset", "b"], rows: [["a1", "b1"], ["a2", "b2"], ["a3", "b3"], ["a4", "b4"]] }, { bindings: { t: "asset", b: "b" } });
    expect(job.match(/\^FN\d+\^FD/g)?.slice(0, 2)).toEqual(["^FN8001^FD", "^FN8101^FD"]);
    const imported = importZplText(job, 8, across);
    expect(kinds(imported)).toEqual([COMPOSED(8001, 1)]);
    expect(slots(imported)).toEqual([[1, ""]]);
    expect(contents(imported)).toEqual(["«field_8001»", "«field_8001»"]);
    expect(imported.batch?.dataset.rows).toEqual([["Tag: a1 / b1"], ["Tag: a2 / b2"], ["Tag: a3 / b3"], ["Tag: a4 / b4"]]);
  });

  const BARE_ON_8001 = "^FO20,30^A0N,30,30^FN8001^FS";

  it("reports a bare lone field of a stored format as composed where a recall fills its slot", () => {
    expect(kinds(importZplText(recalled(BARE_ON_8001, filled([8001, "v"])), 8))).toEqual([COMPOSED(8001, 1)]);
  });

  it.each([
    ["lies outside a stored format", "^XA\n^FO20,30^A0N,30,30^FN8001^FDx^FS\n^XZ"],
    ["asks a prompt", recalled('^FO20,30^A0N,30,30^FN8001"Ask"^FS', filled([8001, "v"]))],
    ["holds data in the format", recalled("^FO20,30^A0N,30,30^FN8001^FDx^FS", filled([8001, "v"]))],
    ["is read by an embed", recalled("^FO32000,32000^FN8001^FS\n^FO20,30^A0N,30,30^FE#^FDa#8001#b^FS", filled([8001, "v"]))],
    ["is filled by no recall", recalled(`^FO20,415^A0N,30,0^FN1^FS\n${BARE_ON_8001}`, filled([1, "v"]))],
  ])("reports a slot in the band of the composed fields as a renumbered slot where it %s", (_why, zpl) => {
    const imported = importZplText(zpl, 8);
    expect(kinds(imported).filter((kind) => kind.startsWith("composedSlot"))).toEqual([]);
    expect(renumbered(imported).map((kind) => kind.slice(0, kind.indexOf(" →")))).toEqual(["rowSlotRenumbered ^FN8001"]);
  });
});

describe("a slot value on a page the import gives the layout of forms", () => {
  const FORMS = { storedFormatPath: "E:LBL.ZPL", storedFormatSlots: "forms" as const };
  const note: DesignVariable = { id: "n", name: "note", fnNumber: 2, defaultValue: "a<b" };
  const block = leaf("tb", "text", "ID «note»", { textMode: "tb", blockWidth: 300, blockHeight: 100 }, 300);
  const known = new Map([["E:LBL.ZPL", new Set<number>()]]);
  const stored = generateMultiPageZPL(label, [{ objects: [block], ...FORMS }], [note]);
  const job = generateBatchZpl(pageLabelConfig(label, FORMS), [qr, txt, block], [tag, note], { headers: ["asset", "note"], rows: [["R1", "x<y"]] }, { bindings: { t: "asset", n: "note" } });
  const noteFormat = (declared: string, path = "E:LBL.ZPL") => ["^XA", `^DF${path}^FS`, `^FO32000,32000^FN2^FD${declared}^FS`, "^FO20,60^A0N,30,0^TBN,150,100^FE#^FDID #2#^FS", "^XZ"];
  const noteRecall = (value: string) => ["^XA", "^XFE:LBL.ZPL^FS", `^FN2^FD${value}^FS`, "^XZ"];
  const noteJob = (declared: string, ...values: string[]): ZplImportResult => importZplText([...noteFormat(declared), ...values.flatMap(noteRecall), ""].join("\n"), 8, undefined, known);

  it("reads the default a mixed block text declares as its form writes it", () => {
    expect(stored).toContain("^FN2^FDa<<>b^FS");
    const imported = importZplText(stored, 8, undefined, known);
    expect(imported.pages.map((page) => page.storedFormatSlots)).toEqual(["forms"]);
    expect(slots(imported)).toEqual([[2, "a<b"]]);
    expect(written(imported)).toBe(stored);
  });

  it("reads the value a recall fills in as its form writes it", () => {
    expect(job).toContain("^FN2^FDx<<>y^FS");
    const imported = importZplText(job, 8);
    expect(imported.pages.map((page) => page.storedFormatSlots)).toEqual(["forms"]);
    expect(imported.batch?.dataset.rows).toEqual([["R1", "x<y"]]);
    expect(batchAgain(imported)).toBe(job);
  });

  it("leaves the default as the slot holds it where the page shares its slots", () => {
    const imported = importZplText(stored, 8);
    expect(imported.pages[0]).not.toHaveProperty("storedFormatSlots");
    expect(slots(imported)).toEqual([[2, "a<<>b"]]);
    expect(written(imported)).toBe(stored);
  });

  it("leaves a default as the slot holds it where no text writes those bytes in the form", () => {
    const imported = importZplText(stored.replace("^FDa<<>b^FS", "^FDx<<>y<z^FS"), 8, undefined, known);
    expect(imported.pages.map((page) => page.storedFormatSlots)).toEqual(["forms"]);
    expect(slots(imported)).toEqual([[2, "x<<>y<z"]]);
  });

  it("reads one variable from two pages that wrote its default as a block text", () => {
    const pages = [{ objects: [block], ...FORMS }, { objects: [block], ...FORMS, storedFormatPath: "E:OTHER.ZPL" }];
    const both = generateMultiPageZPL(label, pages, [note]);
    const imported = importZplText(both, 8, undefined, new Map([...known, ["E:OTHER.ZPL", new Set<number>()]]));
    expect(slots(imported)).toEqual([[2, "a<b"]]);
    expect(written(imported)).toBe(both);
  });

  it("reads the default as text where another page declares the slot bare", () => {
    const bare = "^XA\n^FO20,20^A0N,30,30^FN2^FS\n^XZ\n";
    const imported = importZplText(`${bare}${stored}`, 8, undefined, known);
    expect(slots(imported)).toEqual([[2, "a<b"]]);
  });

  it("reads the default of a slot whose variable another page declares", () => {
    const earlier = "^XA\n^FO20,20^A0N,30,30^FN2^FDzzz^FS\n^XZ\n";
    const imported = importZplText(`${earlier}${stored}`, 8, undefined, known);
    expect(slots(imported)).toEqual([[2, "zzz"], [1, "a<b"]]);
  });

  it("reads the default a mixed ^FB block text declares", () => {
    const lines = leaf("fb", "text", "ID «note»", { blockWidth: 300, blockLines: 2 }, 300);
    const document = generateMultiPageZPL(label, [{ objects: [lines], ...FORMS }], [{ ...note, defaultValue: "a\\b" }]);
    expect(document).toContain("^FN2^FDa\\\\b^FS");
    const imported = importZplText(document, 8, undefined, known);
    expect(slots(imported)).toEqual([[2, "a\\b"]]);
    expect(written(imported)).toBe(document);
  });

  it("keeps the anchor of a justified barcode on another page", () => {
    const barcode = "^FO200,250,1^BY2^BCN,50,Y,N,N^FN2";
    const format = ["^XA", "^DFE:LBL.ZPL^FS", "^PW320", "^LL480", "^FO32000,32000^FN2^FDa<<>b^FS", "^FO20,60^A0N,30,0^TBN,150,100^FE#^FDID #2#^FS", "^XZ"];
    const imported = importZplText([...format, "^XA", "^PW320", "^LL480", `${barcode}^FS`, "^XZ", ""].join("\n"), 8, undefined, known);
    expect(slots(imported)).toEqual([[2, "a<b"]]);
    expect(written(imported)).toContain(barcode);
  });

  const row: LabelConfig = { widthMm: 40, heightMm: 60, dpmm: 8, labelsAcross: { count: 2, gapMm: 2, separate: true } };

  it("reads the default every label of a row of separate labels declares", () => {
    const across = generateMultiPageZPL(row, [{ objects: [{ ...block, repeat: true }], ...FORMS }], [note]);
    expect(across).toContain("^FN102^FDa<<>b^FS");
    const imported = importZplText(across, 8, row, known);
    expect(imported.pages.map((page) => page.storedFormatSlots)).toEqual(["forms"]);
    expect(slots(imported)).toEqual([[2, "a<b"]]);
    expect(written(imported, row)).toBe(across);
  });

  it("reads the values a recall fills into the labels of a row of separate labels", () => {
    const across = generateBatchZpl(pageLabelConfig(row, FORMS), [{ ...block, repeat: true }], [note], { headers: ["note"], rows: [["x<y"], ["plain"]] }, { bindings: { n: "note" } });
    expect(across).toContain("^FN2^FDx<<>y^FS");
    const imported = importZplText(across, 8, row, known);
    expect(imported.pages.map((page) => page.storedFormatSlots)).toEqual(["forms"]);
    expect(imported.batch?.dataset.rows).toEqual([["x<y"], ["plain"]]);
    expect(batchAgain(imported, row)).toBe(across);
  });

  it("leaves the default as the slot holds it where a plain text of another page borrows the variable", () => {
    const others = Array.from({ length: 99 }, (_, k) => k + 1).filter((slot) => slot !== 2);
    const filler = `^XA\n${others.map((slot) => `^FO20,20^A0N,20,20^FN${slot}^FDf${slot}^FS`).join("\n")}\n^XZ\n`;
    const borrowing = '^XA\n^FO20,20^A0N,30,30^FN2"Other"^FDother^FS\n^XZ\n';
    // A prompt of its own keeps the bare slot from taking the value of the next page.
    const first = '^XA\n^FO20,20^A0N,30,30^FN2"First"^FS\n^XZ\n';
    for (const stream of [`${stored}${filler}${borrowing}`, `${first}${filler}${borrowing}${stored}`]) {
      const imported = importZplText(stream, 8, undefined, known);
      expect(kinds(imported)).toContain("fnDefaultDropped ^FN2");
      expect(imported.variables.find((v) => v.fnNumber === 2)?.defaultValue).toBe("a<<>b");
    }
  });

  it("leaves the default as the slot holds it where a slot of a recall template borrows the variable", () => {
    const others = Array.from({ length: 99 }, (_, k) => k + 1).filter((slot) => slot !== 2 && slot !== 60);
    const filler = `^XA\n${others.map((slot) => `^FO20,20^A0N,20,20^FN${slot}^FDf${slot}^FS`).join("\n")}\n^XZ\n`;
    const recall = "^XA\n^XFE:T.ZPL^FS\n^FN60^FDx^FS\n^XZ\n";
    const plain = "^XA\n^DFE:T.ZPL^FS\n^FO20,20^A0N,30,30^FN2^FDother^FS\n^FO20,60^A0N,30,30^FN60^FDc^FS\n^XZ\n";
    const imported = importZplText(`${stored}${filler}${plain}${recall}`, 8, undefined, known);
    expect(kinds(imported)).toContain("fnDefaultDropped ^FN2");
    expect(imported.variables.find((v) => v.fnNumber === 2)?.defaultValue).toBe("a<<>b");
  });

  it("leaves the default as the slot holds it where a ^FB block text reads the slot too", () => {
    const lines = leaf("fb", "text", "ID «note»", { blockWidth: 300, blockLines: 2 }, 450);
    const breaking = { ...note, defaultValue: "a\\&b" };
    const shared = generateMultiPageZPL(label, [{ objects: [qr, txt, lines, block], storedFormatPath: FORMS.storedFormatPath }], [{ ...tag, defaultValue: "T" }, breaking]);
    expect(shared).toContain("^FN2^FDa\\&b^FS");
    // The QR code on a form slot of its own makes the import give the page the layout of forms.
    const imported = importZplText(shared.replace("^FN1^FDQA,T^FS", "^FN2001^FDQA,T^FS"), 8, undefined, new Map([["E:LBL.ZPL", new Set([2001])]]));
    expect(imported.pages.map((page) => page.storedFormatSlots)).toEqual(["forms"]);
    expect(imported.variables.find((v) => v.fnNumber === 2)?.defaultValue).toBe("a\\&b");
  });

  it("leaves the values of a slot where a derived slot takes its number", () => {
    const format = ["^XA", "^DFE:LBL.ZPL^FS", TEXT_ON_1, QR_ON_2001, "^FO20,300^A0N,30,30^FN2002^FDa<<>b^FS", "^FO20,60^A0N,30,0^FB150,2,0,L^FE#^FDID #2#^FS", "^FO20,160^A0N,30,0^TBN,150,100^FE#^FDID #2#^FS", "^XZ"];
    const recall = ["^XA", "^XFE:LBL.ZPL^FS", "^FN1^FDr^FS", "^FN2001^FDQA,r^FS", "^FN2002^FDx<<>y^FS", "^FN2^FDw^FS", "^XZ", ""];
    const imported = importZplText([...format, ...recall].join("\n"), 8, undefined, new Map([["E:LBL.ZPL", new Set([2001])]]));
    expect(imported.pages.map((page) => page.storedFormatSlots)).toEqual(["forms"]);
    expect(slots(imported)).toEqual([[1, "x"], [3, "a<<>b"], [2, ""]]);
    expect(imported.batch?.dataset.rows).toEqual([["r", "x<<>y", "w"]]);
    expect(asWritten(imported)).toEqual([]);
  });

  const twoTexts = (): ZplImportResult => {
    const format = ["^XA", "^DFE:LBL.ZPL^FS", "^FO32000,32000^FN2^FDv^FS", "^FO20,60^A0N,30,0^FB150,2,0,L^FE#^FDID #2#^FS", "^FO20,160^A0N,30,0^TBN,150,100^FN2002^FDv^FS", "^XZ"];
    const recall = ["^XA", "^XFE:LBL.ZPL^FS", "^FN2^FDa\\&b^FS", "^FN2002^FDa\\&b^FS", "^XZ", ""];
    return importZplText([...format, ...recall].join("\n"), 8, undefined, new Map([["E:LBL.ZPL", new Set([2002])]]));
  };

  it("leaves the values of a recall as the slots hold them where two forms read it as different texts", () => {
    const imported = twoTexts();
    expect(imported.pages.map((page) => page.storedFormatSlots)).toEqual(["forms"]);
    expect(imported.batch?.dataset.rows).toEqual([["a\\&b"]]);
    expect(batchAgain(imported)).toContain("^FN2002^FDa\\&b^FS");
  });

  it("keeps the format apart from a page that reads the same bytes as another text, without an open design and on a row of separate labels", () => {
    const inline = "^XA\n^FO20,20^A0N,30,30^FN2^FDa<<>b^FS\n^XZ\n";
    for (const open of [undefined, rowOfTwo]) {
      const imported = importZplText(`${inline}${stored}`, 8, open, known);
      expect(imported.pages.map((page) => page.storedFormatSlots)).toEqual([undefined, "forms"]);
      expect(slots(imported)).toEqual([[2, "a<<>b"], [1, "a<b"]]);
      expect(asWritten(imported)).toEqual([]);
    }
  });

  it("reports the slot whose default no text writes in the form", () => {
    const imported = importZplText(stored.replace("^FDa<<>b^FS", "^FDx<<>y<z^FS"), 8, undefined, known);
    expect(asWritten(imported)).toEqual(["partial 0 ^FN2"]);
    expect(imported.report.partial).toContain("^FN2");
  });

  it("reports no slot whose default it reads as the form writes it", () => {
    expect(asWritten(importZplText(stored, 8, undefined, known))).toEqual([]);
  });

  it("reports the slot once where no text writes the values of two recalls in the form", () => {
    const imported = noteJob("v", "a<b", "c<d");
    expect(imported.pages.map((page) => page.storedFormatSlots)).toEqual(["forms"]);
    expect(imported.batch?.dataset.rows).toEqual([["a<b"], ["c<d"]]);
    expect(asWritten(imported)).toEqual(["partial 0 ^FN2"]);
  });

  it("reports the slot once where no text writes its default and its recall value in the form", () => {
    expect(asWritten(noteJob("x<y", "a<b"))).toEqual(["partial 0 ^FN2"]);
  });

  it("reports no slot where the form writes the value of every recall", () => {
    const imported = noteJob("v", "a<<>b", "c<<>d");
    expect(imported.batch?.dataset.rows).toEqual([["a<b"], ["c<d"]]);
    expect(asWritten(imported)).toEqual([]);
  });

  it("reports no slot of a job the app wrote", () => {
    expect(asWritten(importZplText(job, 8))).toEqual([]);
  });

  it("reports the variable once whose default no text writes in the form, on any label of a row of separate labels", () => {
    const across = generateMultiPageZPL(row, [{ objects: [{ ...block, repeat: true }], ...FORMS }], [note]).replaceAll("^FDa<<>b^FS", "^FDx<<>y<z^FS");
    const imported = importZplText(across, 8, row, known);
    expect(slots(imported)).toEqual([[2, "x<<>y<z"]]);
    expect(asWritten(imported)).toEqual(["partial 0 ^FN2"]);
  });

  it("reports the slot whose recall value no text writes in the form, in a row of separate labels", () => {
    const template = ["^XA", "^DFE:LBL.ZPL^FS", "^PW320", "^LL480", "^FO32000,32000^FN2^FD1234567^FS", "^FO190,105^A0N,30,0^TBN,150,100^FE#^FDID #2#^FS", "^FO240,250^A0I,30,0^FN102^FS", "^XZ"];
    const recalls = ["^XA", "^XFE:LBL.ZPL^FS", "^FN2^FDa<b^FS", "^FN102^FDTwo^FS", "^XZ", ""];
    const imported = importZplText([...template, ...recalls].join("\n"), 8, row, known);
    expect(slots(imported)).toEqual([[2, "1234567"]]);
    expect(imported.batch?.dataset.rows).toEqual([["a<b"], ["Two"]]);
    expect(asWritten(imported)).toEqual(["partial 0 ^FN2"]);
  });

  it("reports no slot in a row of separate labels whose value both layouts write alike", () => {
    const across = generateMultiPageZPL(row, [{ objects: [{ ...block, repeat: true }], ...FORMS }], [{ ...note, defaultValue: "plain" }]);
    const imported = importZplText(across, 8, row, known);
    expect(imported.pages.map((page) => page.storedFormatSlots)).toEqual(["forms"]);
    expect(asWritten(imported)).toEqual([]);
  });

  it("reports no slot of a later label where the row drops its own default", () => {
    const template = ["^XA", "^DFE:LBL.ZPL^FS", "^PW320", "^LL480", "^FO32000,32000^FN2^FDplain^FS", "^FO32000,32000^FN102^FDother^FS", "^FO20,305^A0N,30,0^TBN,300,100^FE#^FDID #2#^FS", "^FO188,305^A0N,30,0^TBN,300,100^FE#^FDID #102#^FS", "^XZ", ""];
    const imported = importZplText(template.join("\n"), 8, row, known);
    expect(kinds(imported)).toContain("rowDefaultDropped ^FN102");
    expect(slots(imported)).toEqual([[2, "plain"]]);
    expect(asWritten(imported)).toEqual([]);
  });

  it("reports the slot of the mixed block text where two forms read a recall value as different texts", () => {
    expect(asWritten(twoTexts())).toEqual(["partial 0 ^FN2"]);
  });

  const bothKnown = new Map([...known, ["E:OTHER.ZPL", new Set<number>()]]);

  it("reports the slot on each of two pages where both hold one variable", () => {
    const both = [...noteFormat("x<<>y<z"), ...noteFormat("x<<>y<z", "E:OTHER.ZPL"), ""].join("\n");
    const imported = importZplText(both, 8, undefined, bothKnown);
    expect(slots(imported)).toEqual([[2, "x<<>y<z"]]);
    expect(asWritten(imported)).toEqual(["partial 0 ^FN2", "partial 1 ^FN2"]);
  });

  it("reports the slot on the page the import numbers behind the recalls it folds", () => {
    const stream = [...noteFormat("v"), ...noteRecall("a<<>b"), ...noteRecall("c<<>d"), ...noteFormat("x<<>y<z", "E:OTHER.ZPL"), ""].join("\n");
    const imported = importZplText(stream, 8, undefined, bothKnown);
    expect(imported.pages).toHaveLength(2);
    expect(asWritten(imported)).toEqual(["partial 1 ^FN2"]);
  });

  it("reports the slot of a recall value on the page of its format behind another page", () => {
    const inline = ["^XA", "^FO20,20^A0N,30,30^FN5^FDx^FS", "^XZ"];
    const imported = importZplText([...inline, ...noteFormat("v"), ...noteRecall("a<b"), ""].join("\n"), 8, undefined, known);
    expect(asWritten(imported)).toEqual(["partial 1 ^FN2"]);
  });

  it("reports no slot where a page borrows the variable of another page", () => {
    const others = Array.from({ length: 99 }, (_, k) => k + 1).filter((slot) => slot !== 2);
    const filler = `^XA\n${others.map((slot) => `^FO20,20^A0N,20,20^FN${slot}^FDf${slot}^FS`).join("\n")}\n^XZ\n`;
    const first = "^XA\n^FO20,20^A0N,30,30^FN2^FDx<y^FS\n^XZ\n";
    const imported = importZplText(`${first}${filler}${stored}`, 8, undefined, known);
    expect(kinds(imported)).toContain("fnDefaultDropped ^FN2");
    expect(asWritten(imported)).toEqual([]);
  });

  it("reports no slot where the page shares its slots", () => {
    expect(asWritten(importZplText(stored.replace("^FDa<<>b^FS", "^FDx<<>y<z^FS"), 8))).toEqual([]);
  });

  it("reports no slot of a job the app wrote where a variable has more forms than the layout has bands", () => {
    const lone = (id: string, type: LeafType, extra: object, y: number) => leaf(id, type, "«tag»", extra, y);
    const readers = [txt, qr, lone("tb", "text", { textMode: "tb", blockWidth: 200, blockHeight: 40 }, 500), lone("fb", "text", { blockWidth: 200, blockLines: 2 }, 600), lone("bc", "code128", {}, 700), lone("b9", "upce", {}, 900)];
    const sixForms = generateBatchZpl(pageLabelConfig(label, FORMS), readers, [tag], { headers: ["asset"], rows: [["plain"]] }, { bindings: { t: "asset" } });
    const imported = importZplText(sixForms, 8);
    expect(imported.pages.map((page) => page.storedFormatSlots)).toEqual(["forms"]);
    expect(asWritten(imported)).toEqual([]);
  });

  it("reports no slot on a row of separate labels where a text and a QR code read a variable that asks a prompt", () => {
    const template = ["^XA", "^DFE:LBL.ZPL^FS", "^PW320", "^LL480", '^FO10,15^A0N,30,0^FN1"Ask A"^FS', "^FO178,15^A0N,30,0^FN101^FS", '^FO10,60^BY,,10^BQN,2,4^FN1"Ask A"^FS', "^FO178,60^BY,,10^BQN,2,4^FN101^FS",
      "^FO10,205^A0N,30,0^FN5^FS", "^FO178,205^A0N,30,0^FN105^FS", "^FO10,255^A0N,30,0^TBN,200,40^FN2005^FS", "^FO178,255^A0N,30,0^TBN,200,40^FN2105^FS", "^XZ"];
    const recalls = ["^XA", "^XFE:LBL.ZPL^FS", "^FN1^FDabc^FS", "^FN5^FDb^FS", "^FN101^FDabc^FS", "^FN105^FDb^FS", "^FN2005^FDb^FS", "^FN2105^FDb^FS", "^XZ", ""];
    const imported = importZplText([...template, ...recalls].join("\n"), 8, row);
    expect(imported.pages.map((page) => page.storedFormatSlots)).toEqual(["forms"]);
    expect(asWritten(imported)).toEqual([]);
  });

  it("reports no slot where a text and a QR code each declare it in their own form", () => {
    const declared = ["^XA", "^DFE:LBL.ZPL^FS", "^FO20,20^A0N,30,0^FN1^FDabc^FS", "^FO20,100^BQN,2,4^FN1^FDQA,abc^FS", "^FO20,300^A0N,30,0^TBN,150,100^FN2005^FDb^FS", "^FO20,400^A0N,30,0^FN5^FDb^FS", "^XZ", ""];
    const imported = importZplText(declared.join("\n"), 8, undefined, new Map([["E:LBL.ZPL", new Set([2005])]]));
    expect(imported.pages.map((page) => page.storedFormatSlots)).toEqual(["forms"]);
    expect(asWritten(imported)).toEqual([]);
  });
});

describe("a slot value on a page no recall fills", () => {
  const note: DesignVariable = { id: "n", name: "note", fnNumber: 2, defaultValue: "a<b" };
  const block = leaf("tb", "text", "ID «note»", { textMode: "tb", blockWidth: 300, blockHeight: 100 }, 300);
  const lines = leaf("fb", "text", "To: «note»", { blockWidth: 300, blockLines: 3 }, 450);
  const plain = leaf("plain", "text", "«note»", {}, 600);
  const direct = (imported: ZplImportResult): string => generateMultiPageZPL({ ...label, ...imported.labelConfig }, imported.pages, imported.variables);
  const TB_FIELD = "^FO20,60^A0N,30,0^TBN,150,100^FE#^FDID #2#^FS";
  const FB_FIELD = "^FO20,60^A0N,30,0^FB150,2,0,L^FE#^FDID #2#^FS";
  const page = (...fields: string[]): string => ["^XA", ...fields, "^XZ", ""].join("\n");

  it("reads the default a mixed block text declares as the block writes it", () => {
    const document = generateMultiPageZPL(label, [{ objects: [block] }], [note]);
    expect(document).toContain("^FN2^FDa<<>b^FS");
    const imported = importZplText(document, 8);
    expect(slots(imported)).toEqual([[2, "a<b"]]);
    expect(asWritten(imported)).toEqual([]);
    expect(written(imported)).toBe(document);
    expect(direct(imported)).toBe(document);
  });

  it("reads a line break of the value a ^FB block declares", () => {
    const document = generateMultiPageZPL(label, [{ objects: [lines] }], [{ ...note, defaultValue: "one\ntwo" }]);
    expect(document).toContain("^FN2^FDone\\&two^FS");
    const imported = importZplText(document, 8);
    expect(slots(imported)).toEqual([[2, "one\ntwo"]]);
    expect(written(imported)).toBe(document);
  });

  it("reads a line break of the value a ^TB block declares", () => {
    const document = generateMultiPageZPL(label, [{ objects: [block] }], [{ ...note, defaultValue: "one\ntwo" }]);
    expect(document).toContain("^FN2^FH_^FDone_0Atwo^FS");
    const imported = importZplText(document, 8);
    expect(slots(imported)).toEqual([[2, "one\ntwo"]]);
    expect(asWritten(imported)).toEqual([]);
    expect(written(imported)).toBe(document);
  });

  it("reads a line break from the ^FB escape another writer declared and writes the same bytes anew", () => {
    const imported = importZplText(page("^FO32000,32000^FN2^FDone\\&two^FS", FB_FIELD), 8);
    expect(slots(imported)).toEqual([[2, "one\ntwo"]]);
    expect(asWritten(imported)).toEqual([]);
    expect(written(imported)).toContain("^FN2^FDone\\&two^FS");
  });

  it("leaves a default as the slot holds it where the block writes those bytes from no value, and reports the slot", () => {
    const source = page("^FO32000,32000^FN2^FDa<b^FS", TB_FIELD);
    const imported = importZplText(source, 8);
    expect(slots(imported)).toEqual([[2, "a<b"]]);
    expect(asWritten(imported)).toEqual(["partial 0 ^FN2"]);
    expect(direct(imported)).toBe(source);
    expect(written(imported)).toContain("^FN2^FDa<<>b^FS");
  });

  it("leaves the default as the slot holds it where a plain text reads the variable too", () => {
    const document = generateMultiPageZPL(label, [{ objects: [block, plain] }], [{ ...note, defaultValue: "a<<>b" }]);
    expect(document).toContain("^FN2^FDa<<>b^FS");
    const imported = importZplText(document, 8);
    expect(slots(imported)).toEqual([[2, "a<<>b"]]);
    expect(asWritten(imported)).toEqual([]);
    expect(written(imported)).toBe(document);
  });

  it("reads the default as the block writes it under a name ^XF cannot recall, and reports no slot", () => {
    const known = new Map([["R:LONGNAMEA.ZPL", new Set<number>()]]);
    for (const value of ["a<<>b", "x<<>y<z"]) {
      const document = generateMultiPageZPL(label, [{ objects: [block], storedFormatPath: "R:LONGNAMEA.ZPL" }], [{ ...note, defaultValue: value }]);
      const imported = importZplText(document, 8, undefined, known);
      expect(slots(imported)).toEqual([[2, value]]);
      expect(asWritten(imported)).toEqual([]);
      expect(written(imported)).toBe(document);
    }
  });

  it.each<[string, LeafObject]>([
    ["a plain text", plain],
    ["a lone block text of its kind", leaf("lone", "text", "«note»", { textMode: "tb", blockWidth: 300, blockHeight: 100 }, 600)],
    ["a mixed block text of another kind", lines],
  ])("keeps one variable where a second page reads it in %s", (_reader, second) => {
    for (const pages of [[{ objects: [block] }, { objects: [second] }], [{ objects: [second] }, { objects: [block] }]]) {
      const document = generateMultiPageZPL(label, pages, [note]);
      expect(document).toContain("^FN2^FDa<<>b^FS");
      const imported = importZplText(document, 8);
      expect(slots(imported)).toEqual([[2, "a<b"]]);
      expect(asWritten(imported)).toEqual([]);
      expect(written(imported)).toBe(document);
    }
  });

  it("keeps one variable where a second page reads only one of the two a block text reads", () => {
    const other: DesignVariable = { id: "o", name: "other", fnNumber: 3, defaultValue: "c<d" };
    const both = leaf("both", "text", "ID «note» «other»", { textMode: "tb", blockWidth: 300, blockHeight: 100 }, 300);
    const document = generateMultiPageZPL(label, [{ objects: [both] }, { objects: [leaf("w", "text", "«other»", {}, 600)] }], [note, other]);
    const imported = importZplText(document, 8);
    expect(slots(imported)).toEqual([[2, "a<b"], [3, "c<d"]]);
    expect(written(imported)).toBe(document);
  });

  it("keeps two variables where two pages hold one slot with values that read as different texts", () => {
    const imported = importZplText(`${page("^FO32000,32000^FN2^FDa<<>b^FS", TB_FIELD)}${page("^FO20,20^A0N,30,30^FN2^FDc<d^FS")}`, 8);
    expect(slots(imported)).toEqual([[2, "a<b"], [1, "c<d"]]);
  });

  it("reads the default of a slot whose number a named format gives to a form of another variable", () => {
    // Under a name, the QR code of slot 1 would take slot 2001.
    const source = page("^FO20,20^A0N,30,0^FN1^FDabc^FS", "^FO20,100^BQN,2,4^FN1^FDQA,abc^FS", "^FO32000,32000^FN2001^FDa<<>b^FS", "^FO20,300^A0N,30,0^TBN,150,100^FE#^FDID #2001#^FS");
    const imported = importZplText(source, 8);
    expect(slots(imported)).toEqual([[1, "abc"], [2, "a<b"]]);
    expect(written(imported)).toContain("^FN2^FDa<<>b^FS");
  });

  it("keeps one variable where the first page declares the slot bare", () => {
    const stream = [page("^FO32000,32000^FN2^FS", TB_FIELD), page("^FO32000,32000^FN2^FDa<<>b^FS", TB_FIELD), page("^FO20,20^A0N,30,30^FN2^FDa<b^FS")];
    expect(slots(importZplText(stream.join(""), 8))).toEqual([[2, "a<b"]]);
  });

  it("tells the pages apart that read equal bytes as different texts, in every order of the pages", () => {
    const escapedText = page("^FO20,20^A0N,30,30^FN2^FDa<<>b^FS");
    const blockText = page("^FO32000,32000^FN2^FDa<<>b^FS", TB_FIELD);
    const plainText = page("^FO20,20^A0N,30,30^FN2^FDa<b^FS");
    const orders = [[escapedText, blockText, plainText], [escapedText, plainText, blockText], [blockText, escapedText, plainText], [blockText, plainText, escapedText], [plainText, escapedText, blockText], [plainText, blockText, escapedText]];
    for (const order of orders) {
      const imported = importZplText(order.join(""), 8);
      expect(imported.variables.map((v) => v.defaultValue).sort()).toEqual(["a<<>b", "a<b"]);
      expect(asWritten(imported)).toEqual([]);
      expect([...written(imported).matchAll(/\^FN\d+\^FD([^^]*)\^FS/g)].map((m) => m[1]).sort()).toEqual(["a<<>b", "a<<>b", "a<b"]);
    }
  });

  it("reads the default where a text that finds no ^FE character names the variable", () => {
    const named: DesignVariable = { id: "f", name: "field_2", fnNumber: 2, defaultValue: "a<b" };
    const reading = leaf("tb", "text", "ID «field_2»", { textMode: "tb", blockWidth: 300, blockHeight: 100 }, 300);
    const crowded = leaf("crowded", "text", `${FIELD_EMBED_CHARS.join("")} «field_2»`, {}, 600);
    const document = generateMultiPageZPL(label, [{ objects: [reading, crowded] }], [named]);
    expect(document).toContain("^FN2^FDa<<>b^FS");
    const imported = importZplText(document, 8);
    expect(slots(imported)).toEqual([[2, "a<b"]]);
    expect(written(imported)).toBe(document);
  });

  it("keeps a named format in the layout of forms apart from a page that reads another text from its slot, in both orders", () => {
    const known = new Map([["E:LBL.ZPL", new Set<number>()]]);
    const named = page("^DFE:LBL.ZPL^FS", "^FO32000,32000^FN2^FDa<<>b^FS", TB_FIELD);
    const other = page("^FO32000,32000^FN2^FDa<<><>b^FS", TB_FIELD);
    for (const stream of [named + other, other + named]) {
      const imported = importZplText(stream, 8, label, known);
      expect(imported.variables.map((v) => v.defaultValue).sort()).toEqual(["a<<>b", "a<b"]);
      expect(asWritten(imported)).toEqual([]);
      expect([...written(imported).matchAll(/\^FN\d+\^FD([^^]*)\^FS/g)].map((m) => m[1]).sort()).toEqual(["a<<><>b", "a<<>b"]);
    }
  });

  it("keeps one variable where a named format in the layout of forms and a plain text of another page read one text, in both orders, on one label and on a row of separate labels", () => {
    const known = new Map([["E:LBL.ZPL", new Set<number>()]]);
    const named = page("^DFE:LBL.ZPL^FS", "^FO32000,32000^FN2^FDa<<>b^FS", TB_FIELD);
    const other = page("^FO20,20^A0N,30,30^FN2^FDa<b^FS");
    for (const open of [label, rowOfTwo]) for (const stream of [named + other, other + named]) {
      const imported = importZplText(stream, 8, open, known);
      expect(slots(imported)).toEqual([[2, "a<b"]]);
      expect(asWritten(imported)).toEqual([]);
    }
  });

  it("keeps one variable where a named format in the shared layout and a plain text of another page hold one text, in both orders", () => {
    const named = page("^DFE:LBL.ZPL^FS", "^FO32000,32000^FN2^FDa<<>b^FS", TB_FIELD);
    const other = page("^FO20,20^A0N,30,30^FN2^FDa<<>b^FS");
    for (const stream of [named + other, other + named]) expect(slots(importZplText(stream, 8, label))).toEqual([[2, "a<<>b"]]);
  });

  it("reads the default where the escape makes the value too long for the rotated QR code beside the block text", () => {
    const long: DesignVariable = { id: "f", name: "field_2", fnNumber: 2, defaultValue: `${"a".repeat(1271)}<` };
    const reading = leaf("tb", "text", "ID «field_2»", { textMode: "tb", blockWidth: 300, blockHeight: 100 }, 300);
    const code = leaf("qr", "qrcode", "«field_2»", { rotation: "R", errorCorrection: "H" }, 500);
    const document = generateMultiPageZPL(label, [{ objects: [reading, code] }], [long]);
    expect(document).toContain("^GFA");
    expect(document).toContain(`^FN2^FD${"a".repeat(1271)}<<>^FS`);
    const imported = importZplText(document, 8);
    expect(slots(imported)).toEqual([[2, long.defaultValue]]);
    expect(written(imported)).toBe(document);
  });

  it("leaves the default as the slot holds it where a rotated QR code was drawn from those bytes, and reports the slot", () => {
    const code = codeDrawnFrom("a<<>b");
    const imported = importZplText(page("^FO32000,32000^FN2^FDa<<>b^FS", TB_FIELD, code.field), 8);
    expect(contents(imported)).toEqual(["ID «field_2»", "«field_2»"]);
    expect(slots(imported)).toEqual([[2, "a<<>b"]]);
    expect(asWritten(imported)).toEqual(["partial 0 ^FN2"]);
    expect(redrawn(imported)).toEqual([]);
    expect(written(imported)).toContain(code.graphic);
  });

  it("reads the default where a rotated QR code was drawn from the text the block reads", () => {
    const code = codeDrawnFrom("a<b");
    const imported = importZplText(page("^FO32000,32000^FN2^FDa<<>b^FS", TB_FIELD, code.field), 8);
    expect(slots(imported)).toEqual([[2, "a<b"]]);
    expect(asWritten(imported)).toEqual([]);
    expect(redrawn(imported)).toEqual([]);
    expect(written(imported)).toContain(code.graphic);
  });

  it("reads the default and reports the slot where a rotated QR code was drawn from a value other than the bytes of the slot and the text the block reads", () => {
    const imported = importZplText(page("^FO32000,32000^FN2^FDa<<>b^FS", TB_FIELD, codeDrawnFrom("other").field), 8);
    expect(slots(imported)).toEqual([[2, "a<b"]]);
    expect(asWritten(imported)).toEqual([]);
    expect(redrawn(imported)).toEqual(["partial 0 ^FN2"]);
  });

  it("reports the slot once on the first page, where two later pages only draw a rotated QR code from the text and the default stays as the first page drew it", () => {
    const first = page("^FO32000,32000^FN2^FDa<<>b^FS", TB_FIELD, codeDrawnFrom("a<<>b").field);
    const later = page(codeDrawnFrom("a<b").field);
    const imported = importZplText(first + later + later, 8);
    expect(slots(imported)).toEqual([[2, "a<<>b"]]);
    expect(asWritten(imported)).toEqual(["partial 0 ^FN2"]);
    expect(redrawn(imported)).toEqual(["partial 0 ^FN2"]);
  });

  /** The field of a rotated QR code whose graphic is written in another spelling. */
  const respelled = (field: string, spell: (data: string, bytesPerRow: number) => string, head = inFormatA): string =>
    field.replace(/\^GFA,(\d+,\d+,(\d+),)([0-9A-F]+)/, (_all, counts: string, perRow: string, data: string) => `^GF${head(counts)}${spell(data, Number(perRow))}`);
  const inFormatA = (counts: string): string => `A,${counts}`;
  const spaced = (counts: string): string => `A,${counts.replace(",", ", ")}`;
  const unchanged = (data: string): string => data;
  const lowercase = (data: string): string => data.toLowerCase();
  const binary = (data: string): string => (data.match(/../g) ?? []).map((byte) => String.fromCharCode(parseInt(byte, 16))).join("");

  it.each<[string, (data: string, bytesPerRow: number) => string, (counts: string) => string]>([
    ["in lowercase", lowercase, inFormatA],
    ["over several lines", (data) => (data.match(/.{1,80}/g) ?? []).join("\r\n"), inFormatA],
    ["with a colon for a repeated row", (data, perRow) => (data.match(new RegExp(`.{${perRow * 2}}`, "g")) ?? []).map((row, k, rows) => (k > 0 && rows[k - 1] === row ? ":" : row)).join(""), inFormatA],
    ["without the letter of its format", unchanged, (counts) => `,${counts}`],
    ["as binary data", binary, (counts) => `B,${counts}`],
    ["with a space before a byte count", unchanged, spaced],
    ["with a row of data past its byte count", (data, perRow) => data + "FF".repeat(perRow), inFormatA],
  ])("reads the default and reports no slot where a rotated QR code drawn from the text holds its graphic %s", (_spelling, spell, head) => {
    const code = codeDrawnFrom("a<b");
    const field = respelled(code.field, spell, head);
    expect(field).not.toBe(code.field);
    const imported = importZplText(page("^FO32000,32000^FN2^FDa<<>b^FS", TB_FIELD, field), 8);
    expect(contents(imported)).toEqual(["ID «field_2»", "«field_2»"]);
    expect(slots(imported)).toEqual([[2, "a<b"]]);
    expect(asWritten(imported)).toEqual([]);
    expect(redrawn(imported)).toEqual([]);
  });

  it.each<[string, (data: string) => string, (counts: string) => string]>([
    ["in lowercase", lowercase, inFormatA],
    ["with a space before a byte count", unchanged, spaced],
  ])("leaves the default as the slot holds it where a rotated QR code was drawn from those bytes and holds its graphic %s", (_spelling, spell, head) => {
    const imported = importZplText(page("^FO32000,32000^FN2^FDa<<>b^FS", TB_FIELD, respelled(codeDrawnFrom("a<<>b").field, spell, head)), 8);
    expect(slots(imported)).toEqual([[2, "a<<>b"]]);
    expect(asWritten(imported)).toEqual(["partial 0 ^FN2"]);
    expect(redrawn(imported)).toEqual([]);
  });

  it("leaves the default as the slot holds it where a rotated QR code was drawn from those bytes and holds its graphic as binary data with a tilde in it", () => {
    const code = leaf("qr", "qrcode", "«field_2»", { rotation: "R", magnification: 3 }, 200);
    const drawn = generateMultiPageZPL(label, [{ objects: [code] }], [{ id: "f", name: "field_2", fnNumber: 2, defaultValue: "a<<>b" }]).split("\n").find((line) => line.includes("^GFA")) ?? "";
    const field = respelled(drawn, binary, (counts) => `B,${counts}`);
    expect(field.slice(field.indexOf("^GFB"))).toContain("~");
    const imported = importZplText(page("^FO32000,32000^FN2^FDa<<>b^FS", TB_FIELD, field), 8);
    expect(contents(imported)).toEqual(["ID «field_2»", "«field_2»"]);
    expect(slots(imported)).toEqual([[2, "a<<>b"]]);
    expect(asWritten(imported)).toEqual(["partial 0 ^FN2"]);
    expect(redrawn(imported)).toEqual([]);
  });

  it("reports no slot for a rotated QR code drawn from the text, where a second code keeps the default of another variable as its slot holds it", () => {
    const fromBytes = codeDrawnFrom("c<<>d", 20, 400).field.replace("«field_2»", "«field_3»");
    const source = page("^FO32000,32000^FN2^FDa<<>b^FS", TB_FIELD, "^FO32000,32000^FN3^FDc<<>d^FS", "^FO20,120^A0N,30,0^TBN,150,100^FE#^FDNo #3#^FS", codeDrawnFrom("a<b").field, fromBytes);
    const imported = importZplText(source, 8);
    expect(slots(imported)).toEqual([[2, "a<b"], [3, "c<<>d"]]);
    expect(asWritten(imported)).toEqual(["partial 0 ^FN3"]);
    expect(redrawn(imported)).toEqual([]);
  });
});

describe("a slot value on a row of separate labels, on a page no recall fills", () => {
  const note: DesignVariable = { id: "n", name: "note", fnNumber: 2, defaultValue: "a<b" };
  const block = (x = 20): LeafObject => ({ ...leaf("tb", "text", "ID «note»", { textMode: "tb", blockWidth: 200, blockHeight: 100 }, 300), x });
  const lines = (x = 20): LeafObject => ({ ...leaf("fb", "text", "To: «note»", { blockWidth: 200, blockLines: 3 }, 300), x });
  const held = (zpl: string): string[] => [...zpl.matchAll(/\^FN(\d+)(?:\^FH.)?\^FD([^^]*)\^FS/g)].map((m) => `${m[1]} ${m[2]}`);
  const TB_ON_FIRST = "^FO20,60^A0N,30,0^TBN,150,100^FE#^FDID #2#^FS";
  /** A page as wide as the row, with one slot that a field of each label reads. */
  const spread = (onSecond: string): string => ["^XA", "^PW640", "^LL480", "^FO32000,32000^FN2^FDa<<>b^FS", TB_ON_FIRST, onSecond, "^XZ", ""].join("\n");

  it("reads the default a mixed block text declares on every label", () => {
    for (const [value, bytes] of [["a<b", "a<<>b"], ["a<<>b", "a<<><>b"]] as const) {
      const document = generateMultiPageZPL(rowOfTwo, [{ objects: [{ ...block(), repeat: true }] }], [{ ...note, defaultValue: value }]);
      expect(held(document)).toEqual([`2 ${bytes}`, `102 ${bytes}`]);
      const imported = importZplText(document, 8, rowOfTwo);
      expect(slots(imported)).toEqual([[2, value]]);
      expect(asWritten(imported)).toEqual([]);
      expect(written(imported, rowOfTwo)).toBe(document);
    }
  });

  it("reads one text from two labels whose blocks hold it in different forms", () => {
    const document = generateMultiPageZPL(rowOfTwo, [{ objects: [block(), lines(348)] }], [{ ...note, defaultValue: "a<b\\c" }]);
    expect(held(document)).toEqual(["2 a<<>b\\c", "102 a<b\\\\c"]);
    const imported = importZplText(document, 8, rowOfTwo);
    expect(slots(imported)).toEqual([[2, "a<b\\c"]]);
    expect(kinds(imported)).not.toContain("rowDefaultDropped ^FN102");
    expect(asWritten(imported)).toEqual([]);
    expect(written(imported, rowOfTwo)).toBe(document);
  });

  it("reads the default a design with one label declares, and its batch sends that text", () => {
    const single = generateMultiPageZPL(label, [{ objects: [lines()] }], [{ ...note, defaultValue: "one\ntwo" }]);
    expect(single).toContain("^FN2^FDone\\&two^FS");
    const imported = importZplText(single, 8, rowOfTwo);
    expect(slots(imported)).toEqual([[2, "one\ntwo"]]);
    expect(asWritten(imported)).toEqual([]);
    const [page] = imported.pages;
    if (!page) throw new Error("fixture");
    const batch = generateBatchZpl(pageLabelConfig({ ...rowOfTwo, ...imported.labelConfig }, page), page.objects, imported.variables, { headers: ["other"], rows: [["x"], ["y"]] }, { bindings: {} });
    expect(batch).toContain("^FDTo: one\\&two^FS");
  });

  it("reads the text where the blocks of both labels read one text from the slot", () => {
    const imported = importZplText(spread("^FO348,60^A0N,30,0^TBN,150,100^FE#^FDID #2#^FS"), 8, rowOfTwo);
    expect(slots(imported)).toEqual([[2, "a<b"]]);
    expect(asWritten(imported)).toEqual([]);
    expect(held(written(imported, rowOfTwo))).toEqual(["2 a<<>b", "102 a<<>b"]);
  });

  it("leaves the default as the slot holds it and reports the slot where the labels read it as different texts", () => {
    const imported = importZplText(spread("^FO348,60^A0N,30,0^FB150,2,0,L^FE#^FDID #2#^FS"), 8, rowOfTwo);
    expect(slots(imported)).toEqual([[2, "a<<>b"]]);
    expect(asWritten(imported)).toEqual(["partial 0 ^FN2"]);
  });

  it("reports the slot of a block whose default stays as written where a page that borrows the variable reads another text", () => {
    const others = Array.from({ length: 98 }, (_, k) => `^FO20,${200 + 2 * k}^A0N,10,10^FN${k === 0 ? 1 : k + 2}^FDv^FS`);
    const full = ["^XA", "^PW640", "^LL480", "^FO32000,32000^FN2^FDa<<>b^FS", TB_ON_FIRST, ...others, "^XZ"];
    const borrowing = ["^XA", "^PW640", "^LL480", "^FO20,60^A0N,30,0^FN2^FDzzz^FS", "^XZ", ""];
    const imported = importZplText([...full, ...borrowing].join("\n"), 8, rowOfTwo);
    expect(kinds(imported)).toContain("fnDefaultDropped ^FN2");
    expect(imported.variables.find((v) => v.fnNumber === 2)?.defaultValue).toBe("a<<>b");
    expect(asWritten(imported)).toEqual(["partial 0 ^FN2"]);
  });

  it("reads the default where a rotated QR code on the other label names the variable without a slot", () => {
    const reading = leaf("tb", "text", "ID «field_2»", { textMode: "tb", blockWidth: 200, blockHeight: 100 }, 300);
    const code: LeafObject = { ...leaf("qr", "qrcode", "«field_2»", { rotation: "R" }, 300), x: 420 };
    const single = generateMultiPageZPL(label, [{ objects: [reading, code] }], [{ ...note, name: "field_2" }]);
    expect(single).toContain("^GFA");
    expect(held(single)).toEqual(["2 a<<>b"]);
    const imported = importZplText(single, 8, rowOfTwo);
    expect(contents(imported)).toEqual(["ID «field_2»", "«field_2»"]);
    expect(slots(imported)).toEqual([[2, "a<b"]]);
    expect(asWritten(imported)).toEqual([]);
    expect(redrawn(imported)).toEqual([]);
  });

  it.each([
    ["the label of the block", 20],
    ["the other label", 348],
  ])("leaves the default as the slot holds it where a rotated QR code on %s was drawn from those bytes, and reports the slot", (_label, x) => {
    const code = codeDrawnFrom("a<<>b", x);
    const imported = importZplText(spread(code.field), 8, rowOfTwo);
    expect(slots(imported)).toEqual([[2, "a<<>b"]]);
    expect(asWritten(imported)).toEqual(["partial 0 ^FN2"]);
    expect(written(imported, rowOfTwo)).toContain(code.graphic);
  });

  it("leaves the default as the slot holds it where the row drew the rotated QR code of its second label from those bytes", () => {
    const code = codeDrawnFrom("a<<>b", 348, 200, rowOfTwo);
    expect(code.field).toContain("«field_2\\u007elabel1»");
    const imported = importZplText(spread(code.field), 8, rowOfTwo);
    expect(slots(imported)).toEqual([[2, "a<<>b"]]);
    expect(asWritten(imported)).toEqual(["partial 0 ^FN2"]);
    expect(written(imported, rowOfTwo)).toContain(code.graphic);
  });

  it("reads the default and reports the slot where a rotated QR code holds a clock that another year drew", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date(2025, 5, 15));
      const code = codeDrawnFrom("a<<>b", 20, 200, label, "«clock:Y» «field_2»");
      vi.setSystemTime(new Date(2026, 5, 15));
      const imported = importZplText(spread(code.field), 8, rowOfTwo);
      expect(slots(imported)).toEqual([[2, "a<b"]]);
      expect(asWritten(imported)).toEqual([]);
      expect(redrawn(imported)).toEqual(["partial 0 ^FN2"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("reports the slot whose recall value the form writes as other bytes, where a rotated QR code of the format is drawn otherwise too", () => {
    const code = codeDrawnFrom("other", 20, 300, label, "ID «field_2»");
    const format = ["^XA", "^DFE:LBL.ZPL^FS", "^PW640", "^LL960", "^FO32000,32000^FN2^FDa<<>b^FS", TB_ON_FIRST, "^FO32000,32000^FN102^FDa<<>b^FS", "^FO348,60^A0N,30,0^TBN,150,100^FE#^FDID #102#^FS", code.field, "^XZ"];
    const recall = ["^XA", "^XFE:LBL.ZPL^FS", "^FN2^FDx<<>y^FS", "^FN102^FDp<q^FS", "^XZ", ""];
    const imported = importZplText([...format, ...recall].join("\n"), 8, rowOfTwo, new Map([["E:LBL.ZPL", new Set<number>()]]));
    expect(imported.batch?.dataset.rows).toEqual([["x<y"], ["p<q"]]);
    expect(asWritten(imported)).toEqual(["partial 0 ^FN102"]);
    expect(redrawn(imported)).toEqual(["partial 0 ^FN2"]);
  });

  it("names a later label once where the row drops its default and writes its block other bytes", () => {
    const source = ["^XA", "^PW640", "^LL480", "^FO32000,32000^FN2^FD<<>\\&^FS", "^FO32000,32000^FN102^FD<<>\\&^FS", TB_ON_FIRST, "^FO20,200^A0N,30,0^FE#^FDNo #2#^FS", "^FO348,60^A0N,30,0^FB150,2,0,L^FE#^FDID #102#^FS", "^XZ", ""].join("\n");
    const imported = importZplText(source, 8, rowOfTwo);
    expect(slots(imported)).toEqual([[2, "<<>\\&"]]);
    expect(held(written(imported, rowOfTwo))).toEqual(["2 <<>\\&", "102 <<>\\\\&"]);
    expect(kinds(imported).filter((kind) => kind.endsWith("^FN102"))).toEqual(["rowDefaultDropped ^FN102"]);
  });

  it("reads the default of the first label where the row drops the differing default of a later label", () => {
    const imported = importZplText(spread("^FO348,60^A0N,30,0^FN102^FDzzz^FS"), 8, rowOfTwo);
    expect(kinds(imported)).toContain("rowDefaultDropped ^FN102");
    expect(slots(imported)).toEqual([[2, "a<b"]]);
    expect(asWritten(imported)).toEqual([]);
  });

  it("reads the text of a slot beside a slot that holds the number of a later label", () => {
    const source = ["^XA", "^PW640", "^LL480", "^FO32000,32000^FN2^FDa<<>b^FS", "^FO32000,32000^FN102^FDc<<>d^FS", TB_ON_FIRST,
      "^FO348,60^A0N,30,0^TBN,150,100^FE#^FDID #2#^FS", "^FO20,200^A0N,30,0^FB150,2,0,L^FE#^FDTo #102#^FS", "^XZ", ""].join("\n");
    const imported = importZplText(source, 8, rowOfTwo);
    expect(slots(imported)).toEqual([[2, "a<b"], [1, "c<<>d"]]);
    expect(asWritten(imported)).toEqual([]);
  });

  it("reads the text on a page that holds more slots than a label has", () => {
    const onFirst = Array.from({ length: 98 }, (_, k) => `^FO20,${100 + 40 * k}^A0N,20,20^FN${k + 2}^FDv^FS`);
    const beyond = ["^FO20,4100^A0N,20,20^FN201^FDw^FS", "^FO20,4140^A0N,20,20^FN202^FDw^FS"];
    const source = ["^XA", "^PW640", "^LL4800", "^FO20,20^A0N,20,20^FN1^FS", ...onFirst, ...beyond, "^FO32000,32000^FN101^FDa<<>b^FS", "^FO348,60^A0N,30,0^TBN,150,100^FE#^FDID #101#^FS", "^XZ", ""].join("\n");
    const imported = importZplText(source, 8, { ...rowOfTwo, heightMm: 600 });
    expect(imported.variables.find((v) => v.fnNumber === 1)?.defaultValue).toBe("a<b");
  });

  it("gives a bare design slot the text the block of a later label declares", () => {
    const source = ["^XA", "^PW640", "^LL480", "^FO20,60^A0N,30,0^FN2^FS", "^FO32000,32000^FN102^FDa<<>b^FS", "^FO348,60^A0N,30,0^TBN,150,100^FE#^FDID #102#^FS", "^XZ", ""].join("\n");
    const imported = importZplText(source, 8, rowOfTwo);
    expect(slots(imported)).toEqual([[2, "a<b"]]);
    expect(kinds(imported)).not.toContain("rowDefaultDropped ^FN102");
  });

  it("reads the text a later label declares where the row drops only the prompt of that label", () => {
    const source = ["^XA", "^PW640", "^LL480", '^FO20,60^A0N,30,0^FN2"First"^FS', '^FO32000,32000^FN102"Second"^FDa<<>b^FS', "^FO348,60^A0N,30,0^TBN,150,100^FE#^FDID #102#^FS", "^XZ", ""].join("\n");
    const imported = importZplText(source, 8, rowOfTwo);
    expect(kinds(imported)).toContain("rowDefaultDropped ^FN102");
    expect(slots(imported)).toEqual([[2, "a<b"]]);
  });

  const rowOfThree: LabelConfig = { ...rowOfTwo, labelsAcross: { count: 3, gapMm: 2, separate: true } };

  it("reads one text where a row of three puts the fields of two labels on one label, and reports the slot of the block it writes plain", () => {
    const plain: LeafObject = { ...leaf("plain", "text", "«note»", {}, 60), x: 348 };
    const mixed: LeafObject = { ...leaf("fb", "text", "To: «note»", { blockWidth: 150, blockLines: 3 }, 200), x: 250 };
    const document = generateMultiPageZPL(rowOfTwo, [{ objects: [plain, mixed] }], [{ ...note, defaultValue: "a\\b" }]);
    expect(held(document)).toEqual(["2 a\\\\b", "102 a\\b"]);
    const imported = importZplText(document, 8, rowOfThree);
    expect(slots(imported)).toEqual([[2, "a\\b"]]);
    expect(kinds(imported)).not.toContain("rowDefaultDropped ^FN102");
    expect(asWritten(imported)).toEqual(["partial 0 ^FN2"]);
  });

  /** A format of a row of two in the layout of forms, with a block on its first label and a plain text on its second. */
  const formatOfTwo = (prompt: string): string =>
    ["^XA", "^DFE:F.ZPL^FS", "^PW640", "^LL1200", `^FO32000,32000^FN2${prompt}^FDa<<>b^FS`, "^FO32000,32000^FN102^FDa<b^FS", "^FO250,105^A0N,30,0^TBN,110,90^FE#^FDID #2#^FS", "^FO348,405^A0N,30,0^FE#^FDTXT #102#^FS", "^XZ", ""].join("\n");
  const inForms = new Map([["E:F.ZPL", new Set<number>()]]);

  it("reports the slot of a named format whose block comes to read a plain slot, where a row of three puts the fields of two labels on one label and a prompt keeps them on one slot", () => {
    const imported = importZplText(formatOfTwo('"Note"'), 8, rowOfThree, inForms);
    expect(slots(imported)).toEqual([[2, "a<b"]]);
    expect(written(imported, rowOfThree)).toContain('^FN102"Note"^FDa<b^FS');
    expect(asWritten(imported)).toEqual(["partial 0 ^FN2"]);
  });

  it("reports no slot of a named format where a row of three puts the fields of two labels on one label and each form takes a slot of its own", () => {
    const imported = importZplText(formatOfTwo(""), 8, rowOfThree, inForms);
    expect(slots(imported)).toEqual([[2, "a<b"]]);
    expect(held(written(imported, rowOfThree))).toEqual(["102 a<b", "2102 a<<>b"]);
    expect(asWritten(imported)).toEqual([]);
  });

  it("reports the slot of a named format in the shared layout whose text comes to embed the slot of a block, where a row of three puts the fields of two labels on one label", () => {
    const source = ["^XA", "^DFE:F.ZPL^FS", "^PW640", "^LL1200", "^FO32000,32000^FN102^FDa<b^FS", "^FO235,105^A0N,30,0^TBN,80,100^FN2^FDa<<>b^FS", "^FO335,305^A0N,30,0^FE#^FDT#102#^FS", "^XZ", ""].join("\n");
    const imported = importZplText(source, 8, rowOfThree);
    expect(slots(imported)).toEqual([[2, "a<b"]]);
    expect(asWritten(imported)).toEqual(["partial 0 ^FN102"]);
  });

  it("reads one text where a QR code and a text block of two labels meet on one label, and writes each its data again", () => {
    const lone: LeafObject = { ...leaf("fb", "text", "«note»", { blockWidth: 200, blockLines: 3 }, 60), x: 348 };
    const code: LeafObject = { ...leaf("qr", "qrcode", "«note»", {}, 200), x: 250 };
    const document = generateMultiPageZPL(rowOfTwo, [{ objects: [lone, code] }], [{ ...note, defaultValue: "x_y" }]);
    const data = (zpl: string): string[] => held(zpl).map((slot) => slot.slice(slot.indexOf(" ") + 1));
    expect(data(document)).toEqual(["x_y", "QA,x_y"]);
    const imported = importZplText(document, 8, rowOfThree);
    expect(slots(imported)).toEqual([[2, "x_y"]]);
    expect(kinds(imported).filter((kind) => !kind.startsWith("lossyEdit"))).toEqual([]);
    expect(data(written(imported, rowOfThree))).toEqual(["x_y", "QA,x_y"]);
  });

  it("reports no slot where the fields alone on a slot lie on two labels in two forms", () => {
    const lone = leaf("fb", "text", "«note»", { blockWidth: 200, blockLines: 3 }, 60);
    const alone: LeafObject = { ...leaf("tb", "text", "«note»", { textMode: "tb", blockWidth: 200, blockHeight: 100 }, 60), x: 348 };
    const single = generateMultiPageZPL({ widthMm: 80, heightMm: 150, dpmm: 8 }, [{ objects: [lone, alone] }], [note]);
    expect(held(single)).toEqual(["2 a<b", "2 a<<>b"]);
    const imported = importZplText(single, 8, rowOfTwo);
    expect(slots(imported)).toEqual([[2, "a<b"]]);
    expect(asWritten(imported)).toEqual([]);
  });

  // Two labels of 152 dots. The inverted text reaches back onto the first label with the 24 bytes of the slot and stays on the second with the 8 characters it reads as.
  const narrow: LabelConfig = { widthMm: 40, heightMm: 60, dpmm: 8, labelsAcross: { count: 2, gapMm: 2, separate: true } };
  const LONG = "<<>".repeat(8);
  const INVERTED_ON_SECOND = "^FO116,250^A0I,30,0^FE#^FDID #102#^FS";

  it("leaves the default as the slot holds it where its text would move a field to another label", () => {
    const source = ["^XA", "^PW320", "^LL480", `^FO32000,32000^FN2^FD${LONG}^FS`, "^FO20,105^A0N,30,0^TBN,130,100^FE#^FDID #2#^FS", INVERTED_ON_SECOND, "^XZ", ""].join("\n");
    const imported = importZplText(source, 8, narrow);
    expect(slots(imported)).toEqual([[2, LONG]]);
    expect(held(written(imported, narrow))).toEqual([`2 ${LONG}`]);
    expect(written(importZplText(written(imported, narrow), 8, narrow), narrow)).toBe(written(imported, narrow));
  });

  it("leaves the default as the slot holds it where its text would move a field whose own default the row drops", () => {
    const source = ["^XA", "^PW320", "^LL480", `^FO32000,32000^FN2^FD${LONG}^FS`, "^FO32000,32000^FN102^FDzzz^FS", "^FO20,105^A0N,30,0^TBN,130,100^FE#^FDID #2#^FS", INVERTED_ON_SECOND, "^XZ", ""].join("\n");
    const imported = importZplText(source, 8, narrow);
    expect(kinds(imported)).toContain("rowDefaultDropped ^FN102");
    expect(slots(imported)).toEqual([[2, LONG]]);
  });

  const SHARING_THE_SLOT = ["^XA", "^PW320", "^LL480", `^FO32000,32000^FN2^FD${LONG}^FS`, "^FO20,105^A0N,30,0^TBN,130,100^FE#^FDID #2#^FS", "^FO100,250^A0I,30,0^FE#^FDID #102#^FS", "^XZ"];

  it("leaves the default as the slot holds it where a plain text comes to share the label slot of the block, as on one label", () => {
    const imported = importZplText([...SHARING_THE_SLOT, ""].join("\n"), 8, narrow);
    expect(slots(imported)).toEqual([[2, LONG]]);
    expect(asWritten(imported)).toEqual([]);
    expect(held(written(imported, narrow))).toEqual([`2 ${LONG}`]);
  });

  it("reports no slot for a rotated QR code drawn from the bytes of a default that stays as its slot holds it, where the row reads the text of another variable", () => {
    const other = ["^FO32000,32000^FN3^FDc<<>d^FS", "^FO20,300^A0N,30,0^TBN,130,100^FE#^FDNo #3#^FS"];
    const source = [...SHARING_THE_SLOT.slice(0, -1), ...other, codeDrawnFrom(LONG, 20, 340).field, "^XZ", ""].join("\n");
    const imported = importZplText(source, 8, narrow);
    expect(slots(imported)).toEqual([[2, LONG], [3, "c<d"]]);
    expect(asWritten(imported)).toEqual([]);
    expect(redrawn(imported)).toEqual([]);
  });

  it("reads the text where a field of a second page shares the variable by its text and holds other bytes for it, and reports the slot of the first page", () => {
    const named = ["^XA", "^DFE:B.ZPL^FS", "^PW320", "^LL480", "^FO20,60^A0N,30,30^FN2^FD<<<<<<<<^FS", "^XZ", ""];
    const imported = importZplText([...SHARING_THE_SLOT, ...named].join("\n"), 8, narrow);
    expect(slots(imported)).toEqual([[2, "<<<<<<<<"]]);
    expect(asWritten(imported)).toEqual(["partial 0 ^FN2"]);
  });

  it("leaves the default as the slot holds it where no field of the second page reads the slot that page declares", () => {
    const named = ["^XA", "^DFE:B.ZPL^FS", "^PW320", "^LL480", "^FO32000,32000^FN2^FD<<<<<<<<^FS", "^FO20,60^A0N,30,30^FDplain^FS", "^XZ", ""];
    const imported = importZplText([...SHARING_THE_SLOT, ...named].join("\n"), 8, narrow);
    expect(slots(imported)).toEqual([[2, LONG]]);
    expect(asWritten(imported)).toEqual([]);
  });

  it("leaves the default as the slot holds it where a format in the layout of forms holds the same bytes for the variable, and reports the slot of that format", () => {
    const named = ["^XA", "^DFE:B.ZPL^FS", "^PW320", "^LL480", `^FO32000,32000^FN2^FD${LONG}^FS`, "^FO20,60^A0N,30,0^TBN,130,100^FE#^FDID #2#^FS", "^XZ", ""];
    const imported = importZplText([...SHARING_THE_SLOT, ...named].join("\n"), 8, narrow, new Map([["E:B.ZPL", new Set<number>()]]));
    expect(slots(imported)).toEqual([[2, LONG]]);
    expect(asWritten(imported)).toEqual(["partial 1 ^FN2"]);
  });

  it("leaves the default of a named format as the slot holds it where its text would move a field, and keeps the record of each label", () => {
    const format = ["^XA", "^DFE:LBL.ZPL^FS", "^PW320", "^LL480", `^FO32000,32000^FN2^FD${LONG}^FS`, "^FO190,105^A0N,30,0^TBN,150,100^FE#^FDID #2#^FS", INVERTED_ON_SECOND, "^XZ"];
    const recalls = ["^XA", "^XFE:LBL.ZPL^FS", "^FN2^FDOne^FS", "^FN102^FDTwo^FS", "^XZ", "^XA", "^XFE:LBL.ZPL^FS", "^FN2^FDNext^FS", "^FN102^FDLast^FS", "^XZ", ""];
    const imported = importZplText([...format, ...recalls].join("\n"), 8, narrow, new Map([["E:LBL.ZPL", new Set<number>()]]));
    expect(slots(imported)).toEqual([[2, LONG]]);
    expect(imported.batch?.dataset.rows).toEqual([["One"], ["Two"], ["Next"], ["Last"]]);
    expect(asWritten(imported)).toEqual(["partial 0 ^FN2"]);
  });

  it("reports the slot of a block where a justified barcode of the slot lies on the other label by its anchor", () => {
    const source = ["^XA", "^PW320", "^LL480", "^FO20,60^A0N,30,0^TBN,150,100^FE#^FDID #2#^FS", "^FO200,250,1^BY2^BCN,50,Y,N,N^FN2^FD12<<>34^FS", "^XZ", ""].join("\n");
    const imported = importZplText(source, 8, narrow);
    expect(held(written(imported, narrow))).toEqual(["2 12<<><>34", "102 12<<>34"]);
    expect(asWritten(imported)).toEqual(["partial 0 ^FN2"]);
  });

  it("reports no slot where a barcode and a text of a later label hold a tab and the row writes every field again as it was", () => {
    const code: LeafObject = { ...leaf("code", "code128", "«note»"), x: 348 };
    const second: LeafObject = { ...leaf("second", "text", "«note»", {}, 150), x: 348 };
    const document = generateMultiPageZPL(rowOfTwo, [{ objects: [leaf("first", "text", "«note»", {}, 150), code, second] }], [{ ...note, defaultValue: "A1\tB2" }]);
    const imported = importZplText(document, 8, rowOfTwo);
    expect(asWritten(imported)).toEqual([]);
    expect(written(imported, rowOfTwo)).toBe(document);
  });

  it("judges a page of another dot density by the labels its fields lie on at that density", () => {
    const page = (density: string, second: number): string[] => ["^XA", density, "^PW640", "^LL480", "^FO32000,32000^FN2^FDa<<>b\\c^FS", "^FO20,60^A0N,30,0^TBN,130,100^FE#^FDID #2#^FS", "^FO32000,32000^FN102^FDa<b\\\\c^FS", `^FO${second},200^A0N,20,0^FB120,2,0,L^FE#^FDTo #102#^FS`, "^XZ"];
    const imported = importZplText([...page("^JMA", 348), ...page("^JMB", 180), ""].join("\n"), 8, rowOfTwo);
    expect(slots(imported)).toEqual([[2, "a<b\\c"]]);
    expect(asWritten(imported)).toEqual([]);
  });
});

describe("an import of a long run of pages", () => {
  it("groups the recalls once", () => {
    const zpl = "^XA^XZ".repeat(60_000);
    const started = performance.now();
    expect(importZplText(zpl, 8).pages).toHaveLength(60_000);
    expect(performance.now() - started).toBeLessThan(8000);
  }, 30_000);
});
