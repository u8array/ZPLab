// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { textPanel } from "./text.panel";
import { useLabelStore } from "../store/labelStore";
import { fallbackTranslations as en } from "../locales";
import { ObjectRegistry } from "@zplab/core/registry";
import type { TextProps } from "@zplab/core/registry/text";
import type { LabelConfig } from "@zplab/core/types/LabelConfig";
import type { LabelObjectBase } from "@zplab/core/types/LabelObject";
import type { ColumnMapping, Variable } from "@zplab/core/types/Variable";

type Block = LabelObjectBase & { props: TextProps };

const label: LabelConfig = { widthMm: 100, heightMm: 60, dpmm: 8 };
// Two labels of 240 dots, 16 dots apart.
const row: LabelConfig = { widthMm: 62, heightMm: 30, dpmm: 8, labelsAcross: { count: 2, gapMm: 2, separate: true } };
const long = "Rosa gallica officinalis";
const block = (content: string, at: Partial<Block> = {}): Block => ({
  id: "b",
  type: "text",
  x: 10,
  y: 10,
  rotation: 0,
  props: { ...(ObjectRegistry.text.defaultProps as TextProps), content, blockWidth: 200, blockLines: 1 },
  ...at,
});
const variable = (name: string, defaultValue: string): Variable => ({ id: "v", name, fnNumber: 1, defaultValue });
const bound: ColumnMapping = { bindings: { v: "name" }, headerSnapshot: ["name"] };
const data = (...values: string[]) => ({
  dataset: {
    headers: ["name"],
    rows: values.map((value) => [value]),
    source: { kind: "csv" as const, filename: "t.csv", importedAt: "", encoding: "utf-8", delimiter: ",", rowCount: values.length },
    activeRowIndex: 0,
  },
  columnMapping: bound,
});

const Panel = textPanel.PropertiesPanel;
const cutHint = en.registry.text.blockLinesExceededFmt.replaceAll("{n}", "2").replaceAll("{max}", "1");
/** A hint of the format `fmt`. */
const anyHint = (fmt: string): RegExp => new RegExp(fmt.replace(/[.*+?^$()|[\]\\]/g, "\\$&").replace(/\{n\}|\{max\}/g, "\\S+"));

const panelText = (obj: Block, variables: Variable[], design: LabelConfig = label, state: object = {}): string => {
  act(() => {
    useLabelStore.getState().loadDesign(design, [{ objects: [obj as never] }], variables);
    useLabelStore.setState(state);
  });
  const text = render(<Panel obj={obj} onChange={() => undefined} />).container.textContent ?? "";
  cleanup();
  return text;
};

beforeEach(() => {
  act(() => useLabelStore.setState({ previewMode: { status: "idle" }, sourceEdit: { status: "off" } }));
});
afterEach(cleanup);

describe("the line hint of a ^FB block", () => {
  it("counts the lines of the default a variable prints", () => {
    expect(panelText(block("«p»"), [variable("p", long)])).toContain(cutHint);
    expect(panelText(block("«a_very_long_variable_name»"), [variable("a_very_long_variable_name", "Ab")])).not.toContain(cutHint);
  });

  it("counts the lines of the active record in place of the default", () => {
    expect(panelText(block("«p»"), [variable("p", "Ab")], label, data(long))).toContain(cutHint);
    expect(panelText(block("«p»"), [variable("p", "Ab")])).not.toContain(cutHint);
  });

  it("counts the lines of the record of the label the block lies on", () => {
    const onSecondLabel = block("«p»", { x: 266 });
    expect(panelText(onSecondLabel, [variable("p", "Ab")], row, data("Ab", long))).toContain(cutHint);
    expect(panelText(onSecondLabel, [variable("p", "Ab")], row, data(long, "Ab"))).not.toContain(cutHint);
  });

  it("counts the lines of the longest copy of a repeating block on the row", () => {
    const repeating = block("«p»", { repeat: true } as Partial<Block>);
    expect(panelText(repeating, [variable("p", "Ab")], row, data("Ab", long))).toContain(cutHint);
    expect(panelText(repeating, [variable("p", "Ab")], row, data(long, "Ab"))).toContain(cutHint);
    expect(panelText(repeating, [variable("p", "Ab")], row, data("Ab", "Ab"))).not.toContain(cutHint);
  });

  it("keeps the cut of fixed text on a label the print stops short of", () => {
    expect(panelText(block(long, { x: 266 }), [variable("p", "Ab")], row, data("Ab"))).toContain(cutHint);
  });

  it("leaves a block that reads a record to the print that reaches its label", () => {
    const text = panelText(block(`${long} «p»`, { x: 266 }), [variable("p", "Ab")], row, data("Ab"));
    expect(text).not.toMatch(anyHint(en.registry.text.blockLinesExceededFmt));
    expect(text).not.toMatch(anyHint(en.registry.text.blockLinesUsageFmt));
  });

  it("counts the lines of the longest copy of a repeating block on the label the print reaches", () => {
    const repeating = block("«p»", { repeat: true } as Partial<Block>);
    expect(panelText(repeating, [variable("p", "Ab")], row, data(long))).toContain(cutHint);
    expect(panelText(repeating, [variable("p", "Ab")], row, data("Ab"))).not.toMatch(anyHint(en.registry.text.blockLinesExceededFmt));
  });
});
