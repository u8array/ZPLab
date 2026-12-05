// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, renderHook } from "@testing-library/react";
import { useCanvasPanZoom } from "./useCanvasPanZoom";

afterEach(cleanup);

function setup(zoom: number) {
  const onZoomChange = vi.fn();
  const containerRef = { current: document.createElement("div") };
  const { result } = renderHook(() => useCanvasPanZoom({ zoom, onZoomChange, fitZoom: 1, containerRef }));
  const wheelIn = () =>
    containerRef.current.dispatchEvent(new WheelEvent("wheel", { deltaY: -100, ctrlKey: true, cancelable: true }));
  return { result, onZoomChange, wheelIn };
}

describe("useCanvasPanZoom zoom range", () => {
  it.each([
    [3, 4],
    [4, 6],
    [6, 8],
    [8, 8],
  ])("zoom in from %s steps to %s", (from, to) => {
    const { result, onZoomChange } = setup(from);
    result.current.zoomIn();
    expect(onZoomChange).toHaveBeenLastCalledWith(to);
  });

  it.each([
    [8, 6],
    [6, 4],
  ])("zoom out from %s steps to %s", (from, to) => {
    const { result, onZoomChange } = setup(from);
    result.current.zoomOut();
    expect(onZoomChange).toHaveBeenLastCalledWith(to);
  });

  it("the wheel zooms past 4 and stops at 8", () => {
    const at4 = setup(4);
    at4.wheelIn();
    expect(at4.onZoomChange.mock.lastCall?.[0]).toBeCloseTo(4.4);
    const at8 = setup(7.5);
    at8.wheelIn();
    expect(at8.onZoomChange).toHaveBeenLastCalledWith(8);
  });

  it.each([
    [2.74, 2.74],
    [20, 8],
    [0, 0.25],
  ])("a set zoom of %s lands on %s", (asked, landed) => {
    const { result, onZoomChange } = setup(1);
    result.current.zoomTo(asked);
    expect(onZoomChange).toHaveBeenLastCalledWith(landed);
  });
});
