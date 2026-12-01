// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from "vitest";
import { cleanup, act, fireEvent } from "@testing-library/react";
import type { LabelObject } from "@zplab/core/types/Group";
import type { Variable } from "@zplab/core/types/Variable";
import type { OutputChoice, OutputFacts } from "../../lib/outputChoice";
import { fallbackTranslations as en } from "../../locales";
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
const lot: Variable = { id: "v1", name: "LOT", fnNumber: 1, defaultValue: "5901234123457", prompt: "Lot number" };
const sku: Variable = { id: "v2", name: "SKU", fnNumber: 2, defaultValue: "4006381333931", prompt: "Article" };
const bars = (id: string, content: string) =>
  ({ id, type: "ean13", x: 10, y: 10, rotation: 0, props: { content, height: 50, moduleWidth: 2, printInterpretation: false, checkDigit: false, rotation: "N" } }) as unknown as LabelObject;
const single: OutputFacts = { ...everything, canBatchExport: false, batchRowCount: 0 };
const png: OutputChoice = { kind: "file", printWay: null, fileFormat: "png", pdfScope: "design" };
const refused = (text: string) => text.startsWith(en.preflight.renderFailed);

const fields = () => [...(document.getElementById(PRINT_FORM_ID)?.querySelectorAll("input") ?? [])];
const write = (index: number, value: string) => {
  fireEvent.change(fields()[index]!, { target: { value } });
  fireEvent.blur(fields()[index]!);
};

function open(variables: Variable[]) {
  act(() => {
    useLabelStore.getState().loadDesign(label, [{ objects: variables.map((v, i) => bars(`b${i}`, `«${v.name}»`)) }], variables);
    useLabelStore.setState({ ...BASE_STATE, outputChoice: png, previewProvider: "printer", currentPageIndex: 0 });
  });
  return showDialog({ facts: single });
}

describe("the check at a print field", () => {
  it("shows no finding while the value encodes", () => {
    const r = open([lot]);
    expect(r.queryByText(refused)).toBeNull();
    expect(fields()[0]!.getAttribute("aria-invalid")).toBeNull();
  });

  it("shows the finding under the field when the written value fails a check", () => {
    const r = open([lot]);
    write(0, "BAD1");
    expect(r.getByText(refused)).toBeTruthy();
    expect(fields()[0]!.getAttribute("aria-invalid")).toBe("true");
  });

  it("shows the empty-content finding for a value that leaves a barcode empty", () => {
    const r = open([{ ...lot, defaultValue: "" }]);
    expect(r.getByText(en.preflight.emptyContent)).toBeTruthy();
  });

  it("keeps Enter at the value just written when it fails a check", () => {
    open([lot]);
    fireEvent.change(fields()[0]!, { target: { value: "BAD1" } });
    expect(fireEvent.keyDown(fields()[0]!, { key: "Enter" })).toBe(false);
    expect(useLabelStore.getState().typedValues.v1?.value).toBe("BAD1");
  });

  it("keeps Enter in an earlier field when its value fails a check", () => {
    open([lot, sku]);
    fields()[0]!.focus();
    fireEvent.change(fields()[0]!, { target: { value: "BAD1" } });
    fireEvent.keyDown(fields()[0]!, { key: "Enter" });
    expect(document.activeElement).toBe(fields()[0]);
  });

  it("lets a second Enter on the same value through", () => {
    open([lot]);
    fireEvent.change(fields()[0]!, { target: { value: "BAD1" } });
    fireEvent.keyDown(fields()[0]!, { key: "Enter" });
    expect(fireEvent.keyDown(fields()[0]!, { key: "Enter" })).toBe(true);
  });

  it("lets Enter through while another field has a failing value", () => {
    open([lot, sku]);
    write(0, "BAD1");
    expect(fireEvent.keyDown(fields()[1]!, { key: "Enter" })).toBe(true);
  });

  it("selects the value after Enter stopped", () => {
    open([lot]);
    fireEvent.change(fields()[0]!, { target: { value: "BAD1" } });
    fireEvent.keyDown(fields()[0]!, { key: "Enter" });
    expect([fields()[0]!.selectionStart, fields()[0]!.selectionEnd]).toEqual([0, 4]);
  });

  it("shows one finding line for two fields with the same value", () => {
    act(() => {
      useLabelStore.getState().loadDesign(label, [{ objects: [bars("b0", "«LOT»"), bars("b1", "«LOT»")] }], [lot]);
      useLabelStore.setState({ ...BASE_STATE, outputChoice: png, previewProvider: "printer", currentPageIndex: 0 });
    });
    const r = showDialog({ facts: single });
    write(0, "BAD1");
    expect(r.getAllByText(refused)).toHaveLength(1);
  });

  it("lets Enter through when the new value encodes", () => {
    const r = open([lot]);
    write(0, "BAD1");
    fireEvent.change(fields()[0]!, { target: { value: "4012345678901" } });
    expect(fireEvent.keyDown(fields()[0]!, { key: "Enter" })).toBe(true);
    expect(r.queryByText(refused)).toBeNull();
  });

  it("stops again at a failing value written over the given-up one", () => {
    open([lot]);
    fireEvent.change(fields()[0]!, { target: { value: "BAD1" } });
    fireEvent.keyDown(fields()[0]!, { key: "Enter" });
    write(0, "4012345678901");
    fireEvent.change(fields()[0]!, { target: { value: "BAD1" } });
    expect(fireEvent.keyDown(fields()[0]!, { key: "Enter" })).toBe(false);
  });

  it("stops at a finding after an Enter that a disabled send button blocked", async () => {
    let finish: (result: unknown) => void = () => undefined;
    sendViaNetwork.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    act(() => {
      useLabelStore.getState().loadDesign(label, [{ objects: [bars("b0", "«LOT»")] }], [lot]);
      useLabelStore.setState({ ...BASE_STATE, outputChoice: { ...png, kind: "print" }, previewProvider: "printer", currentPageIndex: 0 });
    });
    const r = showDialog({ facts: single });
    fireEvent.click(r.getByText(loc.send));
    fireEvent.change(fields()[0]!, { target: { value: "BAD1" } });
    fireEvent.keyDown(fields()[0]!, { key: "Enter" });
    fireEvent.keyDown(fields()[0]!, { key: "Enter" });
    await act(async () => finish({ kind: "sent" }));
    expect(fireEvent.keyDown(fields()[0]!, { key: "Enter" })).toBe(false);
  });

  it("stops again at a finding once the output changes", () => {
    open([lot]);
    fireEvent.change(fields()[0]!, { target: { value: "BAD1" } });
    fireEvent.keyDown(fields()[0]!, { key: "Enter" });
    fireEvent.keyDown(fields()[0]!, { key: "Enter" });
    act(() => useLabelStore.getState().setOutputChoice({ fileFormat: "pdf" }));
    fireEvent.change(fields()[0]!, { target: { value: "BAD2" } });
    expect(fireEvent.keyDown(fields()[0]!, { key: "Enter" })).toBe(false);
  });

  it("lets a second Enter in an earlier field through before anything is sent", () => {
    open([lot, sku]);
    const enter = (value: string) => {
      fields()[0]!.focus();
      fireEvent.change(fields()[0]!, { target: { value } });
      fireEvent.keyDown(fields()[0]!, { key: "Enter" });
      return document.activeElement;
    };
    expect(enter("BAD1")).toBe(fields()[0]);
    fireEvent.keyDown(fields()[0]!, { key: "Enter" });
    expect(document.activeElement).toBe(fields()[1]);
    expect(enter("BAD2")).toBe(fields()[1]);
  });

  it("does not read a click on the button as the second Enter", () => {
    const r = open([lot]);
    fireEvent.change(fields()[0]!, { target: { value: "BAD1" } });
    fireEvent.keyDown(fields()[0]!, { key: "Enter" });
    fireEvent.click(r.getByText(en.app.exportPng));
    fireEvent.change(fields()[0]!, { target: { value: "BAD2" } });
    expect(fireEvent.keyDown(fields()[0]!, { key: "Enter" })).toBe(false);
  });

  it("still exports when a value fails a check", () => {
    const r = open([lot]);
    write(0, "BAD1");
    fireEvent.click(r.getByText(en.app.exportPng));
    expect(r.props.onExportPng).toHaveBeenCalled();
  });
});
