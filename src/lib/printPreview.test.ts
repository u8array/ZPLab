import { describe, expect, it } from "vitest";
import { buildPreviewZpl } from "./printPreview";
import type { PageLabel } from "@zplab/core/types/LabelConfig";
import { pageLabelConfig, type LabelObject } from "@zplab/core/types/Group";
import { importZplText } from "@zplab/core/lib/zplImportService";
import { generateMultiPageZPL } from "@zplab/core/lib/zplGenerator";
import { buildActiveRow } from "@zplab/core/lib/variableBinding";

const label = { widthMm: 100, heightMm: 50, dpmm: 8 } as PageLabel;

const blankBarcode = (): LabelObject[] => [
  {
    id: "bc",
    type: "code128",
    x: 10,
    y: 10,
    rotation: 0,
    props: { content: "", height: 80, moduleWidth: 2, printInterpretation: false, checkDigit: false, rotation: "N" },
  } as LabelObject,
];

describe("buildPreviewZpl host commands", () => {
  it("never asks the printer, with or without the blank-field samples", () => {
    const asking = { ...label, hostCommands: ["~HS", "^HV1,20,H,E,F"] } as PageLabel;
    expect(buildPreviewZpl(asking, blankBarcode(), [], null)).not.toMatch(/~HS|\^HV/);
    expect(buildPreviewZpl(asking, blankBarcode(), [], null, { blankSamples: true })).not.toMatch(/~HS|\^HV/);
  });
});

describe("buildPreviewZpl blank-field samples", () => {
  it("overlay opt-in renders a blank barcode with its symbology sample", () => {
    const zpl = buildPreviewZpl(label, blankBarcode(), [], null, { blankSamples: true });
    expect(zpl).toContain("^FD12345678^FS");
  });

  it("default (print path) keeps the blank ^FD so sample data never prints", () => {
    const zpl = buildPreviewZpl(label, blankBarcode(), [], null);
    expect(zpl).toContain("^FD^FS");
    expect(zpl).not.toContain("^FD12345678^FS");
  });

  it("emits the page's ^JM so a diverging page previews at its own density", () => {
    const zpl = buildPreviewZpl({ ...label, jmDensity: "B" }, blankBarcode(), [], null);
    expect(zpl).toContain("^JMB");
  });

  it("blank text has no sample and stays blank even with the opt-in", () => {
    const text = [
      {
        id: "t",
        type: "text",
        x: 10,
        y: 10,
        rotation: 0,
        props: { content: "", fontHeight: 30, fontWidth: 0, rotation: "N" },
      } as LabelObject,
    ];
    const zpl = buildPreviewZpl(label, text, [], null, { blankSamples: true });
    expect(zpl).toContain("^FD^FS");
  });
});

describe("buildPreviewZpl metadata", () => {
  it("never carries ZPLab metadata: a preview is rendered, not re-imported", () => {
    const zpl = buildPreviewZpl(label, blankBarcode(), [], null);
    expect(zpl).not.toContain("ZPLab:");
    expect(zpl).toContain("^PW800");
  });
});

describe("buildPreviewZpl and a stored format", () => {
  it("never emits ^DF, since a render must print", () => {
    const zpl = buildPreviewZpl({ ...label, storedFormatPath: "E:LBL.ZPL" } as PageLabel, blankBarcode(), [], null);
    expect(zpl).not.toContain("^DF");
    expect(zpl.startsWith("^XA")).toBe(true);
  });
});

describe("buildPreviewZpl on a row of labels", () => {
  const liner = { widthMm: 94, heightMm: 30, dpmm: 8, labelsAcross: { count: 3, gapMm: 2 } };
  const page = importZplText("^XA\n^FO20,30^GB200,40,40^FS\n^FO280,35^FR^A0N,30,30^FDHi^FS\n^XZ", 8).pages[0];
  if (!page) throw new Error("fixture");
  const repeating = { ...page, objects: page.objects.map((o, i) => (i === 0 ? { ...o, repeat: true } : o)) };
  const order = (zpl: string) => zpl.match(/\^FO\d+,\d+/g) ?? [];

  it.each([
    ["an imported page", repeating],
    ["a designed page", { ...repeating, overlay: undefined }],
  ])("orders the copies of %s right behind their object, as the print does", (_title, shown) => {
    const printed = order(generateMultiPageZPL(liner, [shown]));
    expect(printed).toEqual(["^FO20,30", "^FO276,30", "^FO532,30", "^FO280,35"]);
    expect(order(buildPreviewZpl(pageLabelConfig(liner, shown), shown.objects, [], null))).toEqual(printed);
  });
});

describe("buildPreviewZpl on a row of separate labels", () => {
  const row = { widthMm: 62, heightMm: 30, dpmm: 8, labelsAcross: { count: 2, gapMm: 2, separate: true } } as PageLabel;
  const sku = { id: "v", name: "sku", fnNumber: 1, defaultValue: "DEF" };
  const dataset = { headers: ["SKU"], rows: [["a"], ["b"], ["c"]] };
  const mapping = { bindings: { v: "SKU" }, headerSnapshot: ["SKU"] };
  const field = (): LabelObject[] => {
    const [text] = importZplText("^XA\n^FO20,30^A0N,30,30^FDx^FS\n^XZ", 8).pages[0]?.objects ?? [];
    return [{ ...text, repeat: true, props: { ...(text as { props: object }).props, content: "«sku»" } } as LabelObject];
  };
  const fields = (zpl: string) => zpl.match(/\^FO\d+,\d+|\^FD[^^]*/g) ?? [];

  it("shows every label the record it prints", () => {
    const active = buildActiveRow({ ...dataset, activeRowIndex: 1 }, mapping, row);
    expect(fields(buildPreviewZpl(row, field(), [sku], active))).toEqual(["^FO20,30", "^FDa", "^FO276,30", "^FDb"]);
  });

  it("shows no label past the last record, like the batch", () => {
    const active = buildActiveRow({ ...dataset, activeRowIndex: 2 }, mapping, row);
    expect(fields(buildPreviewZpl(row, field(), [sku], active))).toEqual(["^FO20,30", "^FDc"]);
  });
});
