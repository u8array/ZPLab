// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";

describe("the action bar setting of a stored session", () => {
  it.each([22, 23, 24])("falls back to actionBarEnabled=true when a stored session of version %i lacks the flag", async (version) => {
    localStorage.clear();
    const canvasSettings = { showGrid: false, snapEnabled: false, snapSizeMm: 1, smartSnapEnabled: true, selectionGuidesEnabled: true, zoom: 1, unit: "mm", viewRotation: 0, dataRenderMode: "preview" };
    const state = { label: { widthMm: 100, heightMm: 150, dpmm: 8 }, printerProfile: {}, variables: [], pages: [{ objects: [] }], currentPageIndex: 0, canvasSettings };
    localStorage.setItem("zpl-designer-session", JSON.stringify({ state, version }));
    vi.resetModules();
    const { useLabelStore } = await import("./labelStore");
    expect(useLabelStore.persist.hasHydrated()).toBe(true);
    expect(useLabelStore.getState().canvasSettings.actionBarEnabled).toBe(true);
  }, 30_000);
});
