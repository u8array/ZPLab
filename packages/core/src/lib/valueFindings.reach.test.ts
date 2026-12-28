import { describe, expect, it } from "vitest";
import { ObjectRegistry, type LeafObject } from "../registry";
import { getAllLeaves } from "../types/Group";
import { designAsPageLabel } from "../types/LabelConfig";
import type { DesignVariable } from "../types/Variable";
import { printedRow } from "./repeatCopies";
import { valueFindings, type ValueEnv } from "./valueFindings";

// The print holds one record, so it stops short of the second label.
const row = designAsPageLabel({ widthMm: 62, heightMm: 30, dpmm: 8, labelsAcross: { count: 2, gapMm: 2, separate: true } });
const p: DesignVariable = { id: "v", name: "p", fnNumber: 1, defaultValue: "5901234123457" };
const active: ValueEnv["active"] = { headers: ["name"], records: [["Ab"]], mapping: { bindings: { v: "name" } } };
const long = "Rosa gallica officinalis";

const onSecondLabel = (type: "text" | "ean13", content: string, props: object = {}): LeafObject =>
  ({ id: "b", type, x: 266, y: 10, rotation: 0, positionType: "FO", props: { ...ObjectRegistry[type].defaultProps, content, ...props } }) as LeafObject;
const block = (content: string) => onSecondLabel("text", content, { blockWidth: 200, blockLines: 1 });

/** The kinds raised for a leaf on the second label, and the contents handed to the encoder. */
function pastTheReach(object: LeafObject, variables: DesignVariable[] = [p]) {
  const ctx = { label: row, variables };
  const every = printedRow([object], ctx);
  const reached = printedRow([object], ctx, 1);
  const encoded: unknown[] = [];
  const raised = valueFindings([object], getAllLeaves(every.objects), getAllLeaves(reached.objects), { label: row, variables: every.variables, active, dataset: null, columnMapping: null }, (_leaf, resolved) => {
    encoded.push((resolved.props as { content: string }).content);
    return { error: "refused", approximated: false };
  });
  return { reached: getAllLeaves(reached.objects).length, kinds: raised.map((f) => f.kind), encoded };
}

/** The kinds raised for a leaf on the second label where the print reaches it with `cell`. */
function reachedWith(object: LeafObject, cell: string): string[] {
  const every = printedRow([object], { label: row, variables: [p] });
  const leaves = getAllLeaves(every.objects);
  const filled = { headers: ["name"], records: [["Ab"], [cell]], mapping: { bindings: { v: "name" } } };
  return valueFindings([object], leaves, leaves, { label: row, variables: every.variables, active: filled, dataset: null, columnMapping: null }, () => ({ error: null, approximated: false })).map((f) => f.kind);
}

describe("the value checks past the reach of a print", () => {
  it("keep the cut of fixed text on a label the print stops short of", () => {
    expect(pastTheReach(block(long))).toEqual({ reached: 0, kinds: ["textOverset"], encoded: [] });
  });

  it("keep the cut of a default no record replaces on a label the print stops short of", () => {
    const unbound: DesignVariable = { id: "u", name: "u", fnNumber: 2, defaultValue: long };
    expect(pastTheReach(block("«u»"), [p, unbound]).kinds).toEqual(["textOverset"]);
  });

  it("leave a block that reads a record to the print that reaches its label", () => {
    expect(pastTheReach(block(`${long} «p»`)).kinds).toEqual([]);
    expect(pastTheReach(block("«p»"), [{ ...p, defaultValue: long }]).kinds).toEqual([]);
  });

  it("raise no cut for a text that wraps past its cap only while its cell is empty", () => {
    // A record with a space splits the word around the cell. The halves fit the two lines.
    const split = onSecondLabel("text", "aaaaaa bbb«p»bbbbb ccccc", { fontWidth: 10, blockWidth: 130, blockLines: 2 });
    expect(reachedWith(split, "X Y")).toEqual([]);
    expect(reachedWith(split, "")).toEqual(["textOverset"]);
    expect(pastTheReach(split).kinds).toEqual([]);
  });

  it("keep the check digit and the encode error of typed content", () => {
    expect(pastTheReach(onSecondLabel("ean13", "5901234123450"))).toEqual({ reached: 0, kinds: ["checkDigitMismatch", "renderFailed"], encoded: ["5901234123450"] });
  });

  it("keep the check digit and the encode error of a default no record replaces", () => {
    const unbound: DesignVariable = { id: "u", name: "u", fnNumber: 2, defaultValue: "5901234123450" };
    expect(pastTheReach(onSecondLabel("ean13", "«u»"), [p, unbound])).toEqual({ reached: 0, kinds: ["checkDigitMismatch", "renderFailed"], encoded: ["5901234123450"] });
  });

  it("leave a code that reads a record to the print that reaches its label", () => {
    expect(pastTheReach(onSecondLabel("ean13", "«p»"))).toEqual({ reached: 0, kinds: [], encoded: [] });
  });
});
