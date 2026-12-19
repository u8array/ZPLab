import { describe, it, expect } from "vitest";
import { importZplText } from "./zplImportService";
import { generateMultiPageZPL } from "./zplGenerator";
import { getObjectStringContent } from "./variableBinding";

describe("geometry sidecar on later blocks", () => {
  it("is consumed on every block, so a multi-page export regenerates byte-stable", () => {
    const label = { widthMm: 70, heightMm: 40, dpmm: 8 };
    const leaf = (id: string) => ({ id, type: "text", x: 20, y: 35, rotation: 0, props: { content: id, fontHeight: 30, fontWidth: 0, rotation: "N" } }) as never;
    const src = generateMultiPageZPL(label, [{ objects: [leaf("a")] }, { objects: [leaf("b")] }]);
    const imported = importZplText(src, label.dpmm);
    expect(imported.pages.map((p) => p.objects.map((o) => o.comment))).toEqual([[undefined], [undefined]]);
    expect(generateMultiPageZPL(label, imported.pages.map((p) => ({ ...p, overlay: undefined })), imported.variables)).toBe(src);
  });
});

const label = { widthMm: 100, heightMm: 60, dpmm: 8 };
const lossyEdits = (zpl: string) => importZplText(zpl, label.dpmm).report.findings.filter((f) => f.kind === "lossyEdit").map((f) => f.command);

describe("a field without ^FO or ^FT", () => {
  const roundTrip = (zpl: string) => {
    const imported = importZplText(zpl, label.dpmm);
    return { imported, exported: generateMultiPageZPL({ ...label, ...imported.labelConfig }, imported.pages, imported.variables) };
  };

  it.each([
    ["alone", "^XA\n^FDhello^FS\n^XZ"],
    ["behind a command ZPLab does not recognise", "^XA\n^ZZ1,2^FDhello^FS\n^XZ"],
    ["behind its own font", "^XA\n^A0N,50,50^FDhello^FS\n^XZ"],
    ["behind a positioned field", "^XA\n^FO10,10^A0N,30,30^FDx^FS\n^FDhello^FS\n^XZ"],
    ["closed by ^XZ", "^XA\n^FDhello\n^XZ"],
    ["that draws a box", "^XA\n^GB100,100,3^FS\n^XZ"],
    ["that draws a graphic", "^XA\n^GFA,2,2,1,FFFF^FS\n^XZ"],
    ["that draws a filled box under reversed text", "^XA\n^GB100,50,50^FS\n^FO10,10^FR^A0N,30,30^FDy^FS\n^XZ"],
  ])("exports as written %s", (_name, zpl) => {
    expect(roundTrip(zpl).exported).toBe(zpl);
  });

  it("reports that an edit regenerates the page", () => {
    expect(lossyEdits("^XA\n^FDhello^FS\n^XZ")).toEqual(["a field without ^FO or ^FT"]);
    expect(lossyEdits("^XA\n^GB100,50,50^FS\n^FO10,10^FR^A0N,30,30^FDy^FS\n^XZ")).toEqual(["a field without ^FO or ^FT"]);
  });

  it("regenerates the page when the field is edited", () => {
    const { imported } = roundTrip("^XA\n^ZZ1,2^FDhello^FS\n^XZ");
    const pages = imported.pages.map((p) => ({ ...p, objects: p.objects.map((o) => ({ ...o, dirty: true })) }));
    const exported = generateMultiPageZPL({ ...label, ...imported.labelConfig }, pages, imported.variables);
    expect(exported).toContain("^FO0,0^A0N,30,0^FDhello^FS");
    expect(exported).not.toContain("^ZZ");
  });
});

describe("a field that encodes the tag", () => {
  const imported = (zpl: string) => importZplText(zpl, label.dpmm);
  const contents = (zpl: string) => imported(zpl).pages.flatMap((p) => p.objects.map(getObjectStringContent));

  it.each([
    ["^RF without an origin", "^XA\n^RFW,H,0,4^FD1A2B3C4D^FS\n^XZ"],
    ["^RF behind an origin", "^XA\n^FO10,10^RFW,H^FD1A2B^FS\n^XZ"],
    ["^WT", "^XA\n^WT0^FDabc^FS\n^XZ"],
  ])("draws nothing for %s and exports as written", (_name, zpl) => {
    const r = imported(zpl);
    expect(r.pages.flatMap((p) => p.objects)).toEqual([]);
    expect(generateMultiPageZPL({ ...label, ...r.labelConfig }, r.pages, r.variables)).toBe(zpl);
  });

  it("keeps the next field's data", () => {
    expect(contents("^XA\n^RFW,H^FD12^FS\n^FO10,10^A0N,30,30^FDx^FS\n^XZ")).toEqual(["x"]);
  });

  it.each([
    ["^RF before a second ^FO", "^XA\n^FO1,1^RFW,H^FD12^FO10,10^A0N,30,30^FDx^FS\n^XZ"],
    ["^WT before a second ^FT", "^XA\n^FO1,1^WT0^FD12^FT10,40^A0N,30,30^FDx^FS\n^XZ"],
  ])("draws the field behind a dropped %s", (_name, zpl) => {
    const r = imported(zpl);
    expect(r.pages.flatMap((p) => p.objects.map(getObjectStringContent))).toEqual(["x"]);
    expect(generateMultiPageZPL({ ...label, ...r.labelConfig }, r.pages, r.variables)).toBe(zpl);
  });

  it("keeps the tag bytes when a neighbour is edited", () => {
    const r = imported("^XA\n^RFW,H^FD12^FS\n^FO10,10^A0N,30,30^FDx^FS\n^XZ");
    const pages = r.pages.map((p) => ({ ...p, objects: p.objects.map((o) => ({ ...o, x: o.x + 5, dirty: true })) }));
    expect(generateMultiPageZPL({ ...label, ...r.labelConfig }, pages, r.variables)).toContain("^RFW,H^FD12^FS");
  });

  it("writes the comment once when a neighbour is edited", () => {
    const r = imported("^XA\n^FXnote^FO10,10^RFW,H^FD12^FS\n^FO20,20^A0N,30,30^FDx^FS\n^XZ");
    const pages = r.pages.map((p) => ({ ...p, objects: p.objects.map((o) => ({ ...o, x: o.x + 5, dirty: true })) }));
    expect(generateMultiPageZPL({ ...label, ...r.labelConfig }, pages, r.variables).split("^FXnote")).toHaveLength(2);
  });

  it.each([
    ["a box", "^XA\n^FO5,5^GB100,50,3^RFW,H^FDab^FS\n^XZ"],
    ["a filled box under reversed text", "^XA\n^FO5,5^GB100,50,50^RFW,H^FDx^FS\n^FO10,10^FR^A0N,30,30^FDy^FS\n^XZ"],
  ])("reports that an edit regenerates the page when the field also draws %s", (_name, zpl) => {
    expect(lossyEdits(zpl)).toEqual(["an ^RF or ^WT in a field that draws"]);
  });
});

describe("a justified barcode", () => {
  it("keeps its anchor when a later page declares the default of its variable", () => {
    const barcode = "^FO200,250,1^BY2^BCN,50,Y,N,N^FN2";
    const imported = importZplText(`^XA\n^PW320\n^LL480\n${barcode}^FS\n^XZ\n^XA\n^PW320\n^LL480\n^FO20,300^A0N,30,0^FN2^FDabc^FS\n^XZ\n`, 8);
    expect(imported.variables.map((v) => v.defaultValue)).toEqual(["abc"]);
    const exported = generateMultiPageZPL({ ...label, ...imported.labelConfig }, imported.pages.map((p) => ({ ...p, overlay: undefined })), imported.variables);
    expect(exported).toContain(barcode);
  });
});
