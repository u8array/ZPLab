// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { render, cleanup, act, fireEvent } from "@testing-library/react";
import { WayPanel } from "./ZebraWayPanel.testkit";
import { queryFacts } from "../../lib/outputChoice.testkit";
import { useLabelStore } from "../../store/labelStore";
import { DEFAULT_PRINT_TARGET, type PrintTransport } from "../../lib/printTarget";
import { fallbackTranslations as en } from "../../locales";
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
const queryDocument = vi.fn();
vi.mock("../../lib/printerDocumentQuery", () => ({ queryDocument: (...args: unknown[]) => queryDocument(...args) }));
vi.mock("../../lib/printerStatus", () => ({ readPrinterStatus: vi.fn(), readPrinterConfiguration: vi.fn() }));

const loc = en.zebraPrint;
const ASKS = queryFacts({ commands: ["~HS"], labels: 0 });
const tied = () => document.querySelectorAll(`button[form="${PRINT_FORM_ID}"]`).length;

afterEach(cleanup);

beforeEach(() => {
  sendViaNetwork.mockReset();
  queryDocument.mockReset();
  act(() => {
    useLabelStore.setState({ dataset: null, columnMapping: null, printerReading: undefined, printTarget: { ...DEFAULT_PRINT_TARGET, host: "172.17.17.175" } });
  });
});

describe("ZebraWayPanel and the print form", () => {
  it.each<PrintTransport>(["network", "browserprint", "local", "usb", "server"])("ties one button to the form on the %s way", (way) => {
    render(<WayPanel way={way} zpl={() => "^XA^XZ"} />);
    expect(tied()).toBe(1);
    cleanup();
    render(<WayPanel way={way} zpl={() => "^XA~HS^XZ"} query={ASKS} />);
    expect(tied()).toBe(1);
  });

  it("reports a send as started while it is sending", () => {
    sendViaNetwork.mockReturnValue(new Promise(() => undefined));
    const onStarted = vi.fn();
    const zpl = vi.fn(() => "^XA^XZ");
    const r = render(<WayPanel way="network" zpl={zpl} onStarted={onStarted} />);
    fireEvent.click(r.getByText(loc.send));
    expect(zpl).toHaveBeenCalledTimes(1);
    expect(sendViaNetwork).toHaveBeenCalledWith("172.17.17.175", 9100, "^XA^XZ");
    expect(onStarted).toHaveBeenCalledTimes(1);
  });

  it("reports a query as started before its reply arrives", () => {
    queryDocument.mockReturnValue(new Promise(() => undefined));
    const onStarted = vi.fn();
    const r = render(<WayPanel way="network" zpl={() => "^XA~HS^XZ"} query={ASKS} onStarted={onStarted} />);
    fireEvent.click(r.getByText(loc.queryButton));
    expect(queryDocument).toHaveBeenCalledTimes(1);
    expect(onStarted).toHaveBeenCalledTimes(1);
  });
});
