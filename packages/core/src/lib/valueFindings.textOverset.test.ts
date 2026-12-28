import { describe, expect, it } from "vitest";
import { ObjectRegistry, type LeafObject } from "../registry";
import { getAllLeaves } from "../types/Group";
import { designAsPageLabel, type PageLabel } from "../types/LabelConfig";
import type { DesignVariable } from "../types/Variable";
import { variablesOnRow } from "./labelsAcross";
import { computePreflight, findingsByRaiser } from "./preflight";
import { printedRow } from "./repeatCopies";
import { designIdOf } from "./repeatCopyId";
import { previewedLeaves, valueFindings, type ValueEnv } from "./valueFindings";
import { getObjectStringContent } from "./variableBinding";

const label = { widthMm: 100, heightMm: 60, dpmm: 8 } as PageLabel;
// Two labels of 240 dots, 16 dots apart.
const row = designAsPageLabel({ widthMm: 62, heightMm: 30, dpmm: 8, labelsAcross: { count: 2, gapMm: 2, separate: true } });
const long = "Rosa gallica officinalis";
const fb = { blockWidth: 200, blockLines: 1 };
const block = (content: string, props: object = fb): LeafObject =>
  ({ id: "b", type: "text", x: 10, y: 10, rotation: 0, positionType: "FO", props: { ...ObjectRegistry.text.defaultProps, content, ...props } }) as LeafObject;
const onSecondLabel = (leaf: LeafObject): LeafObject => ({ ...leaf, x: 266 });
const repeating = (leaf: LeafObject): LeafObject => ({ ...leaf, repeat: true }) as LeafObject;
const variable = (name: string, defaultValue: string): DesignVariable => ({ id: "v", name, fnNumber: 1, defaultValue });
const records = (...values: string[]): ValueEnv["active"] => ({ headers: ["name"], records: values.map((value) => [value]), mapping: { bindings: { v: "name" } } });
const quiet = () => ({ error: null, approximated: false });
const cutIds = (findings: ReturnType<typeof valueFindings>): string[] => findings.flatMap((f) => (f.kind === "textOverset" ? [f.objectId] : []));

const cut = (leaf: LeafObject, env: Partial<ValueEnv> = {}): string[] =>
  cutIds(valueFindings([leaf], [leaf], [leaf], { label, variables: [], active: null, dataset: null, columnMapping: null, ...env }, quiet));

describe("the cut of a text block is judged on the value it prints", () => {
  it("measures the default of a variable, whatever the length of its marker", () => {
    expect(cut(block("«p»"), { variables: [variable("p", long)] })).toEqual(["b"]);
    expect(cut(block("«a_very_long_variable_name»"), { variables: [variable("a_very_long_variable_name", "Ab")] })).toEqual([]);
  });

  it("measures the record the print reads in place of the default", () => {
    expect(cut(block("«p»"), { variables: [variable("p", "Ab")], active: records(long) })).toEqual(["b"]);
    expect(cut(block("«p»"), { variables: [variable("p", long)], active: records("Ab") })).toEqual([]);
  });

  it("measures the text around a marker together with the value", () => {
    expect(cut(block("Lot: «p»"), { variables: [variable("p", "Rosa gallica")] })).toEqual(["b"]);
    expect(cut(block("Lot: «p»"), { variables: [variable("p", "A1")] })).toEqual([]);
  });

  it("measures a ^TB block by the height its value stacks to", () => {
    const tb = { textMode: "tb", blockWidth: 200, blockHeight: 30 };
    expect(cut(block("«p»", tb), { variables: [variable("p", long)] })).toEqual(["b"]);
    expect(cut(block("«a_very_long_variable_name»", tb), { variables: [variable("a_very_long_variable_name", "Ab")] })).toEqual([]);
  });

  it("returns no findings for a ^TB block without a height", () => {
    const found = (leaf: LeafObject) => valueFindings([leaf], [leaf], [leaf], { label, variables: [], active: null, dataset: null, columnMapping: null }, quiet);
    expect(found(block(long, { textMode: "tb", blockWidth: 200 }))).toEqual([]);
    expect(found(block(long, { textMode: "tb", blockWidth: 200, blockHeight: 0 }))).toEqual([]);
  });

  it("measures with the default font of the label", () => {
    const leaf = block("MMMMMM", { fontHeight: 20, blockWidth: 80, blockLines: 1 });
    expect(cut(leaf)).toEqual(["b"]);
    expect(cut(leaf, { label: { ...label, defaultFontId: "A" } as PageLabel })).toEqual([]);
  });

  it("warns for fixed text", () => {
    expect(cut(block(long))).toEqual(["b"]);
    expect(cut(block("Ab"))).toEqual([]);
  });

  it("names the cut once and leaves a block too narrow to print to that error alone", () => {
    const kinds = (leaf: LeafObject) =>
      [...computePreflight([leaf], { label }, "mm"), ...valueFindings([leaf], [leaf], [leaf], { label, variables: [], active: null, dataset: null, columnMapping: null }, quiet)].map((f) => f.kind);
    expect(kinds(block(long))).toEqual(["textOverset"]);
    expect(kinds(block(long, { blockWidth: 2, blockLines: 1 }))).toEqual(["blockTooNarrow"]);
  });
});

describe("the cut of a text block on a row of separate labels", () => {
  const ctx = { label: row, variables: [variable("p", "Ab")] };

  it("measures each label by its own record", () => {
    const object = repeating(block("«p»"));
    const printed = printedRow([object], ctx);
    const leaves = getAllLeaves(printed.objects);
    const raised = valueFindings([object], leaves, leaves, { label: row, variables: printed.variables, active: records("Ab", long), dataset: null, columnMapping: null }, quiet);
    const { own, copies } = findingsByRaiser(raised.filter((f) => f.kind === "textOverset"));
    expect(own).toEqual([]);
    expect(copies.map((f) => designIdOf(f.objectId))).toEqual(["b"]);
  });

});

describe("a leaf of the design as its row holds it under the previewed values", () => {
  const p = variable("p", "Ab");
  const contents = (objects: LeafObject[], active: ValueEnv["active"]) =>
    previewedLeaves(objects, "b", { label: row, variables: [p] }, { variables: variablesOnRow(row, [p]), active }).map(getObjectStringContent);

  it("reads the record of the label the leaf lies on", () => {
    expect(contents([block("«p»")], records("Ab", long))).toEqual(["Ab"]);
    expect(contents([onSecondLabel(block("«p»"))], records("Ab", long))).toEqual([long]);
  });

  it("holds a repeating leaf once for every label", () => {
    expect(contents([repeating(block("«p»"))], records("Ab", long))).toEqual(["Ab", long]);
  });

  it("holds no other leaf of the page", () => {
    const other = { ...block("«p»"), id: "o", y: 100 } as LeafObject;
    expect(contents([other, onSecondLabel(block("x «p»"))], records("Ab", long))).toEqual([`x ${long}`]);
  });
});
