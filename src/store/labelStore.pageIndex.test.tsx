// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";

describe("a page index past the last page", () => {
  it("opens a stored session on its last page", async () => {
    localStorage.clear();
    const state = { label: { widthMm: 100, heightMm: 150, dpmm: 8 }, printerProfile: {}, variables: [], pages: [{ objects: [] }], currentPageIndex: 1 };
    localStorage.setItem("zpl-designer-session", JSON.stringify({ state, version: 21 }));
    vi.resetModules();
    const { useLabelStore } = await import("./labelStore");
    expect(useLabelStore.getState().currentPageIndex).toBe(0);
  }, 30_000);

  it("renders no objects for a page the document lacks", async () => {
    const { useLabelStore, useCurrentObjects } = await import("./labelStore");
    useLabelStore.setState({ pages: [{ objects: [] }], currentPageIndex: 1 });
    expect(renderHook(() => useCurrentObjects()).result.current).toEqual([]);
  }, 30_000);
});
