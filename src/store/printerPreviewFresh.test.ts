import { beforeEach, describe, expect, it, vi } from "vitest";

const fetched = vi.fn();
vi.mock("../lib/platform", () => ({ isDesktopShell: true }));
vi.mock("../lib/printerPreview", () => ({
  fetchPrinterPreview: (...args: unknown[]) => fetched(...args) as unknown,
  bitmapToDataUrl: (bitmap: { tag: string }) => `data:${bitmap.tag}`,
  printerRenderDims: (bitmap: { height: number }) => ({ height: bitmap.height }),
}));

import { useLabelStore } from "./labelStore";

const store = () => useLabelStore.getState();

beforeEach(() => {
  fetched.mockReset();
  store().exitPreviewMode();
  useLabelStore.setState({ previewProvider: "printer", printTarget: { ...store().printTarget, transport: "network", host: "192.0.2.1" } });
});

describe("the printer preview", () => {
  it("fetches the printer again when the preview reopens after a media change", async () => {
    fetched.mockResolvedValueOnce({ kind: "ok", value: { tag: "short", height: 400 } });
    fetched.mockResolvedValueOnce({ kind: "ok", value: { tag: "long", height: 1200 } });

    await store().enterPreviewMode();
    expect(store().previewMode).toMatchObject({ status: "active", url: "data:short", printerDims: { height: 400 } });
    store().exitPreviewMode();
    await store().enterPreviewMode();

    expect(fetched).toHaveBeenCalledTimes(2);
    expect(store().previewMode).toMatchObject({ status: "active", url: "data:long", printerDims: { height: 1200 } });
  });
});
