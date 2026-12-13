// @vitest-environment jsdom
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { DndContext } from "@dnd-kit/core";
import Konva from "konva";
import { LabelCanvas } from "./LabelCanvas";
import { sceneCapture } from "./canvasCapture";
import { useLabelStore } from "../../store/labelStore";
import { stubKonvaCanvas2dWithTextWidth } from "../../test/helpers";
import { ObjectRegistry, type LeafObject } from "@zplab/core/registry";
import { pageLabelConfig } from "@zplab/core/types/Group";
import type { LabelConfig } from "@zplab/core/types/LabelConfig";
import { putImage } from "@zplab/core/lib/imageCache";

const decode = vi.hoisted(() => ({ done: (): void => undefined, fail: (): void => undefined }));
vi.mock("@zplab/core/lib/loadImage", () => ({
  loadImage: () =>
    new Promise((resolve, reject) => {
      decode.done = () => resolve(new Image());
      decode.fail = () => reject(new Error("no decode"));
    }),
}));

// jsdom has no image decoding, so the mock returns an empty canvas.
vi.mock("@zplab/core/lib/imageToZpl", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  monoPreviewCanvas: () => document.createElement("canvas"),
}));

beforeAll(() => {
  stubKonvaCanvas2dWithTextWidth((text) => text.length * 10);
  // The stage mounts once the container reports a size, which jsdom does not lay out.
  vi.stubGlobal("ResizeObserver", function (report: (entries: { contentRect: { width: number; height: number } }[]) => void) {
    return { observe: () => report([{ contentRect: { width: 900, height: 700 } }]), disconnect: () => undefined };
  });
});

afterAll(() => vi.unstubAllGlobals());

afterEach(cleanup);

const label: LabelConfig = { widthMm: 100, heightMm: 60, dpmm: 8 };
const text = (id: string, content: string): LeafObject =>
  ({ id, type: "text", x: 40, y: 40, props: { ...(ObjectRegistry.text.defaultProps as object), content } }) as LeafObject;
const pages = [{ objects: [text("a", "one")] }, { objects: [text("b", "two")] }];
const dots = { width: 800, height: 480 };
const noop = () => undefined;

const drawn = (): string[] =>
  Konva.stages.flatMap((stage) => stage.find<Konva.Text>("Text").map((node) => node.text())).filter((s) => ["one", "two", "L42", "L77"].includes(s));

function mountCanvas() {
  act(() => useLabelStore.getState().loadDesign(label, pages, []));
  render(
    <DndContext>
      <LabelCanvas
        unit="mm" showGrid={false} onGridToggle={noop} snapEnabled={false} onSnapToggle={noop} smartSnapEnabled={false}
        selectionGuidesEnabled={false} onSelectionGuidesToggle={noop} actionBarEnabled onActionBarToggle={noop} snapSizeMm={1} onSnapSizeChange={noop}
        zoom={1} onZoomChange={noop} viewRotation={0} onViewRotationChange={noop} onOpenProperties={noop}
      />
    </DndContext>,
  );
}

const images = (): number => Konva.stages.reduce((n, stage) => n + stage.find("Image").length, 0);
const logoPage = () => {
  putImage({ id: "logo", name: "logo.png", dataUrl: "data:image/png;base64,AA==", width: 16, height: 16 });
  const image = { id: "i", type: "image", x: 0, y: 0, props: { ...(ObjectRegistry.image.defaultProps as object), imageId: "logo" } } as LeafObject;
  return { ...secondPage, objects: [image] };
};

const secondPage = { label: pageLabelConfig(label, {}), objects: pages[1]!.objects, variables: [], active: null };

describe("a capture of a page that is not on screen", () => {
  it("draws the captured page for the shot and the current page after it", async () => {
    mountCanvas();
    expect(drawn()).toEqual(["one"]);
    const shot = vi.fn(async () => new Blob([drawn().join()]));
    const blob = await sceneCapture({ current: { captureLabelDots: shot } })(secondPage, dots);
    expect(await blob?.text()).toBe("two");
    expect(shot).toHaveBeenCalledWith(dots);
    expect(drawn()).toEqual(["one"]);
  });

  it("draws a bound field with the value of the captured job", async () => {
    mountCanvas();
    const lot = { id: "v1", name: "LOT", fnNumber: 1, defaultValue: "L42" };
    act(() => useLabelStore.setState({ variables: [lot] }));
    const job = { ...secondPage, objects: [text("c", "«LOT»")], variables: [{ ...lot, defaultValue: "L77" }] };
    const blob = await sceneCapture({ current: { captureLabelDots: async () => new Blob([drawn().join()]) } })(job, dots);
    expect(await blob?.text()).toBe("L77");
  });

  it("runs a second capture only after the first has shown its page", async () => {
    mountCanvas();
    const shots: string[] = [];
    const capture = sceneCapture({ current: { captureLabelDots: async () => (shots.push(drawn().join()), null) } });
    await Promise.all([capture(secondPage, dots), capture({ ...secondPage, objects: pages[0]!.objects }, dots)]);
    expect(shots).toEqual(["two", "one"]);
  });

  it("draws the captured page when a preview covers the canvas", async () => {
    mountCanvas();
    act(() => useLabelStore.setState({ previewMode: { status: "active", url: "blob:x" } }));
    expect(drawn()).toEqual([]);
    const blob = await sceneCapture({ current: { captureLabelDots: async () => new Blob([drawn().join()]) } })(secondPage, dots);
    act(() => useLabelStore.setState({ previewMode: { status: "idle" } }));
    expect(await blob?.text()).toBe("two");
  });

  it("writes nothing to the store", async () => {
    mountCanvas();
    const writes = vi.fn();
    const stop = useLabelStore.subscribe(writes);
    await sceneCapture({ current: { captureLabelDots: async () => null } })(secondPage, dots);
    stop();
    expect(writes).not.toHaveBeenCalled();
  });

  it("captures an image only after its decode has drawn", async () => {
    mountCanvas();
    const shot = vi.fn(async () => new Blob([String(images())]));
    const capture = sceneCapture({ current: { captureLabelDots: shot } })(logoPage(), dots);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(shot).not.toHaveBeenCalled();
    decode.done();
    expect(await (await capture)?.text()).toBe("1");
  });

  it("waits for an image until its decode fails", async () => {
    mountCanvas();
    const shot = vi.fn(async () => null);
    const capture = sceneCapture({ current: { captureLabelDots: shot } })(logoPage(), dots);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(shot).not.toHaveBeenCalled();
    decode.fail();
    await capture;
    expect(shot).toHaveBeenCalledTimes(1);
  });

  it("shows the current page again when the shot fails", async () => {
    mountCanvas();
    const failing = sceneCapture({ current: { captureLabelDots: () => Promise.reject(new Error("no canvas")) } });
    await expect(failing(secondPage, dots)).rejects.toThrow("no canvas");
    expect(drawn()).toEqual(["one"]);
  });
});
