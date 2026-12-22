import { describe, expect, it } from "vitest";
import { generateMultiPageZPL, generateZPL } from "../lib/zplGenerator";
import { importZplText } from "../lib/zplImportService";
import { FIELD_EMBED_CHARS, keepableEmbedChar } from "../types/embedChar";
import type { LabelObjectBase } from "../types/LabelObject";
import { embedsUnarmed, ObjectRegistry, takesSlot, type LeafObject, type LeafType } from "./index";
import { embeddedFieldData } from "./zplHelpers";

const label = { widthMm: 100, heightMm: 150, dpmm: 8 };
const v = { id: "v", name: "v", fnNumber: 1, defaultValue: "x" };
const VARIANTS: object[] = [{}, { mode: "A" }, { gs1: true }, { errorCorrection: "H" }, { blockWidth: 300, blockLines: 2 }, { textMode: "tb", blockWidth: 300, blockHeight: 60 }, { symbology: 6 }];
const bindable = (Object.keys(ObjectRegistry) as LeafType[]).filter((type) => ObjectRegistry[type].bindable === true);
const leafOf = (type: LeafType, content: string, extra: object): LeafObject =>
  ({ id: "l", type, x: 20, y: 20, rotation: 0, positionType: "FO", props: { ...ObjectRegistry[type].defaultProps, content, ...extra } }) as LeafObject;
const cases = bindable.flatMap((type) => VARIANTS.map((extra): [string, LeafObject] => [`${type} ${JSON.stringify(extra)}`, leafOf(type, "(10)AB12 «v» cd", extra)]));

describe("the characters a field can mark an embed with", () => {
  // embedsUnarmed judges the data ahead of the transform, so a transform that wrote one would arm a field on a character its data holds.
  it.each(cases)("stay out of what the transform of %s adds", (_title, leaf) => {
    const data = (ObjectRegistry[leaf.type].fieldData as (obj: LabelObjectBase, ctx: object) => { transform?: (s: string) => string } | undefined)(leaf, { label, variables: [v] });
    const probe = "AB12 cd";
    const written = data?.transform?.(probe) ?? probe;
    expect(FIELD_EMBED_CHARS.filter((c) => written.includes(c))).toEqual([]);
  });

  it.each(cases)("arm %s where its data leaves one of them free", (_title, leaf) => {
    expect(embedsUnarmed(leaf, [v])).toBe(false);
  });

  it("leave out the character of the page where the escape of the block writes it", () => {
    const block = leafOf("text", "#@|% x\ny «v»", { blockWidth: 300, blockLines: 2 });
    expect(generateZPL(label, [block], [v])).toContain("^FE?^FD#@|% x\\&y ?1?^FS");
  });
});

describe("the character a field kept from its source", () => {
  const CROWDED = FIELD_EMBED_CHARS.join("");
  const kept = (type: LeafType, content: string, embedChar: string, extra: object = {}, y = 20): LeafObject => ({ ...leafOf(type, content, extra), id: `l${y}`, y, embedChar });
  const written = (...objects: LeafObject[]): string => generateZPL(label, objects, [v]);
  const printable = Array.from({ length: 95 }, (_, i) => String.fromCharCode(32 + i));

  it("is no prefix, no part of the embed and nothing a ZD230 would not embed with", () => {
    const keepable = printable.filter(keepableEmbedChar);
    expect(keepable.filter((c) => /[\^~, 0-9A-Za-z]/.test(c))).toEqual([]);
    expect(keepable).toHaveLength(FIELD_EMBED_CHARS.length + 5);
    expect(["", "<<", "\n", "é"].filter(keepableEmbedChar)).toEqual([]);
  });

  it("arms a field whose data holds every candidate of the writer", () => {
    const field = kept("text", `${CROWDED} «v»`, "<");
    expect(embedsUnarmed(field, [v])).toBe(false);
    expect(written(field)).toContain(`^FE<^FD${CROWDED} <1<^FS`);
    expect(embedsUnarmed({ ...field, embedChar: undefined }, [v])).toBe(true);
  });

  it("keeps its character ahead of the character of the page", () => {
    expect(written(kept("text", "ID «v»", "<"), leafOf("text", "No «v»", {}))).toContain("^FE<^FDID <1<^FS");
  });

  it("gives way to a candidate once the data of the field holds the kept character", () => {
    expect(written(kept("text", "a<b «v»", "<"))).toContain("^FE#^FDa<b #1#^FS");
  });

  it("gives way to the character of the page beside a clock", () => {
    const beside = { ...leafOf("text", "No# «v»", {}), id: "b", y: 100 };
    expect(written(kept("text", "A «v» «clock:Y»", "<"), beside)).toContain("^FC%,{,#^FE@^FDA @1@ %Y^FS");
    expect(written(kept("text", "A «v» «clock2:Y»", "<"), beside)).toContain("^FC%,{,#^FE@^FDA @1@ {Y^FS");
  });

  it("leaves a field that reads a clock unarmed where its data holds every candidate of the writer", () => {
    const field = kept("text", `${CROWDED} «v» «clock2:Y»`, "<");
    expect(embedsUnarmed(field, [v])).toBe(true);
    expect(written(field)).toContain(`^FD${CROWDED} «v» «clock2:Y»^FS`);
  });

  it("comes back byte for byte from an export, an import and a second export beside a clock", () => {
    const first = written(leafOf("text", "«clock3:M» ID «v»", {}), { ...leafOf("text", "No# «v»", {}), id: "b", y: 100 });
    const back = importZplText(first, 8, label);
    expect(first).toContain("^FC%,{,#^FE@^FD#M ID @1@^FS");
    expect(generateMultiPageZPL({ ...label, ...back.labelConfig }, back.pages.map((page) => ({ ...page, overlay: undefined })), back.variables)).toBe(first);
  });

  it.each(["^XZ", "^", "~", "<<", "A", "5", ","])("is not written as %j, which the writer cannot arm with again", (c) => {
    expect(written(kept("text", "ID «v»", c))).toContain("^FE#^FDID #1#^FS");
  });

  it("counts the data of its field toward the character of the page", () => {
    const page = written(leafOf("text", "«clock3:M» A «v»", {}), kept("text", "No# «v»", "<", {}, 100));
    expect(page).toContain("^FC%,{,#^FE@^FD#M A @1@^FS");
    expect(page).toContain("^FE<^FDNo# <1<^FS");
  });

  it.each<[LeafType, string, object, string]>([
    ["code128", ">", {}, "^FE>^FDAB>1>^FS"],
    ["code128", ">", { mode: "A" }, "^FE>^FDAB>1>^FS"],
    ["qrcode", "<", {}, "^FE<^FDQA,AB<1<^FS"],
    ["datamatrix", "<", {}, "^FE<^FDAB<1<^FS"],
    ["text", "<", { blockWidth: 300, blockLines: 2 }, "^FE<^FDAB<1<^FS"],
    ["text", "-", { textMode: "tb", blockWidth: 300, blockHeight: 60 }, "^FE-^FDAB-1-^FS"],
    ["text", "_", {}, "^FE_^FDAB_1_^FS"],
    ["code128", "_", {}, "^FE_^FDAB_1_^FS"],
  ])("arms a %s with %j under %j", (type, c, extra, field) => {
    expect(written(kept(type, "AB«v»", c, extra))).toContain(field);
  });

  it("is written in hex with the rest of a field that needs ^FH", () => {
    expect(written(kept("text", "A~B «v»", "_"))).toContain("^FH_^FE_^FDA_7EB _5F1_5F^FS");
  });

  it("gives way where the escape of a GS1 DataMatrix writes the character", () => {
    expect(written(kept("datamatrix", "(10)AB«v»", "_", { gs1: true }))).toContain("^FE#^FD_110AB#1#^FS");
  });

  it("gives way where the escape of a Code 128 writes the character", () => {
    expect(written(kept("code128", "A>B«v»", ">"))).toContain("^FE#^FDA>0B#1#^FS");
  });

  it("gives way where a transform adds the character or rewrites an embed", () => {
    const data = (transform: (payload: string) => string) => ({ content: "A «v»", embedChar: ">", transform });
    const armedWith = (transform: (payload: string) => string) => embeddedFieldData(data(transform), [v], undefined)?.embedChar;
    expect(armedWith((s) => `Q,${s}`)).toBe(">");
    expect(armedWith((s) => `>${s}`)).toBe("#");
    expect(armedWith((s) => s.replaceAll(">", "x"))).toBe("#");
  });
});

describe("a mixed field that finds no ^FE character", () => {
  const CROWDED = FIELD_EMBED_CHARS.join("");

  it("takes no slot", () => {
    expect(takesSlot(leafOf("text", `${CROWDED} «v»`, {}), [v])).toBe(false);
  });

  it.each(["-", "5"])("takes its slot where it kept the character %j of its source", (c) => {
    const field = { ...leafOf("text", `${CROWDED} «v» x${c}`, {}), embedChar: c };
    expect(embedsUnarmed(field, [v])).toBe(true);
    expect(takesSlot(field, [v])).toBe(true);
  });
});
