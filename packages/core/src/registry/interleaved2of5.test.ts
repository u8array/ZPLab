import { describe, it, expect } from "vitest";
import { interleaved2of5, type Interleaved2of5Props } from "./interleaved2of5";
import { applyChanges } from "../lib/anchorRepin";
import { footprintDots } from "../lib/printerAnchor";
import { generateMultiPageZPL } from "../lib/zplGenerator";
import type { LabelObject } from "../types/Group";

const leaf = (props: Partial<Interleaved2of5Props> = {}) => ({
  id: "i",
  type: "interleaved2of5" as const,
  x: 10,
  y: 20,
  rotation: 0,
  props: { ...interleaved2of5.defaultProps, content: "15400141288763", ...props },
});

describe("ITF-14 mode of Interleaved 2 of 5", () => {
  it.each([false, true])("emits the field of a plain ^B2 with checkDigit %s", (checkDigit) => {
    const content = checkDigit ? "1540014128876" : "15400141288763";
    const plain = interleaved2of5.toZPL(leaf({ checkDigit, content }));
    expect(interleaved2of5.toZPL(leaf({ itf14: true, checkDigit, content }))).toBe(plain);
    expect(plain).toContain(`,${checkDigit ? "Y" : "N"}^FD${content}^FS`);
  });

  it("writes its data as typed, so a host can fill the field", () => {
    const bound = leaf({ itf14: true, content: "«gtin»" });
    expect(interleaved2of5.fdForm?.(bound)).toBeUndefined();
    expect(interleaved2of5.hostPlaceholderRefusal(bound)).toBeNull();
  });

  it("keeps the anchor of a blank right-justified field when the mode is switched on", () => {
    const label = { widthMm: 100, heightMm: 60, dpmm: 8, emit1dZJustify: true };
    const blank = { ...leaf({ content: "", moduleWidth: 2 }), x: 508, y: 30, fieldJustify: "R" } as LabelObject;
    const switched = applyChanges(blank, { props: { itf14: true } }, (o) => footprintDots(o, label, []));
    expect(switched.x).toBe(508);
    expect(generateMultiPageZPL(label, [{ objects: [switched] }], [])).toContain("^FO670,30,1");
  });
});
