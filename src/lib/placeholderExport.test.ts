import { describe, it, expect } from "vitest";
import { HOST_PLACEHOLDER_PATTERN_ISSUES, HOST_PLACEHOLDER_PATTERN_MAX, parseHostPlaceholderPattern } from "@zplab/core/lib/hostPlaceholder";
import { generatePlaceholderZpl, PLACEHOLDER_EXPORT_REFUSAL_KINDS } from "@zplab/core/lib/zplGenerator";
import { importZplText } from "@zplab/core/lib/zplImportService";
import type { LabelObject, Page } from "@zplab/core/types/Group";
import type { LabelConfig } from "@zplab/core/types/LabelConfig";
import type { Variable } from "@zplab/core/types/Variable";
import { fallbackTranslations as en } from "../locales";
import { draftPlaceholderExport, placeholderPatternIssueText } from "./placeholderExport";

const label: LabelConfig = { widthMm: 70, heightMm: 40, dpmm: 8 };
const variable = (name: string, fnNumber = 1): Variable => ({ id: `v${fnNumber}`, name, fnNumber, defaultValue: "L42" });
const text = (id: string, content: string, name?: string) =>
  ({ id, type: "text", x: 10, y: 10, rotation: 0, ...(name === undefined ? {} : { name }), props: { content, fontHeight: 30, fontWidth: 0, rotation: "N" } }) as LabelObject;
const draft = (pages: Page[], variables: Variable[], pattern = "{{*}}") => draftPlaceholderExport(label, pages, variables, pattern, false);

describe("draftPlaceholderExport", () => {
  it("writes the variable as its placeholder in a plain field", () => {
    const made = draft([{ objects: [text("t", "Lot «LOT»")] }], [variable("LOT")], "${*}");
    expect(made.status).toBe("ready");
    expect(made).toMatchObject({ zpl: expect.stringContaining("^FDLot ${LOT}^FS") });
    expect(made).toMatchObject({ zpl: expect.not.stringContaining("^FN") });
  });

  it("answers a pattern the parser refuses with the parser's issue and generates nothing", () => {
    expect(draft([{ objects: [text("t", "«LOT»")] }], [variable("LOT")], "{{")).toEqual({ status: "patternIssue", issue: "star" });
    expect(draft([{ objects: [text("t", "«LOT»")] }], [variable("LOT")], "{{*^")).toEqual({ status: "patternIssue", issue: "commandChar" });
  });

  it("names the object and the variable of a refusal", () => {
    const pages = [{ objects: [text("t", "«A^B»", "Lot line")] }];
    expect(draft(pages, [variable("A^B")])).toEqual({
      status: "refused",
      rows: [{ kind: "nameCommandChar", object: { name: "Lot line", type: "text" }, variable: "A^B" }],
    });
  });

  it("numbers pages from one in a multi-page design", () => {
    const grouped = { id: "g", type: "group", x: 0, y: 0, rotation: 0, children: [text("t", "«A~B»")] } as unknown as LabelObject;
    const pages = [{ objects: [text("a", "fixed")] }, { objects: [grouped] }];
    expect(draft(pages, [variable("A~B")])).toEqual({
      status: "refused",
      rows: [{ kind: "nameCommandChar", page: 2, object: { type: "text" }, variable: "A~B" }],
    });
  });

  const gs1128 = (content: string) =>
    ({ id: "g", type: "code128", x: 10, y: 10, rotation: 0, props: { content, gs1: true, height: 80, moduleWidth: 2, printInterpretation: true, printInterpretationAbove: false, checkDigit: false, rotation: "N" } }) as LabelObject;

  it("writes a GS1-128 that holds only a variable as its placeholder", () => {
    expect(draft([{ objects: [gs1128("«GS1»")] }], [variable("GS1")])).toMatchObject({ status: "ready", zpl: expect.stringContaining(",D^FD{{GS1}}^FS") });
  });

  it("refuses a GS1-128 whose variable is the value of one AI with the kind of its own", () => {
    expect(draft([{ objects: [gs1128("(10)«LOT»")] }], [variable("LOT")])).toEqual({ status: "refused", rows: [{ kind: "gs1Partial", object: { type: "code128" } }] });
  });

  it("lists a refusal of a page without an object", () => {
    const pages: Page[] = [{ objects: [text("a", "fixed")] }, { objects: [text("t", "«LOT»")], storedFormatPath: "E:LOT.ZPL" }];
    expect(draft(pages, [variable("LOT")])).toEqual({ status: "refused", rows: [{ kind: "storedFormat", page: 2 }] });
  });

  it("lists a refusal of the whole export without page or object", () => {
    const pages = [{ objects: [text("a", "fixed")] }, { objects: [text("t", "«LOT»")] }];
    expect(draft(pages, [variable("LOT")], "FO*%")).toEqual({ status: "refused", rows: [{ kind: "patternInZpl" }] });
  });
});

describe("the imported pages of a placeholder export", () => {
  const imported = importZplText("^XA^FO10,10^A0N,30,30^FDone^FS^PQ2^XZ\n^XA^FO10,10^A0N,30,30^FDtwo^FS^PQ9^XZ", 8);

  it("names every imported page", () => {
    expect(draft(imported.pages, [])).toMatchObject({ status: "ready", importedPages: [0, 1] });
  });

  it("names only the imported page beside a page built in the app", () => {
    const pages = [{ objects: [text("t", "«LOT»")] }, imported.pages[1]!];
    expect(draft(pages, [variable("LOT")])).toMatchObject({ status: "ready", importedPages: [1] });
  });

  it("names no page whose overlay is of an older version", () => {
    const stale = imported.pages.map((page) => ({ ...page, overlay: page.overlay && { ...page.overlay, v: page.overlay.v - 1 } }));
    expect(draft(stale, [])).toMatchObject({ status: "ready", importedPages: [] });
  });

  it("names no imported page for a design built in the app", () => {
    expect(draft([{ objects: [text("t", "«LOT»")] }], [variable("LOT")])).toMatchObject({ status: "ready", importedPages: [] });
  });
});

describe("a pattern that occurs outside the fields", () => {
  const pages = [{ objects: [text("t", "«LOT»")] }];

  it("names the kept metadata as the place of the collision", () => {
    expect(draftPlaceholderExport(label, pages, [variable("LOT")], "{*}", false).status).toBe("ready");
    expect(draftPlaceholderExport(label, pages, [variable("LOT")], "{*}", true)).toEqual({ status: "refused", rows: [{ kind: "patternInMetadata" }] });
  });

  it.each(["{*}", "FO*%", "{*O", "{{*}}"])("lists for %s the kinds that core names, with and without the metadata", (pattern) => {
    const parsed = parseHostPlaceholderPattern(pattern);
    if (!parsed.ok) throw new Error(`fixture pattern: ${parsed.error}`);
    for (const keepMetadata of [false, true]) {
      const core = generatePlaceholderZpl(label, pages, [variable("LOT")], parsed.value, keepMetadata);
      const made = draftPlaceholderExport(label, pages, [variable("LOT")], pattern, keepMetadata);
      expect(made.status === "refused" ? made.rows.map((row) => row.kind) : []).toEqual(core.ok ? [] : core.error.map((refusal) => refusal.kind));
    }
  });
});

describe("the wording of a placeholder export", () => {
  it("fills the maximum length into its sentence", () => {
    expect(placeholderPatternIssueText("tooLong", en)).toBe(`The pattern holds at most ${HOST_PLACEHOLDER_PATTERN_MAX} characters.`);
  });

  it("has one sentence for every pattern issue and every refusal kind", () => {
    expect(Object.keys(en.placeholderPattern).sort()).toEqual([...HOST_PLACEHOLDER_PATTERN_ISSUES].sort());
    expect(Object.keys(en.placeholderRefusal).sort()).toEqual([...PLACEHOLDER_EXPORT_REFUSAL_KINDS].sort());
  });
});
