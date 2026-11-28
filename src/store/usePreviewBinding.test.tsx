// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import { useLabelStore } from "./labelStore";
import { usePreviewBinding } from "./usePreviewBinding";
import type { LabelConfig } from "@zplab/core/types/LabelConfig";
import type { ColumnMapping, Variable } from "@zplab/core/types/Variable";
import type { LabelObject } from "@zplab/core/types/Group";

const label: LabelConfig = { widthMm: 100, heightMm: 60, dpmm: 8 };
const lot: Variable = { id: "v1", name: "LOT", fnNumber: 1, defaultValue: "L42", prompt: "Lot number" };
const text = (id: string, content: string): LabelObject =>
  ({ id, type: "text", x: 10, y: 10, rotation: 0, props: { content, fontHeight: 30, fontWidth: 0, rotation: "N" } }) as never;
const dataset = {
  headers: ["lot"],
  rows: [["R1"]],
  source: { kind: "csv" as const, filename: "t.csv", importedAt: "", encoding: "utf-8", delimiter: ",", rowCount: 1 },
  activeRowIndex: 0,
};
const lotBound: ColumnMapping = { bindings: { v1: "lot" }, headerSnapshot: ["lot"] };

const state = () => useLabelStore.getState();
const defaults = (variables: readonly Variable[]) => variables.map((v) => v.defaultValue);

beforeEach(() => {
  useLabelStore.setState({ previewMode: { status: "idle" }, sourceEdit: { status: "off" } });
  state().loadDesign(label, [{ objects: [text("t1", "«LOT»")] }], [lot]);
});

afterEach(cleanup);

describe("the preview seam with a value typed at print", () => {
  it("prints the typed value and keeps the default for the design", () => {
    const { result } = renderHook(() => usePreviewBinding());
    act(() => state().setTypedValue("v1", "L77"));
    expect(defaults(result.current.variables)).toEqual(["L77"]);
    expect(defaults(result.current.designVariables)).toEqual(["L42"]);
    expect(result.current.resolveDefaults("«LOT»")).toBe("L42");
  });

  it("keeps the design variables while no value applies", () => {
    const { result } = renderHook(() => usePreviewBinding());
    expect(result.current.variables).toBe(result.current.designVariables);
  });

  it("keeps the printed variables until a typed value changes", () => {
    const { result, rerender } = renderHook(() => usePreviewBinding());
    act(() => state().setTypedValue("v1", "L77"));
    const printed = result.current.variables;
    rerender();
    act(() => useLabelStore.setState({ selectedIds: ["t1"] }));
    act(() => state().updateObject("t1", { x: 20 }));
    expect(result.current.variables).toBe(printed);
    act(() => state().setTypedValue("v1", "L78"));
    expect(defaults(result.current.variables)).toEqual(["L78"]);
  });

  it("follows a rename under a typed value", () => {
    const { result } = renderHook(() => usePreviewBinding());
    act(() => state().setTypedValue("v1", "L77"));
    act(() => state().updateVariable("v1", { name: "BATCH" }));
    expect(result.current.variables.map((v) => [v.name, v.defaultValue])).toEqual([["BATCH", "L77"]]);
  });

  it("prints the default once a row supplies the variable", () => {
    const { result } = renderHook(() => usePreviewBinding());
    act(() => state().setTypedValue("v1", "L77"));
    act(() => useLabelStore.setState({ dataset, columnMapping: lotBound }));
    expect(defaults(result.current.variables)).toEqual(["L42"]);
  });
});
