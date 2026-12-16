// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { DndContext } from "@dnd-kit/core";
import { LabelCanvas } from "./LabelCanvas";

afterEach(cleanup);

const noop = () => undefined;

function sizeSelect(showGrid: boolean, snapEnabled: boolean): HTMLButtonElement {
  const { container } = render(
    <DndContext>
      <LabelCanvas
        unit="mm" showGrid={showGrid} onGridToggle={noop} snapEnabled={snapEnabled} onSnapToggle={noop} smartSnapEnabled={false}
        selectionGuidesEnabled={false} onSelectionGuidesToggle={noop} actionBarEnabled onActionBarToggle={noop} snapSizeMm={1} onSnapSizeChange={noop}
        zoom={1} onZoomChange={noop} viewRotation={0} onViewRotationChange={noop} onOpenProperties={noop}
      />
    </DndContext>,
  );
  const select = container.querySelector<HTMLButtonElement>('button[aria-haspopup="listbox"]');
  if (!select) throw new Error("no grid size select");
  return select;
}

describe("the grid size select", () => {
  it.each([
    [true, false],
    [false, true],
    [true, true],
  ])("locks unless the grid is shown or snap is on %s %s", (showGrid, snapEnabled) => {
    expect(sizeSelect(showGrid, snapEnabled).disabled).toBe(false);
  });

  it("locks when neither the grid is shown nor snap is on", () => {
    expect(sizeSelect(false, false).disabled).toBe(true);
  });
});
