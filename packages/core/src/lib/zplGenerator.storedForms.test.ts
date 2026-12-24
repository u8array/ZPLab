import { describe, expect, it } from "vitest";
import { loneBindForm, ObjectRegistry, RAW_FORM, type LeafObject, type LeafType } from "../registry";
import { pageLabelConfig, type LabelObject, type Page } from "../types/Group";
import { baseVariableOf, type DesignVariable } from "../types/Variable";
import { generateBatchZpl, generateMultiPageZPL, generateStoredFormatBlock, storedFormatReformedVariables, storedFormatSlotVariables } from "./zplGenerator";
import { parseDesignFile, serializeDesign } from "./designFile";
import { FIELD_EMBED_CHARS } from "../types/embedChar";
import { withStoredFormatPath } from "./storedFormat";
import { importZplText } from "./zplImportService";

const label = { widthMm: 100, heightMm: 150, dpmm: 8 };
const leaf = (id: string, type: LeafType, content: string, extra: object = {}, y = 20): LeafObject =>
  ({ id, type, x: 20, y, rotation: 0, positionType: "FO", props: { ...ObjectRegistry[type].defaultProps, content, ...extra } }) as LeafObject;
const tag: DesignVariable = { id: "t", name: "tag", fnNumber: 1, defaultValue: "" };
const qr = leaf("qr", "qrcode", "«tag»");
const txt = leaf("txt", "text", "«tag»", {}, 410);
const CROWDED = FIELD_EMBED_CHARS.join("");
const QR_FIELD = "^FO20,20^BY,,10^BQN,2,4";
const TEXT_FIELD = "^FO20,415^A0N,30,0";
const HEAD = `^XA\n^DFE:LBL.ZPL\n^FXZPLab:{"dpmm":8,"w":100,"h":150}^FS\n^PW800\n^LL1200\n^CI28\n`;

type PageOptions = Pick<Page, "storedFormatPath" | "storedFormatDelivery" | "storedFormatSlots">;
const STORES: PageOptions = { storedFormatPath: "E:LBL.ZPL", storedFormatSlots: "forms" };
const SETUP: PageOptions = { ...STORES, storedFormatDelivery: "setup" };
const HELD: PageOptions = { ...STORES, storedFormatDelivery: "printer" };

const batch = (objects: LabelObject[], values: string[], page: PageOptions, variables = [tag]): string =>
  generateBatchZpl(pageLabelConfig(label, page), objects, variables, { headers: ["asset"], rows: values.map((v) => [v]) }, { bindings: { t: "asset" } });
const setupBlock = (objects: LabelObject[], variables = [tag]): string => generateStoredFormatBlock(pageLabelConfig(label, SETUP), objects, variables);
const recallPage = (objects: LabelObject[], typed: string): string => generateMultiPageZPL(label, [{ objects, ...HELD }], [{ ...tag, defaultValue: typed }], [tag]);
const storingPage = (objects: LabelObject[], variables = [tag]): string => generateMultiPageZPL(label, [{ objects, ...STORES }], variables);
const recallOf = (...fields: string[]): string => ["^XA", "^XFE:LBL.ZPL", ...fields, "^XZ"].join("\n");
const slotsIn = (zpl: string): number[] => [...new Set([...zpl.matchAll(/\^FN(\d+)/g)].map((m) => Number(m[1])))].sort((a, b) => a - b);

describe("a QR code and a text field on one variable in a format the printer holds", () => {
  it("stores each field on the slot of its form through the setup script", () => {
    expect(setupBlock([qr, txt])).toBe(`${HEAD}${QR_FIELD}^FN2001^FS\n${TEXT_FIELD}^FN1^FS\n^XZ`);
  });

  it("recalls the text raw on its slot and the QR code with its prefix on the slot of its form", () => {
    for (const page of [SETUP, HELD]) {
      expect(batch([qr, txt], ["DE-ASSET-001"], page)).toBe(recallOf("^FN1^FDDE-ASSET-001^FS", "^FN2001^FDQA,DE-ASSET-001^FS"));
    }
  });

  it("fills both slots of a page that only recalls with the value typed for the variable", () => {
    expect(recallPage([qr, txt], "typed")).toBe(recallOf("^FN1^FDtyped^FS", "^FN2001^FDQA,typed^FS"));
  });

  it("fills both slots of every label of a row with the value typed where the batch binds no column", () => {
    const row = { ...label, widthMm: 40, labelsAcross: { count: 2, gapMm: 2, separate: true } };
    const zpl = generateBatchZpl(pageLabelConfig(row, HELD), [{ ...qr, repeat: true }, { ...txt, repeat: true }], [{ ...tag, defaultValue: "typed" }], { headers: ["other"], rows: [["x"], ["y"]] }, { bindings: {} }, [tag]);
    expect(zpl).toBe(recallOf("^FN1^FDtyped^FS", "^FN101^FDtyped^FS", "^FN2001^FDQA,typed^FS", "^FN2101^FDQA,typed^FS"));
  });

  it("fills every slot that a batch stored under the name of the page", () => {
    const [format = ""] = batch([qr, txt], ["DE-ASSET-001"], STORES).split("\n^XA\n");
    expect(slotsIn(format)).toEqual([1, 2001]);
    expect(slotsIn(batch([qr, txt], ["DE-ASSET-002"], HELD))).toEqual([1, 2001]);
  });

  it("lists the slot of each form under the name of the variable", () => {
    const slots = storedFormatSlotVariables(pageLabelConfig(label, STORES), [qr, txt], [tag]);
    expect(slots.map((v) => `${v.fnNumber} ${baseVariableOf(v).name}`)).toEqual(["1 tag", "2001 tag"]);
  });
});

describe("a page that stores its format in the document export", () => {
  const filled = { ...tag, defaultValue: "D1" };

  it("writes each form of a variable on a slot of its own", () => {
    expect(storingPage([qr, txt], [filled])).toBe(`${HEAD}${QR_FIELD}^FN2001^FDQA,D1^FS\n${TEXT_FIELD}^FN1^FDD1^FS\n^XZ`);
  });

  it("keeps both fields on the slot of the variable where the name is one ^XF could never recall", () => {
    const zpl = generateMultiPageZPL(label, [{ objects: [qr, txt], storedFormatPath: "E:VERYLONGNAME12.ZPL" }], [filled]);
    expect(zpl).toContain(`${QR_FIELD}^FN1^FDQA,D1^FS\n${TEXT_FIELD}^FN1^FDD1^FS`);
  });

  it("declares the slot of a mixed field bare where its default is empty", () => {
    const mixed = leaf("mix", "text", "A «tag» B", {}, 410);
    expect(storingPage([mixed])).toBe(`${HEAD}^FO32000,32000^FN1^FS\n${TEXT_FIELD}^FE#^FDA #1# B^FS\n^XZ`);
    expect(storingPage([mixed], [filled])).toContain("^FO32000,32000^FN1^FDD1^FS");
  });

  it("keeps the empty ^FD of that declaration on a page that stores no format", () => {
    const mixed = leaf("mix", "text", "A «tag» B", {}, 410);
    expect(generateMultiPageZPL(label, [{ objects: [mixed] }], [tag])).toContain("^FO32000,32000^FN1^FD^FS");
  });

  it("writes the fields an imported page adds on the slots of their forms and replays the rest", () => {
    const KEPT = "^XA^DFE:LBL.ZPL^FS\n^FO20,600^A0N,30,0^FDkept^FS";
    const imported = importZplText(`${KEPT}\n^XZ`, 8);
    const [page] = imported.pages;
    if (!page?.overlay?.regenSafe) throw new Error("fixture");
    expect(page).not.toHaveProperty("storedFormatSlots");
    const zpl = generateMultiPageZPL({ ...label, ...imported.labelConfig }, [{ ...page, storedFormatSlots: "forms", objects: [...page.objects, qr, txt] }], [filled]);
    expect(zpl).toBe(`${KEPT}\n${QR_FIELD}^FN2001^FDQA,D1^FS\n${TEXT_FIELD}^FN1^FDD1^FS\n^XZ`);
  });
});

describe("a mixed field beside a lone QR code on one variable in a stored format", () => {
  const mixed = leaf("mix", "text", "ID: «tag»", {}, 410);
  const format = `${HEAD}^FO32000,32000^FN1^FS\n${QR_FIELD}^FN2001^FS\n${TEXT_FIELD}^FE#^FDID: #1#^FS\n^XZ`;

  it("embeds the raw slot and recalls both slots with their forms", () => {
    expect(setupBlock([qr, mixed])).toBe(format);
    expect(batch([qr, mixed], ["a1"], HELD)).toBe(recallOf("^FN1^FDa1^FS", "^FN2001^FDQA,a1^FS"));
    expect(batch([qr, mixed], ["a1"], STORES)).toBe(`${format}\n${recallOf("^FN1^FDa1^FS", "^FN2001^FDQA,a1^FS")}`);
  });
});

const SHARED: PageOptions = { storedFormatPath: "E:LBL.ZPL" };

describe("every block that stores or recalls the format of one page", () => {
  const bindable = (Object.keys(ObjectRegistry) as LeafType[]).filter((type) => ObjectRegistry[type].bindable === true);
  const VARIANTS: [LeafType, object][] = [
    ["code128", { gs1: true }],
    ["datamatrix", { gs1: true }],
    ["gs1databar", { symbology: 6 }],
    ["text", { blockWidth: 300, blockLines: 2 }],
    ["text", { textMode: "tb", blockWidth: 300, blockHeight: 60 }],
  ];
  const roster = [...bindable.map((type): [LeafType, object] => [type, {}]), ...VARIANTS].filter(([type, extra]) => loneBindForm(leaf("own", type, "«tag»", extra)).key !== RAW_FORM);

  it("covers the types that write a lone variable on a slot of its own", () => {
    expect(roster.map(([type]) => type)).toEqual(expect.arrayContaining(["qrcode", "code128", "upce", "datamatrix", "gs1databar", "text"]));
    expect(roster.filter(([, extra]) => Object.keys(extra).length > 0)).toHaveLength(VARIANTS.length);
  });

  const LAYOUTS: [string, PageOptions, number][] = [["forms", STORES, 2], ["shared", SHARED, 1]];
  const cases = LAYOUTS.flatMap(([layout, stores, slots]) => roster.map(([type, extra]): [string, LeafType, object, PageOptions, number] => [layout, type, extra, stores, slots]));

  it.each(cases)("names the same slots with the same bytes in the %s layout for a %s %j beside a text", (_layout, type, extra, stores, slots) => {
    const held: PageOptions = { ...stores, storedFormatDelivery: "printer" };
    const objects = [leaf("own", type, "«tag»", extra), txt];
    const value = "0123456";
    const [format = "", recall = ""] = batch(objects, [value], stores).split("\n^XA\n");
    expect(slotsIn(format)).toHaveLength(slots);
    expect(generateStoredFormatBlock(pageLabelConfig(label, { ...stores, storedFormatDelivery: "setup" }), objects, [tag])).toBe(format);
    expect(slotsIn(recall)).toEqual(slotsIn(format));
    expect(batch(objects, [value], held)).toBe(`^XA\n${recall}`);
    expect(generateMultiPageZPL(label, [{ objects, ...held }], [{ ...tag, defaultValue: value }], [tag])).toBe(`^XA\n${recall}`);
    expect(storedFormatSlotVariables(pageLabelConfig(label, stores), objects, [tag]).map((v) => v.fnNumber)).toEqual(slotsIn(format));
    expect(slotsIn(generateMultiPageZPL(label, [{ objects, ...stores }], [tag]))).toEqual(slotsIn(format));
  });
});

describe("a named page that remembers no slot layout", () => {
  const filled = { ...tag, defaultValue: "D1" };
  const format = `${HEAD}${QR_FIELD}^FN1^FS\n${TEXT_FIELD}^FN1^FS\n^XZ`;
  const recall = recallOf("^FN1^FDQA,a1^FS");

  it("keeps the QR code and the text on the slot of the variable in every block", () => {
    expect(batch([qr, txt], ["a1"], SHARED)).toBe(`${format}\n${recall}`);
    expect(generateStoredFormatBlock(pageLabelConfig(label, { ...SHARED, storedFormatDelivery: "setup" }), [qr, txt], [tag])).toBe(format);
    expect(batch([qr, txt], ["a1"], { ...SHARED, storedFormatDelivery: "printer" })).toBe(recall);
    expect(generateMultiPageZPL(label, [{ objects: [qr, txt], ...SHARED, storedFormatDelivery: "printer" }], [{ ...tag, defaultValue: "a1" }], [tag])).toBe(recall);
    expect(generateMultiPageZPL(label, [{ objects: [qr, txt], ...SHARED }], [filled])).toBe(`${HEAD}${QR_FIELD}^FN1^FDQA,D1^FS\n${TEXT_FIELD}^FN1^FDD1^FS\n^XZ`);
    expect(storedFormatSlotVariables(pageLabelConfig(label, SHARED), [qr, txt], [tag]).map((v) => v.fnNumber)).toEqual([1]);
  });

  it("recalls no slot of a form for any field of the page", () => {
    const fields = [qr, txt, leaf("bc", "code128", "«tag»", {}, 600), leaf("mix", "text", "ID «tag»", {}, 700), leaf("dm", "datamatrix", "x«tag»", {}, 800)];
    for (const way of ["setup", "printer"] as const) {
      const held: PageOptions = { ...SHARED, storedFormatDelivery: way };
      expect(slotsIn(batch(fields, ["a1"], held))).toEqual([1]);
      expect(slotsIn(generateMultiPageZPL(label, [{ objects: fields, ...held }], [filled], [tag]))).toEqual([1]);
    }
  });

  it("declares the slot of a mixed field bare where its default is empty", () => {
    const mixed = leaf("mix", "text", "A «tag» B", {}, 410);
    expect(generateMultiPageZPL(label, [{ objects: [mixed], ...SHARED }], [tag])).toContain("^FO32000,32000^FN1^FS\n");
  });

  it("writes the value of a mixed block text raw where the page remembers no slot layout and escaped in the layout of forms", () => {
    const block = leaf("mix", "text", "ID «tag»", { blockWidth: 300, blockLines: 2 }, 410);
    const recall = (page: PageOptions): string => batch([block], ["a\\&b"], { ...page, storedFormatDelivery: "printer" });
    expect(recall(SHARED)).toBe(recallOf("^FN1^FDa\\&b^FS"));
    expect(recall(STORES)).toBe(recallOf("^FN1^FDa\\\\&b^FS"));
  });

  it("splits the forms in a batch under its own path", () => {
    const long = "E:VERYLONGNAME12.ZPL";
    for (const page of [{}, { storedFormatPath: long }, { storedFormatPath: long, storedFormatSlots: "forms" as const }]) {
      expect(slotsIn(batch([qr, txt], ["a1"], page))).toEqual([1, 2001]);
    }
  });
});

describe("a leaf that names a variable and takes no slot", () => {
  const filled = { ...tag, defaultValue: "D1" };
  const mixed = leaf("mix", "text", "ID «tag»", {}, 410);
  const graphic = leaf("gfa", "qrcode", "«tag»", { rotation: "R" });
  const counter = leaf("sn", "text", "«tag»", { serial: { increment: 1, zplMode: "SN" } }, 700);
  const DECLARED = "^FO32000,32000^FN1";

  it("declares the slot a mixed field reads beside a rotated QR code drawn as a graphic", () => {
    const objects = [graphic, leaf("bc", "code128", "«tag»", {}, 600), mixed];
    expect(setupBlock(objects, [filled])).toContain(`${DECLARED}^FS\n`);
    expect(storingPage(objects, [filled])).toContain(`${DECLARED}^FDD1^FS\n`);
    expect(batch(objects, ["v1"], HELD, [filled])).toBe(recallOf("^FN1^FDv1^FS", "^FN2001^FDv1^FS"));
    expect(storedFormatSlotVariables(pageLabelConfig(label, STORES), objects, [filled]).map((v) => v.fnNumber)).toEqual([1, 2001]);
  });

  it("declares the slot a mixed field reads beside a counter, also on a page that stores no format", () => {
    expect(generateMultiPageZPL(label, [{ objects: [counter, mixed] }], [filled])).toContain(`${DECLARED}^FDD1^FS\n`);
    expect(batch([counter, mixed], ["v1"], HELD, [filled])).toBe(recallOf("^FN1^FDv1^FS"));
  });

  it("gives a counter no form of the variable", () => {
    expect(slotsIn(setupBlock([counter, qr], [filled]))).toEqual([1]);
  });

  it("escapes the default a mixed Code 128 embeds beside a counter", () => {
    const zpl = generateMultiPageZPL(label, [{ objects: [counter, leaf("bc", "code128", "x«tag»y", {}, 600)] }], [{ ...tag, defaultValue: "A>B" }]);
    expect(zpl).toContain(`${DECLARED}^FDA>0B^FS\n`);
  });

  it("declares no slot that only a graphic names, so the rows of the batch import again", () => {
    const b: DesignVariable = { id: "b", name: "b", fnNumber: 2, defaultValue: "b0" };
    const objects = [leaf("gfa", "qrcode", "x«tag»y", { rotation: "R" }), leaf("mix", "text", "T «tag» «b»", {}, 410)];
    const job = generateBatchZpl(pageLabelConfig(label, {}), objects, [filled, b], { headers: ["a", "b"], rows: [["a1", "b1"], ["a2", "b2"]] }, { bindings: { t: "a", b: "b" } });
    expect(slotsIn(job)).toEqual([8001]);
    const imported = importZplText(job, 8);
    expect(imported.pages).toHaveLength(1);
    expect(imported.batch?.dataset.rows).toEqual([["T a1 b1"], ["T a2 b2"]]);
  });
});

describe("a variable with a prompt on a text and a Code 128", () => {
  const asked: DesignVariable = { ...tag, prompt: "Scan tag" };
  const objects = [txt, leaf("bc", "code128", "«tag»", {}, 600)];
  const BC_FIELD = "^FO20,600^BY2^BCN,100,Y,N,N";
  const format = `${HEAD}${TEXT_FIELD}^FN1"Scan tag"^FS\n${BC_FIELD}^FN1"Scan tag"^FS\n^XZ`;

  it("keeps one slot in every block under the name of the page", () => {
    expect(setupBlock(objects, [asked])).toBe(format);
    expect(batch(objects, ["v1"], STORES, [asked])).toBe(`${format}\n${recallOf("^FN1^FDv1^FS")}`);
    expect(batch(objects, ["v1"], HELD, [asked])).toBe(recallOf("^FN1^FDv1^FS"));
    expect(slotsIn(storingPage(objects, [asked]))).toEqual([1]);
    expect(storedFormatSlotVariables(pageLabelConfig(label, STORES), objects, [asked]).map((v) => v.fnNumber)).toEqual([1]);
  });

  it("keeps one slot on every label of a row", () => {
    const row = { ...label, widthMm: 40, labelsAcross: { count: 2, gapMm: 2, separate: true } };
    const repeated = objects.map((o) => ({ ...o, repeat: true }));
    expect(slotsIn(generateStoredFormatBlock(pageLabelConfig(row, SETUP), repeated, [asked]))).toEqual([1, 101]);
  });

  it("gives each form its slot in a batch under its own path", () => {
    expect(slotsIn(batch(objects, ["v1"], {}, [asked]))).toEqual([1, 2001]);
  });
});

describe("the slot list of a page under a name ^XF could never recall", () => {
  it.each(["E:VERYLONGNAME12.ZPL", "E:LBL.GRF"])("names the slots the document stores under %s", (storedFormatPath) => {
    const filled = { ...tag, defaultValue: "D1" };
    for (const objects of [[qr, txt], [qr, leaf("mix", "text", "ID «tag»", {}, 410)]]) {
      const stored = slotsIn(generateMultiPageZPL(label, [{ objects, storedFormatPath }], [filled]));
      expect(stored).toEqual([1]);
      expect(storedFormatSlotVariables(pageLabelConfig(label, { storedFormatPath }), objects, [filled]).map((v) => v.fnNumber)).toEqual(stored);
    }
  });
});

describe("the variables a recall prints another way once each form takes its own slot", () => {
  const named = pageLabelConfig(label, { storedFormatPath: "E:LBL.ZPL" });
  const mixed = (extra: object = {}): LeafObject => leaf("mix", "text", "ID «tag»", extra, 410);

  it.each<[string, LeafObject[]]>([
    ["a QR code and a text share", [qr, txt]],
    ["only a mixed block text reads", [mixed({ blockWidth: 300, blockLines: 2 })]],
    ["a Code 128 and a block text share", [leaf("bc", "code128", "«tag»"), leaf("fb", "text", "«tag»", { blockWidth: 300, blockLines: 2 }, 410)]],
  ])("names the variable %s", (_readers, objects) => {
    expect(storedFormatReformedVariables(named, objects, [tag])).toEqual([tag]);
  });

  it.each<[string, LeafObject[]]>([
    ["one text reads", [txt]],
    ["two texts read", [txt, leaf("txt2", "text", "«tag»", {}, 600)]],
    ["only a mixed text reads", [mixed()]],
  ])("names no variable %s", (_readers, objects) => {
    expect(storedFormatReformedVariables(named, objects, [tag])).toEqual([]);
  });

  it("names no variable of a mixed block text whose data leaves no character free for ^FE", () => {
    const crowded = leaf("mix", "text", `${CROWDED} «tag»`, { blockWidth: 300, blockLines: 2 }, 410);
    expect(storedFormatReformedVariables(named, [crowded], [tag])).toEqual([]);
  });

  it("names the variables in the order of their slots", () => {
    const lot: DesignVariable = { id: "l", name: "lot", fnNumber: 2, defaultValue: "" };
    const objects = [leaf("mix", "text", "ID «lot»", { blockWidth: 300, blockLines: 2 }, 600), qr, txt];
    expect(storedFormatReformedVariables(named, objects, [lot, tag])).toEqual([tag, lot]);
  });

  it("names no variable with a prompt that a QR code and a text share", () => {
    const asked = { ...tag, prompt: "Enter tag" };
    expect(storedFormatReformedVariables(named, [qr, txt], [asked])).toEqual([]);
  });

  it("names a variable once that a QR code and a text share on a row of labels", () => {
    const row = pageLabelConfig({ ...label, widthMm: 40, labelsAcross: { count: 2, gapMm: 2, separate: true } }, { storedFormatPath: "E:LBL.ZPL" });
    const small = [leaf("qr", "qrcode", "«tag»", { magnification: 2 }), leaf("txt", "text", "«tag»", {}, 200)];
    expect(storedFormatReformedVariables(row, small, [tag])).toEqual([tag]);
  });
});

const filled = { ...tag, defaultValue: "A1" };

describe("a page whose mixed fields leave no character for ^FE that all of them could share", () => {
  const first = leaf("m1", "text", "@|%&?! «tag»", {}, 410);
  const second = leaf("m2", "text", "#|%&?! «tag»", {}, 600);

  it("marks the embed of each field with a character its own data leaves free and declares the slot", () => {
    const zpl = generateMultiPageZPL(label, [{ objects: [first, second] }], [filled]);
    expect(zpl).toContain(`^FO32000,32000^FN1^FDA1^FS\n${TEXT_FIELD}^FE#^FD@|%&?! #1#^FS\n^FO20,605^A0N,30,0^FE@^FD#|%&?! @1@^FS\n`);
  });

  it("marks the embed of a field that holds all seven characters of a page with the next one", () => {
    const zpl = generateMultiPageZPL(label, [{ objects: [leaf("m", "text", "#@|%&?! «tag»", {}, 410)] }], [filled]);
    expect(zpl).toContain(`${TEXT_FIELD}^FE$^FD#@|%&?! $1$^FS\n`);
  });

  it("recalls the embeds of both fields from a format the printer holds", () => {
    expect(setupBlock([first, second])).toContain(`^FO32000,32000^FN1^FS\n${TEXT_FIELD}^FE#^FD@|%&?! #1#^FS\n`);
    expect(batch([first, second], ["v1"], HELD)).toBe(recallOf("^FN1^FDv1^FS"));
  });

  it("gives the QR code beside such a field the slot of its form", () => {
    const zpl = storingPage([leaf("m", "text", "#@|%&?! «tag»", {}, 410), qr], [filled]);
    expect(zpl).toContain(`${TEXT_FIELD}^FE$^FD#@|%&?! $1$^FS\n`);
    expect(slotsIn(zpl)).toEqual([1, 2001]);
  });
});

describe("a mixed field whose data leaves no character free for ^FE", () => {
  const unarmed = leaf("mix", "text", `${CROWDED} «tag»`, { textMode: "tb", blockWidth: 300, blockHeight: 60 }, 410);

  it("prints its marker as typed and declares no slot", () => {
    const zpl = generateMultiPageZPL(label, [{ objects: [unarmed] }], [filled]);
    expect(zpl).toContain(`^FD${CROWDED} «tag»^FS\n`);
    expect(slotsIn(zpl)).toEqual([]);
  });

  it("declares no slot where a Code 128 escape writes the last free character", () => {
    const escaped = leaf("bc", "code128", `${CROWDED.replace("=", "")}~ «tag»`);
    const zpl = generateMultiPageZPL(label, [{ objects: [escaped] }], [filled]);
    expect(zpl).not.toContain("^FE");
    expect(slotsIn(zpl)).toEqual([]);
  });

  it("leaves the fields beside it their embeds", () => {
    const zpl = generateMultiPageZPL(label, [{ objects: [unarmed, leaf("m", "text", "ID «tag»", {}, 600)] }], [filled]);
    expect(zpl).toContain("^FO20,605^A0N,30,0^FE#^FDID #1#^FS\n");
  });

  const tilde = { ...tag, defaultValue: "A~B" };
  const CODE128 = "^FO20,600^BY2^BCN,100,Y,N,N";

  it("leaves a Code 128 that embeds its variable the escape of a Code 128", () => {
    const zpl = generateMultiPageZPL(label, [{ objects: [unarmed, leaf("bc", "code128", "ID «tag»", {}, 600)] }], [tilde]);
    expect(zpl).toContain(`^FO32000,32000^FN1^FDA>=B^FS\n`);
    expect(zpl).toContain(`${CODE128}^FE#^FDID #1#^FS\n`);
  });

  it("leaves a Code 128 bound to its variable alone the escape of a Code 128", () => {
    const zpl = generateMultiPageZPL(label, [{ objects: [unarmed, leaf("bc", "code128", "«tag»", {}, 600)] }], [tilde]);
    expect(zpl).toContain(`${CODE128}^FN1^FDA>=B^FS\n`);
  });

  it("keeps its marker where the page takes a name, and the Code 128 beside it the slot of the variable", () => {
    const zpl = storingPage([unarmed, leaf("bc", "code128", "«tag»", {}, 600)], [tilde]);
    expect(zpl).toContain(`^FD${CROWDED} «tag»^FS\n`);
    expect(zpl).toContain(`${CODE128}^FN1^FDA>=B^FS\n`);
  });
});

describe("a field that reads a clock", () => {
  it("marks its embed with a character the clock it reads leaves, alone and beside a field that leaves the page none", () => {
    const tertiary = leaf("clk", "text", "«clock3:Y» «tag»", {}, 410);
    for (const beside of [[], [leaf("m", "text", "#@|%&?! «tag»", {}, 600)], [leaf("m", "text", `${CROWDED} «tag»`, {}, 600)]]) {
      expect(generateMultiPageZPL(label, [{ objects: [tertiary, ...beside] }], [filled])).toContain(`${TEXT_FIELD}^FC%,{,#^FE@^FD#Y @1@^FS\n`);
    }
  });

  it("comes back byte for byte beside a field whose data leaves no character free", () => {
    const first = generateMultiPageZPL(label, [{ objects: [leaf("clk", "text", "«clock3:M» B «tag»", {}, 410), leaf("m", "text", `${CROWDED} «tag»`, {}, 600)] }], [filled]);
    const back = importZplText(first, 8, label);
    expect(generateMultiPageZPL({ ...label, ...back.labelConfig }, back.pages.map((page) => ({ ...page, overlay: undefined })), back.variables)).toBe(first);
  });

  it("prints a clock that finds no character as typed and keeps the embed off the text of its marker", () => {
    const zpl = generateMultiPageZPL(label, [{ objects: [leaf("clk", "text", "#@|%&?!$*+={[()]}«clock3:Y»«tag»", {}, 410)] }], [filled]);
    expect(zpl).toContain(`${TEXT_FIELD}^FE;^FD#@|%&?!$*+={[()]}«clock3:Y»;1;^FS\n`);
  });

  it("takes the one character its data and the clocks it reads leave free", () => {
    const rest = FIELD_EMBED_CHARS.filter((c) => !"#@%".includes(c)).join("");
    const objects = [leaf("clk", "text", `«clock3:M» «tag» «clock:Y» ${rest}`, {}, 410), leaf("m", "text", "#@% «tag»", {}, 600)];
    const first = generateMultiPageZPL(label, [{ objects }], [filled]);
    expect(first).toContain(`${TEXT_FIELD}^FC%,<,#^FE@^FD#M @1@ %Y ${rest}^FS\n`);
    const back = importZplText(first, 8, label);
    expect(generateMultiPageZPL({ ...label, ...back.labelConfig }, back.pages.map((page) => ({ ...page, overlay: undefined })), back.variables)).toBe(first);
  });

  it("picks the characters of its clocks from its own data, beside a field whose clock takes another character", () => {
    const crowded = leaf("clk", "text", ")]};/.'\"` 5%d «clock:Y» «tag»", {}, 410);
    const zpl = generateMultiPageZPL(label, [{ objects: [crowded, leaf("m", "text", "«clock:m»", {}, 600)] }], [filled]);
    expect(zpl).toContain(`${TEXT_FIELD}^FC$,{,#^FE#^FD)]};/.'"\` 5%d $Y #1#^FS\n`);
    expect(zpl).toContain("^FO20,605^A0N,30,0^FC%,{,#^FD%m^FS\n");
  });

  it("arms its clock beside a field whose data leaves a clock no character", () => {
    const zpl = generateMultiPageZPL(label, [{ objects: [leaf("d", "text", "{<[(? «clock2:H»", {}, 410), leaf("m", "text", "«clock2:M»", {}, 600)] }], []);
    expect(zpl).toContain(`${TEXT_FIELD}^FD{<[(? «clock2:H»^FS\n^FO20,605^A0N,30,0^FC%,{,#^FD{M^FS\n`);
  });

  const OFFSET = { ...label, secondaryClockOffset: { days: 1 } };
  const DEAD = leaf("d", "text", "{<[(? «clock2:H»", {}, 410);

  it("sets the offset of a clock where a field of the page arms a clock", () => {
    expect(generateMultiPageZPL(OFFSET, [{ objects: [DEAD, leaf("m", "text", "«clock2:M»", {}, 600)] }], [])).toContain("^SO2,0,1,0,0,0,0\n");
  });

  it("sets no offset where no field of the page arms a clock", () => {
    expect(generateMultiPageZPL(OFFSET, [{ objects: [DEAD] }], [])).not.toContain("^SO2");
  });

  it("leaves its embed unarmed where the clocks it reads take the last characters its data leaves free", () => {
    const rest = FIELD_EMBED_CHARS.filter((c) => !"%{#".includes(c)).join("");
    const field = leaf("clk", "text", `${rest} «clock:Y» «clock2:H» «clock3:M» «tag»`, {}, 410);
    expect(generateMultiPageZPL(label, [{ objects: [field] }], [filled])).toContain(`${TEXT_FIELD}^FC%,{,#^FD${rest} %Y {H #M «tag»^FS\n`);
    expect(generateMultiPageZPL(label, [{ objects: [{ ...field, embedChar: "<" }] }], [filled])).toContain(`${TEXT_FIELD}^FC%,{,#^FE<^FD${rest} %Y {H #M <1<^FS\n`);
  });

  it("takes the colon for its embed where its clocks are armed", () => {
    const rest = FIELD_EMBED_CHARS.filter((c) => !"%{#:".includes(c)).join("");
    const field = leaf("clk", "text", `${rest} «clock:Y» «clock2:H» «clock3:M» «tag»`, {}, 410);
    expect(generateMultiPageZPL(label, [{ objects: [field] }], [filled])).toContain(`${TEXT_FIELD}^FC%,{,#^FE:^FD${rest} %Y {H #M :1:^FS\n`);
  });

  it("picks the character of a clock against the data a GS1 DataMatrix writes", () => {
    const zpl = generateMultiPageZPL(label, [{ objects: [leaf("dm", "datamatrix", "(10)A{<[?«clock2:H»", { gs1: true })] }], []);
    expect(zpl).toContain("^FC%,(,#^FD_110A{<[?(H^FS");
    const back = importZplText(zpl, 8, label);
    expect(generateMultiPageZPL({ ...label, ...back.labelConfig }, back.pages.map((page) => ({ ...page, overlay: undefined })), back.variables)).toBe(zpl);
  });

  it("marks its embed with a character its data holds nowhere, where a chip stands between two halves of the name of a variable", () => {
    const named = { id: "n", name: "x\u001d#", fnNumber: 2, defaultValue: "N" };
    const zpl = generateMultiPageZPL(label, [{ objects: [leaf("q", "qrcode", "«x«ctrl:GS»#» «tag» «clock3:M»")] }], [filled, named]);
    expect(zpl).toContain("^FH_^FC%,{,@^FE|^FDQA,«x_1D#» |1| @M^FS");
  });

  it("comes back byte for byte where two fields mark their clocks with a character each of their own", () => {
    const first = generateMultiPageZPL(label, [{ objects: [leaf("a", "text", "5% «clock:Y»", {}, 410), leaf("b", "text", "«clock:m» «clock2:H»", {}, 600)] }], []);
    expect(first).toContain(`${TEXT_FIELD}^FC$,{,#^FD5% $Y^FS\n^FO20,605^A0N,30,0^FC%,{,#^FD%m {H^FS\n`);
    const back = importZplText(first, 8, label);
    expect(generateMultiPageZPL({ ...label, ...back.labelConfig }, back.pages.map((page) => ({ ...page, overlay: undefined })), back.variables)).toBe(first);
  });
});

const opened = (zpl: string, known?: Parameters<typeof importZplText>[3]) => {
  const imported = importZplText(zpl, 8, label, known);
  const [page] = imported.pages;
  if (!page?.overlay) throw new Error("fixture");
  return { page, variables: imported.variables, label: { ...label, ...imported.labelConfig } };
};
const storedAndRecalled = (design: ReturnType<typeof opened>, page: Page): string[] =>
  generateMultiPageZPL(design.label, [page, { ...page, overlay: undefined, storedFormatDelivery: "printer" }], design.variables, design.variables).split("\n^XA\n");

describe("an imported page whose fields each mark their embeds with a character of their own", () => {
  const source = (...fields: string[]): string => ["^XA", "^FO32000,32000^FN1^FS", ...fields, "^FO20,400^BY2^BCN,100,Y,N,N^FN1^FS", "^XZ"].join("\n");
  const OWN = ["^FO20,20^A0N,30,0^FB300,2^FE#^FD@|%&?! #1#^FS", "^FO20,200^A0N,30,0^FE@^FD#|%&?! @1@^FS"];

  it("embeds the variable in both fields again once the page is written anew", () => {
    const design = opened(source(...OWN));
    const zpl = generateMultiPageZPL(design.label, [{ ...design.page, overlay: undefined }], design.variables);
    expect(zpl).toContain("^FE#^FD@|%&?! #1#^FS\n");
    expect(zpl).toContain("^FE@^FD#|%&?! @1@^FS\n");
  });

  it("gives the Code 128 beside them a slot of its own form once the page takes a name", () => {
    const design = opened(source(...OWN));
    const [format = "", recall = ""] = storedAndRecalled(design, withStoredFormatPath(design.page, "E:LBL.ZPL"));
    expect(format).toContain("^FE#^FD@|%&?! #4001#^FS\n^FO20,200^A0N,30,0^FE@^FD#|%&?! @1@^FS\n^FO20,400^BY2^BCN,100,Y,N,N^FN2001^FD^FS");
    expect(slotsIn(recall)).toEqual(slotsIn(format));
  });

  it("writes each field with its own character and comes back byte for byte", () => {
    const first = generateMultiPageZPL(label, [{ objects: [leaf("m1", "text", "@|%&?! «tag»", {}, 410), leaf("m2", "text", "#|%&?! «tag»", {}, 600)] }], [filled]);
    const again = opened(first);
    expect(generateMultiPageZPL(again.label, [{ ...again.page, overlay: undefined }], again.variables)).toBe(first);
  });

  it("replays a counter whose bytes embed a slot", () => {
    const counter = "^FO20,20^A0N,30,0^FE#^FDA#1#001^SF%%%dd,1^FS";
    const design = opened(source(counter));
    const [format = ""] = storedAndRecalled(design, withStoredFormatPath(design.page, "E:LBL.ZPL"));
    expect(format).toContain(counter);
  });

  it("replays bytes that embed a slot through a character no field of this writer takes, while the page stores no format", () => {
    const foreign = `^FO20,20^A0N,30,0^FE<^FD${CROWDED} <1<^FS`;
    const design = opened(source(foreign));
    expect(generateMultiPageZPL(design.label, [design.page], design.variables)).toContain(foreign);
  });

  it("replays bytes that embed a slot through a foreign character beside a text on that slot under a name", () => {
    const foreign = `^FO20,20^A0N,30,0^FE<^FD${CROWDED} <1<^FS`;
    const design = opened(["^XA", "^FO32000,32000^FN1^FS", foreign, "^FO20,200^A0N,30,0^FN1^FS", "^XZ"].join("\n"));
    const [format = "", recall = ""] = storedAndRecalled(design, withStoredFormatPath(design.page, "E:LBL.ZPL"));
    expect(format).toContain(foreign);
    expect(slotsIn(recall)).toEqual([1]);
  });

  it("replays a stored page byte for byte where a second field prints a marker as typed beside a Code 128 on the slot of that name", () => {
    const foreign = `^FO20,20^A0N,30,0^FE<^FD${CROWDED} <1<^FS`;
    const typed = `^FO20,300^A0N,30,0^FD${CROWDED} «field_2»^FS`;
    const stored = ["^XA", "^DFE:LBL.ZPL", foreign, "^FO20,200^A0N,30,0^FN1^FS", typed, "^FO20,400^BY2^BCN,100,Y,N,N^FN2^FS", "^XZ"].join("\n");
    const design = opened(stored);
    const [format = "", recall = ""] = storedAndRecalled(design, design.page);
    expect(format).toBe(stored);
    expect(slotsIn(recall)).toEqual([1, 2]);
  });

});

describe("an imported field that arms ^FE with a character this writer never picks", () => {
  const FOREIGN = `^FO20,20^A0N,30,0^FE<^FD${CROWDED} <1<^FS`;
  const CODE128 = "^FO20,400^BY2^BCN,100,Y,N,N";
  const beside128 = ["^XA", "^FO32000,32000^FN1^FS", FOREIGN, `${CODE128}^FN1^FS`, "^XZ"].join("\n");

  it("keeps the character on its field", () => {
    expect(opened(beside128).page.objects.map((o) => o.embedChar)).toEqual(["<", undefined]);
  });

  it("embeds the variable with that character again once the page is written anew", () => {
    const design = opened(beside128);
    expect(generateMultiPageZPL(design.label, [{ ...design.page, overlay: undefined }], design.variables)).toContain(FOREIGN);
  });

  it("keeps the embed and fills its slot from the recall under a name", () => {
    const design = opened(beside128);
    const [format = "", recall = ""] = storedAndRecalled(design, withStoredFormatPath(design.page, "E:LBL.ZPL"));
    expect(format).toContain(`${FOREIGN}\n${CODE128}^FN2001^FD^FS`);
    expect(slotsIn(recall)).toEqual([1, 2001]);
  });

  it("fills the slot from the recall where only that field reads it", () => {
    const stored = ["^XA", "^DFE:LBL.ZPL", FOREIGN, "^XZ"].join("\n");
    const design = opened(stored);
    const [format = "", recall = ""] = storedAndRecalled(design, design.page);
    expect(format).toBe(stored);
    expect(slotsIn(recall)).toEqual([1]);
  });

  it("replays a field with a foreign character beside one whose text names a second variable, and that one keeps its embed", () => {
    const named = `^FO20,100^A0N,30,0^FE<^FD${CROWDED} <1< «field_2»^FS`;
    const design = opened(["^XA", "^DFE:LBL.ZPL", FOREIGN, named, "^FO20,200^A0N,30,0^FN1^FS", `${CODE128}^FN2^FS`, "^XZ"].join("\n"));
    const [format = ""] = storedAndRecalled(design, design.page);
    expect(format).toContain(FOREIGN);
    expect(format).toContain(`^FO20,100^A0N,30,0^FE<^FD${CROWDED} <1< `);
  });

  it("fills the slot from the recall where a clock stands in the field, and its data holds every other character", () => {
    const clocked = `^FO20,20^A0N,30,0^FC%,{,#^FE@^FD%Y ${CROWDED.replace("@", "")} @1@^FS`;
    const stored = ["^XA", "^DFE:LBL.ZPL", clocked, "^XZ"].join("\n");
    const design = opened(stored);
    const [format = "", recall = ""] = storedAndRecalled(design, design.page);
    expect(format).toBe(stored);
    expect(slotsIn(recall)).toEqual([1]);
  });

  const DIGIT = `^FO20,20^A0N,30,0^FE5^FD${CROWDED} 515^FS`;

  it("reads the value of a slot as its bytes hold it where a Code 128 shares the slot with a field the writer cannot arm", () => {
    const design = opened(["^XA", DIGIT, `${CODE128}^FN1^FDA>0B^FS`, "^XZ"].join("\n"));
    expect(design.variables.map((variable) => variable.defaultValue)).toEqual(["A>0B"]);
    expect(generateMultiPageZPL(design.label, [{ ...design.page, overlay: undefined }], design.variables)).toContain(`${CODE128}^FN1^FDA>0B^FS`);
  });

  it("fills a slot it shares with a Code 128 as its bytes hold the value, where the writer cannot arm the field", () => {
    const design = opened(["^XA", "^DFE:LBL.ZPL", `${CODE128}^FN1^FDA>B^FS`, DIGIT, "^XZ"].join("\n"));
    const [format = "", recall = ""] = storedAndRecalled(design, design.page);
    expect(format).toContain(DIGIT);
    expect(recall).toContain("^FN1^FDA>B^FS");
  });

  it("embeds no slot the Code 128 beside it holds in its own form, where the writer cannot arm the field", () => {
    const design = opened(["^XA", `${CODE128}^FN1^FDA>B^FS`, DIGIT, "^XZ"].join("\n"));
    const [format = ""] = storedAndRecalled(design, withStoredFormatPath(design.page, "E:LBL.ZPL"));
    expect(format).toContain(`${CODE128}^FN2001^FDA>0B^FS`);
    expect(format).not.toContain("515");
  });

  it.each<[string, (file: string) => string]>([
    ["as the import left it", (file) => file],
    ["with its variable renamed", (file) => file.replaceAll("field_1", "sku")],
    ["with its field moved", withLastFieldMoved],
  ])("reads its character off the bytes of a design file saved before the import kept it, under the encoding an earlier format set, %s", (_state, changed) => {
    const hexed = `^FO20,20^A0N,30,0^FH_^FE§^FD${CROWDED} _A71_A7^FS`;
    const source = ["^XA^CI27^FO20,20^A0N,30,0^FDh^FS^XZ", "^XA", "^DFE:LBL.ZPL", `${CODE128}^FN1^FDA>B^FS`, hexed, "^XZ"].join("\n");
    const imported = importZplText(source, 8, label);
    const file = changed(serializeDesign({ ...label, ...imported.labelConfig }, imported.pages, imported.variables));
    const loaded = parseDesignFile(asARelease(file));
    const [first, stored] = loaded.ok ? loaded.value.pages : [];
    if (!loaded.ok || !first || !stored) throw new Error("fixture");
    expect(stored.objects.map((o) => o.embedChar)).toEqual([undefined, "§"]);
    const recalled = { ...stored, overlay: undefined, storedFormatDelivery: "printer" as const };
    expect(generateMultiPageZPL(loaded.value.label, [first, stored, recalled], loaded.value.variables, loaded.value.variables)).toContain(recallOf("^FN1^FDA>B^FS"));
  });

  it.each<[string, string[]]>([
    ["an encoding", ["^XA^CI27^FO20,20^A0N,30,0^FDh^FS^XZ", `^XA${CODE128}^FN1^FDA>B^FS^FO20,20^A0N,30,0^FH_^FEé^FD${CROWDED} _C3_A91_C3_A9^FS^XZ`]],
    ["a delimiter", ["^XA^CD;^FO20;20^A0N;30;0^FDh^FS^XZ", "^XA^FO20;20^A0N;30;0^FE;^FDID ;1; #2#^FS^FO20;400^BY2^BCN;100;Y;N;N^FN1^FDA^FS^FO20;600^BY2^BCN;100;Y;N;N^FN2^FDB^FS^XZ"]],
  ])("reads a page as its import did under %s an earlier format set, where the page alone reads another embed", (_state, formats) => {
    const imported = importZplText(formats.join("\n"), 8, label);
    const loaded = parseDesignFile(savedByARelease({ ...label, ...imported.labelConfig }, imported.pages, imported.variables));
    if (!loaded.ok) throw new Error("fixture");
    expect(loaded.value.pages.map((page) => page.objects.map((o) => o.embedChar))).toEqual(imported.pages.map((page) => page.objects.map((o) => o.embedChar)));
    expect(loaded.value.pages.map((page) => page.overlay)).toEqual(imported.pages.map((page) => page.overlay));
  });

  it("reads its character as its own import did, on a page the user put behind a format of another import", () => {
    const ahead = importZplText("^XA^FO20,20^A0N,30,0^FDh^FS^CI27^XZ", 8, label);
    const hexed = `^FO20,20^A0N,30,0^FH_^FEé^FD${CROWDED} _C3_A91_C3_A9^FS`;
    const behind = importZplText(["^XA", `${CODE128}^FN1^FDA>B^FS`, hexed, "^XZ"].join("\n"), 8, label);
    const kept = behind.pages[0]?.objects.map((o) => o.embedChar);
    expect(kept).toEqual([undefined, "é"]);
    const loaded = parseDesignFile(savedByARelease({ ...label, ...behind.labelConfig }, [...ahead.pages, ...behind.pages], behind.variables));
    if (!loaded.ok) throw new Error("fixture");
    expect(loaded.value.pages[1]?.objects.map((o) => o.embedChar)).toEqual(kept);
  });

  it("comes back with its character from a design file", () => {
    const design = opened(beside128);
    const loaded = parseDesignFile(serializeDesign(design.label, [{ ...design.page, overlay: undefined }], design.variables));
    if (!loaded.ok) throw new Error("fixture");
    expect(generateMultiPageZPL(loaded.value.label, loaded.value.pages, loaded.value.variables)).toContain(FOREIGN);
  });

  const loadedWith = (c: string): string | undefined => {
    const design = opened(beside128);
    const [text, barcode] = design.page.objects;
    if (!text || !barcode) throw new Error("fixture");
    const loaded = parseDesignFile(serializeDesign(design.label, [{ objects: [{ ...text, embedChar: c }, barcode] }], design.variables));
    if (!loaded.ok) throw new Error("fixture");
    return loaded.value.pages[0]?.objects[0]?.embedChar;
  };

  it.each(["^", "~", "<<", ""])("drops the character %j from a design file, which no source arms with", (c) => {
    expect(loadedWith(c)).toBeUndefined();
  });

  it.each(["5", "A", " ", ","])("keeps the character %j in a design file, which a source can arm with", (c) => {
    expect(loadedWith(c)).toBe(c);
  });

  it.each(["A", "5", " "])("keeps the character %j, and the writer picks its own once the page is written anew", (c) => {
    const design = opened(`^XA^FO20,20^A0N,30,0^FE${c}^FDID ${c}1${c} x^FS^XZ`);
    expect(design.page.objects[0]).toMatchObject({ props: { content: "ID «field_1» x" }, embedChar: c });
    expect(generateMultiPageZPL(design.label, [{ ...design.page, overlay: undefined }], design.variables)).toContain("^FE#^FDID #1# x^FS");
  });

  it.each<[string, (design: ReturnType<typeof opened>) => string]>([
    ["with the slots of its overlay", (design) => serializeDesign(design.label, [design.page], design.variables)],
    ["without the slots of its overlay", savedWithoutSlots],
  ])("reads its character off the bytes of a design file saved before the import kept it, %s", (_slots, save) => {
    const clocked = `^FO20,20^A0N,30,0^FC%,{,#^FE<^FD%Y ${CROWDED} <1<^FS`;
    const design = opened(["^XA", "^DFE:LBL.ZPL", `${CODE128}^FN1^FDA>B^FS`, clocked, "^XZ"].join("\n"));
    const saved = JSON.parse(save(design)) as { pages: { objects: { embedChar?: string }[] }[] };
    for (const object of saved.pages[0]?.objects ?? []) delete object.embedChar;
    const loaded = parseDesignFile(JSON.stringify(saved));
    const [page] = loaded.ok ? loaded.value.pages : [];
    if (!loaded.ok || !page) throw new Error("fixture");
    expect(page.objects.map((o) => o.embedChar)).toEqual([undefined, "<"]);
    const [, recall = ""] = storedAndRecalled({ ...design, page }, page);
    expect(recall).toContain("^FN1^FDA>B^FS");
  });

  it.each(["-", "\\", ">", "_", "#"])("keeps the character %j", (c) => {
    const [field] = opened(`^XA^FO20,20^A0N,30,0^FE${c}^FDID ${c}1${c} x^FS^XZ`).page.objects;
    expect(field?.embedChar).toBe(c);
  });

  it("arms again with the underscore its source used, in hex where the field needs ^FH", () => {
    const written = (field: string): string => {
      const design = opened(["^XA", "^FO32000,32000^FN1^FS", field, `${CODE128}^FN1^FS`, "^XZ"].join("\n"));
      return generateMultiPageZPL(design.label, [{ ...design.page, overlay: undefined }], design.variables);
    };
    const plain = `^FO20,20^A0N,30,0^FE_^FD${CROWDED} _1_^FS`;
    const hexed = "^FO20,20^A0N,30,0^FH_^FE_^FDA_7EB _5F1_5F^FS";
    expect(written(plain)).toContain(plain);
    expect(written(hexed)).toContain(hexed);
  });

  it("keeps no character on a field whose data embeds nothing", () => {
    const [field] = opened("^XA^FO20,20^A0N,30,0^FE<^FDplain^FS^XZ").page.objects;
    expect(field?.embedChar).toBeUndefined();
  });
});

describe("an imported page whose text and QR code share one slot in its bytes", () => {
  const SOURCE_TEXT = TEXT_FIELD.replace("^FO20,", "^FO020,");
  const inline = opened(generateMultiPageZPL(label, [{ objects: [txt, qr] }], [filled]).replace(TEXT_FIELD, SOURCE_TEXT));

  it("stores the QR code on the slot of its form once the page takes a name and replays the text", () => {
    const [format = "", recall = ""] = storedAndRecalled(inline, withStoredFormatPath(inline.page, "E:LBL.ZPL"));
    expect(format).toContain(`${SOURCE_TEXT}^FN1^FDA1^FS\n${QR_FIELD}^FN2001^FDQA,A1^FS\n^XZ`);
    expect(recall).toBe(recallOf("^FN1^FDA1^FS", "^FN2001^FDQA,A1^FS").slice("^XA\n".length));
    expect(slotsIn(recall)).toEqual(slotsIn(format));
  });

  it("declares the slot a mixed field embeds once its Code 128 leaves it", () => {
    const design = opened(generateMultiPageZPL(label, [{ objects: [leaf("mix", "text", "ID «tag»", {}, 410), leaf("bc", "code128", "«tag»")] }], [filled]));
    const [format = "", recall = ""] = storedAndRecalled(design, withStoredFormatPath(design.page, "E:LBL.ZPL"));
    expect(format).toContain(`^FO32000,32000^FN1^FDA1^FS\n${TEXT_FIELD}^FE#^FDID #1#^FS\n^FO20,20^BY2^BCN,100,Y,N,N^FN2001^FDA1^FS\n^XZ`);
    expect(slotsIn(recall)).toEqual([1, 2001]);
  });

  it("replays both fields on the slot of the variable where the page remembers no slot layout", () => {
    const [format = "", recall = ""] = storedAndRecalled(inline, { ...inline.page, storedFormatPath: "E:LBL.ZPL" });
    expect(format).toContain(`${SOURCE_TEXT}^FN1^FDA1^FS\n${QR_FIELD}^FN1^FDQA,A1^FS\n^XZ`);
    expect(slotsIn(recall)).toEqual([1]);
  });

  it("replays a page whose bytes name the slot of each form", () => {
    const job = batch([txt, qr], ["a1"], STORES);
    const [format = ""] = job.split("\n^XA\n");
    const design = opened(job);
    expect(design.page.storedFormatSlots).toBe("forms");
    expect(design.variables).toHaveLength(1);
    expect(generateMultiPageZPL(design.label, [design.page], design.variables)).toBe(`${format}\n`);
  });
});

describe("an imported format whose bytes hold the QR code on the slot of its form", () => {
  const fromBatch = opened(batch([txt, qr], ["a1"], STORES));

  it("stores both fields on the slot of the variable once the variable has a prompt", () => {
    const asking = { ...fromBatch, variables: fromBatch.variables.map((v) => ({ ...v, prompt: "Value" })) };
    const [format = "", recall = ""] = storedAndRecalled(asking, fromBatch.page);
    expect(slotsIn(format)).toEqual([1]);
    expect(slotsIn(recall)).toEqual([1]);
  });

  it("stores both fields on the slot of the variable where the page has no slot layout", () => {
    const [format = "", recall = ""] = storedAndRecalled(fromBatch, { ...fromBatch.page, storedFormatSlots: undefined });
    expect(slotsIn(format)).toEqual([1]);
    expect(slotsIn(recall)).toEqual([1]);
  });
});

describe("an imported page that stores its format with a slot the import moved", () => {
  const source = storingPage([txt, qr], [filled]);
  const reopened = opened(source);
  const exported = (design: ReturnType<typeof opened>, pages: Page[] = [design.page]): string => generateMultiPageZPL(design.label, pages, design.variables);

  it("comes back byte for byte", () => {
    expect(reopened.variables.map((v) => v.fnNumber)).toEqual([1, 2]);
    expect(exported(reopened)).toBe(source);
  });

  it("comes back byte for byte where the import moved the slot onto the row slot of its form band", () => {
    const alone = `^XA\n^DFE:LBL.ZPL^FS\n${QR_FIELD}^FN2001^FDQA,X^FS\n^XZ\n`;
    const design = opened(alone);
    expect(design.variables.map((v) => v.fnNumber)).toEqual([1]);
    expect(exported(design)).toBe(alone);
  });

  it("comes back byte for byte where a form slot folds onto a moved variable", () => {
    const first = `^XA\n${TEXT_FIELD}^FN1^FDfirst^FS\n^XZ\n`;
    const format = `^XA\n^DFE:LBL.ZPL^FS\n${TEXT_FIELD}^FN1^FS\n${QR_FIELD}^FN2001^FS\n^XZ\n`;
    const imported = importZplText(`${first}${format}${recallOf("^FN1^FDX^FS", "^FN2001^FDQA,X^FS")}`, 8, label);
    expect(imported.pages.map((p) => p.storedFormatSlots)).toEqual([undefined, "forms"]);
    expect(imported.variables.map((v) => v.fnNumber)).toEqual([1, 2]);
    expect(generateMultiPageZPL({ ...label, ...imported.labelConfig }, imported.pages, imported.variables)).toBe(`${first}${format}`);
  });

  it("stores the QR code on the slot of its form once a text reads its variable", () => {
    const [, moved] = reopened.variables;
    const renamed = withStoredFormatPath(withStoredFormatPath(reopened.page, undefined), "E:LBL.ZPL");
    const page = { ...renamed, objects: [...renamed.objects, leaf("new", "text", `«${moved?.name}»`, {}, 600)] };
    const [format = "", recall = ""] = storedAndRecalled(reopened, page);
    expect(slotsIn(format)).toEqual([1, 2, 2002]);
    expect(slotsIn(recall)).toEqual([1, 2, 2002]);
  });

  it("comes back byte for byte from a design file", () => {
    const loaded = parseDesignFile(serializeDesign(reopened.label, [reopened.page], reopened.variables));
    if (!loaded.ok) throw new Error("fixture");
    expect(generateMultiPageZPL(loaded.value.label, loaded.value.pages, loaded.value.variables)).toBe(source);
  });

  it("comes back byte for byte from a design file saved before the overlay recorded slots", () => {
    const loaded = parseDesignFile(savedWithoutSlots(reopened));
    if (!loaded.ok) throw new Error("fixture");
    expect(generateMultiPageZPL(loaded.value.label, loaded.value.pages, loaded.value.variables)).toBe(source);
  });
});

/** The design file as a release wrote it, with no slots on its overlays and no ^FE character on its leaves. */
function savedByARelease(...design: Parameters<typeof serializeDesign>): string {
  return asARelease(serializeDesign(...design));
}

/** The design file after the user moved the last field of its last page, which marks the field as dirty. */
function withLastFieldMoved(saved: string): string {
  const file = JSON.parse(saved) as { pages: { objects: { x: number; dirty?: boolean }[] }[] };
  const field = file.pages.at(-1)?.objects.at(-1);
  if (!field) throw new Error("fixture");
  field.x += 10;
  field.dirty = true;
  return JSON.stringify(file);
}

function asARelease(saved: string): string {
  const file = JSON.parse(saved) as { pages: { objects: { embedChar?: string }[]; overlay?: { bareSlots?: unknown; filledSlots?: unknown; segments: { slots?: unknown }[] } }[] };
  for (const page of file.pages) {
    for (const object of page.objects) delete object.embedChar;
    delete page.overlay?.bareSlots;
    delete page.overlay?.filledSlots;
    for (const segment of page.overlay?.segments ?? []) delete segment.slots;
  }
  return JSON.stringify(file);
}

/** The design file saved before the overlay recorded the slots its bytes name. */
function savedWithoutSlots(design: ReturnType<typeof opened>): string {
  const { bareSlots: _bare, ...overlay } = design.page.overlay ?? { segments: [] };
  const segments = overlay.segments.map((segment) => (segment.kind === "object" ? { kind: segment.kind, objectId: segment.objectId, text: segment.text } : segment));
  return serializeDesign(design.label, [{ ...design.page, overlay: { ...overlay, segments } as Page["overlay"] }], design.variables);
}

describe("an imported page that takes a name, with a slot its bytes spell another way than the writer does", () => {
  const BARCODE_FIELD = "^FO20,700^BY2^BCN,100,Y,N,N";
  const source = (...fields: string[]): string => `^XA\n${fields.join("\n")}\n^XZ\n`;
  const text = `${TEXT_FIELD}^FN1^FDA1^FS`;
  const bareEmbed = source(text, `${BARCODE_FIELD}^FE^FDX#1#^FS`);
  const stored = (design: ReturnType<typeof opened>): string[] => storedAndRecalled(design, withStoredFormatPath(design.page, "E:LBL.ZPL"));

  it.each([
    ["an ^FE without a character", bareEmbed],
    ["a lower case ^fe#", source(text, `${BARCODE_FIELD}^fe#^FDX#1#^FS`)],
    ["a lower case ^fn1 on the field that moves", source(text, `${QR_FIELD}^fn1^FDQA,A1^FS`)],
    ["a command prefix that ^CC changed", `^XA\n^CC!\n${`${text}\n${BARCODE_FIELD}^FE#^FDX#1#^FS\n^XZ\n`.replaceAll("^", "!")}`],
    ["an ^FH that writes the embed character as _23", source(text, `${BARCODE_FIELD}^FH^FE#^FDX_231_23^FS`)],
    ["a space behind ^FN on the field that moves", source(text, `${QR_FIELD}^FN 1^FDQA,A1^FS`)],
  ])("declares every slot its recall fills for %s", (_spelling, zpl) => {
    const [format = "", recall = ""] = stored(opened(zpl));
    expect(slotsIn(recall)).toEqual([1, 2001]);
    expect(slotsIn(format)).toEqual([1, 2001]);
  });

  it("stores the mixed field on the slot of its form", () => {
    const [format = ""] = stored(opened(bareEmbed));
    expect(format).toContain(`${text}\n^FO32000,32000^FN2001^FDA1^FS\n${BARCODE_FIELD}^FE#^FDX#2001#^FS\n^XZ`);
  });

  it("reads the slots off the bytes of a design file saved before the overlay recorded slots", () => {
    const design = opened(bareEmbed);
    const loaded = parseDesignFile(savedWithoutSlots(design));
    const [page] = loaded.ok ? loaded.value.pages : [];
    if (!loaded.ok || !page) throw new Error("fixture");
    expect(page.overlay).toEqual(design.page.overlay);
    expect(generateMultiPageZPL(loaded.value.label, [page], loaded.value.variables)).toBe(bareEmbed);
    const [format = "", recall = ""] = stored({ ...loaded.value, page });
    expect(slotsIn(recall)).toEqual([1, 2001]);
    expect(slotsIn(format)).toEqual([1, 2001]);
  });
});

describe("an imported page whose slot layout changed since the import", () => {
  const MIXED_BLOCK = "^FO20,200^A0N,30,30^TBN,300,100^FE#^FDID #1#^FS";
  const declaring = (data: string): string => `^XA\n^DFE:LBL.ZPL^FS\n^FO32000,32000^FN1^FD${data}^FS\n${MIXED_BLOCK}\n^XZ\n`;
  const readShared = opened(declaring("a<b"));
  const readInForms = opened(declaring("a<<>b"), new Map([["E:LBL.ZPL", new Set<number>()]]));
  const inForms = (page: Page): Page => ({ ...page, storedFormatSlots: "forms" });
  const shared = (page: Page): Page => ({ ...page, storedFormatSlots: undefined });
  const exported = (design: ReturnType<typeof opened>, page: Page): string => generateMultiPageZPL(design.label, [page], design.variables);

  it("replays the page while it keeps the layout of the import", () => {
    expect(readShared.page.storedFormatSlots).toBeUndefined();
    expect(readInForms.page.storedFormatSlots).toBe("forms");
    expect(exported(readShared, readShared.page)).toBe(declaring("a<b"));
    expect(exported(readInForms, readInForms.page)).toBe(declaring("a<<>b"));
  });

  it("declares the slot of a mixed block text as its recall fills it", () => {
    for (const [design, page, data] of [[readShared, inForms(readShared.page), "a<<>b"], [readInForms, shared(readInForms.page), "a<b"]] as const) {
      const [format = "", recall = ""] = storedAndRecalled(design, page);
      expect(format).toContain(`^FO32000,32000^FN1^FD${data}^FS\n${MIXED_BLOCK}`);
      expect(recall).toBe(recallOf(`^FN1^FD${data}^FS`).slice("^XA\n".length));
    }
  });

  it("replays the page again once it is back in the layout of the import", () => {
    expect(exported(readShared, shared(inForms(readShared.page)))).toBe(declaring("a<b"));
    expect(exported(readInForms, inForms(shared(readInForms.page)))).toBe(declaring("a<<>b"));
  });

  it("declares a value the import kept as written in the form of its block text once the page takes its first name", () => {
    const design = opened(`^XA\n^FO32000,32000^FN1^FDa<b^FS\n${MIXED_BLOCK}\n^XZ\n`);
    expect(design.variables.map((v) => v.defaultValue)).toEqual(["a<b"]);
    expect(exported(design, withStoredFormatPath(design.page, "E:LBL.ZPL"))).toContain(`^FO32000,32000^FN1^FDa<<>b^FS\n${MIXED_BLOCK}`);
  });

  it("replays a slot the format declares without data, whatever default another page gives", () => {
    for (const declaration of ["^FN1^FS", "^FN1^FD^FS"]) {
      const open = `^XA
^DFE:LBL.ZPL^FS
^FO32000,32000${declaration}
${MIXED_BLOCK}
^XZ
`;
      const imported = importZplText(`${open}^XA
${TEXT_FIELD}^FN1^FDa<b^FS
^XZ
`, 8, label);
      const [format, other] = imported.pages;
      if (!format || !other) throw new Error("fixture");
      expect(imported.variables.map((v) => [v.fnNumber, v.defaultValue])).toEqual([[1, "a<b"]]);
      expect(generateMultiPageZPL({ ...label, ...imported.labelConfig }, [inForms(format), other], imported.variables).startsWith(open)).toBe(true);
    }
  });

  it("replays a Code 128 that names the slot of the variable without data", () => {
    for (const BARCODE of ["^FO20,20^BY2^BCN,100,Y,N,N^FN1^FS", "^FO20,20^BY2^BCN,100,Y,N,N^FN1^FD^FS"]) {
      const open = `^XA
^DFE:LBL.ZPL^FS
^FO20,415^A0N,30,0^FB300,2,0,L,0^FN1^FS
${BARCODE}
^XZ
`;
      const imported = importZplText(`${open}^XA
${TEXT_FIELD}^FN1^FDa>b^FS
^XZ
`, 8, label);
      const [format, other] = imported.pages;
      if (!format || !other) throw new Error("fixture");
      expect(generateMultiPageZPL({ ...label, ...imported.labelConfig }, [inForms(format), other], imported.variables)).toContain(`${BARCODE}
^XZ`);
    }
  });

  it("writes anew only the Code 128 and keeps the commands of the import", () => {
    const block = leaf("fb", "text", "«tag»", { blockWidth: 300, blockLines: 2 }, 410);
    const source = generateMultiPageZPL(label, [{ objects: [block, leaf("bc", "code128", "«tag»")], storedFormatPath: "E:LBL.ZPL" }], [{ ...tag, defaultValue: "a>b" }]);
    const design = opened(source.replace("^XZ", "^FXkept^FS\n^XZ"));
    expect(design.page.overlay?.regenSafe).toBe(true);
    const [format = "", recall = ""] = storedAndRecalled(design, inForms(design.page));
    expect(format).toContain("^BCN,100,Y,N,N^FN1^FDa>0b^FS\n^FXkept^FS\n^XZ");
    expect(recall).toBe(recallOf("^FN1^FDa>0b^FS", "^FN2001^FDa>b^FS").slice("^XA\n".length));
  });

  it("carries the layout of the import in a design file, so an unchanged page replays and a changed one writes anew", () => {
    const reopened = (design: ReturnType<typeof opened>, page: Page): string => {
      const loaded = parseDesignFile(serializeDesign(design.label, [page], design.variables));
      if (!loaded.ok) throw new Error("fixture");
      return generateMultiPageZPL(loaded.value.label, loaded.value.pages, loaded.value.variables);
    };
    expect(reopened(readInForms, readInForms.page)).toBe(declaring("a<<>b"));
    expect(reopened(readInForms, shared(readInForms.page))).toContain("^FN1^FDa<b^FS");
    expect(reopened(readShared, inForms(readShared.page))).toContain("^FN1^FDa<<>b^FS");
  });
});
