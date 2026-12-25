// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { DndContext } from "@dnd-kit/core";
import { Layer, Stage } from "react-konva";
import Konva from "konva";
import { LabelCanvas } from "./LabelCanvas";
import { KonvaObject } from "./KonvaObject";
import { useLabelStore } from "../../store/labelStore";
import { probeBarcodeFootprint } from "../../store/anchorRepin";
import { stubKonvaCanvas2dWithTextWidth } from "../../test/helpers";
import { ObjectRegistry, type LeafObject, type LeafType } from "@zplab/core/registry";
import type { LabelConfig } from "@zplab/core/types/LabelConfig";
import type { ColumnMapping, Variable } from "@zplab/core/types/Variable";
import en from "../../locales/en";

beforeAll(() => stubKonvaCanvas2dWithTextWidth((text) => text.length * 10));

afterEach(cleanup);

const label: LabelConfig = { widthMm: 100, heightMm: 60, dpmm: 8, emit1dZJustify: true };
const lot: Variable = { id: "v1", name: "LOT", fnNumber: 1, defaultValue: "L42", prompt: "Lot number" };
const leaf = (type: LeafType, props: object, base: object = {}): LeafObject =>
  ({ id: `o-${type}`, type, x: 40, y: 40, props: { ...(ObjectRegistry[type].defaultProps as object), ...props }, ...base }) as LeafObject;
const rows = (value: string) => ({
  headers: ["lot"],
  rows: [[value]],
  source: { kind: "csv" as const, filename: "t.csv", importedAt: "", encoding: "utf-8", delimiter: ",", rowCount: 1 },
  activeRowIndex: 0,
});
const lotBound: ColumnMapping = { bindings: { v1: "lot" }, headerSnapshot: ["lot"] };

const state = () => useLabelStore.getState();
const noop = () => undefined;

function load(obj: LeafObject, variable: Variable = lot) {
  act(() => state().loadDesign(label, [{ objects: [obj] }], [variable]));
}

function mountCanvas() {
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

function warnings(): string[] {
  const badge = screen.queryByLabelText(en.preflight.heading);
  if (!badge) return [];
  fireEvent.click(badge);
  const kinds = screen.getAllByRole("menuitem").map((item) => item.lastElementChild?.textContent ?? "");
  fireEvent.click(badge);
  return kinds;
}

beforeEach(() => {
  useLabelStore.setState({ previewMode: { status: "idle" }, sourceEdit: { status: "off" }, dataset: null, columnMapping: null });
});

describe("a value typed at print on the canvas", () => {
  it("draws the typed value in place of the default", () => {
    load(leaf("text", { content: "«LOT»" }));
    render(
      <Stage width={400} height={300}>
        <Layer>
          <KonvaObject obj={leaf("text", { content: "«LOT»" })} scale={1} dpmm={8} offsetX={0} offsetY={0} isSelected={false} onSelect={noop} onChange={noop} snap={(n) => n} />
        </Layer>
      </Stage>,
    );
    const drawn = () => Konva.stages.flatMap((stage) => stage.find<Konva.Text>("Text").map((node) => node.text()));
    expect(drawn()).toEqual(["L42"]);
    act(() => state().setTypedValue("v1", "L77"));
    expect(drawn()).toEqual(["L77"]);
  });

  it("checks the typed value against the barcode it fills", () => {
    load(leaf("ean13", { content: "«LOT»" }), { ...lot, defaultValue: "123456789012" });
    mountCanvas();
    expect(warnings()).toEqual([]);
    act(() => state().setTypedValue("v1", "12AB"));
    expect(warnings()).toEqual([en.preflight.renderFailed]);
  });

  it("checks the typed value against the block it is inserted into", () => {
    const block = leaf("text", { content: "Lot «LOT»", textMode: "fb", blockWidth: 300, blockLines: 2 });
    // A plain text holds the slot as typed.
    const plain = leaf("text", { content: "«LOT»" }, { id: "o-plain", y: 200 });
    act(() => state().loadDesign(label, [{ objects: [block, plain] }], [lot]));
    mountCanvas();
    expect(warnings()).toEqual([]);
    act(() => state().setTypedValue("v1", String.raw`L\77`));
    expect(warnings()).toEqual([en.preflight.markerValueUnsafe]);
    fireEvent.click(screen.getByLabelText(en.preflight.heading));
    expect(screen.getByRole("menuitem").textContent).toContain(String.raw`"\" in LOT breaks the ^FB block`);
  });

  it("keeps the pinned anchor width at the default", () => {
    const barcode = leaf("code128", { content: "«LOT»" });
    load(barcode);
    mountCanvas();
    const pinned = probeBarcodeFootprint(barcode);
    expect(pinned?.w).toBeGreaterThan(0);
    act(() => state().setTypedValue("v1", "L4200000000"));
    expect(probeBarcodeFootprint(barcode)).toEqual(pinned);
  });

  it("frames a right-aligned barcode like the same value from a row", () => {
    // The default puts the anchor left of the label, so its frame lies outside. The typed value and the row value warn alike.
    const barcode = leaf("code128", { content: "«LOT»" }, { x: -200, fieldJustify: "R" });
    load(barcode);
    mountCanvas();
    act(() => state().setTypedValue("v1", "L4200000000"));
    const typed = warnings();
    expect(typed).toEqual([en.preflight.offLabelOutside]);
    act(() => {
      state().setTypedValue("v1", lot.defaultValue);
      useLabelStore.setState({ dataset: rows("L4200000000"), columnMapping: lotBound });
    });
    expect(typed).toEqual(warnings());
  });
});
