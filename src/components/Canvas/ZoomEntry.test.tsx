// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ZoomEntry } from "./ZoomEntry";

afterEach(cleanup);

function open(zoom: number) {
  const onEnter = vi.fn();
  const { rerender } = render(<ZoomEntry zoom={zoom} label="Zoom level" onEnter={onEnter} />);
  fireEvent.click(screen.getByRole("button", { name: `${Math.round(zoom * 100)}%` }));
  const field = screen.getByRole<HTMLInputElement>("textbox", { name: "Zoom level" });
  return { onEnter, field, zoomTo: (next: number) => rerender(<ZoomEntry zoom={next} label="Zoom level" onEnter={onEnter} />) };
}

describe("the zoom readout", () => {
  it("opens a field with the shown percentage", () => {
    expect(open(2.7412).field.value).toBe("274");
  });

  it("takes a typed percentage on Enter and closes the field", () => {
    const { onEnter, field } = open(1);
    fireEvent.change(field, { target: { value: "150" } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(onEnter).toHaveBeenCalledExactlyOnceWith(1.5);
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("takes a typed percentage when the field blurs", () => {
    const { onEnter, field } = open(1);
    fireEvent.change(field, { target: { value: "80" } });
    fireEvent.blur(field);
    expect(onEnter).toHaveBeenCalledExactlyOnceWith(0.8);
  });

  it("discards the typed percentage on Escape", () => {
    const { onEnter, field } = open(1);
    fireEvent.change(field, { target: { value: "150" } });
    const passedOn = fireEvent.keyDown(field, { key: "Escape" });
    expect(onEnter).not.toHaveBeenCalled();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(passedOn).toBe(false);
  });

  it.each(["Enter", "Escape"])("returns the focus to the readout on %s", (key) => {
    const { field } = open(1);
    fireEvent.keyDown(field, { key });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "100%" }));
  });

  it("does not hand the focus back to the readout on blur", () => {
    const { field } = open(1);
    fireEvent.blur(field);
    expect(document.activeElement).not.toBe(screen.getByRole("button", { name: "100%" }));
  });

  it("follows a zoom set elsewhere", () => {
    const { onEnter, field, zoomTo } = open(1);
    zoomTo(1.5);
    expect(field.value).toBe("150");
    fireEvent.blur(field);
    expect(onEnter).not.toHaveBeenCalled();
  });

  it.each(["274", "", "abc"])("keeps the zoom when the field ends with '%s'", (typed) => {
    const { onEnter, field } = open(2.7412);
    fireEvent.change(field, { target: { value: typed } });
    fireEvent.blur(field);
    expect(onEnter).not.toHaveBeenCalled();
  });
});
