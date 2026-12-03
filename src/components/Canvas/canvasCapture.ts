import { useSyncExternalStore, type RefObject } from "react";
import type Konva from "konva";
import type { CanvasConfig } from "konva/lib/Node";
import { KonvaRenderer } from "react-konva";
import { clockCtxFromLabel, type RenderMode } from "@zplab/core/lib/variableBinding";
import type { RenderJob } from "../../lib/labelImage";
import type { LabelCanvasHandle } from "./LabelCanvas";
import { usePreviewBinding, type PreviewBinding } from "../../store/usePreviewBinding";
import { variablesOnRow } from "@zplab/core/lib/labelsAcross";
import { CAPTURE_CHROME, CAPTURE_SELECTION, guardedRegion, type Rect } from "../../lib/canvasImage";
import { measuredBoundsMap, type MeasuredFootprint } from "../../lib/measuredBoundsCache";

// Not in the store: the store saves the session on every write.
let capturing = false;
let scene: RenderJob | null = null;
let queue: Promise<void> = Promise.resolve();
let holds = 0;
const released = new Set<() => void>();
const listeners = new Set<() => void>();

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

function publish(change: () => void): void {
  // The canvas tree has its own renderer, so flushSync from react-dom does not reach it.
  KonvaRenderer.flushSyncFromReconciler(() => {
    change();
    for (const fn of listeners) fn();
  });
}

function setCapturing(on: boolean): void {
  publish(() => {
    capturing = on;
  });
}

/** The page the canvas draws for a capture. */
export function useCaptureScene(): RenderJob | null {
  return useSyncExternalStore(subscribe, () => scene);
}

/** The scene's values during a capture of one, the view's otherwise. */
export function useDrawnBinding(): Pick<PreviewBinding, "variables" | "active" | "clock"> {
  const view = usePreviewBinding();
  const drawn = useCaptureScene();
  return drawn ? { variables: variablesOnRow(drawn.label, drawn.variables), active: drawn.active, clock: clockCtxFromLabel(drawn.label) } : view;
}

/** Runs a capture after the ones before it, so two captures never share a scene. */
export function queueCapture<T>(capture: () => Promise<T>): Promise<T> {
  const run = queue.then(capture);
  // The queue keeps only that the run finished, not its result, so the last Blob is not pinned until the next capture.
  queue = run.then(() => undefined, () => undefined);
  return run;
}

/** Keeps a capture waiting until the returned release runs. */
export function holdCapture(): () => void {
  holds++;
  return () => {
    holds--;
    if (holds > 0) return;
    for (const fn of released) fn();
    released.clear();
  };
}

const nextTask = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));
const allReleased = (): Promise<void> => (holds === 0 ? Promise.resolve() : new Promise((resolve) => released.add(resolve)));
const fontsLoading = (): boolean => "fonts" in document && document.fonts.status === "loading";

async function sceneDrawn(): Promise<void> {
  do {
    // A decode or font load lands one task before the canvas draws it.
    await nextTask();
    await allReleased();
    if ("fonts" in document) await document.fonts.ready;
  } while (holds > 0 || fontsLoading());
  await nextTask();
}

/** Captures a scene the canvas draws and returns the shot as a Blob. */
export const sceneCapture =
  (canvasRef: RefObject<Pick<LabelCanvasHandle, "captureLabelDots"> | null>) =>
  (next: RenderJob, dots: { width: number; height: number }): Promise<Blob | null> =>
    queueCapture(async () => {
      publish(() => {
        scene = next;
      });
      try {
        await sceneDrawn();
        return (await canvasRef.current?.captureLabelDots(dots)) ?? null;
      } finally {
        publish(() => {
          scene = null;
        });
      }
    });

/** The render mode the canvas draws for a bound field: values during a capture, the view otherwise. */
export function useDrawnRenderMode(view: RenderMode): RenderMode {
  return useSyncExternalStore(subscribe, () => (capturing ? "preview" : view));
}

/** Puts the label group in the print look and returns the restore. */
export function applyPrintLook(group: Konva.Group, paper: Konva.Rect | null): () => void {
  setCapturing(true);
  const chrome = group.find(`.${CAPTURE_CHROME}`);
  const stroked = group.find<Konva.Shape>(`.${CAPTURE_SELECTION}`);
  const widths = stroked.map((n) => n.strokeWidth());
  const rotation = group.rotation();
  chrome.forEach((n) => n.visible(false));
  stroked.forEach((n) => n.strokeWidth(0));
  // The paper shadow inflates the node bbox and would land in the crop.
  paper?.shadowEnabled(false);
  group.rotation(0);
  return () => {
    chrome.forEach((n) => n.visible(true));
    stroked.forEach((n, i) => n.strokeWidth(widths[i] ?? 0));
    paper?.shadowEnabled(true);
    group.rotation(rotation);
    setCapturing(false);
  };
}

/** The stage rectangle with smoothing off, so a later threshold sees hard edges. */
const regionShot = (rect: Rect, pixelRatio: number): CanvasConfig => ({ ...guardedRegion(rect, pixelRatio), imageSmoothingEnabled: false });

/** The look lasts only for the synchronous draw, so two captures cannot restore each other's view. */
function drawPrintLook(group: Konva.Group, paper: Konva.Rect | null, shot: () => CanvasConfig | null): HTMLCanvasElement | null {
  const restore = applyPrintLook(group, paper);
  try {
    const config = shot();
    return config && group.toCanvas(config);
  } finally {
    restore();
  }
}

async function capturePng(group: Konva.Group, paper: Konva.Rect | null, shot: () => CanvasConfig | null): Promise<Blob | null> {
  try {
    const canvas = drawPrintLook(group, paper, shot);
    return canvas && (await new Promise((resolve) => canvas.toBlob(resolve, "image/png")));
  } catch {
    return null;
  }
}

/** The label as a PNG, cropped to the group bbox or to the paper at the given ratio. Null on failure. */
export function captureLabelBlob(
  group: Konva.Group,
  paper: Konva.Rect | null,
  region?: { pixelRatio: number; dots: { width: number; height: number } },
): Promise<Blob | null> {
  return capturePng(group, paper, () => {
    // A bare ratio keeps a screen export crisp on high-dpi displays.
    if (!region || !paper) return { pixelRatio: 2 };
    // The paper rect is the region, so off-label objects cannot widen the capture.
    const { pixelRatio, dots } = region;
    const rect = paper.getClientRect();
    return regionShot({ x: rect.x, y: rect.y, width: dots.width / pixelRatio, height: dots.height / pixelRatio }, pixelRatio);
  });
}

/** One stage rectangle of the label as a PNG for a selection image. Null on failure or without a rectangle. */
export function captureRegionBlob(
  group: Konva.Group,
  paper: Konva.Rect | null,
  rect: (measured: ReadonlyMap<string, MeasuredFootprint>) => Rect | null,
  pixelRatio: number,
): Promise<Blob | null> {
  return capturePng(group, paper, () => {
    const region = rect(measuredBoundsMap());
    return region && regionShot(region, pixelRatio);
  });
}
