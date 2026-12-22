import { describe, expect, it } from "vitest";
import { ObjectRegistry, type LeafObject, type LeafType } from "../registry";
import { pageLabelConfig, type LabelObject } from "../types/Group";
import { COMPOSED_SLOTS, type DesignVariable } from "../types/Variable";
import { FIELD_EMBED_CHARS } from "../types/embedChar";
import { generateBatchZpl, generateMultiPageZPL, generateStoredFormatBlock, generateZPL, storedFormatSlotVariables } from "./zplGenerator";
import { importZplText } from "./zplImportService";

const label = { widthMm: 100, heightMm: 150, dpmm: 8 };
const CROWDED = FIELD_EMBED_CHARS.join("");

const leaf = (id: string, type: LeafType, content: string, extra: object = {}, y = 20, rest: object = {}): LeafObject =>
  ({ id, type, x: 20, y, rotation: 0, positionType: "FO", props: { ...ObjectRegistry[type].defaultProps, content, ...extra }, ...rest }) as LeafObject;
const a: DesignVariable = { id: "a", name: "a", fnNumber: 1, defaultValue: "a0" };
const b: DesignVariable = { id: "b", name: "b", fnNumber: 2, defaultValue: "b0" };
const TEXT = "^A0N,30,0";
const tagText = leaf("tag", "text", "Tag: «a» / «b»");
const TAG_FIELD = `^FO20,25${TEXT}`;

const batch = (objects: LabelObject[], rows: string[][], page: Parameters<typeof pageLabelConfig>[1] = {}, variables: DesignVariable[] = [a, b], row: object = label): string =>
  generateBatchZpl(pageLabelConfig(row as typeof label, page), objects, variables, { headers: ["a", "b"], rows }, { bindings: { a: "a", b: "b" } });
const blocksOf = (zpl: string): string[][] => zpl.split("\n^XA\n").map((block) => block.split("\n"));
const recall = (...fields: string[]): string[] => ["^XFR:LBL.ZPL", ...fields, "^XZ"];

describe("a batch under its own path sends a mixed field as its finished data", () => {
  it("writes no ^FE and fills one slot with the finished text, so an empty cell leaves the rest of the field in print", () => {
    const [format, first, second] = blocksOf(batch([tagText], [["a1", "b1"], ["a2", ""]]));
    expect(format?.join("\n")).not.toContain("^FE");
    expect(format?.join("\n")).not.toMatch(/\^FN[12]\b/);
    expect(format).toContain(`${TAG_FIELD}^FN8001^FS`);
    expect(first).toEqual(recall("^FN8001^FDTag: a1 / b1^FS"));
    expect(second).toEqual(recall("^FN8001^FDTag: a2 / ^FS"));
  });

  it("composes two fields that mark their embeds with a character each field's own data leaves free", () => {
    const first = leaf("m1", "text", "@|%&?! «a»");
    const second = leaf("m2", "text", "#|%&?! «b»", {}, 100);
    const [format, recalled] = blocksOf(batch([first, second], [["a1", "b1"]]));
    expect(format?.join("\n")).not.toContain("^FE");
    expect(recalled).toEqual(recall("^FN8001^FD#|%&?! b1^FS", "^FN8002^FD@|%&?! a1^FS"));
  });

  it("gives two fields a slot each where their data reads the same and each marks its embed with its own character", () => {
    const first = leaf("m1", "text", "«a»@2@ |%&?!");
    const second = leaf("m2", "text", "#1#«b» |%&?!", {}, 100);
    const [, recalled] = blocksOf(batch([first, second], [["a1", "b1"]]));
    expect(recalled?.filter((line) => line.startsWith("^FN")).map((line) => line.replace(/^\^FN\d+/, "")).sort()).toEqual(["^FD#1#b1 |%&?!^FS", "^FDa1@2@ |%&?!^FS"]);
  });

  it("gives two mixed fields the same slots in both orders of the objects", () => {
    const other = leaf("other", "text", "«b»-«a»", {}, 100);
    for (const objects of [[tagText, other], [other, tagText]]) {
      const [format, first] = blocksOf(batch(objects, [["a1", "b1"]]));
      expect(format).toContain(`${TAG_FIELD}^FN8002^FS`);
      expect(format).toContain(`^FO20,105${TEXT}^FN8001^FS`);
      expect(first).toEqual(recall("^FN8001^FDb1-a1^FS", "^FN8002^FDTag: a1 / b1^FS"));
    }
  });

  it("gives fields of equal data one slot, and a copy on another label its own slot", () => {
    const [shared, sharedRow] = blocksOf(batch([tagText, { ...tagText, id: "again", y: 300 }], [["a1", "b1"]]));
    expect(shared?.filter((line) => line.endsWith("^FN8001^FS"))).toHaveLength(2);
    expect(sharedRow).toEqual(recall("^FN8001^FDTag: a1 / b1^FS"));
    const across = { widthMm: 80, heightMm: 150, dpmm: 8, labelsAcross: { count: 2, gapMm: 2, separate: true } };
    const [format, full] = blocksOf(batch([{ ...tagText, repeat: true }], [["a1", "b1"], ["a2", "b2"]], {}, [a, b], across));
    expect(format).toEqual(expect.arrayContaining([`${TAG_FIELD}^FN8001^FS`, `^FO348,25${TEXT}^FN8101^FS`]));
    expect(full).toEqual(recall("^FN8001^FDTag: a1 / b1^FS", "^FN8101^FDTag: a2 / b2^FS"));
  });

  it("keeps a lone text on the slot of the variable and a lone QR code on its form slot", () => {
    const objects = [leaf("txt", "text", "«a»"), leaf("qr", "qrcode", "«a»", {}, 100), leaf("mix", "text", "ID: «a»", {}, 400)];
    const [format, first] = blocksOf(batch(objects, [["x1", ""]]));
    expect(format).toEqual(expect.arrayContaining([`${TAG_FIELD}^FN1^FS`, "^FO20,100^BY,,10^BQN,2,4^FN2001^FS", `^FO20,405${TEXT}^FN8001^FS`]));
    expect(first).toEqual(recall("^FN1^FDx1^FS", "^FN8001^FDID: x1^FS", "^FN2001^FDQA,x1^FS"));
  });

  it("leaves the QR code on the slot of the variable beside a mixed field", () => {
    const [format, first] = blocksOf(batch([leaf("qr", "qrcode", "«a»"), leaf("mix", "text", "ID: «a»", {}, 400)], [["x1", ""]]));
    expect(format).toEqual(expect.arrayContaining(["^FO20,20^BY,,10^BQN,2,4^FN1^FS", `^FO20,405${TEXT}^FN8001^FS`]));
    expect(first).toEqual(recall("^FN1^FDQA,x1^FS", "^FN8001^FDID: x1^FS"));
  });

  it("takes the value of an unmapped variable from its default", () => {
    const [format, first] = blocksOf(generateBatchZpl(pageLabelConfig(label, {}), [tagText], [a, b], { headers: ["a"], rows: [["a1"]] }, { bindings: { a: "a" } }));
    expect(format).toContain(`${TAG_FIELD}^FN8001^FS`);
    expect(first).toEqual(recall("^FN8001^FDTag: a1 / b0^FS"));
  });

  it("keeps the origin the mixed field had where the origin follows the width of the data", () => {
    const turned = (content: string): LeafObject => leaf("turned", "text", content, { rotation: "I" }, 200, { x: 400 });
    const originOf = (content: string, variables: DesignVariable[]): string | undefined =>
      /\^FO\d+,\d+(?=\^A0I)/.exec(generateMultiPageZPL(label, [{ objects: [turned(content)] }], variables))?.[0];
    const origin = originOf("Tag: «a» / «b»", [a, b]);
    expect(origin).toBe("^FO140,165");
    expect(originOf("«a»", [{ ...a, defaultValue: "Tag: a0 / b0" }])).not.toBe(origin);
    expect(blocksOf(batch([turned("Tag: «a» / «b»")], [["a1", "b1"]]))[0]).toContain(`${origin}^A0I,30,0^FN8001^FS`);
  });

  it("gives the slot a free name where a variable of the design holds the name of the slot", () => {
    const held: DesignVariable = { id: "field_8001", name: "field_8001", fnNumber: 3, defaultValue: "own" };
    const [format, first] = blocksOf(batch([tagText, leaf("held", "text", "«field_8001»", {}, 100)], [["a1", "b1"]], {}, [a, b, held]));
    expect(format).toEqual(expect.arrayContaining([`${TAG_FIELD}^FN8001^FS`, `^FO20,105${TEXT}^FN3^FDown^FS`]));
    expect(first).toEqual(recall("^FN8001^FDTag: a1 / b1^FS"));
  });
});

describe("the data a composed field sends", () => {
  const sent = (object: LeafObject, rows: string[][], variables: DesignVariable[] = [a, b]): string[] =>
    blocksOf(batch([object], rows, {}, variables)).slice(1).map((block) => block[1] ?? "");
  const loneBound = (object: LeafObject, finished: string): string =>
    (blocksOf(batch([{ ...object, props: { ...object.props, content: "«a»" } } as LeafObject], [[finished, ""]]))[1]?.[1] ?? "").replace("^FN1", "^FN8001");

  it("equals a lone bound GS1-128 that holds the finished element string", () => {
    const gs1 = leaf("gs1", "code128", "(01)«a»(10)«b»", { gs1: true });
    expect(sent(gs1, [["09501101530003", "AB>C"]])).toEqual(["^FN8001^FD(01)09501101530003(10)AB>0C^FS"]);
    expect(sent(gs1, [["09501101530003", "AB>C"]])).toEqual([loneBound(gs1, "(01)09501101530003(10)AB>C")]);
  });

  it("keeps the separator a GS1 template writes behind a value that may be short", () => {
    const price = leaf("price", "code128", "8005«a»10ABC", { gs1: true });
    expect(sent(price, [["000365", ""], ["12", ""], ["", ""]])).toEqual(["^FN8001^FD(8005)000365>8(10)ABC^FS", "^FN8001^FD(8005)12>8(10)ABC^FS", "^FN8001^FD(8005)>8(10)ABC^FS"]);
  });

  it("writes a line break of the field as a break and a backslash sequence as text", () => {
    // Measured as M3: the printer reads the escapes of a ^FB field in merged data too.
    const fb = leaf("fb", "text", "x\\&y «a»\nz", { blockWidth: 300, blockLines: 3 });
    expect(sent(fb, [["p\\&q", ""]])).toEqual(["^FN8001^FDx\\\\&y p\\\\&q\\&z^FS"]);
    expect(sent(fb, [["p\\&q", ""]])).toEqual([loneBound(fb, "x\\&y p\\&q\nz")]);
  });

  it("writes a value into a ^TB field with the escape of the block", () => {
    const tb = leaf("tb", "text", "x «a»", { textMode: "tb", blockWidth: 300, blockHeight: 60 });
    expect(sent(tb, [["p<q", ""]])).toEqual(["^FN8001^FDx p<<>q^FS"]);
    expect(sent(tb, [["p<q", ""]])).toEqual([loneBound(tb, "x p<q")]);
  });

  it("keeps a control key a value spells out as text, and writes one of the field as its byte", () => {
    const dm = leaf("dm", "datamatrix", "x«ctrl:TAB»«a»");
    expect(sent(dm, [["p«ctrl:GS»q", ""]])).toEqual(["^FN8001^FH_^FDx_09p«ctrl:GS»q^FS"]);
  });

  it("writes the value as bytes where a lone bind of the variable writes bytes", () => {
    const objects = [leaf("dm", "datamatrix", "«a»"), leaf("mix", "datamatrix", "x«a»y", {}, 300)];
    expect(blocksOf(batch(objects, [["p«ctrl:GS»q", ""]]))[1]).toEqual(recall("^FN1^FH_^FDp_1Dq^FS", "^FN8001^FH_^FDxp_1Dqy^FS"));
  });

  it("escapes a Code 128 value and a part of the field each on its own", () => {
    const bc = leaf("bc", "code128", "A>«a»");
    expect(sent(bc, [["5>", ""]])).toEqual(["^FN8001^FDA>05>0^FS"]);
  });

  it("sends UPC-E data unshaped, while a lone bind shapes its value", () => {
    const upce = leaf("upce", "upce", "01«a»");
    expect(sent(upce, [["2345", ""]])).toEqual(["^FN8001^FD012345^FS"]);
    expect(loneBound(upce, "012345")).toBe("^FN8001^FD0012345^FS");
  });

  const MIXED: readonly [LeafType, object, string, string, string][] = [
    ["text", {}, "ID «a»-7", "AB", "ID AB-7"],
    ["text", { blockWidth: 300, blockLines: 2 }, "ID «a»-7", "AB", "ID AB-7"],
    ["text", { textMode: "tb", blockWidth: 300, blockHeight: 60 }, "ID «a»-7", "AB", "ID AB-7"],
    ["code128", {}, "ID«a»-7", "AB>C", "IDAB>C-7"],
    ["code128", { mode: "A" }, "ID«a»-7", "AB", "IDAB-7"],
    ["code128", { gs1: true }, "(01)«a»(10)L7", "09501101530003", "(01)09501101530003(10)L7"],
    ["qrcode", {}, "ID «a»-7", "AB", "ID AB-7"],
    ["qrcode", { errorCorrection: "H" }, "ID «a»-7", "AB", "ID AB-7"],
    ["datamatrix", {}, "ID «a»-7", "AB", "ID AB-7"],
    ["datamatrix", { gs1: true }, "(01)«a»(10)L7", "09501101530003", "(01)09501101530003(10)L7"],
    ["gs1databar", { symbology: 6 }, "(01)«a»(10)L7", "09501101530003", "(01)09501101530003(10)L7"],
    ["gs1databar", {}, "0950110«a»", "153000", "0950110153000"],
    ["pdf417", {}, "ID «a»-7", "AB", "ID AB-7"],
    ["aztec", {}, "ID «a»-7", "AB", "ID AB-7"],
    ["micropdf417", {}, "ID «a»-7", "AB", "ID AB-7"],
    ["maxicode", {}, "ID «a»-7", "AB", "ID AB-7"],
    ["codablock", {}, "ID «a»-7", "AB", "ID AB-7"],
    ["code49", {}, "ID «a»-7", "AB", "ID AB-7"],
    ["code39", {}, "ID«a»-7", "AB", "IDAB-7"],
    ["code93", {}, "ID«a»-7", "AB", "IDAB-7"],
    ["logmars", {}, "ID«a»-7", "AB", "IDAB-7"],
    ["tlc39", {}, "12«a»6", "345", "123456"],
    ["codabar", {}, "A12«a»6A", "345", "A123456A"],
    ["ean13", {}, "4006«a»3393", "3813", "400638133393"],
    ["ean8", {}, "40«a»33", "063", "4006333"],
    ["upca", {}, "0360«a»145", "0029", "03600029145"],
    ["upcEanExtension", {}, "1«a»", "2", "12"],
    ["interleaved2of5", {}, "12«a»78", "3456", "12345678"],
    ["standard2of5", {}, "12«a»78", "3456", "12345678"],
    ["industrial2of5", {}, "12«a»78", "3456", "12345678"],
    ["code11", {}, "12«a»78", "3456", "12345678"],
    ["msi", {}, "12«a»78", "3456", "12345678"],
    ["plessey", {}, "12«a»78", "3456", "12345678"],
    ["postal", {}, "12«a»", "345", "12345"],
    ["planet", {}, "12345«a»", "678901", "12345678901"],
  ];

  it("covers every type that binds a variable but UPC-E", () => {
    const bindable = (Object.keys(ObjectRegistry) as LeafType[]).filter((type) => ObjectRegistry[type].bindable === true);
    expect([...new Set(MIXED.map(([type]) => type)), "upce"].sort()).toEqual([...bindable].sort());
  });

  it.each(MIXED)("of a mixed %s %j equals the data of a lone bind that holds the finished content", (type, extra, content, value, finished) => {
    const mixed = leaf("mixed", type, content, extra);
    const [format, first] = blocksOf(batch([mixed], [[value, ""]]));
    expect(format?.join("\n")).not.toContain("^FE");
    expect(format?.some((line) => line.endsWith("^FN8001^FS"))).toBe(true);
    expect(first).toEqual(recall(loneBound(mixed, finished)));
  });
});

describe("a mixed field a batch that stores its format leaves on ^FE", () => {
  const embedded = `${TAG_FIELD}^FE#^FDTag: #1# / #2#^FS`;

  it("is a field with a clock", () => {
    const [format, first] = blocksOf(batch([leaf("clock", "text", "«a» «clock:Y»")], [["a1", "b1"]]));
    expect(format).toContain(`${TAG_FIELD}^FC%,{,#^FE#^FD#1# %Y^FS`);
    expect(first).toEqual(recall("^FN1^FDa1^FS"));
  });

  it("is a field that reads a variable with a prompt", () => {
    const [format, first] = blocksOf(batch([tagText], [["a1", "b1"]], {}, [{ ...a, prompt: "Enter a" }, b]));
    expect(format).toEqual(expect.arrayContaining(['^FO32000,32000^FN1"Enter a"^FS', embedded]));
    expect(first).toEqual(recall("^FN1^FDa1^FS", "^FN2^FDb1^FS"));
  });

  it("is a field that reads a slot ^HV names", () => {
    const [format, first] = blocksOf(batch([tagText], [["a1", "b1"]], { hostCommands: ["^HV2,8,,,"] }));
    expect(format).toEqual(expect.arrayContaining([embedded, "^HV2,8,,,"]));
    expect(first).toEqual(recall("^FN1^FDa1^FS", "^FN2^FDb1^FS"));
  });

  it("is a counter", () => {
    const [format] = blocksOf(batch([leaf("sn", "text", "N«a»001", { serial: { increment: 1, zplMode: "SN" } })], [["a1", "b1"]]));
    expect(format?.join("\n")).toContain("^SN");
    expect(format?.join("\n")).not.toMatch(/\^FN8\d{3}/);
  });

  it("is a rotated QR code", () => {
    const [format] = blocksOf(batch([leaf("qr", "qrcode", "ID «a»", { rotation: "R" })], [["a1", "b1"]]));
    expect(format?.join("\n")).toContain("^GFA");
    expect(format?.join("\n")).not.toMatch(/\^FN8\d{3}/);
  });

  it("is a rotated QR code with no data until a print fills it", () => {
    const empty = [{ ...a, defaultValue: "" }, { ...b, defaultValue: "" }];
    const [format, first] = blocksOf(batch([leaf("qr", "qrcode", "«a»«b»", { rotation: "R" })], [["a1", "b1"]], {}, empty));
    expect(format).toContain("^FO20,20^BY,,10^BQN,2,4^FE#^FDQA,#1##2#^FS");
    expect(first).toEqual(recall("^FN1^FDa1^FS", "^FN2^FDb1^FS"));
  });

  it("is a rotated QR code with no data, which takes no slot from the field beside it", () => {
    const empty = [{ ...a, defaultValue: "" }, { ...b, defaultValue: "" }];
    const [format, first] = blocksOf(batch([leaf("qr", "qrcode", "«a»«b»", { rotation: "R" }), leaf("mix", "text", "Tag: «a» / «b»", {}, 400)], [["a1", "b1"]], {}, empty));
    expect(format).toContain("^FO20,20^BY,,10^BQN,2,4^FE#^FDQA,#1##2#^FS");
    expect(format).toContain(`^FO20,405${TEXT}^FN8001^FS`);
    expect(first).toEqual(recall("^FN1^FDa1^FS", "^FN2^FDb1^FS", "^FN8001^FDTag: a1 / b1^FS"));
  });

  it("is a field whose data leaves no character free, which prints its markers as typed while the batch composes the field beside it", () => {
    const crowded = leaf("crowded", "text", `${CROWDED} «a»`, {}, 100);
    const literal = `^FO20,105${TEXT}^FD${CROWDED} «a»^FS`;
    const [format, first] = blocksOf(batch([tagText, crowded], [["a1", "b1"]]));
    expect(format).toEqual(expect.arrayContaining([`${TAG_FIELD}^FN8001^FS`, literal]));
    expect(first).toEqual(recall("^FN8001^FDTag: a1 / b1^FS"));
    expect(generateMultiPageZPL(label, [{ objects: [tagText, crowded] }], [a, b]).split("\n")).toEqual(expect.arrayContaining([`${TAG_FIELD}^FE#^FDTag: #1# / #2#^FS`, literal]));
  });

  it.each<[string, number, LabelObject[], number]>([
    ["1 variable", 1, [], 99],
    ["60 variables", 60, [], 40],
    ["99 variables", 99, [], 3],
    ["a variable and a form slot of its own name", 1, [leaf("q", "qrcode", "«v0»", {}, 300, { comment: "TrackingCode" })], 98],
  ])("is every mixed field past the slots left free by %s", (_title, count, forms, mixed) => {
    const variables = Array.from({ length: count }, (_, i): DesignVariable => ({ id: `v${i}`, name: `v${i}`, fnNumber: i + 1, defaultValue: "" }));
    const plain = variables.map((v, i) => leaf(`p${i}`, "text", `«${v.name}»`, {}, 20 + i * 5));
    const many = Array.from({ length: mixed }, (_, i) => leaf(`m${i}`, "text", `${String(i).padStart(3, "0")} «v0»`, {}, 600 + i * 5));
    const dataset = { headers: variables.map((v) => v.name), rows: [variables.map(() => "r1"), variables.map(() => "r2")] };
    const job = generateBatchZpl(pageLabelConfig(label, {}), [...plain, ...forms, ...many], variables, dataset, { bindings: Object.fromEntries(variables.map((v) => [v.id, v.name])) });
    const [format = [], first = []] = blocksOf(job);
    const composed = COMPOSED_SLOTS - count - forms.length;
    expect(format.filter((line) => /\^FN8\d{3}\^FS$/.test(line))).toHaveLength(composed);
    expect(format.filter((line) => line.includes("^FE#")).map((line) => line.slice(line.indexOf("^FD")))).toEqual(
      many.slice(composed).map((_, i) => `^FD${String(composed + i).padStart(3, "0")} #1#^FS`),
    );
    expect(first.filter((line) => line.startsWith("^FN"))).toHaveLength(COMPOSED_SLOTS);
    if (composed > 0) expect(first).toContain(`^FN${8000 + composed}^FD${String(composed - 1).padStart(3, "0")} r1^FS`);
    const imported = importZplText(job, 8);
    expect(imported.pages).toHaveLength(1);
    expect(imported.batch?.dataset.rows).toHaveLength(2);
    expect(imported.variables).toHaveLength(COMPOSED_SLOTS);
  });

  it.each<[string, number, number, number]>([
    ["2 labels with 48 mixed fields each", 2, 48, 48],
    ["2 labels with 49 mixed fields each", 2, 49, 48],
    ["2 labels with 50 mixed fields each", 2, 50, 48],
    ["3 labels with 49 mixed fields each", 3, 49, 32],
  ])("is on every label of a row of %s the same field past the slots one design holds", (_title, count, mixed, composed) => {
    const row = { widthMm: 60, heightMm: 150, dpmm: 8, labelsAcross: { count, gapMm: 2, separate: true } };
    const v0: DesignVariable = { id: "v0", name: "v0", fnNumber: 1, defaultValue: "" };
    const literals = Array.from({ length: mixed }, (_, i) => String(i).padStart(3, "0"));
    const objects = [leaf("p", "text", "«v0»", {}, 20, { repeat: true }), ...literals.map((literal, i) => leaf(`m${i}`, "text", `${literal} «v0»`, {}, 400 + i * 3, { repeat: true }))];
    const dataset = { headers: ["v0"], rows: Array.from({ length: 2 * count }, (_, i) => [`r${i}`]) };
    const job = generateBatchZpl(pageLabelConfig(row, {}), objects, [v0], dataset, { bindings: { v0: "v0" } });
    const [format = []] = blocksOf(job);
    expect(format.filter((line) => /\^FN8\d{3}\^FS$/.test(line))).toHaveLength(composed * count);
    const onFe = format.filter((line) => line.includes("^FE#")).map((line) => line.slice(line.indexOf("^FD") + 3, line.indexOf(" #")));
    expect(onFe.sort()).toEqual(literals.slice(composed).flatMap((literal) => Array.from({ length: count }, () => literal)));
    const imported = importZplText(job, 8);
    expect(imported.pages).toHaveLength(1);
    expect(imported.batch?.dataset.rows).toHaveLength(2);
    expect(imported.report.findings.filter((f) => f.kind === "partial")).toEqual([]);
  });

  it("gives the same field on every label where the slots of the labels sort its data another way", () => {
    const row = { widthMm: 60, heightMm: 150, dpmm: 8, labelsAcross: { count: 2, gapMm: 2, separate: true } };
    const nine: DesignVariable = { id: "nine", name: "nine", fnNumber: 9, defaultValue: "" };
    const ten: DesignVariable = { id: "ten", name: "ten", fnNumber: 10, defaultValue: "" };
    const first = Array.from({ length: 46 }, (_, i) => leaf(`m${i}`, "text", `!${String(i).padStart(2, "0")} «nine»`, {}, 400 + i * 3, { repeat: true }));
    const objects = [...first, leaf("n", "text", "«nine» x", {}, 20, { repeat: true }), leaf("t", "text", "«ten» x", {}, 60, { repeat: true })];
    const job = generateBatchZpl(pageLabelConfig(row, {}), objects, [nine, ten], { headers: ["nine", "ten"], rows: [["a", "b"], ["c", "d"]] }, { bindings: { nine: "nine", ten: "ten" } });
    const [format = []] = blocksOf(job);
    expect(format.filter((line) => line.includes("^FE#")).map((line) => line.slice(line.indexOf("^FD")))).toEqual(["^FD#9# x^FS", "^FD#109# x^FS"]);
  });
});

describe("a mixed field outside a batch that stores its format under its own path", () => {
  const inline = `${TAG_FIELD}^FE#^FDTag: #1# / #2#^FS`;
  const across = { widthMm: 80, heightMm: 150, dpmm: 8, labelsAcross: { count: 2, gapMm: 2, separate: true } };

  it("keeps its ^FE in the document export and in the format of the setup script", () => {
    expect(generateMultiPageZPL(label, [{ objects: [tagText] }], [a, b]).split("\n")).toEqual(expect.arrayContaining(["^FO32000,32000^FN1^FDa0^FS", "^FO32000,32000^FN2^FDb0^FS", inline]));
    expect(generateStoredFormatBlock(pageLabelConfig(label, { storedFormatPath: "E:LBL.ZPL" }), [tagText], [a, b]).split("\n")).toContain(inline);
  });

  it("is recalled slot by slot where the printer holds the format", () => {
    const held = { storedFormatPath: "E:LBL.ZPL", storedFormatDelivery: "printer" } as const;
    expect(batch([tagText], [["a1", ""]], held)).toBe("^XA\n^XFE:LBL.ZPL\n^FN1^FDa1^FS\n^FN2^FD^FS\n^XZ");
  });

  it("keeps its ^FE in a format the batch stores under a path the page names, so a later recall fills the slots of the variables", () => {
    const named = { storedFormatPath: "E:LBL.ZPL" } as const;
    const [format, first] = blocksOf(batch([tagText], [["a1", ""]], named));
    expect(format).toEqual(expect.arrayContaining(["^DFE:LBL.ZPL", "^FO32000,32000^FN1^FS", "^FO32000,32000^FN2^FS", inline]));
    expect(format?.join("\n")).not.toMatch(/\^FN8\d{3}/);
    expect(first).toEqual(["^XFE:LBL.ZPL", "^FN1^FDa1^FS", "^FN2^FD^FS", "^XZ"]);
    expect(batch([tagText], [["a9", "b9"]], { ...named, storedFormatDelivery: "printer" })).toBe("^XA\n^XFE:LBL.ZPL\n^FN1^FDa9^FS\n^FN2^FDb9^FS\n^XZ");
    expect(storedFormatSlotVariables(pageLabelConfig(label, named), [tagText], [a, b]).map((v) => v.fnNumber)).toEqual([1, 2]);
  });

  it("composes under the path of the batch where ^XF cannot recall the name the page gives", () => {
    const [format, first] = blocksOf(batch([tagText], [["a1", ""]], { storedFormatPath: "E:LONGFORMAT.ZPL" }));
    expect(format).toEqual(expect.arrayContaining(["^DFR:LBL.ZPL", `${TAG_FIELD}^FN8001^FS`]));
    expect(first).toEqual(recall("^FN8001^FDTag: a1 / ^FS"));
  });

  it.each([
    ["the printer holds", { storedFormatPath: "E:LBL.ZPL", storedFormatDelivery: "printer" }],
    ["the batch stores under a path the page names", { storedFormatPath: "E:LBL.ZPL" }],
  ] as const)("is composed in a short row of labels across where %s the format", (_way, page) => {
    const short = blocksOf(batch([{ ...tagText, repeat: true }], [["a1", "b1"], ["a2", "b2"], ["a3", ""]], page, [a, b], across)).at(-1);
    expect(short).toContain(`${TAG_FIELD}^FDTag: a3 / ^FS`);
    expect(short?.join("\n")).not.toMatch(/\^FE|\^FN/);
  });
});

describe("a short row of labels across carries the data of a mixed field itself", () => {
  const row = (count: number) => ({ widthMm: 60, heightMm: 150, dpmm: 8, labelsAcross: { count, gapMm: 2, separate: true } });
  const v0: DesignVariable = { id: "v0", name: "v0", fnNumber: 1, defaultValue: "" };
  const lone = leaf("p", "text", "«v0»", {}, 20, { repeat: true });
  const mixedText = leaf("m", "text", "L000 «v0»", {}, 400, { repeat: true });
  const job = (objects: LabelObject[], values: string[], count = 2, page: Parameters<typeof pageLabelConfig>[1] = {}): string =>
    generateBatchZpl(pageLabelConfig(row(count), page), objects, [v0], { headers: ["v0"], rows: values.map((value) => [value]) }, { bindings: { v0: "v0" } });

  it("writes the finished text in a plain ^FD, equal to the block of a field of that fixed text", () => {
    const blocks = blocksOf(job([lone, mixedText], ["v00", "v01", "v02"]));
    const short = blocks.at(-1) ?? [];
    expect(short.join("\n")).not.toMatch(/\^FN8\d{3}|\^FE/);
    expect(short).toContain(`^FO20,405${TEXT}^FDL000 v02^FS`);
    const fixed = generateZPL(row(2), [leaf("p", "text", "«v0»"), leaf("m", "text", "L000 v02", {}, 400)], [{ ...v0, defaultValue: "v02" }]);
    expect(["^XA", ...short].join("\n")).toBe(fixed);
    expect(blocks.slice(0, 2)).toEqual(blocksOf(job([lone, mixedText], ["v00", "v01"])));
  });

  it("writes the finished text where the first print of the job is the short one", () => {
    const short = blocksOf(job([lone, mixedText], ["v00"])).at(-1) ?? [];
    expect(short).toContain(`^FO20,405${TEXT}^FDL000 v00^FS`);
    expect(short.join("\n")).not.toMatch(/\^FN8\d{3}|\^FE/);
  });

  it("writes the finished text of two fields that share no embed character", () => {
    const first = leaf("m1", "text", "@|%&?! «v0»", {}, 400, { repeat: true });
    const second = leaf("m2", "text", "#|%&?! «v0»", {}, 500, { repeat: true });
    const short = blocksOf(job([first, second], ["v00", "v01", "v02"])).at(-1) ?? [];
    expect(short).toEqual(expect.arrayContaining([`^FO20,405${TEXT}^FD@|%&?! v02^FS`, `^FO20,505${TEXT}^FD#|%&?! v02^FS`]));
  });

  it("writes the fixed text of the field where the value is empty", () => {
    const short = blocksOf(job([lone, mixedText], ["v00", "v01", ""])).at(-1) ?? [];
    expect(short).toContain(`^FO20,405${TEXT}^FDL000 ^FS`);
    expect(short.join("\n")).not.toMatch(/\^FN8\d{3}|\^FE/);
  });

  it.each<[string, LeafObject, string]>([
    ["text", mixedText, "v02"],
    ["QR code", leaf("m", "qrcode", "ID «v0»", {}, 400, { repeat: true }), "v02"],
    ["GS1-128", leaf("m", "code128", "(01)«v0»(10)L>7", { gs1: true }, 400, { repeat: true }), "34"],
    ["UPC-E", leaf("m", "upce", "12«v0»", {}, 400, { repeat: true }), "34"],
  ])("keeps a mixed %s on the slot ^HV names, with the data the recall of a full row sends", (_type, mixed, value) => {
    const page = pageLabelConfig(row(2), { hostCommands: ["^HV8001,8,,,"] });
    const zpl = generateBatchZpl(page, [lone, mixed], [v0], { headers: ["v0"], rows: [[value], [value], [value]] }, { bindings: { v0: "v0" } });
    const [, full = [], short = []] = blocksOf(zpl);
    const recalled = full.find((line) => line.startsWith("^FN8001")) ?? "";
    expect(recalled).toMatch(/^\^FN8001(\^FH_)?\^FD.+\^FS$/);
    expect(short.filter((line) => line.endsWith(recalled))).toHaveLength(1);
    expect(short).toContain("^HV8001,8,,,");
  });

  it.each([
    ["take two slots in the format and equal data in the short row", "1", "123456", 2],
    ["share a slot in the format and take other data each in the short row", "123456", "1", 1],
  ])("declares the slot ^HV names once where two fields %s", (_case, defaultValue, last, slots) => {
    const fields = ["8005«v0»10123", "(8005)«v0»(10)123"].map((content, i) => leaf(`g${i}`, "code128", content, { gs1: true }, 400 + i * 200, { repeat: true }));
    const page = pageLabelConfig(row(2), { hostCommands: ["^HV8001,8,,,"] });
    const zpl = generateBatchZpl(page, fields, [{ ...v0, defaultValue }], { headers: ["v0"], rows: [[defaultValue], [defaultValue], [last]] }, { bindings: { v0: "v0" } });
    const [format = [], , short = []] = blocksOf(zpl);
    expect(new Set(format.flatMap((line) => /\^FN80\d\d/.exec(line) ?? []))).toHaveLength(slots);
    const declared = format.filter((line) => line.includes("^FN8001")).map((line) => line.slice(0, line.indexOf("^FN")));
    const kept = short.filter((line) => /\^FN8\d{3}/.test(line));
    expect(kept.map((line) => /\^FN\d+/.exec(line)?.[0])).toEqual(["^FN8001"]);
    expect(declared).toContain(kept[0]?.slice(0, kept[0].indexOf("^FN")));
    expect(short.filter((line) => line.includes("^BC") && line.includes("^FD") && !line.includes("^FE"))).toHaveLength(2);
  });

  it.each<[string, LeafObject, string]>([
    ["Code 128", leaf("m", "code128", "A>«v0»", {}, 400, { repeat: true }), "5>"],
    ["GS1-128", leaf("m", "code128", "(01)«v0»(10)L>7", { gs1: true }, 400, { repeat: true }), "09501101530003"],
    ["text that needs ^FH", mixedText, "a~b"],
  ])("writes the data of a mixed %s once, as the recall of a full row sends it", (_type, mixed, value) => {
    const [, full = [], short = []] = blocksOf(job([lone, mixed], [value, value, value]));
    const recalled = full.find((line) => line.startsWith("^FN8001")) ?? "";
    expect(recalled).toMatch(/^\^FN8001(\^FH_)?\^FD.+\^FS$/);
    expect(short.filter((line) => line.endsWith(recalled.slice("^FN8001".length)))).toHaveLength(1);
    expect(short.join("\n")).not.toMatch(/\^FN8\d{3}|\^FE/);
  });

  it.each([
    [33, 2],
    [47, 2],
    [49, 2],
    [19, 3],
  ])("loses a new design no slot to %i mixed fields on %i labels, and adds at most a variable for each lone field of the short page", (mixed, count) => {
    const many = Array.from({ length: mixed }, (_, i) => leaf(`m${i}`, "text", `L${String(i).padStart(3, "0")} «v0»`, {}, 400 + i * 3, { repeat: true }));
    const values = Array.from({ length: 2 * count - 1 }, (_, i) => `r${i}`);
    const withShort = importZplText(job([lone, ...many], values, count), 8);
    const fullOnly = importZplText(job([lone, ...many], values.slice(0, count), count), 8);
    const lost = (imported: typeof withShort): number => imported.report.findings.filter((f) => f.kind === "fnDefaultDropped" || (f.kind === "partial" && f.loss === "fnSlotsTaken")).length;
    expect(lost(withShort)).toBe(0);
    expect(withShort.variables.length - fullOnly.variables.length).toBeLessThanOrEqual(count - 1);
  });

  describe("with more mixed fields on a label than a design has slots", () => {
    const pad = (i: number): string => String(i).padStart(3, "0");
    const texts = Array.from({ length: 105 }, (_, i) => leaf(`m${i}`, "text", `L${pad(i)} «v0»`, {}, 400 + i * 3, { repeat: true }));

    it("writes every mixed field of the short row in a plain ^FD, with the fixed text where the value is empty", () => {
      const short = blocksOf(job([lone, ...texts], ["r0", "r1", "r2", "r3", ""], 3)).at(-1) ?? [];
      expect(short.join("\n")).not.toMatch(/\^FN\d{4}|\^FE/);
      const sent = short.filter((line) => line.includes("^FDL")).map((line) => line.slice(line.indexOf("^FD")));
      expect(sent.sort()).toEqual(texts.flatMap((_, i) => [`^FDL${pad(i)} ^FS`, `^FDL${pad(i)} r3^FS`]));
    });

    it("gives every field the data of its own label and record with Code 128 fields and text fields past the slots", () => {
      const fields = texts.map((text, i) => (i < 10 ? text : leaf(`m${i}`, "code128", `L${pad(i)}>«v0»`, {}, 400 + i * 3, { repeat: true })));
      const short = blocksOf(job([lone, ...fields], ["r0", "r1", "r2", "r3", "r4"], 3)).at(-1) ?? [];
      expect(short.join("\n")).not.toMatch(/\^FN\d{4}|\^FE/);
      const placed = short.flatMap((line) => {
        const field = /^\^FO(\d+),.*\^FD(L\d{3}.*)\^FS$/.exec(line);
        return field ? [{ x: Number(field[1]), data: field[2] }] : [];
      });
      const [first, second] = [...new Set(placed.map(({ x }) => x))].sort((a, b) => a - b);
      const dataOn = (value: string): string[] => fields.map((_, i) => (i < 10 ? `L${pad(i)} ${value}` : `L${pad(i)}>0${value}`));
      expect(placed).toHaveLength(2 * fields.length);
      expect(placed.filter(({ x }) => x === first).map(({ data }) => data).sort()).toEqual(dataOn("r3"));
      expect(placed.filter(({ x }) => x === second).map(({ data }) => data).sort()).toEqual(dataOn("r4"));
    });

    it("declares the slot ^HV names once, on the field the format has it on", () => {
      const [format = [], , short = []] = blocksOf(job([lone, ...texts], ["r0", "r1", "r2", "r3", "r4"], 3, { hostCommands: ["^HV8101,8,,,"] }));
      const declared = format.find((line) => line.endsWith("^FN8101^FS")) ?? "";
      expect(declared).toContain("^FO");
      expect(short.filter((line) => line.includes("^FN8101"))).toEqual([declared.replace("^FS", "^FDL000 r4^FS")]);
    });

    it("declares no slot where ^HV names one the format left out", () => {
      const blocks = blocksOf(job([lone, ...texts], ["r0", "r1", "r2", "r3", "r4"], 3, { hostCommands: ["^HV8033,8,,,"] }));
      expect(blocks).toHaveLength(3);
      const [format = [], , short = []] = blocks;
      expect(format.join("\n")).not.toContain("^FN8033");
      expect(short.join("\n")).not.toMatch(/\^FN\d{4}|\^FE/);
    });

    it.each(["field_8001", "field_8100", "field_10001"])("leaves the marker «%s» that no variable has as typed", (name) => {
      const typed = leaf("typed", "text", `«${name}»`, {}, 60, { repeat: true });
      const lines = job([lone, typed, ...texts], ["r0", "r1", "r2", "r3", "r4"], 3).split("\n").filter((line) => /^\^FO\d+,65\^/.test(line));
      expect(lines).toHaveLength(5);
      expect(lines.filter((line) => line.endsWith(`^FD«${name}»^FS`))).toHaveLength(5);
    });

    it("leaves the full rows of the job on ^FE past the slots", () => {
      const values = ["r0", "r1", "r2", "r3", ""];
      const blocks = blocksOf(job([lone, ...texts], values, 3));
      expect(blocks.slice(0, 2)).toEqual(blocksOf(job([lone, ...texts], values.slice(0, 3), 3)));
      const [format = []] = blocks;
      expect(format.filter((line) => /\^FN8\d{3}\^FS$/.test(line))).toHaveLength(3 * 32);
      expect(format.filter((line) => line.includes("^FE#"))).toHaveLength(3 * (texts.length - 32));
    });
  });
});

describe("a marker a field types without a variable of that name", () => {
  it("stays as typed beside a composed field whose variable would take the name", () => {
    const [format] = blocksOf(batch([leaf("typed", "text", "«field_8001»", {}, 60), tagText], [["a1", "b1"]]));
    expect(format).toContain(`^FO20,65${TEXT}^FD«field_8001»^FS`);
    expect(format).toContain(`${TAG_FIELD}^FN8001^FS`);
  });

  it("stays as typed beside a form slot whose variable would take the name", () => {
    const [format] = blocksOf(batch([leaf("typed", "text", "«a~form1»", {}, 60), leaf("txt", "text", "«a»"), leaf("qr", "qrcode", "«a»", {}, 100)], [["a1", "b1"]]));
    expect(format).toContain(`^FO20,65${TEXT}^FH_^FD«a_7Eform1»^FS`);
    expect(format).toContain("^FO20,100^BY,,10^BQN,2,4^FN2001^FS");
  });
});
