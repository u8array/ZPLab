// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { cleanup, act, fireEvent } from "@testing-library/react";
import type { LabelObject } from "@zplab/core/types/Group";
import type { Variable } from "@zplab/core/types/Variable";
import type { OutputChoice, OutputFacts } from "../../lib/outputChoice";
import { useLabelStore } from "../../store/labelStore";
import { BASE_STATE, everything, loc, showDialog } from "./OutputDialog.testkit";
import { PRINT_FORM_ID } from "./printFormSubmit";

vi.mock("../../lib/platform", async (importOriginal) => ({ ...(await importOriginal<Record<string, unknown>>()), isDesktopShell: true }));
vi.mock("../../lib/localPrint", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  listLocalPrinters: vi.fn().mockResolvedValue([]),
}));
vi.mock("../../lib/usbPrint", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  listUsbPrinters: vi.fn().mockResolvedValue([]),
}));

const sendViaNetwork = vi.fn();
vi.mock("../../lib/zebraPrint", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  sendViaNetwork: (...args: unknown[]) => sendViaNetwork(...args),
}));

afterEach(cleanup);

const label = { widthMm: 100, heightMm: 60, dpmm: 8 };
const lot: Variable = { id: "v1", name: "LOT", fnNumber: 1, defaultValue: "L42", prompt: "Lot number" };
const sku: Variable = { id: "v2", name: "SKU", fnNumber: 2, defaultValue: "S1", prompt: "Article" };
const text = (id: string, content: string) =>
  ({ id, type: "text", x: 10, y: 10, rotation: 0, props: { content, fontHeight: 30, fontWidth: 0, rotation: "N" } }) as unknown as LabelObject;
const single: OutputFacts = { ...everything, canBatchExport: false, batchRowCount: 0 };
const csv = { kind: "csv" as const, filename: "d.csv", importedAt: "", encoding: "utf-8", delimiter: ",", rowCount: 1 };
const network: OutputChoice = { kind: "print", printWay: null, fileFormat: "pdf", pdfScope: "design" };

const typed = () => useLabelStore.getState().typedValues;
const form = () => document.getElementById(PRINT_FORM_ID);
const fields = () => [...(form()?.querySelectorAll("input") ?? [])];
const asked = () => fields().map((input) => input.closest("label")?.querySelector("span")?.textContent);
const tied = () => document.querySelectorAll(`button[form="${PRINT_FORM_ID}"]`).length;

function open(pages: { objects: LabelObject[] }[], variables: Variable[], choice: OutputChoice = network, facts = single) {
  act(() => {
    useLabelStore.getState().loadDesign(label, pages, variables);
    useLabelStore.setState({ ...BASE_STATE, outputChoice: choice, previewProvider: "printer" });
  });
  return showDialog({ facts });
}
const onePage = () => open([{ objects: [text("t1", "«LOT»"), text("t2", "«SKU»")] }], [lot, sku]);
const twoPages = (choice?: OutputChoice, facts?: OutputFacts) =>
  open([{ objects: [text("t1", "«LOT»")] }, { objects: [text("t2", "«SKU»")] }], [lot, sku], choice, facts);

beforeEach(() => {
  act(() => useLabelStore.setState({ currentPageIndex: 0 }));
});

describe("the print form", () => {
  it("is absent while the design asks for nothing", () => {
    open([{ objects: [text("t1", "«LOT»")] }], [{ ...lot, prompt: undefined }]);
    expect(form()).toBeNull();
  });

  it("asks under each prompt and proposes the default", () => {
    onePage();
    expect(asked()).toEqual(["Lot number", "Article"]);
    expect(fields().map((input) => input.value)).toEqual(["L42", "S1"]);
  });

  it("opens with the first value selected", () => {
    onePage();
    const first = fields()[0]!;
    expect(document.activeElement).toBe(first);
    expect([first.selectionStart, first.selectionEnd]).toEqual([0, 3]);
  });

  it("writes the value when the field is left", () => {
    onePage();
    fireEvent.change(fields()[0]!, { target: { value: "X9" } });
    expect(typed()).toEqual({});
    fireEvent.blur(fields()[0]!);
    expect(typed().v1?.value).toBe("X9");
  });

  it("writes on Enter and moves to the next field without sending", () => {
    onePage();
    fireEvent.change(fields()[0]!, { target: { value: "X9" } });
    const passed = fireEvent.keyDown(fields()[0]!, { key: "Enter" });
    expect(typed().v1?.value).toBe("X9");
    expect(passed).toBe(false);
    expect(document.activeElement).toBe(fields()[1]);
  });

  it("writes on Enter in the last field and leaves the key to the browser", () => {
    onePage();
    fireEvent.change(fields()[1]!, { target: { value: "A7" } });
    expect(fireEvent.keyDown(fields()[1]!, { key: "Enter" })).toBe(true);
    expect(typed().v2?.value).toBe("A7");
  });

  it("leaves an Enter that ends a composition alone", () => {
    onePage();
    fireEvent.change(fields()[0]!, { target: { value: "X9" } });
    expect(fireEvent.keyDown(fields()[0]!, { key: "Enter", isComposing: true })).toBe(true);
    expect(typed()).toEqual({});
  });

  it("leaves the Enter alone that WebKit sends to commit a composition", () => {
    onePage();
    fireEvent.change(fields()[0]!, { target: { value: "X9" } });
    expect(fireEvent.keyDown(fields()[0]!, { key: "Enter", keyCode: 229 })).toBe(true);
    expect(typed()).toEqual({});
  });

  it("follows a value that changes while the dialog is open", () => {
    onePage();
    act(() => useLabelStore.getState().updateVariable("v1", { defaultValue: "L43" }));
    expect(fields()[0]!.value).toBe("L43");
  });

  it("is absent on a setup script", () => {
    onePage();
    cleanup();
    showDialog({ facts: single, source: "setupScript" });
    expect(form()).toBeNull();
  });

  it("selects the first value again once the send has started", () => {
    sendViaNetwork.mockReturnValue(new Promise(() => undefined));
    const r = onePage();
    fields()[1]!.focus();
    fireEvent.click(r.getByText(loc.send));
    expect(document.activeElement).toBe(fields()[0]);
    expect([fields()[0]!.selectionStart, fields()[0]!.selectionEnd]).toEqual([0, 3]);
  });

  it("stops Enter in the last field while the send button stays disabled", () => {
    sendViaNetwork.mockReturnValue(new Promise(() => undefined));
    const r = onePage();
    fireEvent.click(r.getByText(loc.send));
    fireEvent.change(fields()[1]!, { target: { value: "A7" } });
    expect(fireEvent.keyDown(fields()[1]!, { key: "Enter" })).toBe(false);
    expect(typed().v2?.value).toBe("A7");
    expect([fields()[1]!.selectionStart, fields()[1]!.selectionEnd]).toEqual([0, 2]);
    expect(sendViaNetwork).toHaveBeenCalledTimes(1);
  });

  it("closes on Escape without writing the open text", () => {
    const { props } = onePage();
    fireEvent.change(fields()[0]!, { target: { value: "X9" } });
    fireEvent.keyDown(fields()[0]!, { key: "Escape" });
    expect(props.onClose).toHaveBeenCalled();
    expect(typed()).toEqual({});
  });

  it("shows the value typed before when it opens again", () => {
    onePage();
    fireEvent.change(fields()[0]!, { target: { value: "X9" } });
    fireEvent.blur(fields()[0]!);
    cleanup();
    showDialog({ facts: single });
    expect(fields()[0]!.value).toBe("X9");
  });

  it("leaves out a variable a column fills", () => {
    onePage();
    act(() => {
      useLabelStore.getState().loadDataset({ headers: ["lot"], rows: [["A1"]], source: csv });
      useLabelStore.getState().setColumnMapping({ bindings: { v1: "lot" }, headerSnapshot: ["lot"] });
    });
    expect(asked()).toEqual(["Article"]);
  });
});

describe("the print form on a page that recalls its format from the printer", () => {
  const qr = { id: "q", type: "qrcode", x: 10, y: 80, rotation: 90, props: { content: "«SKU»", magnification: 4, errorCorrection: "M", model: 2, rotation: "R" } } as unknown as LabelObject;
  const recalled = [{ objects: [text("t1", "«LOT»"), qr], storedFormatPath: "E:JOB.ZPL", storedFormatDelivery: "setup" as const }];

  it("asks a send only for what the recall fills", () => {
    open(recalled, [lot, sku]);
    expect(asked()).toEqual(["Lot number"]);
  });

  it("keeps asking for a slot the typed value would turn into a graphic", () => {
    const blank = { ...sku, defaultValue: "" };
    open([{ ...recalled[0]!, objects: [qr] }], [blank]);
    fireEvent.change(fields()[0]!, { target: { value: "X9" } });
    fireEvent.blur(fields()[0]!);
    expect(fields().map((input) => input.value)).toEqual(["X9"]);
  });

  it("asks a drawn output for every value", () => {
    open(recalled, [lot, sku], { kind: "file", printWay: null, fileFormat: "png", pdfScope: "design" });
    expect(asked()).toEqual(["Lot number", "Article"]);
  });
});

describe("the print form on a design with two pages", () => {
  const file = (fileFormat: "pdf" | "png", pdfScope: "design" | "batch" = "design"): OutputChoice => ({ kind: "file", printWay: null, fileFormat, pdfScope });

  const mapped = () => {
    useLabelStore.getState().loadDataset({ headers: ["sku"], rows: [["A1"]], source: csv });
    useLabelStore.getState().setColumnMapping({ bindings: { v2: "sku" }, headerSnapshot: ["sku"] });
  };
  const noRenderer = () => useLabelStore.setState({ previewProvider: "none" });
  const asIs = () => undefined;

  it.each<[string, OutputChoice, OutputFacts, () => void, string[]]>([
    ["a send of the document", network, single, asIs, ["Lot number", "Article"]],
    ["a batch send", network, everything, mapped, ["Lot number"]],
    ["the system dialog", { ...network, printWay: "system" }, single, asIs, ["Lot number"]],
    ["a PDF with a renderer", file("pdf"), single, asIs, ["Lot number", "Article"]],
    ["a PDF without a renderer", file("pdf"), { ...single, canBatchPdf: false }, noRenderer, ["Lot number", "Article"]],
    ["a batch PDF", file("pdf", "batch"), everything, mapped, ["Lot number"]],
    ["a PNG", file("png"), single, asIs, ["Lot number"]],
  ])("asks what %s prints", (_route, choice, facts, arrange, prompts) => {
    twoPages(choice, facts);
    act(arrange);
    expect(asked()).toEqual(prompts);
    expect(tied()).toBe(1);
  });

});
