// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { LabelObject } from "@zplab/core/types/Group";
import { designAsPageLabel } from "@zplab/core/types/LabelConfig";
import type { Variable } from "@zplab/core/types/Variable";
import { markerValueFindings } from "@zplab/core/lib/preflight";
import { importZplText } from "@zplab/core/lib/zplImportService";
import type { LeafObject } from "@zplab/core/registry";
import { PlaceholderExportDialog } from "./PlaceholderExportDialog";
import type { PlaceholderSaveOutcome } from "../../lib/placeholderExport";
import { useLabelStore } from "../../store/labelStore";

const lot: Variable = { id: "v1", name: "LOT", fnNumber: 1, defaultValue: "L42" };
const text = (id: string, content: string, name?: string) =>
  ({ id, type: "text", x: 10, y: 10, rotation: 0, ...(name === undefined ? {} : { name }), props: { content, fontHeight: 30, fontWidth: 0, rotation: "N" } }) as LabelObject;

beforeEach(() => {
  useLabelStore.setState({
    label: { widthMm: 70, heightMm: 40, dpmm: 8 },
    pages: [{ objects: [text("t", "«LOT»")] }],
    variables: [lot],
    currentPageIndex: 0,
    selectedIds: [],
    keepExportMetadata: false,
    placeholderPattern: "{{*}}",
  });
});

afterEach(cleanup);

const t = () => useLabelStore.getState().translations;
const field = () => screen.getByLabelText<HTMLInputElement>(t().placeholderExport.pattern);
const exportButton = () => screen.getByRole("button", { name: t().placeholderExport.exportAction });
type OnExport = (zpl: string, pattern: string) => Promise<PlaceholderSaveOutcome>;
const open = (onExport = vi.fn<OnExport>(async () => "saved"), onClose = vi.fn()) => {
  render(<PlaceholderExportDialog onExport={onExport} onClose={onClose} />);
  return { onExport, onClose };
};

describe("PlaceholderExportDialog", () => {
  it("proposes the remembered pattern and focuses it", () => {
    useLabelStore.setState({ placeholderPattern: "${*}" });
    open();
    expect(field().value).toBe("${*}");
    expect(document.activeElement).toBe(field());
    expect(screen.getByText(t().placeholderExport.intro)).toBeTruthy();
  });

  it("hands the ZPL of the typed pattern and the pattern itself to the export", () => {
    const { onExport } = open();
    fireEvent.change(field(), { target: { value: "<*>" } });
    fireEvent.click(exportButton());
    expect(onExport).toHaveBeenCalledOnce();
    expect(onExport.mock.calls[0]).toEqual([expect.stringContaining("^FD<LOT>^FS"), "<*>"]);
  });

  it("exports on Enter in the field", () => {
    const { onExport } = open();
    fireEvent.submit(field());
    expect(onExport).toHaveBeenCalledOnce();
  });

  it("names the issue of a pattern while it is typed and exports nothing", () => {
    const { onExport } = open();
    fireEvent.change(field(), { target: { value: "{{*^}}" } });
    expect(screen.getByRole("alert").textContent).toBe(t().placeholderPattern.commandChar);
    expect(field().getAttribute("aria-invalid")).toBe("true");
    expect(exportButton().getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(exportButton());
    expect(onExport).not.toHaveBeenCalled();

    fireEvent.change(field(), { target: { value: "{{*}}" } });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText(t().placeholderExport.patternHint)).toBeTruthy();
  });

  it("lists each refusal with its page, object and variable in the words of the locale", () => {
    useLabelStore.setState({
      pages: [{ objects: [text("a", "fixed")] }, { objects: [text("t", "«A^B»", "Lot line"), text("u", "{{x")] }],
      variables: [{ ...lot, name: "A^B" }],
    });
    const { onExport } = open();
    const rows = screen.getAllByRole("listitem").map((row) => row.textContent);
    expect(rows).toEqual([
      `Page 2 · Lot line · «A^B»${t().placeholderRefusal.nameCommandChar}`,
      `Page 2 · Text${t().placeholderRefusal.textCollides}`,
    ]);
    expect(screen.getByRole("alert").textContent).toBe(t().placeholderExport.refused);
    fireEvent.click(exportButton());
    expect(onExport).not.toHaveBeenCalled();
  });

  it("names the kept metadata where only it holds the pattern", () => {
    useLabelStore.setState({ keepExportMetadata: true });
    open();
    fireEvent.change(field(), { target: { value: "{*}" } });
    expect(screen.getAllByRole("listitem").map((row) => row.textContent)).toEqual([t().placeholderRefusal.patternInMetadata]);
  });

  it("drops a refusal once another pattern lifts it", () => {
    useLabelStore.setState({ pages: [{ objects: [text("t", "«LOT»"), text("u", "{{x")] }] });
    open();
    expect(screen.getAllByRole("listitem")).toHaveLength(1);
    fireEvent.change(field(), { target: { value: "<*>" } });
    expect(screen.queryByRole("listitem")).toBeNull();
    expect(exportButton().getAttribute("aria-disabled")).toBe("false");
  });

  it("shows no warning for a default value", () => {
    const wifi = { id: "q", type: "qrcode", x: 10, y: 10, rotation: 0, props: { content: "WIFI:T:WPA;S:«LOT»;;", magnification: 3, errorCorrection: "M", model: 2, rotation: "N" } } as LabelObject;
    const variables = [{ ...lot, defaultValue: "A;B" }];
    const label = designAsPageLabel(useLabelStore.getState().label);
    expect(markerValueFindings([wifi as LeafObject], { label, variables, dataset: null, columnMapping: null })).toHaveLength(1);
    useLabelStore.setState({ pages: [{ objects: [wifi] }], variables });
    open();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(exportButton().getAttribute("aria-disabled")).toBe("false");
  });

  it("says that imported pages are regenerated from the model and still exports", () => {
    useLabelStore.setState({ pages: importZplText("^XA^FO10,10^A0N,30,30^FDone^FS^PQ2^XZ\n^XA^FO10,10^A0N,30,30^FDtwo^FS^PQ9^XZ", 8).pages, variables: [] });
    const { onExport } = open();
    expect(screen.getByText(t().placeholderExport.importedPages)).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.click(exportButton());
    expect(onExport).toHaveBeenCalledOnce();
  });

  it("shows no imported-pages note for a design built in the app", () => {
    open();
    expect(screen.queryByText(t().placeholderExport.importedPages)).toBeNull();
  });

  const pendingExport = () => {
    let settle: (outcome: PlaceholderSaveOutcome) => void = () => undefined;
    const onExport = vi.fn<OnExport>(() => new Promise<PlaceholderSaveOutcome>((resolve) => (settle = resolve)));
    return { onExport, settle: (outcome: PlaceholderSaveOutcome) => act(async () => settle(outcome)) };
  };

  it("starts no second save while the first is open", async () => {
    const { onExport, settle } = pendingExport();
    const { onClose } = open(onExport);
    fireEvent.click(exportButton());
    fireEvent.click(exportButton());
    expect(onExport).toHaveBeenCalledOnce();
    expect(exportButton().getAttribute("aria-busy")).toBe("true");
    await settle("cancelled");
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(exportButton());
    expect(onExport).toHaveBeenCalledTimes(2);
  });

  it.each(["saved", "failed"] as const)("closes once the save ends as %s", async (outcome) => {
    const { onExport, settle } = pendingExport();
    const { onClose } = open(onExport);
    fireEvent.click(exportButton());
    await settle(outcome);
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("closes only once when the save settles after the dialog was closed", async () => {
    const { onExport, settle } = pendingExport();
    const { onClose } = open(onExport);
    fireEvent.click(exportButton());
    fireEvent.keyDown(field(), { key: "Escape" });
    await settle("saved");
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("closes on Escape, on Cancel and on the close button", () => {
    const { onClose } = open();
    fireEvent.keyDown(field(), { key: "Escape" });
    fireEvent.click(screen.getByRole("button", { name: t().app.cancel }));
    fireEvent.click(screen.getByRole("button", { name: t().app.close }));
    expect(onClose).toHaveBeenCalledTimes(3);
  });
});
