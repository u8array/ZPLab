import { describe, expect, it } from "vitest";
import { BYTES_FORM, embedForm, loneBindForm, ObjectRegistry, usesPlainCode128Escape, type LeafObject, type LeafType } from "../registry";
import { fdField } from "../registry/zplHelpers";
import { pageLabelConfig, type LabelObject } from "../types/Group";
import { COMPOSED_SLOTS, composedSlot, composedSlotOf, formSlot, formSlotOf, FORM_BANDS, isValidVariableName, isWritableSlot, rowSlotOf, slotOnLabel, variableOnLabel, type PrintedVariable } from "../types/Variable";
import { LABELS_ACROSS_MAX } from "../types/LabelConfig";
import type { FdForm } from "../types/ObjectType";
import type { SlotWrites } from "../types/ZplEmit";
import { parseDesignFile, serializeDesign } from "./designFile";
import { completeVariables } from "./designInput";
import { planCode128Fd } from "./code128Plan";
import { escapeGs1FdValue } from "./gs1";
import { fnConsumerBuckets, isModeDLeaf } from "./gs1ModeDFns";
import { ownDataLayouts, ownDataWrites, slotFormOf, valueInForm, withFormSlots } from "./slotForms";
import { classifyField } from "./variableField";
import { generateBatchZpl } from "./zplGenerator";

const leafOf = (id: string, type: LeafType, content: string, extra: object = {}): LeafObject =>
  ({ id, type, x: 0, y: 0, rotation: 0, positionType: "FO", props: { ...ObjectRegistry[type].defaultProps, content, ...extra } }) as LeafObject;
const contentOf = (o: LabelObject | undefined): unknown => (o && "props" in o ? (o.props as { content?: unknown }).content : undefined);

const tag = { id: "t", name: "tag", fnNumber: 1, defaultValue: "D", prompt: "Asset Tag" };
const qr = leafOf("qr", "qrcode", "«tag»");
const txt = leafOf("txt", "text", "«tag»");
const formed = (objects: LabelObject[], variables: readonly PrintedVariable[] = [tag], readers = objects as LeafObject[]) => withFormSlots({ objects, variables }, readers, false);
const split = (...args: Parameters<typeof formed>) => formed(...args).row;
const writtenOn = (objects: LeafObject[], payload: string): Record<number, string> =>
  Object.fromEntries([...formed(objects).writes].map(([slot, form]) => [slot, form.write(payload)]));
const slotsOf = (objects: LeafObject[], variables: readonly PrintedVariable[] = [tag]): Record<string, number | undefined> => {
  const row = split(objects, variables);
  const slotOf = new Map(row.variables.map((v) => [`«${v.name}»`, v.fnNumber]));
  return Object.fromEntries(row.objects.map((o) => [o.id, slotOf.get(String(contentOf(o)))]));
};

describe("the slot each form of a variable takes", () => {
  it("keeps the row itself where every variable has one form", () => {
    const row = { objects: [qr, { ...qr, id: "qr2" }, leafOf("lit", "text", "plain")], variables: [tag] };
    expect(withFormSlots(row, row.objects, false).row).toBe(row);
  });

  it("keeps the raw form on the slot of the variable and moves the QR code onto a variable of its form", () => {
    const row = split([qr, txt]);
    expect(row.objects.map(contentOf)).toEqual(["«tag~form1»", "«tag»"]);
    expect(row.variables).toEqual([tag, { id: "t~form1", name: "tag~form1", fnNumber: 2001, defaultValue: "D", source: { variable: tag, labelIndex: 0 } }]);
  });

  it("keeps the first key in sorted order on the slot of the variable where no field reads it raw", () => {
    const fb = leafOf("fb", "text", "«tag»", { blockWidth: 300, blockLines: 2 });
    expect(slotsOf([qr, fb])).toEqual({ fb: 2001, qr: 1 });
  });

  it("takes the same slots in every order of the objects", () => {
    const leaves = [qr, txt, leafOf("bc", "code128", "«tag»"), leafOf("up", "upce", "«tag»")];
    const expected = { bc: 4001, qr: 6001, txt: 1, up: 2001 };
    const orders = leaves.flatMap((a) => leaves.flatMap((b) => leaves.flatMap((c) => leaves.map((d) => [a, b, c, d])))).filter((order) => new Set(order).size === 4);
    expect(orders).toHaveLength(24);
    for (const order of orders) expect(slotsOf(order)).toEqual(expected);
  });

  it("leaves every form beyond the bands on the slot of the variable", () => {
    const leaves = [
      qr, txt, leafOf("bc", "code128", "«tag»"), leafOf("up", "upce", "«tag»"), leafOf("dm", "datamatrix", "«tag»"),
      leafOf("fb", "text", "«tag»", { blockWidth: 300, blockLines: 2 }),
    ];
    expect(FORM_BANDS).toBe(3);
    expect(slotsOf(leaves)).toEqual({ bc: 4001, dm: 1, fb: 1, qr: 6001, txt: 1, up: 2001 });
  });

  it("gives two fields of one form one slot", () => {
    expect(slotsOf([qr, { ...qr, id: "qr2" }, txt])).toEqual({ qr: 2001, qr2: 2001, txt: 1 });
  });

  it("tells a QR code of another error correction apart", () => {
    expect(slotsOf([qr, leafOf("qrH", "qrcode", "«tag»", { errorCorrection: "H" })])).toEqual({ qr: 2001, qrH: 1 });
  });

  it("renames only the variable a field reads in an extra form, and the embed that reads it raw stays", () => {
    const sku = { id: "s", name: "sku", fnNumber: 2, defaultValue: "" };
    const mixed = leafOf("mix", "text", "«tag» / «sku»");
    const row = split([qr, mixed], [tag, sku]);
    expect(row.objects.map(contentOf)).toEqual(["«tag~form1»", "«tag» / «sku»"]);
    expect(row.variables.map((v) => v.fnNumber)).toEqual([1, 2, 2001]);
  });

  it("moves a GS1-128 embed and a Code 128 embed off the slot a text field reads raw", () => {
    const gs1 = leafOf("gs1", "code128", "(10)«tag»", { gs1: true });
    const c128 = leafOf("c128", "code128", "x«tag»", {});
    const row = split([gs1, c128, txt]);
    expect(row.objects.map(contentOf)).toEqual(["(10)«tag~form2»", "x«tag~form1»", "«tag»"]);
  });

  it("keeps an embed that prints control bytes on the slot whose bytes a lone bind of such a type writes", () => {
    const dm = leafOf("dm", "datamatrix", "«tag»");
    const dmEmbed = leafOf("dmEmbed", "aztec", "x«tag»y");
    expect(split([dm, dmEmbed]).variables).toEqual([tag]);
    expect(split([dm, dmEmbed, txt]).objects.map(contentOf)).toEqual(["«tag~form1»", "x«tag~form1»y", "«tag»"]);
    expect(split([dmEmbed, txt]).variables).toEqual([tag]);
    expect(split([qr, leafOf("qrEmbed", "qrcode", "x«tag»y")]).objects.map(contentOf)).toEqual(["«tag~form1»", "x«tag»y"]);
  });

  it("keeps an embed in a block text on the slot a lone bind of that block writes, and moves it off the slot a plain text reads", () => {
    const fb = { blockWidth: 300, blockLines: 2 };
    const tb = { textMode: "tb", blockWidth: 300, blockHeight: 60 };
    for (const block of [fb, tb]) {
      const lone = leafOf("lone", "text", "«tag»", block);
      const mix = leafOf("mix", "text", "ID: «tag»", block);
      expect(split([mix, lone]).variables).toEqual([tag]);
      expect(split([mix]).variables).toEqual([tag]);
      expect(split([mix, lone, txt]).objects.map(contentOf)).toEqual(["ID: «tag~form1»", "«tag~form1»", "«tag»"]);
      expect(split([mix, txt]).objects.map(contentOf)).toEqual(["ID: «tag~form1»", "«tag»"]);
    }
    expect(split([leafOf("fbMix", "text", "ID: «tag»", fb), leafOf("tbLone", "text", "«tag»", tb)]).objects.map(contentOf)).toEqual(["ID: «tag»", "«tag~form1»"]);
  });

  it("names the write of each slot that one form reads", () => {
    const fbMix = leafOf("fbMix", "text", "ID: «tag»", { blockWidth: 300, blockLines: 2 });
    expect(writtenOn([qr, txt], "a\\b")).toEqual({ 1: "a\\b", 2001: "QA,a\\b" });
    expect(writtenOn([fbMix], "a\\b")).toEqual({ 1: "a\\\\b" });
    expect(writtenOn([fbMix, txt], "a\\b")).toEqual({ 1: "a\\b", 2001: "a\\\\b" });
    expect(writtenOn([leafOf("dm", "datamatrix", "«tag»"), leafOf("dmEmbed", "aztec", "x«tag»y")], "p«ctrl:GS»q")).toEqual({ 1: "p\u001dq" });
  });

  it("names no write for a slot that forms beyond the bands share, and the escape of a slot an embed in a Code 128 reads", () => {
    const beyond = [
      qr, txt, leafOf("bc", "code128", "«tag»"), leafOf("up", "upce", "«tag»"),
      leafOf("fb", "text", "«tag»", { blockWidth: 300, blockLines: 2 }),
    ];
    expect(Object.keys(writtenOn(beyond, "V"))).toEqual(["2001", "4001", "6001"]);
    expect(writtenOn([leafOf("gs1", "code128", "(10)«tag»", { gs1: true }), leafOf("c128", "code128", "x«tag»"), txt], "A>B^")).toEqual({ 1: "A>B^", 2001: "A>0B><", 4001: "A>0B^" });
  });

  it("counts only the leaves that take a slot", () => {
    expect(split([qr, txt], [tag], [qr]).variables).toEqual([tag]);
  });

  it("keeps a variable with a prompt on one slot in a format under the name of the page", () => {
    const named = withFormSlots({ objects: [qr, txt], variables: [tag] }, [qr, txt], true);
    expect(named.row.variables).toEqual([tag]);
    expect([...named.writes.keys()]).toEqual([]);
    const { prompt: _asked, ...silent } = tag;
    expect(withFormSlots({ objects: [qr, txt], variables: [silent] }, [qr, txt], true).row.variables.map((v) => v.fnNumber)).toEqual([1, 2001]);
  });

  it("renames a leaf inside a group", () => {
    const group = { id: "g", type: "group", x: 0, y: 0, rotation: 0, children: [qr] } as LabelObject;
    const row = split([group, txt], [tag], [qr, txt]);
    expect("children" in row.objects[0]! ? row.objects[0].children.map(contentOf) : []).toEqual(["«tag~form1»"]);
  });

  it.each<[string, string[], string]>([
    ["the name its form would take", ["tag~form1"], "tag~form1_2"],
    ["that name and the next one free", ["tag~form1", "tag~form1_2"], "tag~form1_3"],
  ])("gives a form a free name and a free id where a variable of the design holds %s", (_title, held, free) => {
    const others = held.map((name, i) => ({ id: name.replace("tag", "t"), name, fnNumber: 2 + i, defaultValue: "" }));
    const row = split([qr, txt, ...held.map((name) => leafOf(name, "text", `«${name}»`))], [tag, ...others]);
    expect(row.objects.map(contentOf)).toEqual([`«${free}»`, "«tag»", ...held.map((name) => `«${name}»`)]);
    expect(row.variables.map((v) => [v.id, v.name, v.fnNumber])).toEqual([["t", "tag", 1], ...others.map((v) => [v.id, v.name, v.fnNumber]), [free.replace("tag", "t"), free, 2001]]);
  });

  it("keeps the forms of two variables apart where one is named as the form of the other", () => {
    const other = { id: "t~form1", name: "tag~form1", fnNumber: 2, defaultValue: "" };
    const row = split([qr, txt, leafOf("qr2", "qrcode", "«tag~form1»"), leafOf("txt2", "text", "«tag~form1»")], [tag, other]);
    expect(row.objects.map(contentOf)).toEqual(["«tag~form1_2»", "«tag»", "«tag~form1~form1»", "«tag~form1»"]);
    expect(row.variables.map((v) => [v.id, v.fnNumber])).toEqual([["t", 1], ["t~form1", 2], ["t~form1_2", 2001], ["t~form1~form1", 2002]]);
  });

  it("derives the form of a variable of another label from the slot of that label, bound like its design variable", () => {
    const onSecond = variableOnLabel({ id: "t", name: "tag", fnNumber: 1, defaultValue: "D" }, 1);
    const row = split([leafOf("qr", "qrcode", "«tag~label1»"), leafOf("txt", "text", "«tag~label1»")], [onSecond]);
    expect(row.variables[1]).toEqual({ id: "t~label1~form1", name: "tag~label1~form1", fnNumber: 2101, defaultValue: "D", source: { variable: { id: "t", name: "tag", fnNumber: 1, defaultValue: "D" }, labelIndex: 1 } });
  });
});

describe("the slots of the form bands", () => {
  it("lie above every slot of a row, inside what ^FN takes, and no two forms share one", () => {
    const rowSlots = Array.from({ length: LABELS_ACROSS_MAX }, (_, labelIndex) => [1, 99].map((fn) => slotOnLabel(fn, labelIndex))).flat();
    const formSlots = rowSlots.flatMap((rowSlot) => Array.from({ length: FORM_BANDS }, (_, i) => formSlot(rowSlot, i + 1)));
    expect(Math.max(...rowSlots)).toBe(1999);
    expect(new Set(formSlots).size).toBe(formSlots.length);
    for (const slot of formSlots) {
      expect(slot).toBeGreaterThan(1999);
      expect(isWritableSlot(slot)).toBe(true);
      expect(rowSlotOf(slot)).toBeNull();
    }
  });

  it("name the slot of the row and the form they stand for, and no slot outside them does", () => {
    expect(formSlotOf(formSlot(1, 1))).toEqual({ rowSlot: 1, form: 1 });
    expect(formSlotOf(formSlot(slotOnLabel(99, LABELS_ACROSS_MAX - 1), FORM_BANDS))).toEqual({ rowSlot: 1999, form: FORM_BANDS });
    for (const slot of [1, 1999, 2000, 2100, formSlot(1, FORM_BANDS + 1), 9999]) expect(formSlotOf(slot)).toBeNull();
  });

  it("leave the band above them to the composed fields, whose slots name their label and their slot on the first label", () => {
    const composed = Array.from({ length: LABELS_ACROSS_MAX }, (_, labelIndex) => [1, COMPOSED_SLOTS].map((index) => composedSlot(index, labelIndex))).flat();
    expect([Math.min(...composed), Math.max(...composed)]).toEqual([8001, 9999]);
    for (const slot of composed) {
      expect(isWritableSlot(slot)).toBe(true);
      expect(formSlotOf(slot)).toBeNull();
      expect(rowSlotOf(slot)).toBeNull();
    }
    expect(composedSlotOf(composedSlot(1, 0))).toEqual({ fnNumber: 8001, labelIndex: 0 });
    expect(composedSlotOf(composedSlot(COMPOSED_SLOTS, LABELS_ACROSS_MAX - 1))).toEqual({ fnNumber: composedSlot(COMPOSED_SLOTS, 0), labelIndex: LABELS_ACROSS_MAX - 1 });
    for (const slot of [1, 1999, 2001, formSlot(1999, FORM_BANDS), 8000, 8100]) expect(composedSlotOf(slot)).toBeNull();
  });

  it("reserve no name and no id, so a design may hold a variable that reads like one in a form", () => {
    expect(isValidVariableName("tag~form1")).toBe(true);
    expect(completeVariables([{ name: "tag~form1" }])).toMatchObject({ value: [{ name: "tag~form1" }] });
    const asset = { id: "asset~form1", name: "asset~form1", fnNumber: 1, defaultValue: "" };
    const mapping = { bindings: { "asset~form1": "asset" }, headerSnapshot: ["asset"] };
    const loaded = parseDesignFile(serializeDesign({ widthMm: 100, heightMm: 50, dpmm: 8 }, [{ objects: [leafOf("txt", "text", "«asset~form1»")] }], [asset], mapping));
    expect(loaded).toMatchObject({ ok: true, value: { variables: [asset], columnMapping: mapping } });
    expect(loaded.ok && loaded.value.pages[0]?.objects.map(contentOf)).toEqual(["«asset~form1»"]);
  });
});

const VARIANTS: readonly object[] = [
  {}, { mode: "A" }, { gs1: true }, { errorCorrection: "H" }, { errorCorrection: "L" },
  { blockWidth: 300, blockLines: 2 }, { textMode: "tb", blockWidth: 300, blockHeight: 60 }, { symbology: 6 },
];
const CONTENTS = ["«v»", "x«v»y", "plain", "a«ctrl:GS»b"];
const PAYLOADS = ["DE-ASSET-001", "a>b\\c<d", "A«ctrl:TAB»B", "0123456", "0109501101530003", "x^y~z_w,1", "m\\&n", "a<b", "(10)AB(21)CD", ""];
const bindable = (Object.keys(ObjectRegistry) as LeafType[]).filter((t) => ObjectRegistry[t].bindable === true);
const lone = (leaf: LeafObject): boolean => (leaf.props as { content?: unknown }).content === "«v»";
const NO_LONE: ReadonlySet<string> = new Set();
const BYTES_LONE: ReadonlySet<string> = new Set([BYTES_FORM]);
const roster = bindable.flatMap((type) => VARIANTS.flatMap((extra) => CONTENTS.map((content) => leafOf(`${type} ${JSON.stringify(extra)} ${content}`, type, content, extra))));

describe("the form pair of every registry entry", () => {
  it("names these forms and no other", () => {
    const own = new Set(roster.flatMap((leaf) => ObjectRegistry[leaf.type].fdForm?.(leaf)?.key ?? []));
    const loneBind = new Set(roster.filter(lone).map((leaf) => loneBindForm(leaf).key));
    expect([...own].sort()).toEqual(["^B9:content", "^BC:escape", "^BC:gs1", "^BC:whole", "^BR:gs1", "^BX:gs1", "^BX:gs1Template", "fb", "qr:H", "qr:L", "qr:Q", "tb"]);
    expect([...loneBind].sort()).toEqual(["^B9:content", "^BC:gs1", "^BR:gs1", "^BX:gs1", "ctrl+^BC:whole", "ctrl+qr:H", "ctrl+qr:L", "ctrl+qr:Q", "ctrl+raw", "fb", "raw", "tb"]);
    const embedOwn = new Set(roster.flatMap((leaf) => ObjectRegistry[leaf.type].embedForm?.(leaf)?.key ?? []));
    const embed = new Set(roster.flatMap((leaf) => [embedForm(leaf, NO_LONE).key, embedForm(leaf, BYTES_LONE).key]));
    expect([...embedOwn].sort()).toEqual(["fb", "tb"]);
    expect([...embed].sort()).toEqual(["ctrl+raw", "fb", "raw", "tb"]);
  });

  it("writes equal bytes under equal keys, for every type, variant and content", () => {
    const written = new Map<string, { by: string; bytes: string[] }>();
    for (const leaf of roster) {
      const own = ObjectRegistry[leaf.type].fdForm?.(leaf);
      for (const form of [...(own ? [own] : []), loneBindForm(leaf), embedForm(leaf, NO_LONE), embedForm(leaf, BYTES_LONE)]) {
        const bytes = PAYLOADS.map(form.write);
        const first = written.get(form.key) ?? { by: leaf.id, bytes };
        written.set(form.key, first);
        expect(bytes, `${form.key}: ${leaf.id} against ${first.by}`).toEqual(first.bytes);
      }
    }
  });

  it("tells every two keys apart by some payload", () => {
    const bytesOf = new Map<string, string>();
    for (const leaf of roster.filter(lone)) {
      const form = loneBindForm(leaf);
      bytesOf.set(form.key, JSON.stringify(PAYLOADS.map(form.write)));
    }
    expect(new Set(bytesOf.values()).size).toBe(bytesOf.size);
  });

  it.each(bindable)("%s writes a lone bind in the form its pair names", (type) => {
    const label = { widthMm: 70, heightMm: 40, dpmm: 8 };
    for (const extra of VARIANTS) {
      const leaf = leafOf("lone", type, "«v»", extra);
      for (const defaultValue of PAYLOADS) {
        const zpl = ObjectRegistry[type].toZPL(leaf, { label, variables: [{ id: "v", name: "v", fnNumber: 1, defaultValue }] });
        expect(zpl, `${JSON.stringify(extra)} ${defaultValue}`).toContain(`^FN1${fdField(loneBindForm(leaf).write(defaultValue))}`);
      }
    }
  });

  it.each(bindable)("%s has a batch write the slot of an embed in the form its embed pair names, where a clock keeps the field on ^FE", (type) => {
    const label = pageLabelConfig({ widthMm: 70, heightMm: 40, dpmm: 8 }, {});
    const dataset = { headers: ["c"], rows: PAYLOADS.map((payload) => [payload]) };
    for (const extra of VARIANTS) {
      const leaf = leafOf("mix", type, "x«v»y«clock:Y»", extra);
      if (isModeDLeaf(leaf) || usesPlainCode128Escape(ObjectRegistry[type], leaf.props)) continue;
      const [format, ...recalls] = generateBatchZpl(label, [leaf], [{ id: "v", name: "v", fnNumber: 1, defaultValue: "" }], dataset, { bindings: { v: "c" } }).split("\n^XA\n");
      expect(format, JSON.stringify(extra)).toContain("x#1#y");
      expect(recalls, JSON.stringify(extra)).toEqual(PAYLOADS.map((payload) => `^XFR:LBL.ZPL\n^FN1${fdField(embedForm(leaf, NO_LONE).write(payload))}\n^XZ`));
    }
  });

  it.each(bindable)("%s has a batch send a mixed field as the printer merged it, the value in the form its embed pair names", (type) => {
    const label = pageLabelConfig({ widthMm: 70, heightMm: 40, dpmm: 8 }, {});
    const variables = [{ id: "v", name: "v", fnNumber: 1, defaultValue: "" }];
    const dataset = { headers: ["c"], rows: PAYLOADS.map((payload) => [payload]) };
    for (const extra of VARIANTS) {
      const leaf = leafOf("mix", type, "x«v»y", extra);
      const inline = /\^FE\|\^FD(.*)\^FS/.exec(ObjectRegistry[type].toZPL(leaf, { label, variables, embedChar: "|" }))?.[1] ?? "";
      const embed = isModeDLeaf(leaf) ? escapeGs1FdValue
        : usesPlainCode128Escape(ObjectRegistry[type], leaf.props) ? (payload: string) => planCode128Fd(payload, "templateValue").fd
        : embedForm(leaf, NO_LONE).write;
      const [format, ...recalls] = generateBatchZpl(label, [leaf], variables, dataset, { bindings: { v: "c" } }).split("\n^XA\n");
      expect(inline, JSON.stringify(extra)).toContain("|1|");
      expect(format, JSON.stringify(extra)).not.toContain("^FE");
      expect(recalls, JSON.stringify(extra)).toEqual(PAYLOADS.map((payload) => `^XFR:LBL.ZPL\n^FN8001${fdField(inline.replace("|1|", () => embed(payload)))}\n^XZ`));
    }
  });
});

describe("the write of a slot the forms of a variable share", () => {
  const PAYLOAD = "a>b«ctrl:TAB»c";
  const written = (readers: LeafObject[], planned: SlotWrites = new Map(), payload = PAYLOAD): string =>
    slotFormOf(planned, [tag], readers, fnConsumerBuckets(readers, [tag]))(tag).write(payload);
  const bc = leafOf("bc", "code128", "«tag»");
  const mixed = leafOf("mixed", "text", "x«tag»");

  it("takes the form of the first lone bind", () => {
    expect(written([qr, txt])).toBe("QA,a>b\tc");
    expect(written([txt, qr])).toBe(PAYLOAD);
  });

  it("escapes for a plain Code 128 where no other kind of field reads the slot", () => {
    expect(written([bc])).toBe(">:a>0b>773>6c");
    expect(written([bc, mixed])).toBe("a>b\tc");
    expect(written([leafOf("bc", "code128", "x«tag»")])).toBe("a>0b«ctrl:TAB»c");
    expect(written([leafOf("bc", "code128", "x«tag»"), mixed])).toBe(PAYLOAD);
  });

  it("escapes for a GS1-128 where no other kind of field reads the slot", () => {
    const gs1 = leafOf("gs1", "code128", "(10)«tag»", { gs1: true });
    expect(written([gs1], undefined, "a>b^c~d")).toBe("a>0b^c~d");
    expect(written([gs1, mixed])).toBe(PAYLOAD);
  });

  it("leaves the value of a mixed block text as it is", () => {
    expect(written([leafOf("fb", "text", "x«tag»", { blockWidth: 300, blockLines: 2 })])).toBe(PAYLOAD);
  });

  it("reads a lone marker as the first variable of that name", () => {
    const twin = { ...tag, id: "twin", fnNumber: 2 };
    const formOf = slotFormOf(new Map(), [tag, twin], [qr], fnConsumerBuckets([qr], [tag, twin]));
    expect(formOf(tag).write(PAYLOAD)).toBe("QA,a>b\tc");
    expect(formOf(twin).write(PAYLOAD)).toBe(PAYLOAD);
    expect(classifyField("«tag»", [tag, twin])).toEqual({ kind: "single", variable: tag });
  });

  it("takes the form a plan has for the slot", () => {
    expect(written([qr], new Map([[tag.fnNumber, { key: "planned", write: (payload: string) => `<${payload}>` }]]))).toBe(`<${PAYLOAD}>`);
  });
});

describe("a value read in the form that writes its bytes", () => {
  const RAW: FdForm = { key: "raw", write: (payload) => payload };
  const blockText = embedForm(leafOf("tb", "text", "x«tag»", { textMode: "tb", blockWidth: 300, blockHeight: 60 }), new Set());

  it("reads the bytes of a raw slot as the text the block wrote", () => {
    expect(valueInForm(RAW, blockText, "a<<>b")).toBe("a<b");
  });

  it("keeps a value both forms write to the same bytes", () => {
    expect(valueInForm(RAW, blockText, "a<x>b")).toBe("a<x>b");
    expect(valueInForm(blockText, blockText, "a<b")).toBe("a<b");
  });

  it("reads no value where no text writes its bytes in the form", () => {
    expect(valueInForm(RAW, blockText, "a<b")).toBeUndefined();
  });

  it("reads no value where the form reads no bytes", () => {
    expect(valueInForm(blockText, RAW, "a<b")).toBeUndefined();
  });
});

describe("the slots of a block no recall fills", () => {
  const block = leafOf("tb", "text", "x«tag»", { textMode: "tb", blockWidth: 300, blockHeight: 60 });
  const lone = leafOf("lone", "text", "«tag»", { textMode: "tb", blockWidth: 300, blockHeight: 60 });
  const lines = leafOf("fb", "text", "x«tag»", { blockWidth: 300, blockLines: 2 });
  const layouts = (readers: LeafObject[]) => ownDataLayouts({ objects: readers, variables: [tag] }, { objects: readers, readers });
  const written = (readers: LeafObject[]): Record<number, string> =>
    Object.fromEntries([...ownDataWrites({ objects: readers, variables: [tag] }, readers)].map(([slot, form]) => [slot, form.write("a<b")]));

  it("take the form of the block texts where no other form reads the variable", () => {
    expect(written([block])).toEqual({ 1: "a<<>b" });
    expect(written([block, { ...block, id: "tb2" }, lone])).toEqual({ 1: "a<<>b" });
  });

  it("take no form where two forms read the variable, and no form takes a slot of its own", () => {
    for (const readers of [[block, txt], [block, lines], [qr, txt]]) {
      expect(written(readers)).toEqual({});
      expect(layouts(readers).ownData.row.variables).toEqual([tag]);
    }
  });

  it("keep the shared layout unless they take a form", () => {
    expect(layouts([block]).shared.slot(tag).write("a<b")).toBe("a<b");
    expect(layouts([block]).ownData.slot(tag).write("a<b")).toBe("a<<>b");
    expect(layouts([block, txt]).ownData.slot(tag).write("a<b")).toBe("a<b");
  });
});
