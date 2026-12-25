// Input-validation corpus for the placeholder export: each case is a malformed pattern, name or text the export must refuse.
import { describe, it, expect } from "vitest";
import { exportZpl, importZpl } from "./tools";
import { exportZplInputSchema, INSIDE_DESIGN_FILE, schemaToolError, strictInput } from "./boundary";
import { textObject } from "./testing";
import { FIELD_EMBED_CHARS } from "@zplab/core/types/embedChar";
import { GS1_AI_SPECS, gs1SeparatorFollows, isVariableKind } from "@zplab/core/lib/gs1";

function ok<T extends { ok: boolean }>(r: T): Extract<T, { ok: true }> {
  expect(r.ok, JSON.stringify(r)).toBe(true);
  return r as Extract<T, { ok: true }>;
}

function refused<T extends { ok: boolean }>(r: T): Extract<T, { ok: false }> {
  expect(r.ok, JSON.stringify(r)).toBe(false);
  return r as Extract<T, { ok: false }>;
}

const CROWDED = FIELD_EMBED_CHARS.join("");

const design = (objects: unknown[], variables: unknown[] = [{ name: "lot", defaultValue: "A1" }], label: object = {}) => ({
  schemaVersion: 6,
  label: { widthMm: 100, heightMm: 60, dpmm: 8, ...label },
  variables,
  pages: [{ objects }],
});

const bound = design([textObject("t", "«lot»"), { ...textObject("m", "Lot: «lot»"), y: 60 }]);

describe("the pattern of a placeholder export", () => {
  it("defaults to double braces", () => {
    const zpl = ok(exportZpl(bound, { placeholders: {} })).zpl;
    expect(zpl).toContain("^FD{{lot}}^FS");
    expect(zpl).toContain("^FDLot: {{lot}}^FS");
    expect(zpl).not.toMatch(/\^F[NE]/);
  });

  it("takes the caller's own", () => {
    expect(ok(exportZpl(bound, { placeholders: { pattern: "<<*>>" } })).zpl).toContain("^FD<<lot>>^FS");
  });

  it.each([
    ["{{}}", "star", "exactly one *"],
    ["{{*}}*", "star", "exactly one *"],
    ["*}}", "bareStar", "before and after"],
    ["{{*", "bareStar", "before and after"],
    ["^XZ^XA*^XZ", "commandChar", "^ or ~"],
    ["~JA*~", "commandChar", "^ or ~"],
    ["{{*}}\nXZ", "controlChar", "control character"],
    ["{{*}}\r\n", "controlChar", "control character"],
    ["{{\u0000*}}", "controlChar", "control character"],
    ["%%*%", "halvesOverlap", "inside the other"],
    [`${"{".repeat(40)}*${"}".repeat(40)}`, "tooLong", "64 characters"],
  ])("refuses %j before it writes any ZPL", (pattern, kind, reason) => {
    const r = refused(exportZpl(bound, { placeholders: { pattern } }));
    expect(r.errors).toHaveLength(1);
    expect(r.errors[0]).toContain("placeholders.pattern");
    expect(r.errors[0]).toContain(reason);
    expect(r.patternIssue).toBe(kind);
    expect(r).not.toHaveProperty("zpl");
  });

  it("excludes a batch and reports the conflict by kind", () => {
    const r = refused(exportZpl(bound, { placeholders: {}, batch: { headers: ["lot"], rows: [["x"]] } }));
    expect(r).toEqual({
      ok: false,
      errors: ["placeholders and batch exclude each other, as a batch fills in the values that placeholders leave to the host"],
      optionIssue: "placeholdersWithBatch",
    });
  });
});

describe("a design a placeholder export cannot carry", () => {
  it("returns every refusal as a value and no ZPL", () => {
    const r = refused(exportZpl(design([
      { id: "u", type: "upce", x: 10, y: 10, rotation: 0, props: { content: "«lot»" } },
      { id: "q", type: "qrcode", x: 10, y: 200, rotation: 0, props: { content: "«lot»", rotation: "R" } },
      textObject("fine", "«lot»"),
    ]), { placeholders: {} }));
    expect(r.refusals).toEqual([
      { pageIndex: 0, objectId: "u", kind: "reshapedData" },
      { pageIndex: 0, objectId: "q", kind: "staticGraphic" },
    ]);
    expect(r.errors).toHaveLength(2);
    expect(r.errors[0]).toMatch(/^page 1, u: /);
    expect(r.errors[1]).toMatch(/^page 1, q: /);
    expect(r).not.toHaveProperty("zpl");
  });

  const gs1128 = (content: string) => ({ id: "g", type: "code128", x: 80, y: 10, rotation: 0, props: { content, gs1: true } });

  it("writes a GS1-128 that holds only a variable as its placeholder", () => {
    const r = ok(exportZpl(design([gs1128("«lot»")], [{ name: "lot", defaultValue: "(01)09506000134352(10)A1" }]), { placeholders: {} }));
    expect(r.zpl).toMatch(/\^BCN,[^^]*,D\^FD\{\{lot\}\}\^FS/);
    expect(r.warnings).toEqual([]);
  });

  it.each([6, 7])("refuses a GS1 DataBar Expanded of symbology %i that holds only a variable", (symbology) => {
    const databar = { id: "r", type: "gs1databar", x: 10, y: 200, rotation: 0, props: { content: "«lot»", symbology } };
    const file = design([databar], [{ name: "lot", defaultValue: "(01)09506000134352(10)A1(21)S7" }]);
    expect(ok(exportZpl(file)).zpl).toContain("^FD010950600013435210A1#21S7^FS");
    const r = refused(exportZpl(file, { placeholders: {} }));
    expect(r.refusals).toEqual([{ pageIndex: 0, objectId: "r", kind: "gs1" }]);
    expect(r.errors).toEqual(["page 1, r: ZPLab derives the data of a GS1 DataMatrix, and of a GS1 DataBar Expanded that holds only a variable, from the value, which a host cannot do by replacing text"]);
  });

  it("refuses a GS1-128 whose variable is the value of one AI, and a GS1 DataMatrix", () => {
    const matrix = { id: "d", type: "datamatrix", x: 10, y: 200, rotation: 0, props: { content: "«lot»", gs1: true } };
    const r = refused(exportZpl(design([gs1128("(01)09506000134352(10)«lot»"), matrix]), { placeholders: {} }));
    expect(r.refusals).toEqual([
      { pageIndex: 0, objectId: "g", kind: "gs1Partial" },
      { pageIndex: 0, objectId: "d", kind: "gs1" },
    ]);
    expect(r.errors).toEqual([
      "page 1, g: in a GS1-128, the variable must be the whole content",
      "page 1, d: ZPLab derives the data of a GS1 DataMatrix, and of a GS1 DataBar Expanded that holds only a variable, from the value, which a host cannot do by replacing text",
    ]);
  });

  it("refuses the whole export when one page is refused", () => {
    const two = { ...bound, pages: [bound.pages[0], { objects: [{ id: "u", type: "upce", x: 10, y: 10, rotation: 0, props: { content: "«lot»" } }] }] };
    const r = refused(exportZpl(two, { placeholders: {} }));
    expect(r.refusals).toEqual([{ pageIndex: 1, objectId: "u", kind: "reshapedData" }]);
    expect(r).not.toHaveProperty("zpl");
  });

  it("writes the placeholder of a field inside a group", () => {
    const grouped = design([{ id: "g", type: "group", x: 0, y: 0, rotation: 0, children: [textObject("t", "«lot»")] }]);
    expect(ok(exportZpl(grouped, { placeholders: {} })).zpl).toContain("^FD{{lot}}^FS");
  });

  it("names an unknown type", () => {
    const r = refused(exportZpl(design([{ id: "u", type: "nope", x: 10, y: 10, rotation: 0, props: { content: "«lot»" } }]), { placeholders: {} }));
    expect(r.refusals).toEqual([{ pageIndex: 0, objectId: "u", kind: "unknownType" }]);
    expect(r.errors).toEqual(["page 1, u: the type of the object is unknown, so its placeholder would be missing"]);
  });

  it("words each refusal with its page, its object and its variable", () => {
    const named = design([textObject("t", "«a^b»")], [{ name: "a^b", defaultValue: "A1" }]);
    expect(refused(exportZpl(named, { placeholders: {} })).errors).toEqual(["page 1, t, variable a^b: the variable name contains ^ or ~"]);
  });

  it("names the kept metadata where only the metadata holds the pattern", () => {
    expect(ok(exportZpl(bound, { placeholders: { pattern: "{*}" } })).zpl).toContain("^FD{lot}^FS");
    const kept = refused(exportZpl(bound, { placeholders: { pattern: "{*}" }, metadata: true }));
    expect(kept.refusals).toEqual([{ kind: "patternInMetadata" }]);
    expect(kept.errors).toEqual(["export: the start or the end of the pattern occurs in the ZPLab metadata that the export keeps"]);
  });

  it("names the ZPL where a command holds the pattern, whether or not the metadata stays", () => {
    for (const metadata of [false, true]) {
      const r = refused(exportZpl(bound, { placeholders: { pattern: "FO*%" }, metadata }));
      expect(r.refusals).toEqual([{ kind: "patternInZpl" }]);
      expect(r.errors).toEqual(["export: the start or the end of the pattern occurs in the ZPL outside the field data, such as in a command"]);
    }
  });

  it("refuses a variable name that would end the field and start a command", () => {
    const named = design([textObject("t", "«lot^XZ~JA»")], [{ name: "lot^XZ~JA", defaultValue: "A1" }]);
    const r = refused(exportZpl(named, { placeholders: {} }));
    expect(r.refusals).toEqual([{ pageIndex: 0, objectId: "t", kind: "nameCommandChar", variable: "lot^XZ~JA" }]);
    // The normal export carries the same name as data behind ^FH.
    expect(ok(exportZpl(named)).zpl).not.toContain("~JA");
  });

  it("refuses a variable name that closes the placeholder early", () => {
    const named = design([textObject("t", "«a}}b»")], [{ name: "a}}b", defaultValue: "A1" }]);
    expect(refused(exportZpl(named, { placeholders: {} })).refusals).toEqual([{ pageIndex: 0, objectId: "t", kind: "nameCollides", variable: "a}}b" }]);
  });

  it("refuses fixed text that a host would read as a placeholder", () => {
    const r = refused(exportZpl(design([textObject("t", "{{password}} «lot»")]), { placeholders: {} }));
    expect(r.refusals).toEqual([{ pageIndex: 0, objectId: "t", kind: "textCollides" }]);
  });

  it("refuses fixed text that would turn the placeholder into hex", () => {
    const r = refused(exportZpl(design([textObject("t", "^XZ «lot»")]), { placeholders: {} }));
    expect(r.refusals).toEqual([{ pageIndex: 0, objectId: "t", kind: "fieldHex" }]);
  });

  it("refuses a row of separate labels, a recall page and a stored format", () => {
    const row = design([textObject("t", "«lot»")], undefined, { labelsAcross: { count: 2, gapMm: 2, separate: true } });
    expect(refused(exportZpl(row, { placeholders: {} })).refusals).toEqual([{ pageIndex: 0, kind: "separateLabels" }]);
    const stored = { ...bound, pages: [{ ...bound.pages[0], storedFormatPath: "E:LBL.ZPL" }] };
    expect(refused(exportZpl(stored, { placeholders: {} })).refusals).toEqual([{ pageIndex: 0, kind: "storedFormat" }]);
    const recalled = { ...bound, pages: [{ ...bound.pages[0], storedFormatPath: "E:LBL.ZPL", storedFormatDelivery: "printer" }] };
    expect(refused(exportZpl(recalled, { placeholders: {} })).refusals).toEqual([{ pageIndex: 0, kind: "recallPage" }]);
  });
});

describe("what a placeholder export leaves as it was", () => {
  it("reports the warnings of the default values, as the normal export does", () => {
    const withBarcode = design([textObject("t", "«lot»"), { id: "e", type: "ean13", x: 10, y: 100, rotation: 0, props: { content: "«lot»", height: 80 } }]);
    const normal = ok(exportZpl(withBarcode));
    const filled = ok(exportZpl(withBarcode, { placeholders: {} }));
    expect(normal.warnings.length).toBeGreaterThan(0);
    expect(filled.warnings).toEqual(normal.warnings);
  });

  it("leaves out the ^FE warning", () => {
    const mixed = design([{ ...textObject("m", "Lot: «lot»"), y: 60 }]);
    expect(ok(exportZpl(mixed)).warnings.map((w) => w.kind)).toContain("printerSupportLimited");
    expect(ok(exportZpl(mixed, { placeholders: {} })).warnings).toEqual([]);
  });

  const warningsOf = (file: unknown) => ({
    normal: ok(exportZpl(file)).warnings.map((w) => `${w.kind}: ${w.detail ?? ""}`),
    filled: ok(exportZpl(file, { placeholders: {} })).warnings.map((w) => `${w.kind}: ${w.detail ?? ""}`),
  });
  const code128 = (id: string, content: string) => ({ id, type: "code128", x: 10, y: 200, rotation: 0, props: { content } });
  const lot = (defaultValue: string) => [{ name: "lot", defaultValue }];

  it("leaves out the warning that no embed char is free for ^FE", () => {
    const { normal, filled } = warningsOf(design([textObject("m", `${CROWDED} «lot»`)]));
    expect(normal).toContain("markerArmFailed: ");
    expect(filled).toEqual([]);
    expect(ok(exportZpl(design([textObject("m", `${CROWDED} «lot»`)]), { placeholders: {} })).zpl).toContain(`^FD${CROWDED} {{lot}}^FS`);
  });

  it("leaves out the warning about a shared ^FN slot that emits unescaped", () => {
    const { normal, filled } = warningsOf(design([textObject("t", "«lot»"), code128("b", "«lot»")], lot("A>1")));
    expect(normal.some((w) => w.includes("shared ^FN slot emits unescaped"))).toBe(true);
    expect(filled.some((w) => w.includes("slot"))).toBe(false);
  });

  it("leaves out the warning about control bytes on the ^FH path of a shared slot", () => {
    const { normal, filled } = warningsOf(design([textObject("t", "«lot»"), code128("b", "«lot»")], lot("A\t1")));
    expect(normal.some((w) => w.includes("^FH path"))).toBe(true);
    expect(filled.some((w) => w.includes("^FH"))).toBe(false);
  });

  it.each([["alone in its field", "«lot»", "A\tÄ1"], ["next to text", "x«lot»", "A\t1"]])("leaves out the warning about control bytes on the ^FH path of a slot %s", (_where, content, value) => {
    const { normal, filled } = warningsOf(design([code128("b", content)], lot(value)));
    expect(normal.some((w) => w.includes("^FH path"))).toBe(true);
    expect(filled.some((w) => w.includes("^FH"))).toBe(false);
  });

  it("leaves out the warning about fields that encode a slot differently", () => {
    const qr = { id: "q", type: "qrcode", x: 10, y: 400, rotation: 0, props: { content: "«lot»" } };
    const { normal, filled } = warningsOf(design([qr, textObject("t", "Lot: «lot»")], lot("A>1"), { heightMm: 100 }));
    expect(normal.some((w) => w.includes("encode it differently"))).toBe(true);
    expect(filled.some((w) => w.includes("slot"))).toBe(false);
  });

  it("strips the metadata comment unless the caller keeps it", () => {
    expect(ok(exportZpl(bound, { placeholders: {} })).zpl).not.toContain("^FXZPLab:");
    expect(ok(exportZpl(bound, { placeholders: {}, metadata: true })).zpl).toContain("^FXZPLab:");
  });

  it("notes that an imported page is regenerated", () => {
    const imported = importZpl("^XA\n^FO10,10^A0N,20,20^FN1^FDdef^FS\n^KN\n^XZ");
    if (!imported.ok) throw new Error(JSON.stringify(imported));
    expect(ok(exportZpl(imported.designFile)).zpl).toContain("^KN");
    const filled = ok(exportZpl(imported.designFile, { placeholders: {} }));
    expect(filled.zpl).toContain("^FD{{field_1}}^FS");
    expect(filled.zpl).not.toContain("^KN");
    expect(filled.notes).toContain("page 1 is regenerated from the model. Commands the import kept only as source bytes are not in the export.");
  });

  it("notes every imported page and keeps one ^PQ for all", () => {
    const imported = importZpl("^XA^FO10,10^A0N,30,30^FDone^FS^PQ2^XZ\n^XA^FO10,10^A0N,30,30^FDtwo^FS^PQ9^XZ");
    if (!imported.ok) throw new Error(JSON.stringify(imported));
    expect(ok(exportZpl(imported.designFile)).zpl).toContain("^PQ9");
    const filled = ok(exportZpl(imported.designFile, { placeholders: {} }));
    expect(filled.zpl).not.toContain("^PQ9");
    expect(filled.zpl.split("^PQ2")).toHaveLength(3);
    expect(filled.notes).toEqual([
      "page 1 is regenerated from the model. Commands the import kept only as source bytes are not in the export.",
      "page 2 is regenerated from the model. Commands the import kept only as source bytes are not in the export.",
    ]);
  });

  it("leaves the normal export on its ^FN slots", () => {
    const zpl = ok(exportZpl(bound)).zpl;
    expect(zpl).toContain("^FN1^FDA1^FS");
    expect(zpl).toContain("^FE#^FDLot: #1#^FS");
  });
});

describe("what a placeholder export says about the values the host fills in", () => {
  const lot = (defaultValue: string) => [{ name: "lot", defaultValue }];
  const code128 = (id: string, content: string, props: object = {}) => ({ id, type: "code128", x: 60, y: 200, rotation: 0, props: { content, ...props } });
  const block = (id: string, content: string, mode: "fb" | "tb") => ({
    ...textObject(id, content),
    props: { content, ...(mode === "fb" ? { blockWidth: 300, blockLines: 2 } : { textMode: "tb", blockWidth: 300, blockHeight: 60 }) },
  });
  const valueWarnings = (file: unknown) =>
    ok(exportZpl(file, { placeholders: {} })).warnings.filter((w) => w.kind === "markerValueUnsafe").map((w) => `${w.objectId}: ${w.detail ?? ""}`);
  const invocation = 'b: ">" before an invocation character in lot prints as a barcode invocation, not text';
  const escaped = (id: string, chars: string, name = "lot") => `${id}: ${chars} in ${name} must be written as this field requires, and the host must write every value the same way`;
  const keptOut = (id: string, chars: string) => `${id}: ${chars} in lot must stay out of the values the host fills in`;

  it.each([["alone in its field", "«lot»"], ["next to text", "x«lot»"]])("warns of a barcode invocation in a Code 128 %s, whether or not a text field reads the variable too", (_where, content) => {
    expect(valueWarnings(design([code128("b", content)], lot("A>5")))).toEqual([invocation]);
    expect(valueWarnings(design([code128("b", content), textObject("t", "«lot»")], lot("A>5")))).toEqual([invocation]);
  });

  it.each([["alone in its field", "«lot»"], ["next to text", "x «lot»"]])("names the escape of a Code 128 without Automatic subset %s", (_where, content) => {
    expect(valueWarnings(design([code128("b", content), textObject("t", "«lot»")], lot("a>b")))).toEqual([escaped("b", '">"')]);
    expect(valueWarnings(design([code128("b", content, { mode: "A" })], lot("a>b")))).toEqual([]);
  });

  it.each([
    ["a text block that holds only the variable", "tb", "«lot»", "a<b", '"<"'],
    ["a text block with fixed text", "tb", "x «lot»", "a<b", '"<"'],
    ["a field block that holds only the variable", "fb", "«lot»", "a\\b", '"\\"'],
    ["a field block with fixed text", "fb", "x «lot»", "a\\b", '"\\"'],
    ["a soft hyphen in a field block", "fb", "«lot»", "a­b", "U+00AD"],
  ] as const)("names the escape of %s", (_what, mode, content, value, chars) => {
    expect(valueWarnings(design([block("f", content, mode)], lot(value)))).toEqual([escaped("f", chars)]);
  });

  it("names no escape where the field reads the value as it is", () => {
    expect(valueWarnings(design([textObject("t", "«lot»")], lot("a<b>c\\d")))).toEqual([]);
    expect(valueWarnings(design([block("f", "«lot»", "tb")], lot("a<2C>b")))).toEqual([]);
    const qr = { id: "q", type: "qrcode", x: 10, y: 200, rotation: 0, props: { content: "«lot»" } };
    expect(valueWarnings(design([qr], lot("a<b>c\\d"), { heightMm: 100 }))).toEqual([]);
  });

  it.each([["a caret", "a^b", '"^"'], ["a tilde", "a~b", '"~"'], ["a tab", "a\tb", "U+0009"]])("names %s in a default value in every field that reads it", (_what, value, chars) => {
    expect(valueWarnings(design([textObject("t", "«lot»"), { ...textObject("m", "Lot: «lot»"), y: 60 }], lot(value)))).toEqual([keptOut("t", chars), keptOut("m", chars)]);
  });

  it("names the line break of a field block", () => {
    expect(valueWarnings(design([block("f", "«lot»", "fb")], lot("a\nb")))).toEqual([escaped("f", "U+000A")]);
  });

  it.each([["alone in its field", "«lot»"], ["next to text", "x«lot»"]])("names the escape of a caret in a Code 128 without Automatic subset %s", (_where, content) => {
    expect(valueWarnings(design([code128("b", content)], lot("a^b")))).toEqual([escaped("b", '"^"')]);
  });

  it.each([["alone in its field", "«lot»"], ["next to text", "x«lot»"]])("warns of a control character in a Code 128 %s and names no escape for it", (_where, content) => {
    expect(valueWarnings(design([code128("b", content)], lot("a\tb")))).toEqual([keptOut("b", "U+0009")]);
  });

  it("names the escape of a text block whose fixed text closes an escape the value opens", () => {
    expect(valueWarnings(design([block("f", "«lot»b>", "tb")], lot("a<")))).toEqual([escaped("f", '"<"')]);
  });

  it("names the escape of a text block whose fixed text closes an escape inside the value", () => {
    expect(valueWarnings(design([block("f", "«lot»>", "tb")], lot("<<b")))).toEqual([escaped("f", '"<"')]);
  });

  it("names each character once and reports only the escape of a very long default value", () => {
    expect(valueWarnings(design([block("f", "x «lot»", "tb")], lot('a"b<c'.repeat(40000))))).toEqual([escaped("f", '"<"')]);
    expect(valueWarnings(design([block("f", "«lot»", "fb")], lot("a\\b\nc­d\\")))).toEqual([escaped("f", '"\\", U+000A, U+00AD')]);
  });

  it("names the escape next to a character that must stay out", () => {
    expect(valueWarnings(design([block("f", "«lot»", "tb")], lot("a^b<c")))).toEqual([escaped("f", '"<"'), keptOut("f", '"^"')]);
  });

  it.each([["alone in its field", "«lot»"], ["next to text", "x«lot»"]])("names a caret only as escaped and a tab only as kept out in a Code 128 %s", (_where, content) => {
    expect(valueWarnings(design([code128("b", content)], lot("a^b\tc")))).toEqual([escaped("b", '"^"'), keptOut("b", "U+0009")]);
  });

  it("names the line break of a text block as one to keep out", () => {
    const file = design([block("f", "«lot»", "tb")], lot("a\nb"));
    expect(ok(exportZpl(file)).zpl).toContain("^FH_^FDa_0Ab^FS");
    expect(valueWarnings(file)).toEqual([keptOut("f", "U+000A")]);
  });

  it("names every character that must stay out, each once and five at most", () => {
    expect(valueWarnings(design([textObject("t", "«lot»")], lot("\t^~\u0001\u0002\u0003\t^")))).toEqual([keptOut("t", 'U+0009, "^", "~", U+0001, U+0002, …')]);
  });

  it.each([["alone in its field", "«lot»"], ["next to text", "x «lot»"]])("names the escape and the barcode invocation of a Code 128 value %s that holds both", (_where, content) => {
    expect(valueWarnings(design([code128("b", content)], lot("a>b>5")))).toEqual([escaped("b", '">"'), invocation]);
    expect(valueWarnings(design([code128("b", content)], lot("a^b>5")))).toEqual([escaped("b", '"^", ">"'), invocation]);
    expect(valueWarnings(design([code128("b", content)], lot("A>5\tb")))).toEqual([invocation, keptOut("b", "U+0009")]);
  });

  it("names no warning for a variable whose name holds a character the field escapes", () => {
    expect(valueWarnings(design([code128("b", "«a>b»"), code128("c", "k «a>b»")], [{ name: "a>b", defaultValue: "xy" }]))).toEqual([]);
  });

  it("names each variable of a field in its own warning", () => {
    const variables = [{ name: "lot", defaultValue: "a<b" }, { name: "sku", defaultValue: "1<2" }, { name: "ok", defaultValue: "fine" }];
    expect(valueWarnings(design([block("f", "«lot» «sku» «ok»", "tb")], variables))).toEqual([
      escaped("f", '"<"'),
      escaped("f", '"<"', "sku"),
    ]);
  });

  describe("in a GS1-128 that holds only the variable", () => {
    const gs1128 = (id = "g") => ({ id, type: "code128", x: 80, y: 200, rotation: 0, props: { content: "«lot»", gs1: true } });
    const hostWarnings = (defaultValue: string) =>
      ok(exportZpl(design([gs1128()], lot(defaultValue)), { placeholders: {} })).warnings.map((w) => `${w.kind}: ${w.detail ?? ""}`);
    const duty = (text: string) => `markerValueUnsafe: ${text}, and the host must write every value that way`;
    const exceptions = 'An AI whose first two digits are 00 to 04, 11 to 20, 31 to 36 or 41 needs no ">8" after its value';
    const separator = `${duty('">8" must stand between each AI value in lot and the next AI')}. ${exceptions}`;
    const keptOutOfValues = (chars: string) => `markerValueUnsafe: ${chars} in lot must stay out of the data the host writes, apart from the parentheses around each AI`;
    const unread = "markerValueUnsafe: ZPLab cannot read the default value of lot as GS1 data, so it cannot name what the host must write";
    const written = (chars: string) => `markerValueUnsafe: ${chars} in lot must be written as this field requires, and the host must write every value the same way`;

    it("names nothing for a default value the field writes as it is", () => {
      expect(hostWarnings("(01)09506000134352(10)A123")).toEqual([]);
      expect(hostWarnings("(01)09506000134352(11)260101")).toEqual([]);
    });

    it("names the separator the field writes after a value of variable length", () => {
      const file = design([gs1128()], lot("(01)09506000134352(10)A123(21)SER"));
      expect(ok(exportZpl(file)).zpl).toContain("^FD(01)09506000134352(10)A123>8(21)SER^FS");
      expect(hostWarnings("(01)09506000134352(10)A123(21)SER")).toEqual([separator]);
    });

    it("names the separator the field writes after a value of fixed length outside the table of predefined lengths", () => {
      const file = design([gs1128()], lot("(8005)000365(10)123456"));
      expect(ok(exportZpl(file)).zpl).toContain("^FD(8005)000365>8(10)123456^FS");
      expect(hostWarnings("(8005)000365(10)123456")).toEqual([separator]);
    });

    it("names no separator for a default value that holds only AIs of the table of predefined lengths", () => {
      expect(hostWarnings("(01)09506000134352(11)260101(17)271231(3103)000500")).toEqual([]);
    });

    it("names the separator for exactly the AIs that the exception sentence does not except", () => {
      const excepted = new Set<string>();
      for (const [, from, to] of exceptions.matchAll(/(\d\d)(?: to (\d\d))?/g)) {
        for (let prefix = Number(from); prefix <= Number(to ?? from); prefix++) excepted.add(String(prefix).padStart(2, "0"));
      }
      expect(excepted.size).toBe(22);
      for (const spec of GS1_AI_SPECS) {
        const value = "1".repeat(isVariableKind(spec.kind) ? 1 : spec.len);
        const warned = hostWarnings(`(${spec.ai})${value}(${spec.ai === "10" ? "21" : "10"})A`).includes(separator);
        expect(warned, spec.ai).toBe(!excepted.has(spec.ai.slice(0, 2)));
        expect(warned, spec.ai).toBe(gs1SeparatorFollows(spec.ai, false));
      }
    });

    it.each([["a closing", "(01)09506000134352(10)ABC)", '")"'], ["an opening", "(01)09506000134352(10)A(B", '"("']])("names %s parenthesis inside an AI value", (_which, value, chars) => {
      expect(hostWarnings(value)).toEqual([keptOutOfValues(chars)]);
    });

    it("names the other duties next to a parenthesis or a space", () => {
      expect(hostWarnings("(10)A(B(21)X")).toEqual([separator, keptOutOfValues('"("')]);
      expect(hostWarnings("(10)A)B(21)X")).toEqual([separator, keptOutOfValues('")"')]);
      expect(hostWarnings("(01)9506000134352(10)A(B")).toEqual([duty("the GTIN in lot needs 14 digits with its check digit"), keptOutOfValues('"("')]);
      expect(hostWarnings(" 10AB")).toEqual([duty("each AI in lot must stand in parentheses"), keptOutOfValues("U+0020")]);
    });

    it("names the parentheses around digits inside a value when the default value has no parentheses around its AIs", () => {
      expect(hostWarnings("10A(21)B")).toEqual([duty("each AI in lot must stand in parentheses"), keptOutOfValues('"(", ")"')]);
    });

    it("names a space that the encoder does not refuse", () => {
      expect(hostWarnings(" (01)09506000134352(10)ABC")).toEqual([keptOutOfValues("U+0020")]);
    });

    it("leaves a space inside an AI value to the encode error", () => {
      expect(hostWarnings("(01)09506000134352(10)A B")).toEqual([expect.stringMatching(/^renderFailed: /)]);
    });

    it.each(["hello", "(7003)2612151200(10)A1", "()", "(", " "])("names once a default value %s that does not read as GS1 data", (value) => {
      expect(hostWarnings(value)).toEqual([unread]);
    });

    it("leaves a wrong check digit to the encode error", () => {
      expect(hostWarnings("(01)09506000134351")).toEqual([expect.stringMatching(/^renderFailed: /)]);
      expect(hostWarnings("(01)09506000134351(10)ABC)")).toEqual([expect.stringMatching(/^renderFailed: /)]);
    });

    it("names the escape of a > in a value", () => {
      const file = design([gs1128()], lot("(10)A>B"));
      expect(ok(exportZpl(file)).zpl).toContain("^FD(10)A>0B^FS");
      expect(hostWarnings("(10)A>B")).toEqual([written('">"')]);
      expect(hostWarnings("(10)A>B(21)S")).toEqual([separator, written('">"')]);
    });

    it("names the digits a GTIN needs", () => {
      const file = design([gs1128()], lot("(01)9506000134352(10)A"));
      expect(ok(exportZpl(file)).zpl).toContain("^FD(01)95060001343528(10)A^FS");
      expect(hostWarnings("(01)9506000134352(10)A")).toEqual([duty("the GTIN in lot needs 14 digits with its check digit")]);
    });

    it("names the parentheses a default value without them lacks", () => {
      const file = design([gs1128()], lot("010950600013435210A123"));
      expect(ok(exportZpl(file)).zpl).toContain("^FD(01)09506000134352(10)A123^FS");
      expect(hostWarnings("010950600013435210A123")).toEqual([duty("each AI in lot must stand in parentheses")]);
    });

    it("names the group separator of a default value as a character that must stay out", () => {
      expect(hostWarnings("010950600013435210A\u001d21S")).toEqual([
        duty("each AI in lot must stand in parentheses"),
        separator,
        "markerValueUnsafe: U+001D in lot must stay out of the values the host fills in",
      ]);
    });

    it("names a caret as a character that must stay out and leaves the invalid default value to the encode error", () => {
      expect(hostWarnings("(10)A^B")).toEqual(['markerValueUnsafe: "^" in lot must stay out of the values the host fills in', expect.stringMatching(/^renderFailed: /)]);
    });

    it("leaves an empty default value to the warning of an empty field", () => {
      expect(ok(exportZpl(design([gs1128()], lot("")), { placeholders: {} })).warnings.map((w) => w.kind)).toEqual(["emptyContent"]);
    });

    it("judges a text field that reads the same variable by its own rules", () => {
      const file = design([gs1128(), block("t", "«lot»", "fb")], lot("(10)A>B\\C(21)S"));
      expect(valueWarnings(file)).toEqual([
        `g: ${separator.slice("markerValueUnsafe: ".length)}`,
        `g: ${written('">"').slice("markerValueUnsafe: ".length)}`,
        escaped("t", '"\\"'),
      ]);
    });

    it("names none of this in the normal export, which writes the form itself", () => {
      for (const value of ["010950600013435210A>B\u001d21S", "(8005)000365(10)123456", "(01)09506000134352(10)ABC)", "(01)09506000134352(10)A(B", "hello"]) {
        expect(ok(exportZpl(design([gs1128()], lot(value)))).warnings, value).toEqual([]);
      }
    });
  });

  describe("in a GS1 DataBar Expanded that holds the variable next to fixed content", () => {
    const databar = (content: string, symbology = 6) => ({ id: "r", type: "gs1databar", x: 80, y: 200, rotation: 0, props: { content, symbology } });
    const hostWarnings = (defaultValue: string) =>
      ok(exportZpl(design([databar("(01)09506000134352(10)«lot»(21)X")], lot(defaultValue)), { placeholders: {} })).warnings.map((w) => `${w.kind} ${w.objectId}: ${w.detail ?? ""}`);

    it.each([6, 7])("writes the placeholder between the fixed AIs in symbology %i and names nothing for a clean default value", (symbology) => {
      const r = ok(exportZpl(design([databar("(01)09506000134352(10)«lot»(21)X", symbology)], lot("A1")), { placeholders: {} }));
      expect(r.zpl).toContain("^FD010950600013435210{{lot}}#21X^FS");
      expect(r.warnings).toEqual([]);
    });

    it.each([
      ["the separator of ^BR", "A#1", '"#"'],
      ["an opening parenthesis", "A(1", '"("'],
      ["a closing parenthesis", "A)1", '")"'],
      ["all three", "(A#1)", '"(", "#", ")"'],
    ])("names %s in a default value as a character that must stay out", (_what, value, chars) => {
      for (const symbology of [6, 7]) expect(valueWarnings(design([databar("(01)09506000134352(10)«lot»(21)X", symbology)], lot(value))), String(symbology)).toEqual([keptOut("r", chars)]);
    });

    it("names the character next to what the default value already raises as GS1 data", () => {
      expect(hostWarnings("A#1")).toEqual([
        'gs1ValueInvalid r: defaults: (10) charset; defaults: (10) "#" prints as the FNC1 separator of ^BR',
        `markerValueUnsafe ${keptOut("r", '"#"')}`,
        expect.stringMatching(/^renderFailed r: /),
      ]);
    });

    it("names the characters in every such field that reads the variable", () => {
      const others = [{ ...databar("«lot»", 1), id: "g", y: 400 }, textObject("t", "«lot»")];
      const file = design([databar("(01)09506000134352(10)«lot»(21)X"), { ...databar("(01)09506000134352(21)«lot»", 7), id: "s", y: 300 }, ...others], lot("A#1"), { heightMm: 100 });
      expect(valueWarnings(file)).toEqual([keptOut("r", '"#"'), keptOut("s", '"#"')]);
    });
  });

  it("leaves the warnings of the normal export unchanged", () => {
    const warnings = (file: unknown) => ok(exportZpl(file)).warnings.filter((w) => w.kind === "markerValueUnsafe").map((w) => w.detail);
    expect(warnings(design([block("f", "«lot»", "tb")], lot("a<b")))).toEqual([]);
    expect(warnings(design([block("f", "x «lot»", "tb"), textObject("t", "«lot»")], lot("a<b")))).toEqual(['"<" in lot breaks the ^TB block']);
    expect(warnings(design([code128("b", "«lot»"), textObject("t", "«lot»")], lot("A>5")))).toEqual(['">", "^" or "~" in lot corrupts the symbol (shared ^FN slot emits unescaped)']);
  });
});

describe("the placeholders option at the tool boundary", () => {
  const input = strictInput(exportZplInputSchema.shape, INSIDE_DESIGN_FILE);
  const issues = (args: object) => {
    const r = input.safeParse({ designFile: bound, ...args });
    return r.success ? [] : schemaToolError(r.error, "body").errors;
  };

  it("takes the option without a pattern and with one", () => {
    expect(issues({ placeholders: {} })).toEqual([]);
    expect(issues({ placeholders: { pattern: "<<*>>" } })).toEqual([]);
  });

  it.each([[7], [null], [true], [["{{*}}"]], [{ start: "{{", end: "}}" }]])("refuses the pattern %j, which is not a string", (pattern) => {
    const errors = issues({ placeholders: { pattern } });
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(/^placeholders\.pattern: /);
  });

  it.each([[true], ["{{*}}"], [null], [[{}]]])("refuses the option %j, which is not an object", (placeholders) => {
    const errors = issues({ placeholders });
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(/^placeholders: /);
  });

  it("names a key the option does not take", () => {
    expect(issues({ placeholders: { patern: "<<*>>" } })).toEqual(['placeholders: unknown key "patern". placeholders takes pattern.']);
  });

  it("lets a pattern with a command character through the schema, and the export refuses it by kind", () => {
    expect(issues({ placeholders: { pattern: "^XZ^XA*^XZ" } })).toEqual([]);
    expect(refused(exportZpl(bound, { placeholders: { pattern: "^XZ^XA*^XZ" } })).patternIssue).toBe("commandChar");
  });
});
