import { describe, it, expect } from "vitest";
import { itf14CheckFindings, validateItf14 } from "./itf14";

describe("validateItf14 with a typed check digit", () => {
  it("wants all 14 digits", () => {
    expect(validateItf14("", false)).toMatchObject({ status: "empty", fieldLen: 14 });
    expect(validateItf14("1540014128876", false)).toMatchObject({ status: "short", fieldLen: 14, digits: "1540014128876", remaining: 1 });
  });

  it("verifies the last digit", () => {
    expect(validateItf14("15400141288763", false)).toMatchObject({ status: "complete", digits: "15400141288763", checkDigit: "3" });
    expect(validateItf14("15400141288760", false)).toMatchObject({ status: "badCheck", expected: "3", got: "0" });
  });

  it("rejects a fifteenth digit", () => {
    expect(validateItf14("154001412887630", false)).toMatchObject({ status: "tooLong", fieldLen: 14 });
  });
});

describe("validateItf14 with the check digit of the printer", () => {
  it("wants the 13 data digits", () => {
    expect(validateItf14("154001412887", true)).toMatchObject({ status: "short", fieldLen: 13, remaining: 1 });
    expect(validateItf14("1540014128876", true)).toMatchObject({ status: "complete", fieldLen: 13, checkDigit: "3" });
  });

  // ZD230: ^B2 with e=Y on 14 digits prints 16, a second check digit behind a leading zero.
  it("rejects a typed check digit", () => {
    expect(validateItf14("15400141288763", true)).toMatchObject({ status: "tooLong", fieldLen: 13 });
  });

  // ZD230: e=Y on the data digits prints the bars of e=N on these 14.
  it.each([
    ["1540014128876", "3"],
    ["0001234560001", "2"],
    ["9999999999999", "7"],
    ["1061414112345", "9"],
  ])("computes the digit the printer adds to %s", (data, check) => {
    expect(validateItf14(data, true)?.checkDigit).toBe(check);
  });
});

describe("validateItf14 on content ^B2 cannot encode", () => {
  it.each(["1540 0141 2887 63", "1540014128876-", "«gtin»"])("has no verdict on %s", (content) => {
    expect(validateItf14(content, false)).toBeNull();
    expect(validateItf14(content, true)).toBeNull();
  });
});

describe("itf14CheckFindings", () => {
  it("reports a wrong typed check digit", () => {
    expect(itf14CheckFindings("15400141288760", false)).toEqual([{ kind: "checkDigitMismatch", detail: "0 ≠ 3" }]);
    expect(itf14CheckFindings("15400141288763", false)).toEqual([]);
  });

  it("has nothing to verify where the printer adds the digit", () => {
    expect(itf14CheckFindings("15400141288760", true)).toEqual([]);
  });

  it("leaves another length and non-digit content alone", () => {
    expect(itf14CheckFindings("1540014128876", false)).toEqual([]);
    expect(itf14CheckFindings("1540014128876A", false)).toEqual([]);
  });
});
