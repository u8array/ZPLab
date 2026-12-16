// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act, renderHook, cleanup } from "@testing-library/react";
import type * as FileDialogs from "../lib/fileDialogs";
import type * as LabelImage from "../lib/labelImage";
import type * as PrintSheet from "../lib/printSheet";
import { useZplImportExport } from "./useZplImportExport";
import { useLabelStore } from "../store/labelStore";
import { saveErrorMessage } from "../lib/fileDialogs";
import type { PlaceholderSaveOutcome } from "../lib/placeholderExport";
import type { Page } from "@zplab/core/types/Group";
import type { Variable } from "@zplab/core/types/Variable";

const { renderLabelImageUrl, printLabel, saveTextFile } = vi.hoisted(() => ({
  renderLabelImageUrl: vi.fn(async () => "blob:label"),
  printLabel: vi.fn(async () => undefined),
  saveTextFile: vi.fn<typeof FileDialogs.saveTextFile>(async () => true),
}));
vi.mock("../lib/fileDialogs", async (importOriginal) => ({ ...(await importOriginal<typeof FileDialogs>()), saveTextFile }));
vi.mock("../lib/labelImage", async (importOriginal) => ({ ...(await importOriginal<typeof LabelImage>()), renderLabelImageUrl }));
vi.mock("../lib/printSheet", async (importOriginal) => ({ ...(await importOriginal<typeof PrintSheet>()), printLabel }));

const pages: Page[] = [
  {
    objects: [
      {
        id: "q", type: "qrcode", x: 10, y: 10, rotation: 90,
        props: { content: "https://example.test", magnification: 4, errorCorrection: "M", model: 2, rotation: "R" },
      } as never,
    ],
  },
];

const lot: Variable = { id: "v1", name: "LOT", fnNumber: 1, defaultValue: "L42", prompt: "Lot number" };
const lotField = { id: "t", type: "text", x: 10, y: 10, rotation: 0, props: { content: "«LOT»", fontHeight: 30, fontWidth: 0, rotation: "N" } } as never;
const typedLot = { pages: [{ objects: [lotField] }], variables: [lot], typedValues: { v1: { value: "X9", over: "L42" } } };

beforeEach(() => {
  renderLabelImageUrl.mockClear();
  printLabel.mockClear();
  saveTextFile.mockClear();
  useLabelStore.setState({
    label: { widthMm: 70, heightMm: 40, dpmm: 8 },
    pages,
    variables: [],
    currentPageIndex: 0,
    selectedIds: [],
    dataset: null,
    columnMapping: null,
    typedValues: {},
    previewMode: { status: "idle" },
    outputSource: "label",
    keepExportMetadata: false,
    placeholderPattern: "{{*}}",
    userError: null,
  });
});

afterEach(cleanup);

describe("direct-print ZPL and the sidecar setting", () => {
  it("hands the printer plain ZPL by default", () => {
    const { result } = renderHook(() => useZplImportExport({ current: null }));
    const zpl = result.current.currentZpl();
    expect(zpl).not.toContain("ZPLab:");
    expect(zpl).toContain("^GFA");
  });

  it("keeps the metadata once the user opted in", () => {
    useLabelStore.setState({ keepExportMetadata: true });
    const { result } = renderHook(() => useZplImportExport({ current: null }));
    expect(result.current.currentZpl()).toContain("^FXZPLab:");
  });
});

describe("a placeholder export", () => {
  const exported = async () => {
    const { result } = renderHook(() => useZplImportExport({ current: null }));
    let outcome: PlaceholderSaveOutcome | undefined;
    await act(async () => {
      outcome = await result.current.handleExportPlaceholders("^XA^XZ", "<*>");
    });
    return outcome;
  };

  it("remembers the pattern and ends the export once the file is written", async () => {
    expect(await exported()).toBe("saved");
    expect(saveTextFile).toHaveBeenCalledWith("^XA^XZ", expect.objectContaining({ filename: "label-placeholders.zpl" }));
    expect(useLabelStore.getState().placeholderPattern).toBe("<*>");
  });

  it("keeps the remembered pattern when the save is cancelled", async () => {
    saveTextFile.mockResolvedValueOnce(false);
    expect(await exported()).toBe("cancelled");
    expect(useLabelStore.getState().placeholderPattern).toBe("{{*}}");
  });

  it("leaves a newly opened dialog alone when an earlier save settles", async () => {
    let settle: (wrote: boolean) => void = () => undefined;
    saveTextFile.mockReturnValueOnce(new Promise<boolean>((resolve) => (settle = resolve)));
    const { result } = renderHook(() => useZplImportExport({ current: null }));
    act(() => result.current.openPlaceholderExport());
    let saved: Promise<unknown> = Promise.resolve();
    act(() => void (saved = result.current.handleExportPlaceholders("^XA^XZ", "<*>")));
    act(() => result.current.closePlaceholderExport());
    act(() => result.current.openPlaceholderExport());
    await act(async () => {
      settle(true);
      await saved;
    });
    expect(result.current.showPlaceholderExport).toBe(true);
  });

  it("reports a file that cannot be written", async () => {
    saveTextFile.mockRejectedValueOnce(new Error("disk full"));
    expect(await exported()).toBe("failed");
    expect(useLabelStore.getState().userError?.message).toBe(saveErrorMessage);
    expect(useLabelStore.getState().placeholderPattern).toBe("{{*}}");
  });
});

describe("a value typed at print", () => {
  it("stays out of the downloaded design", () => {
    useLabelStore.setState(typedLot);
    const { result } = renderHook(() => useZplImportExport({ current: null }));
    result.current.handleDownload();
    expect(saveTextFile.mock.calls[0]?.[0]).toContain("L42");
    expect(saveTextFile.mock.calls[0]?.[0]).not.toContain("X9");
  });

  it("renders the typed value in the page printed as an image", async () => {
    useLabelStore.setState({ ...typedLot, labelaryApiKeyLoaded: true });
    const { result } = renderHook(() => useZplImportExport({ current: null }));
    await result.current.handlePrint();
    expect(renderLabelImageUrl.mock.calls[0]).toEqual([
      expect.anything(),
      expect.objectContaining({ variables: [{ ...lot, defaultValue: "X9" }] }),
      expect.anything(),
    ]);
    expect(printLabel).toHaveBeenCalledWith("blob:label");
  });
});
