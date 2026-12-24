import { describe, it, expect } from "vitest";
import { generateBatchZpl, generateMultiPageZPL, generateZPL } from "./zplGenerator";
import { importZplText } from "./zplImportService";
import { getObjectStringContent } from "./variableBinding";
import { designAsPageLabel, type LabelConfig } from "../types/LabelConfig";
import { getAllLeaves, type LabelObject } from "../types/Group";
import { markerOf, type Variable } from "../types/Variable";

// Two labels of 240 dots, 16 dots apart.
const row: LabelConfig = { widthMm: 62, heightMm: 30, dpmm: 8, labelsAcross: { count: 2, gapMm: 2, separate: true } };
const sku: Variable = { id: "v-sku", name: "sku", fnNumber: 1, defaultValue: "DEF" };

function text(content: string): LabelObject {
  const [leaf] = getAllLeaves(importZplText("^XA\n^FO20,30^A0N,30,30^FDx^FS\n^XZ", 8).pages[0]?.objects ?? []);
  if (!leaf) throw new Error("fixture");
  const { dirty: _dirty, ...plain } = leaf;
  return { ...plain, repeat: true, props: { ...leaf.props, content } } as LabelObject;
}

const kinds = (findings: readonly { kind: string; command: string }[]) => findings.map((f) => `${f.kind} ${f.command}`);
const contents = (objects: LabelObject[]) => getAllLeaves(objects).map(getObjectStringContent);

describe("the slots of a later label, imported into a design with that row", () => {
  it("folds a slot onto the variable of its design slot", () => {
    const imported = importZplText(generateZPL(row, [text(markerOf("sku"))], [sku]), 8, row);
    expect(imported.variables.map((v) => [v.fnNumber, v.defaultValue])).toEqual([[1, "DEF"]]);
    const [name = ""] = imported.variables.map((v) => v.name);
    expect(contents(imported.pages[0]?.objects ?? [])).toEqual([markerOf(name), markerOf(name)]);
    expect(kinds(imported.report.findings)).toEqual([]);
  });

  it("folds a slot a text embeds", () => {
    const imported = importZplText(generateZPL(row, [text(`No ${markerOf("sku")}`)], [sku]), 8, row);
    expect(imported.variables.map((v) => v.fnNumber)).toEqual([1]);
    const [name = ""] = imported.variables.map((v) => v.name);
    expect(contents(imported.pages[0]?.objects ?? [])).toEqual([`No ${markerOf(name)}`, `No ${markerOf(name)}`]);
  });

  it("gives a slot whose design slot the page lacks that design slot", () => {
    const imported = importZplText("^XA\n^FO276,30^A0N,30,30^FN101^FDx^FS\n^XZ", 8, row);
    expect(imported.variables.map((v) => [v.name, v.fnNumber])).toEqual([["field_1", 1]]);
    expect(contents(imported.pages[0]?.objects ?? [])).toEqual([markerOf("field_1")]);
  });

  it("reports a later label's differing default, as the labels of a row share one", () => {
    const imported = importZplText("^XA\n^FO20,30^A0N,30,30^FN1^FDa^FS\n^FO276,30^A0N,30,30^FN101^FDb^FS\n^XZ", 8, row);
    expect(imported.variables.map((v) => [v.fnNumber, v.defaultValue])).toEqual([[1, "a"]]);
    expect(kinds(imported.report.findings)).toEqual(["rowDefaultDropped ^FN101"]);
  });

  it("gives the design slot the prompt a later label asks where its own asks none", () => {
    const imported = importZplText('^XA\n^FO20,30^A0N,30,30^FN1^FDa^FS\n^FO276,30^A0N,30,30^FN101"Lot"^FDa^FS\n^XZ', 8, row);
    expect(imported.variables.map((v) => v.prompt)).toEqual(["Lot"]);
    expect(kinds(imported.report.findings)).toEqual([]);
  });

  it("reports a later label's differing prompt, as the labels of a row share one", () => {
    const imported = importZplText('^XA\n^FO20,30^A0N,30,30^FN1"Batch"^FDa^FS\n^FO276,30^A0N,30,30^FN101"Lot"^FDa^FS\n^XZ', 8, row);
    expect(imported.variables.map((v) => v.prompt)).toEqual(["Batch"]);
    expect(kinds(imported.report.findings)).toEqual(["rowDefaultDropped ^FN101"]);
  });

  it("gives the design slot the default a later label declares where its own is bare", () => {
    const imported = importZplText("^XA\n^FO20,30^A0N,30,30^FN1^FS\n^FO276,30^A0N,30,30^FN101^FDb^FS\n^XZ", 8, row);
    expect(imported.variables.map((v) => [v.fnNumber, v.defaultValue])).toEqual([[1, "b"]]);
    expect(kinds(imported.report.findings)).toEqual([]);
  });

  it("moves a later label's slot with the design slot it took, and the question about it", () => {
    const first = "^XA\n^FO20,30^A0N,30,30^FN1^FDa^FS\n^XZ";
    const second = "^XA\n^FO276,30^A0N,30,30^FN101^FDb^FS\n^HV101,10^FS\n^XZ";
    const imported = importZplText(`${first}\n${second}`, 8, row);
    expect(imported.variables.map((v) => [v.fnNumber, v.defaultValue])).toEqual([[1, "a"], [2, "b"]]);
    expect(kinds(imported.report.findings).filter((k) => k.startsWith("fn"))).toEqual(["fnRenumbered ^FN101 → ^FN102"]);
    expect(imported.pages[1]?.hostCommands?.[0]).toContain("^HV102");
  });

  it("keeps a slot past the design's row as a variable of its own", () => {
    const imported = importZplText("^XA\n^FO20,30^A0N,30,30^FN1^FDa^FS\n^FO276,30^A0N,30,30^FN201^FDc^FS\n^XZ", 8, row);
    expect(imported.variables.map((v) => [v.fnNumber, v.defaultValue])).toEqual([[1, "a"], [2, "c"]]);
    expect(kinds(imported.report.findings)).toEqual(["rowSlotRenumbered ^FN201 → ^FN2"]);
  });

  it("keeps a renumbered design slot apart from a later label's slot on the same page", () => {
    const first = "^XA\n^FO20,30^A0N,30,30^FN5^FDx^FS\n^XZ";
    const second = "^XA\n^FO20,30^A0N,30,30^FN5^FDy^FS\n^FO276,30^A0N,30,30^FN101^FDz^FS\n^XZ";
    const slots = importZplText(`${first}\n${second}`, 8, row).variables.map((v) => v.fnNumber);
    expect(new Set(slots).size).toBe(slots.length);
  });

  it("splits a recall of a row into one record for every label", () => {
    const dataset = { headers: ["SKU"], rows: [["a"], ["b"], ["c"], ["d"]] };
    const job = generateBatchZpl(designAsPageLabel(row), [text(markerOf("sku"))], [sku], dataset, { bindings: { "v-sku": "SKU" } });
    const imported = importZplText(job, 8, row);
    expect(imported.batch?.dataset.rows).toEqual([["a"], ["b"], ["c"], ["d"]]);
    expect(imported.batch?.dataset.headers).toHaveLength(1);
  });
});

describe("a row of three labels on import", () => {
  const three: LabelConfig = { widthMm: 94, heightMm: 30, dpmm: 8, labelsAcross: { count: 3, gapMm: 2, separate: true } };
  const dataset = { headers: ["SKU"], rows: [["a"], ["b"], ["c"], ["d"], ["e"], ["f"]] };
  const mapping = { bindings: { "v-sku": "SKU" } };

  it("folds the slot of every label and reads three records off a recall", () => {
    const job = generateBatchZpl(designAsPageLabel(three), [text(markerOf("sku"))], [sku], dataset, mapping);
    const imported = importZplText(job, 8, three);
    expect(imported.variables.map((v) => v.fnNumber)).toEqual([1]);
    expect(imported.batch?.dataset.rows).toEqual(dataset.rows);
  });

  it("leaves the record of a label blank that no field reads", () => {
    const onSecond = { ...text(markerOf("sku")), x: 276, repeat: undefined } as LabelObject;
    const job = generateBatchZpl(designAsPageLabel(three), [onSecond], [sku], dataset, mapping);
    expect(importZplText(job, 8, three).batch?.dataset.rows).toEqual([[""], ["b"], [""], [""], ["e"], [""]]);
  });
});

describe("the slots of a later label, imported into a design without that row", () => {
  it("keeps a slot as a variable of its own under a slot of the design", () => {
    const imported = importZplText("^XA\n^FO20,30^A0N,30,30^FN1^FDa^FS\n^FO276,30^A0N,30,30^FN101^FDb^FS\n^XZ", 8);
    expect(imported.variables.map((v) => [v.fnNumber, v.defaultValue])).toEqual([[1, "a"], [2, "b"]]);
    expect(kinds(imported.report.findings)).toEqual(["rowSlotRenumbered ^FN101 → ^FN2"]);
    const [a = "", b = ""] = imported.variables.map((v) => v.name);
    expect(contents(imported.pages[0]?.objects ?? [])).toEqual([markerOf(a), markerOf(b)]);
  });

  it("reads a recall as one record, a later label's slot a column of its own", () => {
    const dataset = { headers: ["SKU"], rows: [["a"], ["b"], ["c"], ["d"]] };
    const job = generateBatchZpl(designAsPageLabel(row), [text(markerOf("sku"))], [sku], dataset, { bindings: { "v-sku": "SKU" } });
    expect(importZplText(job, 8).batch?.dataset.rows).toEqual([["a", "b"], ["c", "d"]]);
  });

  it("prints the value of a slot as written where every slot of the design is taken", () => {
    const taken = Array.from({ length: 99 }, (_, n) => `^FO20,${30 + n}^A0N,10,10^FN${n + 1}^FDv${n + 1}^FS`).join("\n");
    const imported = importZplText(`^XA\n${taken}\n^FO276,30^A0N,30,30^FN150^FDkept^FS\n^XZ`, 8);
    expect(imported.variables).toHaveLength(99);
    expect(contents(imported.pages[0]?.objects ?? []).at(-1)).toBe("kept");
    expect(kinds(imported.report.findings)).toEqual(["partial ^FN150"]);
    expect(imported.report.findings.map((f) => f.kind === "partial" && f.loss)).toEqual(["fnSlotsTaken"]);
  });

  it("binds a later label of a template to the variable its design slot borrows where every slot is taken", () => {
    const taken = Array.from({ length: 99 }, (_, n) => `^FO20,${30 + n}^A0N,10,10^FN${n + 1}^FDv${n + 1}^FS`).join("\n");
    const template = "^XA^DFR:F.ZPL\n^FO20,300^A0N,30,30^FN1^FS\n^FO276,300^A0N,30,30^FN101^FS\n^XZ";
    const recall = "^XA^XFR:F.ZPL^FN1^FDa^FS^FN101^FDb^FS^XZ";
    const imported = importZplText(`^XA\n${taken}\n^XZ\n${template}\n${recall}`, 8, row);
    const stored = contents(imported.pages[1]?.objects ?? []);
    expect(stored).toHaveLength(2);
    expect(new Set(stored).size).toBe(1);
    expect(imported.batch).toBeUndefined();
  });

  it("leaves a variable borrowed from another page its own prompt where every slot is taken", () => {
    const taken = Array.from({ length: 99 }, (_, n) => `^FO20,${30 + n}^A0N,10,10^FN${n + 1}^FDv${n + 1}^FS`).join("\n");
    const second = '^XA\n^FO20,30^A0N,30,30^FN1"X"^FDzz^FS\n^FO276,30^A0N,30,30^FN101"Y"^FDzz^FS\n^XZ';
    const imported = importZplText(`^XA\n${taken}\n^XZ\n${second}`, 8, row);
    expect(imported.variables.find((v) => v.fnNumber === 1)?.prompt).toBeUndefined();
  });

  it.each([200, 2001, 8000])("keeps ^FN%i, a slot no row reaches, as a variable of its own", (fn) => {
    const imported = importZplText(`^XA\n^FO20,30^A0N,30,30^FN${fn}^FDx^FS\n^XZ`, 8);
    expect(imported.variables.map((v) => [v.fnNumber, v.defaultValue])).toEqual([[1, "x"]]);
    expect(kinds(imported.report.findings)).toEqual([`rowSlotRenumbered ^FN${fn} → ^FN1`]);
  });

  it("gives a slot no row reaches another number than the design slot a later label takes before it", () => {
    // The gap of the open design is wider than its liner, so the design prints one label while the page holds two.
    const narrow: LabelConfig = { widthMm: 10, heightMm: 150, dpmm: 8, labelsAcross: { count: 2, gapMm: 20, separate: true } };
    const imported = importZplText("^XA^PW800^LL1200\n^FO500,20^A0N,30,30^FN101^FDx^FS\n^FO20,20^A0N,30,30^FN200^FDy^FS\n^XZ", 8, narrow);
    expect(imported.variables.map((v) => [v.fnNumber, v.defaultValue])).toEqual([[1, "x"], [2, "y"]]);
  });

  it("refuses a slot past the range of ^FN", () => {
    const imported = importZplText("^XA\n^FO20,30^A0N,30,30^FN10000^FDx^FS\n^XZ", 8);
    expect(imported.variables).toEqual([]);
    expect(kinds(imported.report.findings)).toEqual(["partial ^FN"]);
  });
});

describe("the slot of a later label on a field of another label", () => {
  it("places a field by the density its page prints at", () => {
    const halved = importZplText("^XA\n^FO20,30^A0N,30,30^FN1^FDa^FS\n^XZ\n^XA^JMB\n^FO140,30^A0N,30,30^FN101^FDa^FS\n^XZ", 8, row);
    expect(halved.variables.map((v) => v.fnNumber)).toEqual([1]);
    const sidecar = '^XA\n^FXZPLab:{"dpmm":12,"w":62,"h":30}\n^FO300,30^A0N,30,30^FN101^FDb^FS\n^XZ';
    expect(importZplText(sidecar, 8, row).report.findings.map((f) => f.kind)).toEqual(["rowSlotRenumbered"]);
  });

  it("keeps the slot as a variable of its own", () => {
    const imported = importZplText("^XA\n^FO20,30^A0N,30,30^FN1^FDa^FS\n^FO20,80^A0N,30,30^FN101^FDb^FS\n^XZ", 8, row);
    expect(imported.variables.map((v) => [v.fnNumber, v.defaultValue])).toEqual([[1, "a"], [2, "b"]]);
    expect(kinds(imported.report.findings)).toEqual(["rowSlotRenumbered ^FN101 → ^FN2"]);
  });

  it("keeps a moved slot from taking the number a replayed field writes", () => {
    const imported = importZplText("^XA\n^FO276,30^A0N,30,30^FN201^FDy^FS\n^FO20,30^A0N,30,30^FN101^FDx^FS\n^XZ", 8, row);
    expect(generateMultiPageZPL(row, imported.pages, imported.variables).match(/\^FN\d+/g)).toEqual(["^FN102", "^FN101"]);
  });

  it("keeps the replay of a page whose slot lies above the slots of the design", () => {
    const template = "^XA^DFR:F.ZPL^FS\n^FO20,30^A0N,30,30^FN1^FDa^FS\n^FO20,80^A0N,30,30^FN150^FDc^FS\n^XZ";
    const imported = importZplText(`${template}\n^XA^XFR:F.ZPL^FN1^FDq^FS^FN150^FDr^FS^FN7^FDz^FS^XZ`, 8);
    expect(generateMultiPageZPL({ widthMm: 62, heightMm: 30, dpmm: 8 }, imported.pages, imported.variables)).toContain("^XFR:F.ZPL^FN1^FDq^FS^FN150^FDr^FS");
  });

  it("gives a later label the record of the first where a field of it reads the design slot", () => {
    const template = "^XA^DFR:T.ZPL\n^FO20,30^A0N,30,30^FN1^FS\n^FO276,30^A0N,30,30^FN1^FS\n^XZ";
    const job = `${template}\n^XA^XFR:T.ZPL^FN1^FDa^FS^XZ\n^XA^XFR:T.ZPL^FN1^FDb^FS^XZ`;
    expect(importZplText(job, 8, row).batch?.dataset.rows).toEqual([["a"], ["a"], ["b"], ["b"]]);
  });

  it("leaves the record of the first label empty where only a later label reads the design slot", () => {
    const template = "^XA^DFR:T.ZPL\n^FO276,30^A0N,30,30^FN1^FS\n^XZ";
    const job = `${template}\n^XA^XFR:T.ZPL^FN1^FDa^FS^XZ\n^XA^XFR:T.ZPL^FN1^FDb^FS^XZ`;
    expect(importZplText(job, 8, row).batch?.dataset.rows).toEqual([[""], ["a"], [""], ["b"]]);
  });

  it("keeps the slot where only one of its fields lies on another label", () => {
    const imported = importZplText("^XA\n^FO276,30^A0N,30,30^FN101^FDb^FS\n^FO20,80^A0N,30,30^FN101^FS\n^XZ", 8, row);
    expect(imported.variables).toHaveLength(1);
    expect(imported.report.findings.map((f) => f.kind)).toEqual(["rowSlotRenumbered"]);
  });

  it("reads a recall of such slots as the columns of one record", () => {
    const template = "^XA^DFR:F.ZPL\n^FO20,30^A0N,30,30^FN1^FS\n^FO20,80^A0N,30,30^FN101^FS\n^XZ";
    const job = `${template}\n^XA^XFR:F.ZPL^FN1^FDa^FS^FN101^FDb^FS^XZ\n^XA^XFR:F.ZPL^FN1^FDc^FS^FN101^FDd^FS^XZ`;
    const imported = importZplText(job, 8, row);
    expect(imported.variables.map((v) => v.fnNumber)).toEqual([1, 2]);
    expect(imported.batch?.dataset.rows).toEqual([["a", "b"], ["", ""], ["c", "d"], ["", ""]]);
  });
});
