// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";

describe("the placeholder pattern of a stored session", () => {
  it("falls back to the default when a stored session lacks the pattern", async () => {
    localStorage.clear();
    const state = { label: { widthMm: 100, heightMm: 150, dpmm: 8 }, printerProfile: {}, variables: [], pages: [{ objects: [] }], currentPageIndex: 0 };
    localStorage.setItem("zpl-designer-session", JSON.stringify({ state, version: 22 }));
    vi.resetModules();
    const { useLabelStore } = await import("./labelStore");
    expect(useLabelStore.persist.hasHydrated()).toBe(true);
    expect(useLabelStore.getState().label.widthMm).toBe(100);
    expect(useLabelStore.getState().placeholderPattern).toBe("{{*}}");
  }, 30_000);

  it("restores the stored pattern", async () => {
    localStorage.clear();
    const state = { label: { widthMm: 100, heightMm: 150, dpmm: 8 }, printerProfile: {}, variables: [], pages: [{ objects: [] }], currentPageIndex: 0, placeholderPattern: "<*>" };
    localStorage.setItem("zpl-designer-session", JSON.stringify({ state, version: 22 }));
    vi.resetModules();
    const { useLabelStore } = await import("./labelStore");
    expect(useLabelStore.getState().placeholderPattern).toBe("<*>");
  }, 30_000);
});
