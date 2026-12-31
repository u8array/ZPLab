import { describe, expect, it } from "vitest";
import type { LeafObject } from "../registry";
import type { PageLabel } from "../types/LabelConfig";
import type { DesignVariable } from "../types/Variable";
import { valueFindings, type ValueEnv } from "./valueFindings";

const label = { widthMm: 100, heightMm: 50, dpmm: 8 } as PageLabel;
const ean = (content: string): LeafObject =>
  ({ id: "e", type: "ean13", x: 0, y: 0, rotation: 0, props: { content, height: 50, moduleWidth: 2, printInterpretation: true, rotation: "N" } }) as LeafObject;
const code: DesignVariable = { id: "v", name: "code", fnNumber: 1, defaultValue: "5901234123457" };
const row = (value: string): ValueEnv["active"] => ({ headers: ["ean"], records: [[value]], mapping: { bindings: { v: "ean" } } });
const mismatch = [{ objectId: "e", kind: "checkDigitMismatch", severity: "warning", detail: "0 ≠ 7" }];

const found = (leaf: LeafObject, env: Partial<ValueEnv> = {}) =>
  valueFindings([leaf], [leaf], [leaf], { label, variables: [], active: null, dataset: null, columnMapping: null, ...env }, () => ({ error: null, approximated: false }));

describe("check digit of the value that prints", () => {
  it("warns when the active row carries a wrong check digit", () => {
    expect(found(ean("«code»"), { variables: [code], active: row("5901234123450") })).toEqual(mismatch);
  });

  it("returns no findings when the active row is valid", () => {
    expect(found(ean("«code»"), { variables: [code], active: row("5901234123457") })).toEqual([]);
  });

  it("warns for typed content too", () => {
    expect(found(ean("5901234123450"))).toEqual(mismatch);
  });

  const itf = (props: object): LeafObject =>
    ({ id: "i", type: "interleaved2of5", x: 0, y: 0, rotation: 0, props: { content: "«gtin»", height: 50, moduleWidth: 2, printInterpretation: true, checkDigit: false, rotation: "N", ...props } }) as LeafObject;
  const gtin = (defaultValue: string): Partial<ValueEnv> => ({ variables: [{ id: "v", name: "gtin", fnNumber: 1, defaultValue }] });

  it("verifies the typed check digit of an ITF-14", () => {
    expect(found(itf({ itf14: true }), gtin("15400141288760"))).toEqual([{ objectId: "i", kind: "checkDigitMismatch", severity: "warning", detail: "0 ≠ 3" }]);
    expect(found(itf({ itf14: true }), gtin("15400141288763"))).toEqual([]);
    expect(found(itf({ itf14: true, checkDigit: true }), gtin("15400141288760"))).toEqual([]);
  });

  it("leaves an Interleaved 2 of 5 outside the mode alone", () => {
    expect(found(itf({}), gtin("15400141288760"))).toEqual([]);
  });
});
