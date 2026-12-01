import { describe, it, expect, beforeEach } from "vitest";
import { exportPrinterImpact } from "./exportImpact";
import { sendZpl } from "./sendZpl";
import { useLabelStore } from "../store/labelStore";
import type { Page } from "@zplab/core/types/Group";
import { importZplText } from "@zplab/core/lib/zplImportService";

const pages: Page[] = [
  { objects: [{ id: "t", type: "text", x: 10, y: 10, rotation: 0, props: { content: "[sku]", fontHeight: 30 } } as never] },
];
const dataset = {
  headers: ["sku"],
  rows: [["A1"], ["B2"], ["C3"]],
  source: { kind: "csv" as const, filename: "t.csv", importedAt: "", encoding: "utf-8", delimiter: ",", rowCount: 3 },
  activeRowIndex: 0,
};

beforeEach(() => {
  useLabelStore.setState({
    label: { widthMm: 50, heightMm: 30, dpmm: 8 },
    pages,
    currentPageIndex: 0,
    variables: [{ id: "v1", name: "sku", fnNumber: 1, defaultValue: "" }],
    dataset: null,
    columnMapping: null,
    keepExportMetadata: false,
  });
});

describe("sendZpl", () => {
  it("emits the document when no dataset is mapped", () => {
    const zpl = sendZpl(useLabelStore.getState());
    expect(zpl).toContain("^FD[sku]");
    expect(zpl).not.toContain("^XF");
  });

  it("emits the batch job once a dataset is mapped", () => {
    useLabelStore.setState({ dataset, columnMapping: { bindings: { v1: "sku" }, headerSnapshot: ["sku"] } });
    const zpl = sendZpl(useLabelStore.getState());

    expect(zpl).toContain("^DFR:LBL.ZPL");
    expect(zpl.match(/\^XFR:LBL\.ZPL/g)).toHaveLength(3);
  });

  it("stores the copies of a repeating object behind their object, or behind every object of an imported page", () => {
    const box = { id: "b", type: "box", x: 20, y: 80, rotation: 0, repeat: true, props: { width: 50, height: 50, thickness: 2 } } as never;
    const row = [{ ...pages[0]!, objects: [box, ...pages[0]!.objects] }];
    const stored = () => (sendZpl(useLabelStore.getState()).match(/\^FO\d+,\d+/g) ?? []).map((f) => f.slice(3));
    useLabelStore.setState({ label: { widthMm: 94, heightMm: 30, dpmm: 8, labelsAcross: { count: 3, gapMm: 2 } }, pages: row, dataset, columnMapping: { bindings: { v1: "sku" }, headerSnapshot: ["sku"] } });
    expect(stored()).toEqual(["20,80", "276,80", "532,80", "10,15"]);
    // Only the presence of an overlay counts here.
    const overlay = importZplText("^XA^FO20,80^GB50,50,2^FS^XZ", 8).pages[0]?.overlay;
    useLabelStore.setState({ pages: row.map((p) => ({ ...p, overlay })) });
    expect(stored()).toEqual(["20,80", "10,15", "276,80", "532,80"]);
  });

  it("asks the page's host commands once per job, in the first recall block", () => {
    useLabelStore.setState({ pages: [{ ...pages[0]!, hostCommands: ["~HS"] }], dataset, columnMapping: { bindings: { v1: "sku" }, headerSnapshot: ["sku"] } });
    const zpl = sendZpl(useLabelStore.getState());
    expect(zpl.split("~HS")).toHaveLength(2);
    expect(zpl.indexOf("^DFR:LBL.ZPL")).toBeLessThan(zpl.indexOf("~HS"));
    expect(sendZpl(useLabelStore.getState(), 1).split("~HS")).toHaveLength(2);
  });

  it("keeps the printer impact of the whole job in a one-row sample", () => {
    useLabelStore.setState({ dataset, columnMapping: { bindings: { v1: "sku" }, headerSnapshot: ["sku"] } });
    const s = useLabelStore.getState();

    expect(sendZpl(s, 1).match(/\^XFR:LBL\.ZPL/g)).toHaveLength(1);
    expect(exportPrinterImpact(sendZpl(s, 1))).toEqual(exportPrinterImpact(sendZpl(s)));
  });
});
