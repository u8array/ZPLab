import { describe, it, expect } from "vitest";
import { decoupledRepeats, inPrintOrder, type RepeatCtx } from "./repeatCopies";
import { generateBatchZpl, generateZPL, storedFormatSlotVariables } from "./zplGenerator";
import { valueFindings } from "./valueFindings";
import { findingsByRaiser } from "./preflight";
import { designIdOf } from "./repeatCopyId";
import { importZplText } from "./zplImportService";
import { applyBindingToTree, buildActiveRow, getObjectStringContent, shouldShowFallbackTint } from "./variableBinding";
import { lookupBoundVariable } from "./variableField";
import { askedByZplJob } from "./printValues";
import { parseDesignFile, serializeDesign } from "./designFile";
import { variablesOnRow } from "./labelsAcross";
import { designAsPageLabel, type LabelConfig } from "../types/LabelConfig";
import { getAllLeaves, type LabelObject, type Page } from "../types/Group";
import { baseVariableOf, isValidVariableName, markerOf, variableOnLabel, type Variable } from "../types/Variable";

// Two labels of 240 dots, 16 dots apart.
const row: LabelConfig = { widthMm: 62, heightMm: 30, dpmm: 8, labelsAcross: { count: 2, gapMm: 2, separate: true } };
const shared: LabelConfig = { ...row, labelsAcross: { count: 2, gapMm: 2 } };
const sku: Variable = { id: "v-sku", name: "sku", fnNumber: 1, defaultValue: "DEF" };
const dataset = { headers: ["SKU"], rows: [["a"], ["b"], ["c"], ["d"]] };
const mapping = { bindings: { "v-sku": "SKU" }, headerSnapshot: ["SKU"] };

/** A text holding `content`, on the label at `labelIndex`. */
function text(content: string, labelIndex = 0, repeat = true): LabelObject {
  const [leaf] = getAllLeaves(importZplText("^XA\n^FO20,30^A0N,30,30^FDx^FS\n^XZ", 8).pages[0]?.objects ?? []);
  if (!leaf) throw new Error("fixture");
  const { dirty: _dirty, ...plain } = leaf;
  return { ...plain, x: leaf.x + 256 * labelIndex, ...(repeat ? { repeat: true } : {}), props: { ...leaf.props, content } } as LabelObject;
}

const batch = (label: LabelConfig, objects: LabelObject[], rows = dataset.rows) =>
  generateBatchZpl(designAsPageLabel(label), objects, [sku], { ...dataset, rows }, mapping);
const recalls = (zpl: string) => zpl.split("\n^XA").slice(1).map((block) => block.match(/\^FN\d+\^FD[^^]*/g) ?? []);
const slots = (zpl: string) => zpl.match(/\^FO\d+,\d+|\^FN\d+/g) ?? [];

describe("a record for every label of a row", () => {
  it("fills a row from as many records as it has labels", () => {
    const out = batch(row, [text(markerOf("sku"))]);
    expect(slots(out.split("\n^XA")[0] ?? "")).toEqual(["^FO20,30", "^FN1", "^FO276,30", "^FN101"]);
    expect(recalls(out)).toEqual([["^FN1^FDa", "^FN101^FDb"], ["^FN1^FDc", "^FN101^FDd"]]);
  });

  it("gives the first label the first record though the object lies on the second", () => {
    const out = batch(row, [text(markerOf("sku"), 1)]);
    expect(slots(out.split("\n^XA")[0] ?? "")).toEqual(["^FO276,30", "^FN101", "^FO20,30", "^FN1"]);
  });

  it("reads the record of the label a field lies on, repeating or not", () => {
    const out = batch(row, [text(markerOf("sku"), 1, false)]);
    expect(recalls(out)).toEqual([["^FN101^FDb"], ["^FN101^FDd"]]);
  });

  it("names the slot of the label in a text that embeds the variable", () => {
    const out = generateZPL(row, [text(`No ${markerOf("sku")}`)], [sku]);
    expect(out).toContain("^FN101^FDDEF^FS");
    expect(out.match(/\^FDNo #\d+#/g)).toEqual(["^FDNo #1#", "^FDNo #101#"]);
  });

  it("prints a row the records do not fill as a format of its own, without the labels past the last record", () => {
    const out = batch(row, [text(markerOf("sku")), text("fixed")], dataset.rows.slice(0, 3));
    const [, first, last] = out.split("\n^XA");
    expect(first).toContain("^XFR:LBL.ZPL");
    expect(last).not.toContain("^XF");
    expect(slots(last ?? "")).toEqual(["^FO20,30", "^FN1", "^FO20,30"]);
    expect(last).toContain("^FN1^FDc^FS");
  });

  it("leads a job of one short row with the format all the same, so a named format is stored", () => {
    const out = batch({ ...row, storedFormatPath: "E:J.ZPL" } as LabelConfig, [text(markerOf("sku"))], dataset.rows.slice(0, 1));
    expect(out).toContain("^DFE:J.ZPL");
    expect(out).not.toContain("^XF");
    expect(out).toContain("^FN1^FDa^FS");
  });

  it("prints one record on the whole row where the labels are not separate", () => {
    const out = batch(shared, [text(markerOf("sku"))]);
    expect(slots(out.split("\n^XA")[0] ?? "")).toEqual(["^FO20,30", "^FN1", "^FO276,30", "^FN1"]);
    expect(recalls(out)).toEqual([["^FN1^FDa"], ["^FN1^FDb"], ["^FN1^FDc"], ["^FN1^FDd"]]);
  });

  it("prints the default on every label without a dataset", () => {
    const out = generateZPL(row, [text(markerOf("sku"))], [sku]);
    expect(out.match(/\^FN\d+\^FD[^^]*/g)).toEqual(["^FN1^FDDEF", "^FN101^FDDEF"]);
  });
});

describe("the variables of a row", () => {
  const ctx: RepeatCtx = { label: designAsPageLabel(row), variables: [sku] };

  it("holds one of every variable for each label, the first label the variable of the design", () => {
    const printed = variablesOnRow(ctx.label, [sku]);
    expect(printed.map((v) => [v.name, v.fnNumber])).toEqual([["sku", 1], ["sku~label1", 101]]);
    expect(printed[0]).toBe(sku);
    expect(variablesOnRow(designAsPageLabel(shared), [sku])).toEqual([sku]);
  });

  it("asks a prompt on the first label alone", () => {
    expect(variableOnLabel({ ...sku, prompt: "Name" }, 1).prompt).toBeUndefined();
  });

  it("takes no name that reads as the variable of another label", () => {
    expect(isValidVariableName("sku~label1")).toBe(false);
    expect(isValidVariableName("sku~label")).toBe(true);
  });

  it("shows each label its record of the row that holds the active one", () => {
    const { objects, variables } = inPrintOrder([text(markerOf("sku"))], ctx);
    const active = buildActiveRow({ ...dataset, activeRowIndex: 3 }, mapping, ctx.label);
    expect(getAllLeaves(applyBindingToTree(objects, variables, active)).map(getObjectStringContent)).toEqual(["c", "d"]);
  });

  it("shows a label past the last record empty", () => {
    const { objects, variables } = inPrintOrder([text(markerOf("sku"))], ctx);
    const active = buildActiveRow({ ...dataset, rows: dataset.rows.slice(0, 3), activeRowIndex: 2 }, mapping, ctx.label);
    expect(getAllLeaves(applyBindingToTree(objects, variables, active)).map(getObjectStringContent)).toEqual(["c", ""]);
  });

  it("stores a decoupled copy with the marker of the design, as it reads the record of its label", () => {
    let n = 0;
    const repeating = text(markerOf("sku"));
    const stored = decoupledRepeats([repeating], [repeating.id], ctx, () => `new${n++}`);
    expect(getAllLeaves(stored).map(getObjectStringContent)).toEqual([markerOf("sku"), markerOf("sku")]);
    expect(batch(row, stored)).toBe(batch(row, [repeating]));
  });
});

describe("what a row of separate labels checks and asks", () => {
  const ctx: RepeatCtx = { label: designAsPageLabel(row), variables: [sku] };
  const held = { ...designAsPageLabel(row), storedFormatPath: "E:J.ZPL", storedFormatDelivery: "printer" as const };

  it("counts a field on a later label as bound to the column of its variable", () => {
    const { objects, variables } = inPrintOrder([text(markerOf("sku"))], ctx);
    const [, copy] = getAllLeaves(objects);
    const onLabel = lookupBoundVariable(copy!, variables);
    expect(onLabel?.fnNumber).toBe(101);
    expect(shouldShowFallbackTint(onLabel, dataset, mapping, "preview")).toBe(false);
  });

  it("shows the marker of the design on a later label where the canvas shows names", () => {
    const { objects, variables } = inPrintOrder([text(markerOf("sku"))], ctx);
    expect(getAllLeaves(applyBindingToTree(objects, variables, null, "schema")).map(getObjectStringContent)).toEqual([markerOf("sku"), markerOf("sku")]);
  });

  it("asks a variable whose only field lies on a later label of a format the printer holds", () => {
    const asked: Variable = { ...sku, prompt: "Name" };
    const pages = [{ id: "p", objects: [text(markerOf("sku"), 1, false)], storedFormatPath: "E:J.ZPL", storedFormatDelivery: "printer" as const }];
    expect(askedByZplJob([asked], pages as Page[], row, null, null)).toEqual([asked]);
  });

  it("fills every slot of a format the printer holds from the records of the row", () => {
    const out = generateBatchZpl(held, [text(markerOf("sku"))], [sku], dataset, mapping);
    expect(out).not.toContain("^DF");
    expect(recalls(`\n${out}`)).toEqual([["^FN1^FDa", "^FN101^FDb"], ["^FN1^FDc", "^FN101^FDd"]]);
  });

  it("prints a short row of a format the printer holds as a format of its own", () => {
    const out = generateBatchZpl(held, [text(markerOf("sku"))], [sku], { ...dataset, rows: dataset.rows.slice(0, 3) }, mapping);
    const [first, last] = out.split("\n^XA");
    expect(first).toContain("^XFE:J.ZPL");
    expect(last).not.toContain("^XF");
    expect(last).toContain("^FN1^FDc^FS");
    expect(last).not.toContain("^FN101");
  });

  it("repairs the name and refuses the id of a loaded variable that reads as the variable of another label", () => {
    const page = { id: "p", objects: [] } as Page;
    const named = parseDesignFile(serializeDesign(row, [page], [{ ...sku, name: "sku~label1" }], null, null));
    expect(named.ok && named.value.variables.map((v) => v.name)).toEqual(["field_1"]);
    expect(parseDesignFile(serializeDesign(row, [page], [{ ...sku, id: "v~label1" }], null, null)).ok).toBe(false);
  });
});

describe("what a row of separate labels encodes and declares", () => {
  const ctx: RepeatCtx = { label: designAsPageLabel(row), variables: [sku] };

  function ean(): LabelObject {
    const [leaf] = getAllLeaves(importZplText("^XA\n^FO20,30^BEN,50^FD5901234123457^FS\n^XZ", 8).pages[0]?.objects ?? []);
    if (!leaf) throw new Error("fixture");
    return { ...leaf, repeat: true, props: { ...leaf.props, content: markerOf("sku") } } as LabelObject;
  }

  it("encodes every label with the record it prints, a copy's finding apart from its source's", () => {
    const barcode = ean();
    const printed = inPrintOrder([barcode], ctx);
    const active = buildActiveRow({ headers: ["SKU"], rows: [["5901234123457"], ["ABC"]], activeRowIndex: 0 }, mapping, ctx.label);
    const found = valueFindings(
      getAllLeaves([barcode]),
      getAllLeaves(printed.objects),
      { variables: printed.variables, active, dataset: null, columnMapping: null },
      (_leaf, resolved) => ({ error: getObjectStringContent(resolved) === "ABC" ? "bad" : null, approximated: false }),
    );
    const { own, copies } = findingsByRaiser(found);
    expect(own).toEqual([]);
    expect(copies.map((f) => designIdOf(f.objectId))).toEqual([barcode.id]);
  });

  it("lists the slot of every label a stored format declares", () => {
    const stored = { ...designAsPageLabel(row), storedFormatPath: "E:J.ZPL" };
    expect(storedFormatSlotVariables(stored, [text(markerOf("sku"))], [sku]).map((v) => [v.fnNumber, baseVariableOf(v).name])).toEqual([[1, "sku"], [101, "sku"]]);
  });
});
