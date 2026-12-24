import { describe, expect, it } from "vitest";
import { ObjectRegistry, type LeafObject, type LeafType } from "../registry";
import { exportableLeaves, pageLabelConfig } from "../types/Group";
import type { DesignVariable } from "../types/Variable";
import { printedRow } from "./repeatCopies";
import { valueFindings } from "./valueFindings";
import { generateBatchZpl, generateMultiPageZPL, type PageJob } from "./zplGenerator";

type PageFields = Parameters<typeof pageLabelConfig>[1];

const label = { widthMm: 100, heightMm: 150, dpmm: 8 };
const leaf = (id: string, type: LeafType, content: string, y: number, extra: object = {}): LeafObject =>
  ({ id, type, x: 20, y, rotation: 0, positionType: "FO", props: { ...ObjectRegistry[type].defaultProps, content, ...extra } }) as LeafObject;
const tag: DesignVariable = { id: "t", name: "tag", fnNumber: 1, defaultValue: "A1" };
const dataset = { headers: ["asset"], rows: [["R1"], ["R2"]] };
const columnMapping = { bindings: { t: "asset" }, headerSnapshot: ["asset"] };
const txt = leaf("txt", "text", "«tag»", 20);
const qr = leaf("qr", "qrcode", "«tag»", 100);
const mixed = leaf("mixed", "text", "x«tag»y", 400);
const fiveForms = [txt, qr, leaf("fb", "text", "«tag»", 300, { blockWidth: 200 }), leaf("aztec", "aztec", "«tag»", 500), leaf("bar", "gs1databar", "«tag»", 800, { symbology: 6 })];
// ^FB writes a backslash twice, so a ^FB field and a plain text field on one slot disagree.
const broken = [{ ...tag, defaultValue: "a\\b" }];
const FORMS: PageFields = { storedFormatPath: "E:LBL.ZPL", storedFormatSlots: "forms" };
const SHARED: PageFields = { storedFormatPath: "E:LBL.ZPL" };
const WARNING = "tag is bound by fields that encode it differently: every consumer prints the encoding of the field that emits the slot";
const BREAKS_FB = '"\\" in tag breaks the ^FB block';

const told = (detail: string) => (objects: LeafObject[], page: PageFields = {}, variables: DesignVariable[] = [tag], job?: PageJob, rows = dataset.rows): string[] => {
  const env = { label: pageLabelConfig(label, page), job, variables, active: null, dataset: { ...dataset, rows }, columnMapping };
  return valueFindings(objects, objects, objects, env, () => ({ error: null, approximated: false })).flatMap((f) => (f.detail === detail ? [f.objectId] : []));
};
const warned = told(WARNING);
const brokenFb = told(BREAKS_FB);

const slotsOf = (zpl: string): string[] => [...(zpl.split("^XZ")[0] ?? "").matchAll(/\^FN(\d+)/g)].map((m) => m[1] ?? "");

const batch = (objects: LeafObject[], page: PageFields = {}, variables: DesignVariable[] = [tag]): string =>
  generateBatchZpl(pageLabelConfig(label, page), objects, variables, dataset, columnMapping);

describe("the warnings about the encoding of a slot follow the slots a job writes", () => {
  it("stays away from a text field and a QR code whose batch stores under its own path", () => {
    expect(slotsOf(batch([txt, qr]))).toEqual(["1", "2001"]);
    expect(warned([txt, qr])).toEqual([]);
  });

  it("stays away where a format under the name of the page gives each form a slot", () => {
    expect(slotsOf(batch([txt, qr], FORMS))).toEqual(["1", "2001"]);
    expect(warned([txt, qr], FORMS)).toEqual([]);
    expect(warned([mixed, qr], FORMS)).toEqual([]);
  });

  it("names the QR code where a format under the name of the page shares one slot", () => {
    expect(slotsOf(batch([txt, qr], SHARED))).toEqual(["1", "1"]);
    expect(warned([txt, qr], SHARED)).toEqual(["qr"]);
  });

  it("names the QR code of a variable with a prompt, which keeps one slot under the name of the page", () => {
    const asked = [{ ...tag, prompt: "Tag" }];
    expect(slotsOf(batch([txt, qr], FORMS, asked))).toEqual(["1", "1"]);
    expect(warned([txt, qr], FORMS, asked)).toEqual(["qr"]);
  });

  it.each<[string, PageFields]>([["under the name of the page", FORMS], ["under its own path", {}]])("names the ^FB field on the slot beyond the bands of a format %s", (_where, page) => {
    const sharing = fiveForms.filter((_, i) => slotsOf(batch(fiveForms, page))[i] === "1").map((o) => o.id);
    expect(sharing).toEqual(["txt", "fb"]);
    expect(brokenFb(fiveForms, page, [tag], undefined, [["a\\b"], ["R2"]])).toEqual(["fb"]);
  });

  it("tells both text fields on the slot beyond the bands where a line break ends their text", () => {
    const ends = told("U+000A in tag ends the text early");
    expect(ends(fiveForms, FORMS, [{ ...tag, defaultValue: "a\nb" }])).toEqual(["txt", "fb"]);
  });
  it("stays away from fields that each send their own data inline", () => {
    const zpl = generateMultiPageZPL(label, [{ objects: [txt, qr] }], [tag]);
    expect(zpl).toContain("^FN1^FDA1^FS");
    expect(zpl).toContain("^FN1^FDQA,A1^FS");
    expect(warned([txt, qr])).toEqual([]);
  });

  it("names a mixed field that reads inline the slot a QR code writes", () => {
    const zpl = generateMultiPageZPL(label, [{ objects: [mixed, qr] }], [tag]);
    expect(zpl).toContain("^FE#^FDx#1#y^FS");
    expect(zpl).toContain("^FN1^FDQA,A1^FS");
    expect(warned([mixed, qr])).toEqual(["mixed", "qr"]);
  });
});

describe("the warning counts the job its caller writes, and every job where the caller names none", () => {
  it("names a mixed field beside a QR code inline and stays away from the batch that composes it", () => {
    expect(batch([mixed, qr])).toContain("^FN8001^FDxR1y^FS");
    expect(warned([mixed, qr], {}, [tag], "inline")).toEqual(["mixed", "qr"]);
    expect(warned([mixed, qr], {}, [tag], "batch")).toEqual([]);
    expect(warned([mixed, qr])).toEqual(["mixed", "qr"]);
  });

  it("names the ^FB field on a slot beyond the bands for a record the batch prints, and for no default it does not print", () => {
    expect(brokenFb(fiveForms, {}, broken, "inline")).toEqual([]);
    expect(brokenFb(fiveForms, {}, broken, "batch")).toEqual([]);
    expect(brokenFb(fiveForms, {}, broken)).toEqual([]);
    expect(brokenFb(fiveForms, {}, [tag], "batch", [["a\\b"], ["R2"]])).toEqual(["fb"]);
    expect(brokenFb(fiveForms, {}, [tag], undefined, [["a\\b"], ["R2"]])).toEqual(["fb"]);
  });

  it.each<PageJob>(["inline", "batch"])("counts the one format of a page under its name in the %s job", (job) => {
    expect(warned([txt, qr], SHARED, [tag], job)).toEqual(["qr"]);
  });

  it("names the mixed fields a short last print of the batch leaves on the slot a QR code writes", () => {
    // ^HV names the slot of the variable, so its fields keep ^FE.
    const across = pageLabelConfig({ widthMm: 100, heightMm: 300, dpmm: 8, labelsAcross: { count: 2, gapMm: 2, separate: true } }, { ...FORMS, hostCommands: ["^HV1,8,,,"] });
    const beside = [qr, ...Array.from({ length: 2 }, (_, i) => leaf(`m${i}`, "text", `k${i} «tag»`, 400 + i * 10))];
    const three = { ...dataset, rows: [["R1"], ["R2"], ["R3"]] };
    const short = generateBatchZpl(across, beside, [tag], three, columnMapping).split("^XZ").at(-2) ?? "";
    expect(short).toContain("^FN1^FDQA,R3^FS");
    const reading = beside.filter((o) => short.includes(`^FDk${o.id.slice(1)} #1#^FS`)).map((o) => o.id);
    expect(reading).toEqual(["m0", "m1"]);
    const row = printedRow(beside, { label: across, variables: [tag] });
    const found = (job?: PageJob): string[] =>
      valueFindings(exportableLeaves(row.objects), exportableLeaves(row.objects), exportableLeaves(row.objects), { label: across, job, variables: row.variables, active: null, dataset: three, columnMapping }, () => ({ error: null, approximated: false }))
        .flatMap((f) => (f.detail === WARNING ? [f.objectId] : []));
    expect(found("batch")).toEqual(["qr", ...reading]);
    expect(found()).toEqual(["qr", ...reading]);
    expect(found("inline")).toEqual([]);
  });
});
