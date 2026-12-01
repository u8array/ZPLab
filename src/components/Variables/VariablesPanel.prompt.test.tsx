// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeEach } from "vitest";
import { render, cleanup, act, fireEvent } from "@testing-library/react";
import { VariablesPanel } from "./VariablesPanel";
import { useLabelStore } from "../../store/labelStore";
import { fallbackTranslations as en } from "../../locales";
import type { LabelObject } from "@zplab/core/types/Group";
import type { Variable } from "@zplab/core/types/Variable";

afterEach(cleanup);

const label = { widthMm: 100, heightMm: 60, dpmm: 8 };
const lot: Variable = { id: "v1", name: "LOT", fnNumber: 1, defaultValue: "L42" };
const field = { id: "t1", type: "text", x: 10, y: 10, rotation: 0, props: { content: "«LOT»", fontHeight: 30, fontWidth: 0, rotation: "N" } } as unknown as LabelObject;
const csv = { kind: "csv" as const, filename: "d.csv", importedAt: "", encoding: "utf-8", delimiter: ",", rowCount: 1 };

const stored = () => useLabelStore.getState().variables[0];

function promptInput(container: HTMLElement): HTMLInputElement {
  const el = container.querySelector<HTMLInputElement>(`input[aria-label="${en.variables.promptLabel}"]`);
  if (!el) throw new Error("prompt input not found");
  return el;
}

function type(container: HTMLElement, text: string) {
  const input = promptInput(container);
  fireEvent.change(input, { target: { value: text } });
  fireEvent.blur(input);
}

beforeEach(() => {
  act(() => {
    useLabelStore.getState().loadDesign(label, [{ objects: [field] }], [lot]);
    useLabelStore.setState({ dataset: null, columnMapping: null });
  });
});

describe("the prompt of a variable row", () => {
  it("writes the text on blur", () => {
    const { container } = render(<VariablesPanel />);
    type(container, "Lot number");
    expect(stored()?.prompt).toBe("Lot number");
  });

  it("refuses a character the command does not take and shows the hint", () => {
    const { container, queryByText } = render(<VariablesPanel />);
    type(container, "Lot?");
    expect(stored()).not.toHaveProperty("prompt");
    expect(queryByText(en.variables.promptInvalid)).not.toBeNull();
  });

  it("drops the prompt when the text is empty", () => {
    act(() => useLabelStore.getState().updateVariable("v1", { prompt: "Lot number" }));
    const { container } = render(<VariablesPanel />);
    type(container, "");
    expect(stored()).not.toHaveProperty("prompt");
  });

  it("treats a blank text as empty", () => {
    act(() => useLabelStore.getState().updateVariable("v1", { prompt: "Lot number" }));
    const { container, queryByText } = render(<VariablesPanel />);
    type(container, "   ");
    expect(stored()).not.toHaveProperty("prompt");
    expect(queryByText(en.variables.promptInvalid)).toBeNull();
  });

  it("keeps the spaces at the edges", () => {
    const { container } = render(<VariablesPanel />);
    type(container, " Lot number ");
    expect(stored()?.prompt).toBe(" Lot number ");
  });

  it("leaves a prompt with a trailing space alone when the field is left unchanged", () => {
    act(() => useLabelStore.getState().updateVariable("v1", { prompt: "Batch " }));
    const before = stored();
    const { container } = render(<VariablesPanel />);
    fireEvent.focus(promptInput(container));
    fireEvent.blur(promptInput(container));
    expect(stored()).toBe(before);
  });

  it("clears the refusal once the text changes", () => {
    const { container, queryByText } = render(<VariablesPanel />);
    type(container, "Lot?");
    fireEvent.change(promptInput(container), { target: { value: "Lot" } });
    expect(queryByText(en.variables.promptInvalid)).toBeNull();
  });

  it("shows a prompt set outside the row", () => {
    const { container } = render(<VariablesPanel />);
    act(() => useLabelStore.getState().updateVariable("v1", { prompt: "Lot number" }));
    expect(promptInput(container).value).toBe("Lot number");
  });
});

describe("the asked marker", () => {
  const marked = () => render(<VariablesPanel />).queryByText(en.variables.askedAtPrint) !== null;

  it("marks a variable with a prompt that a field prints", () => {
    act(() => useLabelStore.getState().updateVariable("v1", { prompt: "Lot number" }));
    expect(marked()).toBe(true);
  });

  it("is not marked without a prompt", () => {
    expect(marked()).toBe(false);
  });

  it("is not marked while no field prints the variable", () => {
    act(() => {
      useLabelStore.getState().loadDesign(label, [{ objects: [] }], [{ ...lot, prompt: "Lot number" }]);
    });
    expect(marked()).toBe(false);
  });

  it("is not marked while a column fills the variable", () => {
    act(() => {
      useLabelStore.getState().updateVariable("v1", { prompt: "Lot number" });
      useLabelStore.getState().loadDataset({ headers: ["lot"], rows: [["A1"]], source: csv });
      useLabelStore.getState().setColumnMapping({ bindings: { v1: "lot" }, headerSnapshot: ["lot"] });
    });
    expect(marked()).toBe(false);
  });
});
