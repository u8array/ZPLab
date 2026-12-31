// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { render, cleanup, act, fireEvent } from "@testing-library/react";
import { interleaved2of5Panel } from "./interleaved2of5.panel";
import { useLabelStore } from "../store/labelStore";
import { fallbackTranslations as en } from "../locales";
import { interleaved2of5, type Interleaved2of5Props } from "@zplab/core/registry/interleaved2of5";
import type { LabelObjectBase } from "@zplab/core/types/LabelObject";

afterEach(cleanup);
beforeEach(() => {
  act(() => {
    useLabelStore.setState({
      label: { widthMm: 100, heightMm: 50, dpmm: 8 },
      pages: [{ objects: [] }],
      currentPageIndex: 0,
      variables: [],
    } as never);
  });
});

const field = (props: Partial<Interleaved2of5Props>): LabelObjectBase & { props: Interleaved2of5Props } => ({
  id: "itf",
  type: "interleaved2of5",
  x: 0,
  y: 0,
  rotation: 0,
  props: { ...interleaved2of5.defaultProps, ...props },
});

const Panel = interleaved2of5Panel.PropertiesPanel;
const tc = en.eanInline;
const statusOf = (props: Partial<Interleaved2of5Props>) => {
  const r = render(<Panel obj={field({ itf14: true, ...props })} onChange={() => undefined} />);
  return { text: r.container.textContent ?? "", message: r.queryByRole("status")?.textContent ?? null };
};

describe("Interleaved 2 of 5 panel in ITF-14 mode", () => {
  it("switches the mode with its checkbox", () => {
    const onChange = vi.fn();
    const r = render(<Panel obj={field({ content: "12345678" })} onChange={onChange} />);
    expect(r.queryByText(tc.dataLabel)).toBeNull();
    fireEvent.click(r.getByLabelText("ITF-14"));
    expect(onChange).toHaveBeenCalledWith({ itf14: true });
  });

  it("asks for 14 digits while the check digit is typed", () => {
    const short = statusOf({ content: "1540014128876" });
    expect(short.text).toContain("13/14");
    expect(short.message).toBe(tc.enterDigitsFmt.replaceAll("{n}", "14"));
  });

  it("shows a verified code without a line about an appended digit", () => {
    const complete = statusOf({ content: "15400141288763" });
    expect(complete.text).toContain("14/14");
    expect(complete.text).toContain(`${tc.fullCodeLabel}15400141288763`);
    expect(complete.message).toBe("");
  });

  it("names the check digit a typed one should be", () => {
    expect(statusOf({ content: "15400141288760" }).message).toBe(tc.badCheckFmt.replaceAll("{x}", "3").replaceAll("{y}", "0"));
  });

  it("shows the digit the printer appends to 13 data digits", () => {
    const complete = statusOf({ content: "1540014128876", checkDigit: true });
    expect(complete.text).toContain("13/13");
    expect(complete.message).toBe(tc.checkAppendedFmt.replaceAll("{d}", "3"));
    expect(complete.text).toContain(`${tc.fullCodeLabel}15400141288763`);
  });

  it("refuses a typed check digit where the printer appends one", () => {
    expect(statusOf({ content: "15400141288763", checkDigit: true }).message).toBe(tc.tooLongFmt.replaceAll("{n}", "13"));
  });

  it("judges the default of a bound variable", () => {
    act(() => {
      useLabelStore.setState({ variables: [{ id: "v", name: "gtin", fnNumber: 1, defaultValue: "15400141288760" }] } as never);
    });
    expect(statusOf({ content: "«gtin»" }).message).toBe(tc.badCheckFmt.replaceAll("{x}", "3").replaceAll("{y}", "0"));
  });

  it("shows no status line for a default that ^B2 cannot encode", () => {
    act(() => {
      useLabelStore.setState({ variables: [{ id: "v", name: "gtin", fnNumber: 1, defaultValue: "1540 0141 2887 63" }] } as never);
    });
    expect(statusOf({ content: "«gtin»" }).text).not.toContain(tc.dataLabel);
  });

  const offers = (label: string, props: Partial<Interleaved2of5Props>): boolean => {
    const r = render(<Panel obj={field({ content: "15400141288763", ...props })} onChange={() => undefined} />);
    const offered = r.queryByLabelText(label) !== null;
    cleanup();
    return offered;
  };
  const counted = { serial: { increment: 1, zplMode: "SN" } } as const;

  it("offers a counter outside the mode only", () => {
    const counter = en.registry.serial.serialMode;
    expect(offers(counter, {})).toBe(true);
    expect(offers(counter, { itf14: true })).toBe(false);
    // Both flags come from a design file, and the counter stays available.
    expect(offers(counter, { itf14: true, ...counted })).toBe(true);
  });

  it("offers the mode on a field without a counter only", () => {
    expect(offers("ITF-14", {})).toBe(true);
    expect(offers("ITF-14", counted)).toBe(false);
  });
});
