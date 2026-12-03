import { describe, expect, it } from "vitest";
import type { LabelObject } from "@zplab/core/types/Group";
import type { Variable } from "@zplab/core/types/Variable";
import { printFields } from "./printFields";
import type { OutputRoute } from "./outputChoice";

const label = { widthMm: 100, heightMm: 60, dpmm: 8 };
const png = { kind: "file", format: "png", scope: "design" } as const;
const gtin: Variable = { id: "v1", name: "GTIN", fnNumber: 1, defaultValue: "(01)1", prompt: "GTIN" };
// A GS1 barcode whose whole payload is the variable, so only the encoder can judge it.
const gs1 = { id: "g", type: "code128", x: 0, y: 0, rotation: 0, props: { content: "«GTIN»", height: 100, moduleWidth: 2, printInterpretation: false, printInterpretationAbove: false, checkDigit: false, rotation: "N", gs1: true } } as unknown as LabelObject;
const doc = (variables: Variable[]) => ({ label, pages: [{ objects: [gs1] }], currentPageIndex: 0, variables, dataset: null, columnMapping: null });

describe("printFields", () => {
  it("shows the encoder's refusal under the field, without a dataset", () => {
    const fields = printFields(doc([gtin]), [gtin], png, true, () => "bwipp.GS1error");
    expect(fields).toEqual([{ variable: gtin, findings: [{ objectId: "g", kind: "renderFailed", severity: "error", detail: "bwipp.GS1error" }] }]);
  });

  it("passes the encoder the value that prints, at the page's density", () => {
    const printed = [{ ...gtin, defaultValue: "(01)04012345678901" }];
    const seen: [unknown, number][] = [];
    const fields = printFields(doc([gtin]), printed, png, true, (resolved, dpmm) => {
      seen.push([(resolved.props as { content: string }).content, dpmm]);
      return null;
    });
    expect(seen).toEqual([["(01)04012345678901", 8]]);
    expect(fields).toEqual([{ variable: printed[0], findings: [] }]);
  });
});

describe("printFields encodes only what a field can report", () => {
  const fixed = { ...gs1, id: "s", props: { ...(gs1 as { props: object }).props, content: "(01)04012345678901" } } as unknown as LabelObject;
  const encoded = (variables: Variable[], objects: LabelObject[]) => {
    const seen: string[] = [];
    const fields = printFields({ ...doc(variables), pages: [{ objects }] }, variables, png, true, (resolved) => {
      seen.push(resolved.id);
      return null;
    });
    return { seen, fields };
  };

  it("encodes nothing without an asked variable", () => {
    const { prompt: _prompt, ...silent } = gtin;
    expect(encoded([silent], [gs1, fixed])).toEqual({ seen: [], fields: [] });
  });

  it("leaves a barcode out that carries no asked variable", () => {
    expect(encoded([gtin], [gs1, fixed]).seen).toEqual(["g"]);
  });

  it("encodes a field that mixes an asked variable with another", () => {
    const sku: Variable = { id: "v3", name: "SKU", fnNumber: 3, defaultValue: "7" };
    const mixed = { ...gs1, id: "m", props: { ...(gs1 as { props: object }).props, content: "«GTIN»«SKU»" } } as unknown as LabelObject;
    expect(encoded([gtin, sku], [mixed, fixed]).seen).toEqual(["m"]);
  });
});

describe("printFields on a page whose other fields decide a finding", () => {
  const lot: Variable = { id: "v2", name: "LOT", fnNumber: 2, defaultValue: "L1", prompt: "Lot" };
  const sku: Variable = { id: "v3", name: "SKU", fnNumber: 3, defaultValue: "7" };
  const text = (id: string, content: string) =>
    ({ id, type: "text", x: 10, y: 10, rotation: 0, props: { content, fontHeight: 30, fontWidth: 0, rotation: "N" } }) as unknown as LabelObject;

  it("reports no embed character left when a field without an asked variable uses them up", () => {
    const objects = [text("a", "x «LOT» y"), text("b", "«SKU» #@|%&?!")];
    const fields = printFields({ ...doc([lot, sku]), pages: [{ objects }] }, [lot, sku], png, true, () => null);
    expect(fields).toEqual([{ variable: lot, findings: [{ objectId: "a", kind: "markerArmFailed", severity: "warning", detail: undefined }] }]);
  });
});

describe("printFields on a row of separate labels the records do not fill", () => {
  const three = { widthMm: 94, heightMm: 30, dpmm: 8, labelsAcross: { count: 3, gapMm: 2, separate: true } };
  const lot: Variable = { id: "v2", name: "LOT", fnNumber: 2, defaultValue: "L1" };
  const text = { id: "t", type: "text", x: 10, y: 10, rotation: 0, props: { content: "«LOT»", fontHeight: 30, fontWidth: 0, rotation: "N" } } as unknown as LabelObject;
  const source = { kind: "csv" as const, filename: "t.csv", importedAt: "", encoding: "utf-8", delimiter: ",", rowCount: 2 };
  const onLabel = (labelIndex: number) => ({ ...gs1, x: 256 * labelIndex }) as LabelObject;
  const fields = (labelIndex: number, rows: string[][], activeRowIndex = 0, route: OutputRoute = png) =>
    printFields(
      { label: three, pages: [{ objects: [text, onLabel(labelIndex)] }], currentPageIndex: 0, variables: [gtin, lot], dataset: { headers: ["LOT"], rows, activeRowIndex, source }, columnMapping: { bindings: { v2: "LOT" }, headerSnapshot: ["LOT"] } },
      [gtin, lot],
      route,
      true,
      () => "bwipp.GS1error",
    );

  it("asks for no variable on a label past the last record", () => {
    expect(fields(2, [["a"], ["b"]])).toEqual([]);
  });

  it("asks for the variable on a label the records reach", () => {
    expect(fields(1, [["a"], ["b"]]).map((f) => f.findings.length)).toEqual([1]);
    expect(fields(2, [["a"], ["b"], ["c"], ["d"]]).map((f) => f.findings.length)).toEqual([1]);
  });

  it("asks for the variable of a label the active print does not reach only where the route writes every record", () => {
    const rows = [["a"], ["b"], ["c"], ["d"]];
    expect(fields(2, rows, 3)).toEqual([]);
    expect(fields(2, rows, 3, { kind: "print", way: "network" })).toHaveLength(1);
    expect(fields(2, rows, 3, { kind: "file", format: "pdf", scope: "batch" })).toHaveLength(1);
    expect(fields(2, rows, 3, { kind: "file", format: "png", scope: "batch" })).toEqual([]);
  });

  it("asks for the variable of every label where a print binds no column and prints the whole row", () => {
    const unbound = printFields(
      { label: three, pages: [{ objects: [onLabel(2)] }], currentPageIndex: 0, variables: [gtin], dataset: { headers: ["LOT"], rows: [["a"]], activeRowIndex: 0, source }, columnMapping: { bindings: {}, headerSnapshot: ["LOT"] } },
      [gtin],
      { kind: "print", way: "network" },
      true,
      () => null,
    );
    expect(unbound).toHaveLength(1);
  });
});

describe("printFields on a page that recalls its format from the printer", () => {
  const lot: Variable = { id: "v2", name: "LOT", fnNumber: 2, defaultValue: "L1", prompt: "Lot" };
  const text = { id: "t", type: "text", x: 10, y: 10, rotation: 0, props: { content: "«LOT»", fontHeight: 30, fontWidth: 0, rotation: "N" } } as unknown as LabelObject;
  // With a value in its variable a rotated QR code is stored as a graphic, so a recall leaves it out.
  const qr = { id: "q", type: "qrcode", x: 10, y: 80, rotation: 90, props: { content: "«LOT»", magnification: 4, errorCorrection: "M", model: 2, rotation: "R" } } as unknown as LabelObject;
  const held = { label, pages: [{ objects: [text, qr], storedFormatPath: "E:JOB.ZPL", storedFormatDelivery: "setup" as const }], currentPageIndex: 0, variables: [lot], dataset: null, columnMapping: null };
  const printed = [{ ...lot, defaultValue: "TOO LONG" }];
  const refusesTyped = (resolved: { type: string; props: object }) => (resolved.type === "qrcode" && (resolved.props as { content: string }).content === "TOO LONG" ? "too long" : null);

  it("leaves a field the recall cannot fill out of a send", () => {
    expect(printFields(held, printed, { kind: "print", way: "network" }, false, refusesTyped)).toEqual([{ variable: printed[0], findings: [] }]);
  });

  it("checks the same field for an output that draws the label", () => {
    expect(printFields(held, printed, png, true, refusesTyped)[0]?.findings).toHaveLength(1);
  });
});
