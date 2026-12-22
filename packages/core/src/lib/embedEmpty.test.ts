import { describe, expect, it } from "vitest";
import { ObjectRegistry, type LeafObject, type LeafType } from "../registry";
import { exportableLeaves, pageLabelConfig } from "../types/Group";
import type { LabelConfig } from "../types/LabelConfig";
import type { DesignVariable } from "../types/Variable";
import { FIELD_EMBED_CHARS } from "../types/embedChar";
import { printedRow } from "./repeatCopies";
import { valueFindings } from "./valueFindings";
import { generateBatchZpl, generateMultiPageZPL, type PageJob } from "./zplGenerator";

type PageFields = Parameters<typeof pageLabelConfig>[1];

const CROWDED = FIELD_EMBED_CHARS.join("");

const leaf = (id: string, type: LeafType, content: string, y: number, top: object = {}, props: object = {}): LeafObject =>
  ({ id, type, x: 20, y, rotation: 0, positionType: "FO", ...top, props: { ...ObjectRegistry[type].defaultProps, content, ...props } }) as LeafObject;

const a: DesignVariable = { id: "a", name: "a", fnNumber: 1, defaultValue: "A1" };
const b: DesignVariable = { id: "b", name: "b", fnNumber: 2, defaultValue: "B2" };
const columnMapping = { bindings: { a: "ca", b: "cb" }, headerSnapshot: ["ca", "cb"] };
const mixed = leaf("K1", "text", "K1 «a» / «b»", 20);
const unbound: DesignVariable = { id: "u", name: "u", fnNumber: 3, defaultValue: "" };

const DESIGNS: Record<string, { objects: LeafObject[]; variables: DesignVariable[] }> = {
  "a mixed field": { objects: [mixed], variables: [a, b] },
  "a mixed field whose variable has an empty default": { objects: [mixed], variables: [a, { ...b, defaultValue: "" }] },
  "a mixed field whose variable no column fills": { objects: [leaf("K1", "text", "K1 «a» / «u»", 20)], variables: [a, b, unbound] },
  "a mixed field beside a field of its variable": { objects: [mixed, leaf("lone", "text", "«b»", 60)], variables: [a, b] },
  "a mixed QR code": { objects: [leaf("K1", "qrcode", "K1 «b»", 20)], variables: [a, b] },
  "a mixed field whose variable asks a prompt": { objects: [mixed], variables: [a, { ...b, prompt: "B" }] },
  "a mixed field with a clock": { objects: [leaf("K1", "text", "K1 «b» «clock:Y»", 20)], variables: [a, b] },
  "a mixed field with a clock and one without": { objects: [leaf("K1", "text", "K1 «b» «clock:Y»", 20), leaf("K2", "text", "K2 «b»", 60)], variables: [a, b] },
  "a mixed QR code drawn as a graphic": { objects: [leaf("K1", "qrcode", "K1 «b»", 20, {}, { rotation: "R" })], variables: [a, b] },
  "a mixed field beside a QR code drawn as a graphic that holds every embed character": { objects: [leaf("Q", "qrcode", `${CROWDED} «a»`, 20, {}, { rotation: "R" }), leaf("K1", "text", "K1 «b»", 300)], variables: [a, b] },
  "a mixed field with a clock beside one on the second label that holds every embed character": {
    objects: [leaf("K1", "text", "K1 «u» «clock:Y»", 20), { ...leaf("X", "text", `${CROWDED} «a» «clock:Y»`, 60), x: 430 }],
    variables: [a, b, unbound],
  },
  "a mixed field with a clock on every label, whose variable no column fills": { objects: [leaf("K1", "text", "K1 «u» «clock:Y»", 20, { repeat: true })], variables: [a, b, unbound] },
  "a field of one variable": { objects: [leaf("lone", "text", "«b»", 60)], variables: [a, b] },
  "more mixed fields than a format has slots": { objects: Array.from({ length: 105 }, (_, i) => leaf(`K${i + 1}`, "text", `K${i + 1} «b» x${i}`, 20 + i * 4)), variables: [a, b] },
  "a mixed field on every label": { objects: [leaf("K1", "text", "K1 «a» / «b»", 20, { repeat: true })], variables: [a, b] },
};

const PAGES: Record<string, PageFields> = {
  "without a name": {},
  "whose ^HV names the slot": { hostCommands: ["^HV2,8,,,"] },
  "under its name with a slot for each form": { storedFormatPath: "E:LBL.ZPL", storedFormatSlots: "forms" },
  "under its name with one slot for a variable": { storedFormatPath: "E:LBL.ZPL" },
};

const LABELS: Record<string, LabelConfig> = {
  "one label": { widthMm: 100, heightMm: 300, dpmm: 8 },
  "three labels across": { widthMm: 100, heightMm: 300, dpmm: 8, labelsAcross: { count: 3, gapMm: 2 } },
  "two labels across with a record each": { widthMm: 100, heightMm: 300, dpmm: 8, labelsAcross: { count: 2, gapMm: 2, separate: true } },
};

const RECORDS: Record<string, string[][]> = {
  "no empty cell": [["R1", "S1"], ["R2", "S2"], ["R3", "S3"]],
  "an empty cell in the second record": [["R1", "S1"], ["R2", ""], ["R3", "S3"]],
  "an empty cell in the last record": [["R1", "S1"], ["R2", "S2"], ["R3", ""]],
  "one record": [["R1", "S1"]],
  "no record": [],
};

const idOf = (text: string): string[] => /K\d+/.exec(text)?.slice(0, 1) ?? [];
const sorted = (ids: Iterable<string>): string[] => [...new Set(ids)].sort();

interface Block {
  /** The mixed fields of the block, each with the slots it embeds. */
  fields: { id: string; slots: number[] }[];
  data: Map<number, string>;
}

function blockOf(zpl: string): Block {
  const block: Block = { fields: [], data: new Map() };
  for (const field of zpl.split("^FS")) {
    const [, char] = /\^FE(.)/.exec(field) ?? [];
    const [, data = ""] = /\^FD(.*)$/s.exec(field) ?? [];
    if (char !== undefined) {
      const slots = data.split(char).filter((_, i) => i % 2 === 1).map(Number);
      block.fields.push(...idOf(data).map((id) => ({ id, slots })));
      continue;
    }
    for (const [, slot] of field.matchAll(/\^FN(\d+)/g)) if (data !== "" || !block.data.has(Number(slot))) block.data.set(Number(slot), data);
  }
  return block;
}

/** The mixed fields a printer drops from the job, since a slot they embed holds no data in a print. */
function droppedByBytes(zpl: string): string[] {
  const dropped: string[] = [];
  let format: Block | undefined;
  for (const text of zpl.split("^XZ").filter((part) => part.includes("^XA"))) {
    const block = blockOf(text);
    if (text.includes("^DF")) {
      format = block;
      continue;
    }
    const fields = text.includes("^XF") ? [...(format?.fields ?? []), ...block.fields] : block.fields;
    dropped.push(...fields.filter(({ slots }) => slots.some((slot) => (block.data.get(slot) ?? "") === "")).map(({ id }) => id));
  }
  return sorted(dropped);
}

function warned(label: LabelConfig, page: PageFields, objects: LeafObject[], variables: DesignVariable[], rows: string[][], job?: PageJob): string[] {
  const pageLabel = pageLabelConfig(label, page);
  const row = printedRow(objects, { label: pageLabel, variables });
  const leaves = exportableLeaves(row.objects);
  const env = { label: pageLabel, job, variables: row.variables, active: null, dataset: { headers: ["ca", "cb"], rows }, columnMapping };
  return sorted(valueFindings(leaves, leaves, leaves, env, () => ({ error: null, approximated: false })).flatMap((f) => (f.kind === "embedSlotEmpty" ? idOf(f.objectId) : [])));
}

const cases = Object.entries(DESIGNS).flatMap(([design, { objects, variables }]) =>
  Object.entries(PAGES).flatMap(([pageKind, page]) => Object.entries(LABELS).map(([layout, label]) => ({ design, pageKind, layout, objects, variables, page, label }))),
);

describe("the warning names the mixed fields the bytes of the job drop for an empty value", () => {
  it.each(cases.filter(({ page }) => page.storedFormatPath === undefined))("$design on a page $pageKind, $layout, sent inline", ({ objects, variables, page, label }) => {
    const zpl = generateMultiPageZPL(label, [{ objects, ...page }], variables);
    expect(warned(label, page, objects, variables, RECORDS["an empty cell in the second record"]!, "inline")).toEqual(droppedByBytes(zpl));
  });

  it.each(cases.flatMap((c) => Object.entries(RECORDS).map(([cells, rows]) => ({ ...c, cells, rows }))))(
    "$design on a page $pageKind, $layout, a batch with $cells",
    ({ objects, variables, page, label, rows }) => {
      const zpl = generateBatchZpl(pageLabelConfig(label, page), objects, variables, { headers: ["ca", "cb"], rows }, columnMapping);
      expect(warned(label, page, objects, variables, rows, "batch")).toEqual(droppedByBytes(zpl));
    },
  );
});

describe("the warning for an empty value in a mixed field", () => {
  const one = LABELS["one label"]!;
  const emptyDefault = [a, { ...b, defaultValue: "" }];

  it("names the variable that can be empty", () => {
    const pageLabel = pageLabelConfig(one, {});
    const found = valueFindings([mixed], [mixed], [mixed], { label: pageLabel, variables: emptyDefault, active: null, dataset: null, columnMapping: null }, () => ({ error: null, approximated: false }));
    expect(found).toEqual([{ objectId: "K1", kind: "embedSlotEmpty", severity: "warning", detail: "b" }]);
  });

  it("counts the default a recall sends for a page that only stores its format", () => {
    const named = PAGES["under its name with one slot for a variable"]!;
    expect(warned(one, named, [mixed], emptyDefault, RECORDS["no empty cell"]!, "inline")).toEqual(["K1"]);
    expect(warned(one, named, [mixed], emptyDefault, RECORDS["no empty cell"]!, "batch")).toEqual([]);
  });

  it("names every job where the caller names none", () => {
    expect(warned(one, {}, [mixed], emptyDefault, RECORDS["no empty cell"]!)).toEqual(["K1"]);
    expect(warned(one, PAGES["under its name with one slot for a variable"]!, [mixed], [a, b], RECORDS["an empty cell in the second record"]!)).toEqual(["K1"]);
  });

  it("names a variable on a later label as the design names it", () => {
    const across = LABELS["two labels across with a record each"]!;
    const named = pageLabelConfig(across, PAGES["under its name with one slot for a variable"]!);
    const row = printedRow([{ ...mixed, repeat: true } as LeafObject], { label: named, variables: [a, b] });
    const leaves = exportableLeaves(row.objects);
    const env = { label: named, variables: row.variables, active: null, dataset: { headers: ["ca", "cb"], rows: [["R1", "S1"], ["R2", ""]] }, columnMapping };
    const details = valueFindings(leaves, leaves, leaves, env, () => ({ error: null, approximated: false })).flatMap((f) => (f.kind === "embedSlotEmpty" ? [f.detail] : []));
    expect(details).toEqual(["b"]);
  });

  it("names both fields that share no embed character", () => {
    const objects = [leaf("K1", "text", "K1 @|%&?! «b»", 20), leaf("K2", "text", "K2 #|%&?! «b»", 60)];
    expect(warned(one, {}, objects, emptyDefault, RECORDS["no empty cell"]!, "inline")).toEqual(["K1", "K2"]);
  });

  it("stays silent where no embed character is free, since the field prints its markers as text", () => {
    const literal = leaf("K1", "text", `K1 ${CROWDED} «b»`, 20);
    const found = valueFindings([literal], [literal], [literal], { label: pageLabelConfig(one, {}), variables: emptyDefault, active: null, dataset: null, columnMapping: null }, () => ({ error: null, approximated: false }));
    expect(found.map((f) => f.kind)).toEqual(["markerArmFailed"]);
  });

  it("stays silent for a label the short last print does not reach", () => {
    const across = pageLabelConfig(LABELS["two labels across with a record each"]!, {});
    const row = printedRow([leaf("K1", "text", "K1 «u» «clock:Y»", 20, { repeat: true })], { label: across, variables: [a, unbound] });
    const leaves = exportableLeaves(row.objects);
    const env = { label: across, job: "batch" as const, variables: row.variables, active: null, dataset: { headers: ["ca", "cb"], rows: RECORDS["one record"]! }, columnMapping };
    const ids = valueFindings(leaves, leaves, leaves, env, () => ({ error: null, approximated: false })).flatMap((f) => (f.kind === "embedSlotEmpty" ? [f.objectId] : []));
    expect(ids).toEqual(["K1"]);
  });

  it("names the first label where an inverted field the short last print does not reach holds every embed character", () => {
    const across = pageLabelConfig({ widthMm: 100, heightMm: 150, dpmm: 8, labelsAcross: { count: 2, gapMm: 3, separate: true } }, {});
    const inverted = { ...leaf("X", "text", `${CROWDED} «a» / «b» x`, 120, {}, { rotation: "I" }), x: 742 };
    const objects = [leaf("K1", "text", "K1 «u» «clock:Y»", 20), inverted];
    const variables = [a, { ...b, defaultValue: "a fairly long default value" }, unbound];
    const rows = RECORDS["one record"]!;
    expect(droppedByBytes(generateBatchZpl(across, objects, variables, { headers: ["ca", "cb"], rows }, columnMapping))).toEqual(["K1"]);
    expect(warned(across, {}, objects, variables, rows, "batch")).toEqual(["K1"]);
  });

  it("names a copy the short last print reaches", () => {
    const across = pageLabelConfig({ widthMm: 100, heightMm: 150, dpmm: 8, labelsAcross: { count: 3, gapMm: 3, separate: true } }, {});
    const rotated = { ...leaf("K2", "text", "K2 «a» / «b» x «clock:Y»", 120, { repeat: true }, { rotation: "B" }), x: 245 };
    const objects = [leaf("K1", "text", "K1 «u» «clock:Y»", 20), rotated];
    const variables = [a, { ...b, defaultValue: "a fairly long default value" }, unbound];
    const rows = [["R1", "S1"], ["R2", ""]];
    expect(droppedByBytes(generateBatchZpl(across, objects, variables, { headers: ["ca", "cb"], rows }, columnMapping))).toEqual(["K1", "K2"]);
    expect(warned(across, {}, objects, variables, rows, "batch")).toEqual(["K1", "K2"]);
  });

  it("stays silent for a space, which keeps the field", () => {
    expect(warned(one, {}, [mixed], [a, { ...b, defaultValue: " " }], RECORDS["no empty cell"]!)).toEqual([]);
  });
});
