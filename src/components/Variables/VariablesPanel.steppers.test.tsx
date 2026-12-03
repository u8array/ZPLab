// @vitest-environment jsdom
import { describe, it, expect, afterEach } from "vitest";
import { render, cleanup, act } from "@testing-library/react";
import { VariablesPanel } from "./VariablesPanel";
import { useLabelStore } from "../../store/labelStore";
import { fallbackTranslations as en } from "../../locales";
import type { LabelConfig } from "@zplab/core/types/LabelConfig";
import type { Variable } from "@zplab/core/types/Variable";

afterEach(cleanup);

const sku: Variable = { id: "v1", name: "sku", fnNumber: 1, defaultValue: "" };
const csv = { kind: "csv" as const, filename: "d.csv", importedAt: "", encoding: "utf-8", delimiter: ",", rowCount: 4 };

function stepNames(label: LabelConfig): string[] {
  act(() => {
    useLabelStore.getState().loadDesign(label, [{ objects: [] }], [sku]);
    useLabelStore.getState().loadDataset({ headers: ["sku"], rows: [["a"], ["b"], ["c"], ["d"]], source: csv });
  });
  const { container } = render(<VariablesPanel />);
  const { csvBadgePrevRow, csvBadgeNextRow, csvBadgePrevLabelRow, csvBadgeNextLabelRow } = en.variables;
  return [csvBadgePrevRow, csvBadgeNextRow, csvBadgePrevLabelRow, csvBadgeNextLabelRow].filter((name) => container.querySelector(`button[aria-label="${name}"]`));
}

describe("the variables panel", () => {
  it("names the row steps where a print reads one record", () => {
    expect(stepNames({ widthMm: 62, heightMm: 30, dpmm: 8 })).toEqual([en.variables.csvBadgePrevRow, en.variables.csvBadgeNextRow]);
  });

  it("names the label-row steps where every label reads its own record", () => {
    const row = { widthMm: 62, heightMm: 30, dpmm: 8, labelsAcross: { count: 2, gapMm: 2, separate: true } };
    expect(stepNames(row)).toEqual([en.variables.csvBadgePrevLabelRow, en.variables.csvBadgeNextLabelRow]);
  });
});
