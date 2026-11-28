import { describe, expect, it } from "vitest";
import type { PreflightFinding } from "@zplab/core/lib/preflight";
import { enterVerdict, NO_ENTER_MEMORY, withoutStop, type EnterMemory } from "./printEnter";

const refused: PreflightFinding = { objectId: "b", kind: "renderFailed", severity: "error", detail: "no symbol" };
const empty: PreflightFinding = { objectId: "b", kind: "emptyContent", severity: "warning" };

function presses(values: [string, PreflightFinding[]][], start: EnterMemory = NO_ENTER_MEMORY): boolean[] {
  let memory = start;
  return values.map(([value, findings]) => {
    const verdict = enterVerdict(memory, value, findings);
    memory = verdict.memory;
    return verdict.stop;
  });
}

describe("enterVerdict", () => {
  it("lets a value without a finding through", () => {
    expect(presses([["A", []]])).toEqual([false]);
  });

  it("stops at a finding and lets the second Enter on the same value through", () => {
    expect(presses([["BAD1", [refused]], ["BAD1", [refused]]])).toEqual([true, false]);
  });

  it("stops again at another value with the same finding before an acknowledgement", () => {
    expect(presses([["BAD1", [refused]], ["BAD2", [refused]]])).toEqual([true, true]);
  });

  it("lets an acknowledged finding through for the values that follow", () => {
    expect(presses([["BAD1", [refused]], ["BAD1", [refused]], ["BAD2", [refused]]])).toEqual([true, false, false]);
  });

  it("forgets an acknowledgement once its finding is gone", () => {
    expect(presses([["BAD1", [refused]], ["BAD1", [refused]], ["OK", []], ["BAD2", [refused]]])).toEqual([true, false, false, true]);
  });

  it("stops at a finding that joins an acknowledged one", () => {
    expect(presses([["", [empty]], ["", [empty]], ["BAD1", [refused]]])).toEqual([true, false, true]);
  });
});

describe("withoutStop", () => {
  it("drops the stop so Enter stops again at the same value", () => {
    const stopped = enterVerdict(NO_ENTER_MEMORY, "BAD1", [refused]).memory;
    expect(enterVerdict(withoutStop(stopped), "BAD1", [refused]).stop).toBe(true);
  });

  it("keeps the acknowledged findings", () => {
    const acknowledged = enterVerdict(enterVerdict(NO_ENTER_MEMORY, "BAD1", [refused]).memory, "BAD1", [refused]).memory;
    expect(enterVerdict(withoutStop(acknowledged), "BAD2", [refused]).stop).toBe(false);
  });
});
