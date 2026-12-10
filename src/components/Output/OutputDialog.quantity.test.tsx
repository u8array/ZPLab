// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { cleanup, act, fireEvent } from "@testing-library/react";
import { importZplText } from "@zplab/core/lib/zplImportService";
import { useLabelStore } from "../../store/labelStore";
import { formatTemplate } from "../../lib/formatTemplate";
import { sendZpl } from "../../lib/sendZpl";
import { fallbackTranslations as en } from "../../locales";
import { BASE_STATE, batch, loc, showDialog } from "./OutputDialog.testkit";

vi.mock("../../lib/platform", async (importOriginal) => ({ ...(await importOriginal<Record<string, unknown>>()), isDesktopShell: true }));
vi.mock("../../lib/localPrint", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  listLocalPrinters: vi.fn().mockResolvedValue([]),
}));
vi.mock("../../lib/usbPrint", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  listUsbPrinters: vi.fn().mockResolvedValue([]),
}));

afterEach(cleanup);

const text = { id: "t", type: "text", x: 10, y: 10, rotation: 0, props: { content: "A", fontHeight: 30 } } as never;
const LABEL = { widthMm: 50, heightMm: 30, dpmm: 8 };

const quantityField = (r: ReturnType<typeof showDialog>) => r.getByLabelText(en.label.printQuantity) as HTMLInputElement;
const typeQuantity = (field: HTMLInputElement, value: string) =>
  act(() => {
    fireEvent.change(field, { target: { value } });
    fireEvent.blur(field, { target: { value } });
  });

beforeEach(() => {
  act(() => {
    useLabelStore.setState({
      ...BASE_STATE,
      outputChoice: { kind: "print", printWay: null, fileFormat: "pdf", pdfScope: "design" },
      previewProvider: "printer",
      pages: [{ objects: [text] }],
      currentPageIndex: 0,
      variables: [],
      label: LABEL,
      sourceEdit: { status: "off" },
      previewMode: { status: "idle" },
    });
  });
});

describe("the print quantity in the output dialog", () => {
  it("shows the labels each print asks for, 1 where the design sets no ^PQ", () => {
    expect(quantityField(showDialog()).value).toBe("1");

    cleanup();
    act(() => {
      useLabelStore.setState({ label: { ...LABEL, printQuantity: 4 } });
    });
    expect(quantityField(showDialog()).value).toBe("4");
  });

  it("writes the quantity to the design, so the ^PQ the printer receives follows it", () => {
    const r = showDialog();
    typeQuantity(quantityField(r), "25");

    expect(useLabelStore.getState().label.printQuantity).toBe(25);
    expect(sendZpl(useLabelStore.getState())).toContain("^PQ25");
  });

  it("keeps the ^PQ1 the design sets when the field is left unedited", () => {
    act(() => {
      useLabelStore.setState({ label: { ...LABEL, printQuantity: 1 } });
    });
    const field = quantityField(showDialog());
    const undoSteps = useLabelStore.temporal.getState().pastStates.length;
    act(() => {
      fireEvent.focus(field);
      fireEvent.blur(field);
    });

    expect(useLabelStore.getState().label.printQuantity).toBe(1);
    expect(useLabelStore.temporal.getState().pastStates).toHaveLength(undoSteps);
  });

  it("leaves ^PQ out again at 1, the printer's own default", () => {
    act(() => {
      useLabelStore.setState({ label: { ...LABEL, printQuantity: 4 } });
    });
    typeQuantity(quantityField(showDialog()), "1");

    expect(useLabelStore.getState().label.printQuantity).toBeUndefined();
  });

  it("keeps the batch total above it in step with the quantity", () => {
    act(() => {
      useLabelStore.setState({ ...batch([["A1"], ["B2"], ["C3"]]), label: LABEL });
    });
    const r = showDialog();
    typeQuantity(quantityField(r), "2");

    expect(r.container.textContent).toContain(formatTemplate(loc.batchNoticeQtyFmt, { n: "6", rows: "3", q: "2" }));
  });

  it("is not offered on the system way, which prints one rendered image", () => {
    act(() => {
      useLabelStore.getState().setOutputChoice({ printWay: "system" });
    });
    expect(showDialog().queryByLabelText(en.label.printQuantity)).toBeNull();
  });

  it("is not offered for a setup script, which prints no label", () => {
    expect(showDialog({ source: "setupScript" }).queryByLabelText(en.label.printQuantity)).toBeNull();
  });

  it("is not offered while a page recalls a format the printer holds", () => {
    act(() => {
      useLabelStore.setState({ pages: [{ objects: [text], storedFormatPath: "E:JOB.ZPL", storedFormatDelivery: "printer" }] });
    });
    expect(showDialog().queryByLabelText(en.label.printQuantity)).toBeNull();
  });

  it("is not offered while a page replays its imported bytes", () => {
    const imported = importZplText("^XA^FO10,10^A0N,30,30^FDone^FS^PQ2^XZ", 8);
    act(() => {
      useLabelStore.setState({ label: { ...LABEL, ...imported.labelConfig }, pages: imported.pages, variables: imported.variables });
    });
    expect(showDialog().queryByLabelText(en.label.printQuantity)).toBeNull();
  });

  it("is not offered for a send that only stores the format", () => {
    act(() => {
      useLabelStore.setState({ pages: [{ objects: [text], storedFormatPath: "E:JOB.ZPL" }] });
    });
    expect(showDialog().queryByLabelText(en.label.printQuantity)).toBeNull();
  });

  it("is not offered for a send that only asks the printer's host commands", () => {
    act(() => {
      useLabelStore.setState({ pages: [{ objects: [], hostCommands: ["~HS"] }] });
    });
    expect(showDialog().queryByLabelText(en.label.printQuantity)).toBeNull();
  });

  it("shows the quantity again when the field is left empty", () => {
    const field = quantityField(showDialog());
    typeQuantity(field, "");

    expect(field.value).toBe("1");
  });

  it("asks for a hundred labels when the field reads 1e2", () => {
    const field = quantityField(showDialog());
    act(() => {
      fireEvent.change(field, { target: { value: "1e2" } });
    });

    expect(sendZpl(useLabelStore.getState())).toContain("^PQ100");
    expect(field.value).toBe("100");
  });

  it("shows the quantity again when the field is left with a fraction", () => {
    act(() => {
      useLabelStore.setState({ label: { ...LABEL, printQuantity: 4 } });
    });
    const field = quantityField(showDialog());
    typeQuantity(field, "2.9");

    expect(useLabelStore.getState().label.printQuantity).toBe(4);
    expect(field.value).toBe("4");
  });

  it("locks while the editor is frozen, instead of snapping back", () => {
    act(() => {
      useLabelStore.setState({ previewMode: { status: "active", url: "blob:x" } });
    });
    const r = showDialog();

    expect(quantityField(r).disabled).toBe(true);
    expect(r.container.textContent).toContain(en.printerSettings.frozenHint);
  });
});
