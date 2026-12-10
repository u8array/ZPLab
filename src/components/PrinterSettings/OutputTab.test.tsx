// @vitest-environment jsdom
import { describe, it, expect, afterEach } from "vitest";
import { render, cleanup, fireEvent, act } from "@testing-library/react";
import { OutputTab } from "./OutputTab";
import { useLabelStore } from "../../store/labelStore";
import { fallbackTranslations as en } from "../../locales";

afterEach(() => {
  cleanup();
  act(() => useLabelStore.getState().setLabelConfig({ labelShift: undefined, pauseCount: undefined }));
});

describe("OutputTab label shift", () => {
  it("clamps the label shift to the ^LS maximum", () => {
    const { getByLabelText } = render(<OutputTab />);
    // Far beyond 9999 dots in any unit.
    act(() => {
      fireEvent.change(getByLabelText(/^Label shift/), { target: { value: "4000" } });
    });
    expect(useLabelStore.getState().label.labelShift).toBe(9999);
  });
});

describe("OutputTab pause count", () => {
  const leaveWith = (field: HTMLElement, value: string) =>
    act(() => {
      fireEvent.change(field, { target: { value } });
      fireEvent.blur(field, { target: { value } });
    });

  it("shows the pause count again when the field is left with a fraction", () => {
    act(() => useLabelStore.getState().setLabelConfig({ pauseCount: 5 }));
    const field = render(<OutputTab />).getByLabelText(en.label.pauseCount) as HTMLInputElement;
    leaveWith(field, "2.9");

    expect(useLabelStore.getState().label.pauseCount).toBe(5);
    expect(field.value).toBe("5");
  });

  it("clears the pause count when the field is left empty", () => {
    act(() => useLabelStore.getState().setLabelConfig({ pauseCount: 5 }));
    const field = render(<OutputTab />).getByLabelText(en.label.pauseCount) as HTMLInputElement;
    leaveWith(field, "");

    expect(useLabelStore.getState().label.pauseCount).toBeUndefined();
    expect(field.value).toBe("");
  });
});
