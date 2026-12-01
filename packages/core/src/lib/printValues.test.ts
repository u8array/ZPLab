import { describe, expect, it } from "vitest";
import { askedByZplJob, askedVariables, printDocument, type TypedValues } from "./printValues";
import type { LabelObject } from "../types/Group";
import type { LabelConfig } from "../types/LabelConfig";
import { importZplText } from "./zplImportService";
import { generateMultiPageZPL } from "./zplGenerator";
import { withPrompt, type Variable } from "../types/Variable";

const text = (id: string, content: string): LabelObject =>
  ({ id, type: "text", x: 10, y: 10, rotation: 0, props: { content, fontHeight: 30, fontWidth: 0, rotation: "N" } }) as never;

const lot: Variable = { id: "v1", name: "LOT", fnNumber: 1, defaultValue: "L42", prompt: "Lot number" };
const sku: Variable = { id: "v2", name: "SKU", fnNumber: 2, defaultValue: "S1" };
const pages = [{ objects: [text("t1", "«LOT»"), text("t2", "Sku «SKU»")] }];
const rows = { headers: ["lot"], rows: [["A1"], ["B2"]] };
const noRows = { headers: ["lot"], rows: [] };
const live = { bindings: { v1: "lot" } };
const orphaned = { bindings: { v1: "gone" } };
const typed: TypedValues = { v1: { value: "X9", over: "L42" } };

describe("askedVariables", () => {
  it("asks a prompted variable that a field prints", () => {
    expect(askedVariables([sku, lot], pages, null, null)).toEqual([lot]);
  });

  it("asks a variable whose column is gone", () => {
    expect(askedVariables([lot], pages, rows, orphaned)).toEqual([lot]);
  });

  it("does not ask a variable a row fills", () => {
    expect(askedVariables([lot], pages, rows, live)).toEqual([]);
  });

  it("asks a bound variable when the dataset has no row", () => {
    expect(askedVariables([lot], pages, noRows, live)).toEqual([lot]);
  });

  it("does not ask a variable no field prints", () => {
    expect(askedVariables([lot], [{ objects: [text("t2", "Sku «SKU»")] }], null, null)).toEqual([]);
  });

  it("does not ask a variable whose only field stays out of the export", () => {
    const group = { id: "g", type: "group", x: 0, y: 0, rotation: 0, includeInExport: false, children: [text("t1", "«LOT»")] } as never;
    expect(askedVariables([lot], [{ objects: [group] }], null, null)).toEqual([]);
  });

  it("keeps the list order", () => {
    const batch: Variable = { ...sku, prompt: "Batch" };
    expect(askedVariables([batch, lot], pages, null, null)).toEqual([batch, lot]);
  });
});

describe("printDocument", () => {
  const label: LabelConfig = { widthMm: 100, heightMm: 50, dpmm: 8 };
  const imported = [{ objects: pages[0]!.objects, overlay: { segments: [] } as never }];

  it.each<[string, Variable[], typeof rows | null, typeof live | null, string]>([
    ["prints the typed value in place of the default", [lot], null, null, "X9"],
    ["rests while the default differs from the one typed over", [{ ...lot, defaultValue: "L43" }], null, null, "L43"],
    ["rests without a prompt", [withPrompt(lot, "")], null, null, "L42"],
    ["rests while a row fills the variable", [lot], rows, live, "L42"],
    ["prints the typed value when the dataset has no row", [lot], noRows, live, "X9"],
    ["prints the typed value when the column is gone", [lot], rows, orphaned, "X9"],
  ])("%s", (_title, variables, dataset, mapping, printed) => {
    expect(printDocument({ variables, pages: imported }, label, typed, dataset, mapping).variables[0]?.defaultValue).toBe(printed);
  });

  it("changes the default and regenerates the pages", () => {
    const printed = printDocument({ variables: [lot, sku], pages: imported }, label, typed, null, null);
    expect(printed.variables).toEqual([{ ...lot, defaultValue: "X9" }, sku]);
    expect(printed.pages[0]).not.toHaveProperty("overlay");
  });

  it("returns the same document when no entry applies", () => {
    const untyped = { variables: [lot, sku], pages: imported };
    expect(printDocument(untyped, label, {}, null, null)).toBe(untyped);
    const resting = { variables: [{ ...lot, defaultValue: "L43" }, sku], pages: imported };
    expect(printDocument(resting, label, typed, null, null)).toBe(resting);
  });

  it("returns the same document for a value no field prints", () => {
    const fieldless = { variables: [lot, sku], pages: [{ objects: [text("t2", "Sku «SKU»")], overlay: { segments: [] } as never }] };
    expect(printDocument(fieldless, label, typed, null, null)).toBe(fieldless);
  });
});

describe("askedByZplJob", () => {
  const label = { widthMm: 100, heightMm: 60, dpmm: 8 };
  const code: Variable = { id: "v3", name: "CODE", fnNumber: 3, defaultValue: "C1", prompt: "Code" };
  // A rotated QR code goes out as a graphic, so it has no slot a recall could fill.
  const qr = { id: "q", type: "qrcode", x: 10, y: 80, rotation: 90, props: { content: "«CODE»", magnification: 4, errorCorrection: "M", model: 2, rotation: "R" } } as never as LabelObject;
  const objects = [text("t1", "«LOT»"), qr];

  it("asks for every asked variable of a page the job writes out", () => {
    expect(askedByZplJob([lot, code], [{ objects }], label, null, null)).toEqual([lot, code]);
    expect(askedByZplJob([lot, code], [{ objects, storedFormatPath: "E:JOB.ZPL" }], label, null, null)).toEqual([lot, code]);
  });

  it("leaves out what the recall of a stored format cannot fill", () => {
    const recalled = { objects, storedFormatPath: "E:JOB.ZPL", storedFormatDelivery: "setup" as const };
    expect(askedByZplJob([lot, code], [recalled], label, null, null)).toEqual([lot]);
    expect(askedByZplJob([lot, code], [recalled, { objects: [text("t2", "«CODE»")] }], label, null, null)).toEqual([lot, code]);
  });
});

describe("printDocument on a row of labels", () => {
  const liner: LabelConfig = { widthMm: 94, heightMm: 30, dpmm: 8, labelsAcross: { count: 3, gapMm: 2 } };
  const order = (zpl: string) => zpl.match(/\^FO\d+,\d+/g) ?? [];

  it("keeps the copies of an imported page behind every object when a typed value regenerates it", () => {
    const page = importZplText("^XA\n^FO20,30^GB200,40,40^FS\n^FO280,35^FR^A0N,30,30^FDHi^FS\n^XZ", 8).pages[0];
    if (!page) throw new Error("fixture");
    const [bar, reverse] = page.objects;
    if (!bar || !reverse) throw new Error("fixture");
    const doc = { variables: [lot], pages: [{ ...page, objects: [{ ...bar, repeat: true }, reverse, text("t1", "«LOT»")] }] };
    const untyped = order(generateMultiPageZPL(liner, doc.pages, doc.variables));
    expect(untyped.slice(0, 2)).toEqual(["^FO20,30", "^FO280,35"]);
    const printed = printDocument(doc, liner, typed, null, null);
    expect(printed.pages[0]?.overlay).toBeUndefined();
    expect(order(generateMultiPageZPL(liner, printed.pages, printed.variables, doc.variables))).toEqual(untyped);
  });
});
