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

  it("ends the preview when the printer changes", async () => {
    fetched.mockResolvedValueOnce({ kind: "ok", value: { tag: "first", height: 400 } });
    await store().enterPreviewMode();
    store().setPrintTarget({ localPrinter: "Office" });
    expect(store().previewMode.status).toBe("active");
    store().setPrintTarget({ host: "192.0.2.2" });
    expect(store().previewMode.status).toBe("idle");
  });

  it("drops a render that arrives after the printer changed", async () => {
    let arrive: (render: unknown) => void = () => undefined;
    fetched.mockReturnValueOnce(new Promise((resolve) => (arrive = resolve)));
    const entered = store().enterPreviewMode();
    await vi.waitFor(() => expect(fetched).toHaveBeenCalled());
    store().setPrintTarget({ host: "192.0.2.2" });
    arrive({ kind: "ok", value: { tag: "first", height: 400 } });
    await entered;
    expect(store().previewMode.status).toBe("idle");
  });

  it("ends when the network printer changes under a stand-in render", async () => {
    store().setPrintTarget({ transport: "usb", usbId: "usb-1" });
    fetched.mockResolvedValueOnce({ kind: "not_found" });
    fetched.mockResolvedValueOnce({ kind: "ok", value: { tag: "first", height: 400 } });
    await store().enterPreviewMode();
    expect(store().previewMode.status).toBe("active");
    store().setPrintTarget({ host: "192.0.2.2" });
    expect(store().previewMode.status).toBe("idle");
  });

  it("drops a render that arrives after the network printer changed", async () => {
    store().setPrintTarget({ transport: "usb", usbId: "usb-1" });
    let arrive: (render: unknown) => void = () => undefined;
    fetched.mockResolvedValueOnce({ kind: "not_found" });
    fetched.mockReturnValueOnce(new Promise((resolve) => (arrive = resolve)));
    const entered = store().enterPreviewMode();
    await vi.waitFor(() => expect(fetched).toHaveBeenCalledTimes(2));
    store().setPrintTarget({ host: "192.0.2.2" });
    arrive({ kind: "ok", value: { tag: "first", height: 400 } });
    await entered;
    expect(store().previewMode.status).toBe("idle");
  });

  it("ends when the output dialog picks another printer", async () => {
    fetched.mockResolvedValueOnce({ kind: "ok", value: { tag: "first", height: 400 } });
    store().setPrintTarget({ usbId: "usb-1" });
    await store().enterPreviewMode();
    store().chooseOutputWay("usb");
    expect(store().previewMode.status).toBe("idle");
  });
});
