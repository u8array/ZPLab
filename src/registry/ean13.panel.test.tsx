// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeEach } from "vitest";
import { render, cleanup, act } from "@testing-library/react";
import { ean13Panel } from "./ean13.panel";
import { upcePanel } from "./upce.panel";
import { useLabelStore } from "../store/labelStore";
import { fallbackTranslations as en } from "../locales";
import { ObjectRegistry } from "@zplab/core/registry";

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

const tc = en.eanInline;
const status = (panel: typeof ean13Panel, type: "ean13" | "upce", content: string) => {
  const obj = { id: "e", type, x: 0, y: 0, rotation: 0, props: { ...ObjectRegistry[type].defaultProps, content } };
  const r = render(<panel.PropertiesPanel obj={obj as never} onChange={() => undefined} />);
  const lines = { text: r.container.textContent ?? "", message: r.getByRole("status").textContent };
  cleanup();
  return lines;
};

describe("EAN-13 panel status under the content field", () => {
  it("counts the data digits and names how many are left", () => {
    expect(status(ean13Panel, "ean13", "").message).toBe(tc.enterDigitsFmt.replaceAll("{n}", "12"));
    const short = status(ean13Panel, "ean13", "59012");
    expect(short.text).toContain("5/12");
    expect(short.message).toBe(tc.remainingFmt.replaceAll("{k}", "7"));
  });

  it("shows the appended check digit and the full code", () => {
    const complete = status(ean13Panel, "ean13", "590123412345");
    expect(complete.text).toContain("12/12");
    expect(complete.message).toBe(tc.checkAppendedFmt.replaceAll("{d}", "7"));
    expect(complete.text).toContain(`${tc.fullCodeLabel}5901234123457`);
  });

  it("shows the GS1 prefix after the full code", () => {
    expect(status(ean13Panel, "ean13", "400638133393").text).toContain(`${tc.fullCodeLabel}4006381333931${tc.prefixLabel} 400: ${tc.country.de}`);
  });

  it("verifies a thirteenth digit and rejects a fourteenth", () => {
    expect(status(ean13Panel, "ean13", "5901234123450").message).toBe(tc.badCheckFmt.replaceAll("{x}", "7").replaceAll("{y}", "0"));
    expect(status(ean13Panel, "ean13", "59012341234570").message).toBe(tc.tooLongFmt.replaceAll("{n}", "12"));
  });

  it("shows the UPC-E full code with its number system", () => {
    expect(status(upcePanel, "upce", "123456").text).toContain(`${tc.fullCodeLabel}01234565`);
  });
});
