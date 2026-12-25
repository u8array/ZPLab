import { describe, expect, it } from "vitest";
import { ctrlParityFor, ObjectRegistry, type LeafObject } from "../registry";
import { FIELD_EMBED_CHARS } from "../types/embedChar";
import { getAllLeaves, pageLabelConfig } from "../types/Group";
import type { DesignVariable } from "../types/Variable";
import { markerValueFindings, type OutputImage } from "./preflight";
import { printedRow } from "./repeatCopies";
import { textMisreads } from "./slotConflicts";
import { applyBindingToTree } from "./variableBinding";
import { generateBatchZpl, generateMultiPageZPL, generateZPL } from "./zplGenerator";

type Kind = "tb" | "fb" | "plain";
type Role = "lone" | "mixed";
type PageFields = Parameters<typeof pageLabelConfig>[1];

const label = { widthMm: 100, heightMm: 150, dpmm: 8 };
const BLOCK = { tb: { textMode: "tb", blockWidth: 300, blockHeight: 100 }, fb: { blockWidth: 300, blockLines: 3 }, plain: {} };
const text = (id: string, kind: Kind, content: string, y = 100): LeafObject =>
  ({ id, type: "text", x: 20, y, rotation: 0, positionType: "FO", props: { ...ObjectRegistry.text.defaultProps, content, ...BLOCK[kind] } }) as LeafObject;
const field = (id: string, kind: Kind, role: Role, y = 100): LeafObject => text(id, kind, role === "lone" ? "«note»" : "To: «note» Z", y);
const note = (defaultValue: string): DesignVariable => ({ id: "n", name: "note", fnNumber: 1, defaultValue });
interface Mapping { bindings: Record<string, string>; headerSnapshot: string[] }
const bound: Mapping = { bindings: { n: "c" }, headerSnapshot: ["c"] };
const unbound: Mapping = { bindings: {}, headerSnapshot: ["c"] };
const rows = (...values: string[]) => ({ headers: ["c"], rows: values.map((value) => [value]) });
const NAMED: PageFields = { storedFormatPath: "R:F.ZPL" };

// The printer as measured on a ZD230. ^FE merges the first declaration of a slot, and a recall fills a bare ^FN field.
// 00, 0A, 0C and 0D end a plain text and a ^FB block. ^TB reads <...> as an escape and <<> as "<", ^FB reads \& and \\.
interface PrintedField { kind: Kind; fn?: number; embed?: string; data?: string; hidden: boolean }
const CUT = new RegExp(`[${[0x00, 0x0a, 0x0c, 0x0d].map((byte) => String.fromCharCode(byte)).join("")}]`);
const UNREAD = String.fromCharCode(0xfffd);

function fieldsOf(block: string): PrintedField[] {
  return block.split("\n").filter((line) => line.startsWith("^FO") || /^\^FN\d+/.test(line)).map((line) => {
    const hex = /\^FH(.)/.exec(line)?.[1];
    const body = /\^FD([\s\S]*)\^FS$/.exec(line)?.[1];
    const fn = /\^FN(\d+)/.exec(line)?.[1];
    return {
      kind: line.includes("^TB") ? "tb" : line.includes("^FB") ? "fb" : "plain",
      fn: fn === undefined ? undefined : Number(fn),
      embed: /\^FE(.)/.exec(line)?.[1],
      data: body === undefined || hex === undefined ? body : body.replace(new RegExp(`\\${hex}([0-9A-Fa-f]{2})`, "g"), (_all, byte: string) => String.fromCharCode(parseInt(byte, 16))),
      hidden: line.startsWith("^FO32000") || !line.startsWith("^FO"),
    };
  });
}

function printedText(kind: Kind, data: string): string {
  if (kind === "plain") return data.split(CUT)[0] ?? "";
  if (kind === "fb") return (data.split(CUT)[0] ?? "").replace(/\\(.?)/g, (_all, next: string) => (next === "&" ? "\n" : next === "\\" ? "\\" : UNREAD));
  let out = "";
  for (let i = 0; i < data.length; i++) {
    if (data.startsWith("<<>", i)) {
      out += "<";
      i += 2;
    } else if (data[i] === "<") {
      const close = data.indexOf(">", i);
      if (close < 0) break;
      i = close;
    } else out += data[i];
  }
  return out;
}

function printedBlock(fields: PrintedField[], fills: ReadonlyMap<number, string>): string[] {
  const declared = new Map<number, string>();
  for (const f of fields) if (f.fn !== undefined && f.data !== undefined && f.embed === undefined && !declared.has(f.fn)) declared.set(f.fn, f.data);
  const slot = (fn: number): string => fills.get(fn) ?? declared.get(fn) ?? "";
  return fields.filter((f) => !f.hidden).map((f) => {
    if (f.embed !== undefined) return printedText(f.kind, (f.data ?? "").replace(new RegExp(`\\${f.embed}(\\d+)\\${f.embed}`, "g"), (_all, fn: string) => slot(Number(fn))));
    return printedText(f.kind, f.fn === undefined ? (f.data ?? "") : (fills.get(f.fn) ?? f.data ?? slot(f.fn)));
  });
}

/** Every label the ZPL prints, as the texts of its visible fields. A format no block recalls prints its own data. */
function printedLabels(zpl: string): string[][] {
  const stored = new Map<string, PrintedField[]>();
  const out: string[][] = [];
  for (const block of zpl.split("^XZ").map((b) => b.trim()).filter((b) => b.startsWith("^XA"))) {
    const store = /\^DF([^\n^]+)/.exec(block)?.[1];
    const recall = /\^XF([^\n^]+)/.exec(block)?.[1];
    if (store !== undefined) stored.set(store, fieldsOf(block));
    else if (recall !== undefined) out.push(printedBlock(stored.get(recall) ?? [], new Map(fieldsOf(block).flatMap((f) => (f.fn !== undefined && f.data !== undefined ? [[f.fn, f.data] as const] : [])))));
    else out.push(printedBlock(fieldsOf(block), new Map()));
  }
  return out.length > 0 ? out : [...stored.values()].map((fields) => printedBlock(fields, new Map()));
}

const KINDS: Kind[] = ["tb", "fb", "plain"];
const READERS = KINDS.flatMap((kind) => (["lone", "mixed"] as const).map((role) => ({ kind, role })));
const DESIGNS = [...READERS.map((reader) => [reader]), ...READERS.flatMap((a, i) => READERS.slice(i).map((b) => [a, b]))];
const LAYOUTS: [string, PageFields][] = [["no name", {}], ["a name, shared", NAMED], ["a name, forms", { ...NAMED, storedFormatSlots: "forms" }]];
const JOBS = ["document", "batch", "batch without a column", "batch with the value only in the default"] as const;

const shown = (role: Role, value: string): string => (role === "lone" ? value : `To: ${value} Z`);

describe("the warning on a text field, against the text the printer prints", () => {
  it.each(["plain", "a<b", "a\\b", "a\nb", "a\rb"])("warns each field that prints another text than the value %j, and no other", (value) => {
    const off: string[] = [];
    for (const design of DESIGNS) {
      for (const [layout, page] of LAYOUTS) {
        for (const job of JOBS) {
          const objects = design.map(({ kind, role }, n) => field(`f${n}`, kind, role, 100 + n * 200));
          const pageLabel = pageLabelConfig(label, page);
          const variable = note(job === "batch" ? "plain" : value);
          const dataset = job === "document" ? null : rows(job === "batch" ? value : "plain");
          const columnMapping = job === "document" ? null : job === "batch without a column" ? unbound : bound;
          const zpl = dataset && columnMapping ? generateBatchZpl(pageLabel, objects, [variable], dataset, columnMapping) : generateMultiPageZPL(label, [{ objects, ...page }], [variable]);
          // A page under a name is stored to be recalled, so a recall that sends its defaults is one of its prints.
          const recalled = job === "document" && "storedFormatPath" in page ? printedLabels(generateBatchZpl(pageLabel, objects, [variable], rows(value), bound)) : [];
          const labels = [...printedLabels(zpl), ...recalled];
          const found = markerValueFindings(getAllLeaves(objects), { label: pageLabel, variables: [variable], dataset, columnMapping, job: job === "document" ? "inline" : "batch" });
          design.forEach(({ kind, role }, n) => {
            const wants = shown(role, job === "batch with the value only in the default" ? "plain" : value);
            const wrong = labels.some((texts) => texts[n] !== wants);
            const warned = found.some((f) => f.objectId === `f${n}` && f.kind === "markerValueUnsafe");
            if (wrong !== warned) off.push(`${kind} ${role} of ${design.map((r) => `${r.kind} ${r.role}`).join(" + ")}, ${layout}, ${job}: ${warned ? "warned" : "silent"}, prints ${JSON.stringify(labels.map((t) => t[n]))}`);
          });
        }
      }
    }
    expect(off).toEqual([]);
  });
});

describe("what the warning tells a text field", () => {
  const ENCODED = "is bound by fields that encode it differently: every consumer prints the encoding of the field that emits the slot";
  type Sent = [page?: PageFields, job?: "inline" | "batch", dataset?: { headers: string[]; rows: string[][] } | null, columnMapping?: Mapping];
  const told = (objects: LeafObject[], variables: DesignVariable[], ...[page = {}, job, dataset = null, columnMapping = bound]: Sent): string[] =>
    markerValueFindings(objects, { label: pageLabelConfig(label, page), variables, dataset, columnMapping: dataset && columnMapping, job }).map((f) => `${f.objectId}: ${f.detail ?? ""}`);
  const details = (objects: LeafObject[], value: string, ...sent: Sent): string[] => told(objects, [note(value)], ...sent);

  it("names the characters a block reads as its own", () => {
    const blocks = [field("tb", "tb", "mixed"), field("fb", "fb", "mixed", 300)];
    expect(details(blocks, "a<b")).toEqual(['tb: "<" in note breaks the ^TB block']);
    expect(details(blocks, "a\\b")).toEqual(['fb: "\\" in note breaks the ^FB block']);
  });

  it("names the characters a block reads as its own beside a barcode", () => {
    const barcode = { id: "bar", type: "code128", x: 20, y: 500, rotation: 0, positionType: "FO", props: { ...ObjectRegistry.code128.defaultProps, content: "«note»" } } as LeafObject;
    expect(details([barcode, field("tb", "tb", "mixed")], "a<b").filter((detail) => detail.startsWith("tb"))).toEqual(['tb: "<" in note breaks the ^TB block']);
  });

  it("names only the field that prints the encoding of another", () => {
    expect(details([field("tb", "tb", "lone"), field("plain", "plain", "mixed", 300)], "a<b")).toEqual([`plain: note ${ENCODED}`]);
  });

  it("names the variables in the order the field reads them", () => {
    const valued = (one: string, two: string): DesignVariable[] => [{ id: "1", name: "one", fnNumber: 1, defaultValue: one }, { id: "2", name: "two", fnNumber: 2, defaultValue: two }];
    const around = (kind: Kind) => [text("first", "plain", "«one»"), text("both", kind, "«two» / «one»", 300), text("last", "plain", "«two»", 500)];
    const onBoth = (details: string[]) => details.filter((detail) => detail.startsWith("both"));
    expect(onBoth(told(around("tb"), valued("a<b", "c<d")))).toEqual(['both: "<" in two, one breaks the ^TB block']);
    expect(onBoth(told(around("plain"), valued("a\nb", "c\rd")))).toEqual(["both: U+000D, U+000A in two, one ends the text early"]);
  });

  it("names a line break, a form feed and a null that end a plain text", () => {
    expect(details([field("alone", "plain", "lone")], "a\nb")).toEqual(["alone: U+000A in note ends the text early"]);
    expect(details([field("alone", "plain", "lone")], "a\fb\0c")).toEqual(["alone: U+000C, U+0000 in note ends the text early"]);
    expect(details([field("mixed", "plain", "mixed")], "plain", {}, "batch", rows("a\nb"))).toEqual(["mixed: U+000A in note ends the text early"]);
  });

  it("names the variable whose record ends a text a batch composes from two", () => {
    const one: DesignVariable = { id: "1", name: "one", fnNumber: 1, defaultValue: "x" };
    const two: DesignVariable = { id: "2", name: "two", fnNumber: 2, defaultValue: "y" };
    const dataset = { headers: ["a", "b"], rows: [["x", "c\nd"]] };
    const columnMapping = { bindings: { 1: "a", 2: "b" }, headerSnapshot: ["a", "b"] };
    expect(told([text("both", "plain", "«one» «two»")], [one, two], {}, "batch", dataset, columnMapping)).toEqual(["both: U+000A in two ends the text early"]);
  });

  it("names a carriage return that ends a ^FB block", () => {
    expect(details([field("fb", "fb", "lone")], "a\rb")).toEqual(["fb: U+000D in note ends the text early"]);
    expect(details([field("fb", "fb", "mixed")], "plain", {}, "batch", rows("a\rb"))).toEqual(["fb: U+000D in note ends the text early"]);
    expect(details([field("tb", "tb", "lone")], "a\rb")).toEqual([]);
  });

  it("tells a block once that a line break ends it, beside the character it reads as its own", () => {
    const fields = [field("fb", "fb", "mixed"), field("plain", "plain", "lone", 300)];
    expect(details(fields, "a\nb")).toEqual(["fb: U+000A in note ends the text early", "plain: U+000A in note ends the text early"]);
    expect(details(fields, "a\\b\nc")).toEqual(['fb: "\\" in note breaks the ^FB block', "fb: U+000A in note ends the text early", "plain: U+000A in note ends the text early"]);
  });

  it("names the conflict sentence and the cut on one field", () => {
    expect(details([field("tb", "tb", "lone"), field("plain", "plain", "mixed", 300)], "a<b\rc")).toEqual([`plain: note ${ENCODED}`, "plain: U+000D in note ends the text early"]);
  });

  it("stays away from fields alone on a slot the batch sends no value for", () => {
    const fields = [field("tb", "tb", "lone"), field("plain", "plain", "lone", 300)];
    const stored = generateBatchZpl(pageLabelConfig(label, NAMED), fields, [note("a<b")], rows("x"), unbound);
    expect(stored).toContain("^FN1^FDa<<>b^FS");
    expect(stored).toContain("^FN1^FDa<b^FS");
    expect(details(fields, "a<b", NAMED, "batch", rows("x"), unbound)).toEqual([]);
    expect(details(fields, "plain", NAMED, "batch", rows("a<b"))).toEqual([`plain: note ${ENCODED}`]);
  });

  it("judges a format the printer holds by a recall that supplies every slot", () => {
    const fields = [field("tb", "tb", "lone"), field("plain", "plain", "lone", 300)];
    const held: PageFields = { ...NAMED, storedFormatDelivery: "printer" };
    expect(generateMultiPageZPL(label, [{ objects: fields, ...held }], [note("a<b")])).toContain("^FN1^FDa<<>b^FS");
    expect(details(fields, "a<b", held, "inline")).toEqual([`plain: note ${ENCODED}`]);
    expect(generateBatchZpl(pageLabelConfig(label, held), fields, [note("a<b")], rows("x"), unbound)).toContain("^FN1^FDa<<>b^FS");
    expect(details(fields, "a<b", held, "batch", rows("x"), unbound)).toEqual([`plain: note ${ENCODED}`]);
  });

  describe("on a row of two separate labels", () => {
    const across = (page: PageFields = {}) => pageLabelConfig({ ...label, labelsAcross: { count: 2, gapMm: 2, separate: true } }, page);
    const found = (fields: LeafObject[], page: PageFields, records: string[], variable = note("plain"), columnMapping = bound): string[] => {
      const row = printedRow(fields, { label: across(page), variables: [variable] });
      return markerValueFindings(getAllLeaves(row.objects), { label: across(page), variables: row.variables, dataset: rows(...records), columnMapping, job: "batch" }).map((f) => `${f.objectId}: ${f.detail ?? ""}`);
    };
    const shortPrint = (fields: LeafObject[], page: PageFields, records: string[]): string | undefined =>
      generateBatchZpl(across(page), fields, [note("plain")], rows(...records), bound).split("^XZ").at(-2);

    it("names a line break in the record the short last print writes into a plain text", () => {
      const mixed = field("mixed", "plain", "mixed");
      expect(shortPrint([mixed], {}, ["plain", "plain", "a\nb"])).toContain("^FH_^FDTo: a_0Ab Z^FS");
      expect(found([mixed], {}, ["plain", "plain", "a\nb"])).toEqual(["mixed: U+000A in note ends the text early"]);
      // The field lies on the first label, and the second record prints on the second.
      expect(found([mixed], {}, ["plain", "a\nb", "plain"])).toEqual([]);
    });

    it("names a line break in the record the short last print writes into a slot ^HV names", () => {
      const mixed = field("mixed", "plain", "mixed");
      const asked: PageFields = { hostCommands: ["^HV8001,8,,,"] };
      expect(shortPrint([mixed], asked, ["plain", "plain", "a\nb"])).toContain("^FN8001^FH_^FDTo: a_0Ab Z^FS");
      expect(found([mixed], asked, ["plain", "plain", "a\nb"])).toEqual(["mixed: U+000A in note ends the text early"]);
    });

    it("leaves the fields of the second label out of a short last print", () => {
      const onSecond = (leaf: LeafObject): LeafObject => ({ ...leaf, x: 430 });
      const fields = [field("mixed", "plain", "mixed"), field("fb", "fb", "lone", 300)].map(onSecond);
      // No column fills the variable, so every print the fields are on sends the default.
      expect(found(fields, NAMED, ["x", "y", "z"], note("a\nb"), unbound)).toEqual([`mixed: note ${ENCODED}`]);
    });

    it("stays away from fields alone on a slot in the short last print", () => {
      const fields = [field("tb", "tb", "lone"), field("fb", "fb", "lone", 300)];
      expect(found(fields, NAMED, ["a<b", "plain", "plain"])).toEqual([`fb: note ${ENCODED}`]);
      expect(found(fields, NAMED, ["plain", "plain", "a<b"])).toEqual([]);
    });
  });

  it("judges a batch by its records", () => {
    const shared = [field("tb", "tb", "lone"), field("plain", "plain", "mixed", 300)];
    expect(details(shared, "a<b", NAMED, "batch", rows("plain"))).toEqual([]);
    expect(details(shared, "plain", NAMED, "batch", rows("a<b"))).toEqual([`plain: note ${ENCODED}`]);
  });

  it("tells a block that reads the slot apart from a block of its kind that holds its own data on the slot", () => {
    const fields = [field("tb", "tb", "lone"), field("fb", "fb", "lone", 300), field("embeds", "fb", "mixed", 500)];
    expect(printedLabels(generateMultiPageZPL(label, [{ objects: fields }], [note("a<b")]))).toEqual([["a<b", "a<b", "To: a<<>b Z"]]);
    expect(details(fields, "a<b", {}, "inline")).toEqual([`embeds: note ${ENCODED}`]);
  });

  it("tells the two fields that read the slot of a ^TB block where the line break of the value ends their text", () => {
    const fields = [field("tb", "tb", "lone"), field("plain", "plain", "mixed", 300), field("fb", "fb", "mixed", 500)];
    expect(printedLabels(generateMultiPageZPL(label, [{ objects: fields }], [note("a\nb")]))).toEqual([["a\nb", "To: a", "To: a"]]);
    expect(details(fields, "a\nb", {}, "inline")).toEqual(["plain: U+000A in note ends the text early", "fb: U+000A in note ends the text early"]);
  });

  it("tells an image rendered from ZPL where a byte ends a text, and a capture of the canvas no finding", () => {
    const fields = [field("tb", "tb", "lone"), field("plain", "plain", "mixed", 300), field("fb", "fb", "mixed", 500)];
    const rendered = generateZPL(label, applyBindingToTree(fields, [note("a<b\nc")], null, "preview", undefined, ctrlParityFor), []);
    const imaged = (image: OutputImage, value: string, job: "inline" | "batch" = "inline", dataset: ReturnType<typeof rows> | null = null): string[] =>
      markerValueFindings(fields, { label: pageLabelConfig(label, {}), variables: [note(value)], dataset, columnMapping: dataset && bound, job, image }).map((f) => `${f.objectId}: ${f.detail ?? ""}`);
    expect(printedLabels(rendered)).toEqual([["a<b\nc", "To: a<b", "To: a<b\nc Z"]]);
    expect(details(fields, "a<b\nc", {}, "inline")).toEqual([`plain: note ${ENCODED}`, "plain: U+000A in note ends the text early", `fb: note ${ENCODED}`, "fb: U+000A in note ends the text early"]);
    expect(imaged("rendered", "a<b\nc")).toEqual(["plain: U+000A in note ends the text early"]);
    expect(imaged("rendered", "plain", "batch", rows("plain", "a\rb"))).toEqual(["plain: U+000D in note ends the text early", "fb: U+000D in note ends the text early"]);
    expect(imaged("captured", "a<b\nc")).toEqual([]);
  });

  it("tells an image rendered from ZPL where a line break ends a text that takes no slot", () => {
    const crowded = [text("crowded", "plain", `«note» ${FIELD_EMBED_CHARS.join("")}`)];
    const cuts = (image?: OutputImage): (string | undefined)[] =>
      markerValueFindings(crowded, { label: pageLabelConfig(label, {}), variables: [note("a\nb")], dataset: null, columnMapping: null, job: "inline", image }).filter((f) => f.kind === "markerValueUnsafe").map((f) => f.detail);
    expect(printedLabels(generateZPL(label, applyBindingToTree(crowded, [note("a\nb")], null, "preview", undefined, ctrlParityFor), []))).toEqual([["a"]]);
    expect(cuts()).toEqual([]);
    expect(cuts("rendered")).toEqual(["U+000A in note ends the text early"]);
    expect(cuts("captured")).toEqual([]);
  });

  it("tells an image rendered from ZPL nothing about a counter, whose seed drops the line break", () => {
    const plain = text("counter", "plain", "«note»");
    const counter = [{ ...plain, props: { ...plain.props, serial: { increment: 1, zplMode: "SN" } } } as LeafObject];
    expect(generateZPL(label, applyBindingToTree(counter, [note("12\n34")], null, "preview", undefined, ctrlParityFor), [])).toContain("^SN1234,1,Y");
    expect(markerValueFindings(counter, { label: pageLabelConfig(label, {}), variables: [note("12\n34")], dataset: null, columnMapping: null, job: "inline", image: "rendered" })).toEqual([]);
  });

  it("tells an image rendered from ZPL nothing about a text the label home or the label top moves off the label", () => {
    const fields = [text("off", "plain", "«note»", 10), { ...text("on", "plain", "«note»", 300), x: 150 }];
    for (const moved of [{ labelHomeX: 100 }, { labelTop: 40 }]) {
      const home = { ...label, ...moved };
      expect(generateZPL(home, applyBindingToTree(fields, [note("a\nb")], null, "preview", undefined, ctrlParityFor), []).match(/\^FD/g)).toHaveLength(1);
      const told = markerValueFindings(fields, { label: pageLabelConfig(home, {}), variables: [note("a\nb")], dataset: null, columnMapping: null, job: "inline", image: "rendered" });
      expect(told.map((f) => f.objectId)).toEqual(["on"]);
    }
  });

  it("measures a rotated text of an image rendered from ZPL by the width of its value", () => {
    const home = { ...label, labelHomeX: 100 };
    const turned = (x: number): LeafObject[] => {
      const upright = text("turned", "plain", "To: «note» Z", 200);
      return [{ ...upright, x, props: { ...upright.props, rotation: "I" } } as LeafObject];
    };
    const rendered = (fields: LeafObject[], value: string): string => generateZPL(home, applyBindingToTree(fields, [note(value)], null, "preview", undefined, ctrlParityFor), []);
    const told = (fields: LeafObject[], value: string): (string | undefined)[] =>
      markerValueFindings(fields, { label: pageLabelConfig(home, {}), variables: [note(value)], dataset: null, columnMapping: null, job: "inline", image: "rendered" }).map((f) => f.detail);
    // The value is narrower than its marker, so the origin stays on the label.
    expect(rendered(turned(270), "a\nb")).toContain("^FD");
    expect(told(turned(270), "a\nb")).toEqual(["U+000A in note ends the text early"]);
    // The value is wider than its marker, so the origin leaves the label.
    expect(rendered(turned(324), "wide wide wide wide \nx")).not.toContain("^FD");
    expect(told(turned(324), "wide wide wide wide \nx")).toEqual([]);
  });

  it("leaves a barcode its warning for an image", () => {
    const barcode = { id: "bar", type: "code128", x: 20, y: 500, rotation: 0, positionType: "FO", props: { ...ObjectRegistry.code128.defaultProps, content: "«note»" } } as LeafObject;
    const onBarcode = (image?: OutputImage): (string | undefined)[] =>
      markerValueFindings([barcode, field("plain", "plain", "lone")], { label: pageLabelConfig(label, {}), variables: [note("A>8B")], dataset: null, columnMapping: null, job: "inline", image }).filter((f) => f.objectId === "bar").map((f) => f.detail);
    expect(onBarcode()).toHaveLength(1);
    expect(onBarcode("rendered")).toEqual(onBarcode());
    expect(onBarcode("captured")).toEqual(onBarcode());
    const qr = { id: "qr", type: "qrcode", x: 20, y: 700, rotation: 0, positionType: "FO", props: { ...ObjectRegistry.qrcode.defaultProps, content: "«note»" } } as LeafObject;
    const resolved = textMisreads(pageLabelConfig(label, {}), [qr, field("plain", "plain", "lone")], [note("a\nb")], { cellsOf: () => undefined, fullPrints: 0, shortLabels: 0 }, "inline", true);
    expect([...resolved.keys()]).toEqual(["plain"]);
  });

  it.each<Kind>(["plain", "fb", "tb"])("reads the records of a variable once for any number of %s fields that embed it", (kind) => {
    const reads = { copies: 0, walks: 0 };
    class Records extends Array<string> {
      override slice(start?: number, end?: number) {
        reads.copies++;
        return super.slice(start, end);
      }
      override [Symbol.iterator]() {
        reads.walks++;
        return super.values();
      }
    }
    const readsOf = (count: number): typeof reads => {
      Object.assign(reads, { copies: 0, walks: 0 });
      const fields = Array.from({ length: count }, (_, n) => field(`f${n}`, kind, "mixed", 100 + n * 40));
      const misreads = textMisreads(pageLabelConfig(label, NAMED), fields, [note("plain")], { cellsOf: () => Records.from(["a<b\nc", "d"]), fullPrints: 2, shortLabels: 0 }, "batch");
      expect(misreads.size).toBe(count);
      return { ...reads };
    };
    expect(readsOf(1).walks).toBeGreaterThan(0);
    expect(readsOf(12)).toEqual(readsOf(1));
  });
});
