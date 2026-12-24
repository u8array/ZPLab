import { describe, expect, it } from "vitest";
import { ObjectRegistry, takesSlot, type LeafObject, type LeafType } from "../registry";
import { exportableLeaves, pageLabelConfig } from "../types/Group";
import type { LabelConfig } from "../types/LabelConfig";
import { composedSlot, isWritableSlot, plainFieldNumber, type DesignVariable } from "../types/Variable";
import { extractTemplateRefs } from "./fnTemplate";
import { printedRow, type PrintedRow } from "./repeatCopies";
import { getObjectStringContent } from "./variableBinding";
import { generateBatchZpl, generateMultiPageZPL, writtenRows, type PageJob } from "./zplGenerator";

type PageFields = Parameters<typeof pageLabelConfig>[1];

const leaf = (id: string, type: LeafType, content: string, y: number, extra: object = {}): LeafObject =>
  ({ id, type, x: 20, y, rotation: 0, positionType: "FO", props: { ...ObjectRegistry[type].defaultProps, content, ...extra } }) as LeafObject;

const tag: DesignVariable = { id: "t", name: "tag", fnNumber: 1, defaultValue: "A1" };
const sku: DesignVariable = { id: "s", name: "sku", fnNumber: 2, defaultValue: "B2" };
const dataset = { headers: ["asset", "sku"], rows: [["R1", "S1"], ["R2", "S2"], ["R3", "S3"], ["R4", "S4"], ["R5", "S5"]] };
const columnMapping = { bindings: { t: "asset", s: "sku" }, headerSnapshot: dataset.headers };

const txt = leaf("txt", "text", "«tag»", 20);
const qr = leaf("qr", "qrcode", "«tag»", 60);
const mixed = leaf("mixed", "text", "x«tag»y", 200);
const fb = leaf("fb", "text", "«tag»", 240, { blockWidth: 200 });

const DESIGNS: Record<string, { objects: LeafObject[]; variables: DesignVariable[] }> = {
  "a text field and a QR code": { objects: [txt, qr], variables: [tag] },
  "a mixed field and a QR code": { objects: [mixed, qr], variables: [tag] },
  "a text field, a QR code and a mixed field": { objects: [txt, qr, mixed], variables: [tag] },
  "a text field and a ^FB block": { objects: [txt, fb], variables: [tag] },
  "five forms": { objects: [txt, qr, fb, leaf("aztec", "aztec", "«tag»", 280), leaf("bar", "gs1databar", "«tag»", 440, { symbology: 6 })], variables: [tag] },
  "two variables": { objects: [txt, qr, leaf("lone", "text", "«sku»", 280), leaf("both", "text", "«tag» «sku»", 320)], variables: [tag, sku] },
  "a variable with a prompt": { objects: [txt, qr], variables: [{ ...tag, prompt: "Tag" }] },
};

const PAGES: Record<string, PageFields> = {
  "without a name": {},
  "under its name with a slot for each form": { storedFormatPath: "E:LBL.ZPL", storedFormatSlots: "forms" },
  "under its name with one slot for a variable": { storedFormatPath: "E:LBL.ZPL" },
};

const LABELS: Record<string, LabelConfig> = {
  "one label": { widthMm: 100, heightMm: 100, dpmm: 8 },
  "three labels across": { widthMm: 100, heightMm: 100, dpmm: 8, labelsAcross: { count: 3, gapMm: 2 } },
  "two labels across with a record each": { widthMm: 100, heightMm: 100, dpmm: 8, labelsAcross: { count: 2, gapMm: 2, separate: true } },
};

const sorted = (slots: Iterable<number>): number[] => [...new Set(slots)].sort((a, b) => a - b);

function namedByRow(row: PrintedRow): number[] {
  const slotOf = new Map(row.variables.map((v) => [v.name, v.fnNumber]));
  const readers = exportableLeaves(row.objects).filter((o) => takesSlot(o, row.variables));
  return sorted(readers.flatMap((o) => extractTemplateRefs(getObjectStringContent(o) ?? "").flatMap((name) => slotOf.get(name) ?? [])));
}

function namedByBytes(zpl: string): number[] {
  const slots: number[] = [];
  for (const field of zpl.split("^FS")) {
    slots.push(...[...field.matchAll(/\^FN(\d+)/g)].map((m) => Number(m[1])));
    const embedded = /\^FE(.)\^FD(.*)$/s.exec(field);
    if (!embedded) continue;
    const [, char = "", data = ""] = embedded;
    slots.push(...data.split(char).filter((_, i) => i % 2 === 1).map(Number));
  }
  return sorted(slots);
}

const blocksOf = (zpl: string): string[] => zpl.split("^XZ").filter((block) => block.includes("^XA"));

function rowsOf(label: LabelConfig, page: PageFields, objects: LeafObject[], variables: DesignVariable[], job: PageJob): PrintedRow[] {
  const pageLabel = pageLabelConfig(label, page);
  return writtenRows(pageLabel, printedRow(objects, { label: pageLabel, variables }), job).map(({ layout }) => layout.row);
}

const cases = Object.entries(DESIGNS).flatMap(([design, { objects, variables }]) =>
  Object.entries(PAGES).flatMap(([pageKind, page]) => Object.entries(LABELS).map(([layout, label]) => ({ design, pageKind, layout, objects, variables, page, label }))),
);

describe("the rows a warning reads name the slots the bytes of the job name", () => {
  it.each(cases)("$design on a page $pageKind, $layout", ({ objects, variables, page, label }) => {
    const inline = generateMultiPageZPL(label, [{ objects, ...page }], variables);
    expect(rowsOf(label, page, objects, variables, "inline").map(namedByRow)).toEqual([namedByBytes(inline)]);
    const blocks = blocksOf(generateBatchZpl(pageLabelConfig(label, page), objects, variables, dataset, columnMapping));
    const short = blocks.slice(label.labelsAcross?.separate ? -1 : blocks.length);
    expect(short.filter((block) => block.includes("^XF"))).toEqual([]);
    const [format, ...shortRows] = rowsOf(label, page, objects, variables, "batch");
    expect(format && namedByRow(format)).toEqual(namedByBytes(blocks.slice(0, blocks.length - short.length).join("")));
    expect(shortRows.map((row) => namedByRow(row).filter(isWritableSlot))).toEqual(short.map(namedByBytes));
  });
});

describe("the blocks a job writes", () => {
  const one = LABELS["one label"] as LabelConfig;
  const separate = LABELS["two labels across with a record each"] as LabelConfig;
  const written = (label: LabelConfig, page: PageFields, objects: LeafObject[], job?: PageJob) => {
    const pageLabel = pageLabelConfig(label, page);
    return writtenRows(pageLabel, printedRow(objects, { label: pageLabel, variables: [tag] }), job);
  };
  const blocks = (label: LabelConfig, page: PageFields, job?: PageJob): string[] => written(label, page, [txt, qr], job).map(({ block }) => block);

  it("writes a page without a name inline and as the format its batch fills", () => {
    expect(blocks(one, {}, "inline")).toEqual(["inline"]);
    expect(blocks(one, {}, "batch")).toEqual(["format"]);
    expect(blocks(one, {})).toEqual(["inline", "format"]);
  });

  it("writes a page under a name as the format a recall from outside fills and as the format its batch fills", () => {
    const named = { storedFormatPath: "E:LBL.ZPL" };
    expect(blocks(one, named, "inline")).toEqual(["stored"]);
    expect(blocks(one, named, "batch")).toEqual(["format"]);
    expect(blocks(one, named)).toEqual(["stored", "format"]);
  });

  it("adds the short last print to the batch of a row of separate labels", () => {
    expect(blocks(separate, {}, "inline")).toEqual(["inline"]);
    expect(blocks(separate, {}, "batch")).toEqual(["format", "short"]);
  });

  it("names the slots whose field holds its finished data", () => {
    const block = leaf("block", "text", "No «tag»", 20, { textMode: "tb", blockWidth: 200 });
    const rows = written(separate, {}, [block], "batch");
    expect(rows.map(({ block: kind, finished }) => [kind, [...finished]])).toEqual([["format", [composedSlot(1, 0)]], ["short", [plainFieldNumber(1)]]]);
    for (const { layout, finished } of rows) {
      const [held] = exportableLeaves(layout.row.objects);
      const holding = layout.row.variables.filter((v) => finished.has(v.fnNumber));
      expect(holding.map((v) => v.defaultValue)).toEqual(["No A1"]);
      expect(held && holding.map((v) => [layout.lone(held, v.fnNumber).write("a<b"), layout.slot(v).write("a<b")])).toEqual([["a<b", "a<b"]]);
    }
    expect(written(one, {}, [block], "inline").map(({ finished }) => [...finished])).toEqual([[]]);
  });
});
