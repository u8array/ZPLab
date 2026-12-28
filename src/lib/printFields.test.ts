import { describe, expect, it } from "vitest";
import type { LabelObject } from "@zplab/core/types/Group";
import type { Variable } from "@zplab/core/types/Variable";
import { FIELD_EMBED_CHARS } from "@zplab/core/types/embedChar";
import { ObjectRegistry, type LeafType } from "@zplab/core/registry";
import { printFields } from "./printFields";
import type { OutputRoute } from "./outputChoice";
import type { PreviewProvider } from "../store/slices/uiSlice";

const label = { widthMm: 100, heightMm: 60, dpmm: 8 };
const png = { kind: "file", format: "png", scope: "design" } as const;
const gtin: Variable = { id: "v1", name: "GTIN", fnNumber: 1, defaultValue: "(01)1", prompt: "GTIN" };
// A GS1 barcode whose whole payload is the variable, so only the encoder can judge it.
const gs1 = { id: "g", type: "code128", x: 0, y: 0, rotation: 0, props: { content: "«GTIN»", height: 100, moduleWidth: 2, printInterpretation: false, printInterpretationAbove: false, checkDigit: false, rotation: "N", gs1: true } } as unknown as LabelObject;
const doc = (variables: Variable[]) => ({ label, pages: [{ objects: [gs1] }], currentPageIndex: 0, variables, dataset: null, columnMapping: null });

describe("printFields", () => {
  it("shows the encoder's refusal under the field, without a dataset", () => {
    const fields = printFields(doc([gtin]), [gtin], png, "labelary", true, () => "bwipp.GS1error");
    expect(fields).toEqual([{ variable: gtin, findings: [{ objectId: "g", kind: "renderFailed", severity: "error", detail: "bwipp.GS1error" }] }]);
  });

  it("passes the encoder the value that prints, at the page's density", () => {
    const printed = [{ ...gtin, defaultValue: "(01)04012345678901" }];
    const seen: [unknown, number][] = [];
    const fields = printFields(doc([gtin]), printed, png, "labelary", true, (resolved, dpmm) => {
      seen.push([(resolved.props as { content: string }).content, dpmm]);
      return null;
    });
    expect(seen).toEqual([["(01)04012345678901", 8]]);
    expect(fields).toEqual([{ variable: printed[0], findings: [] }]);
  });
});

describe("printFields encodes only what a field can report", () => {
  const fixed = { ...gs1, id: "s", props: { ...(gs1 as { props: object }).props, content: "(01)04012345678901" } } as unknown as LabelObject;
  const encoded = (variables: Variable[], objects: LabelObject[]) => {
    const seen: string[] = [];
    const fields = printFields({ ...doc(variables), pages: [{ objects }] }, variables, png, "labelary", true, (resolved) => {
      seen.push(resolved.id);
      return null;
    });
    return { seen, fields };
  };

  it("encodes nothing without an asked variable", () => {
    const { prompt: _prompt, ...silent } = gtin;
    expect(encoded([silent], [gs1, fixed])).toEqual({ seen: [], fields: [] });
  });

  it("leaves a barcode out that carries no asked variable", () => {
    expect(encoded([gtin], [gs1, fixed]).seen).toEqual(["g"]);
  });

  it("encodes a field that mixes an asked variable with another", () => {
    const sku: Variable = { id: "v3", name: "SKU", fnNumber: 3, defaultValue: "7" };
    const mixed = { ...gs1, id: "m", props: { ...(gs1 as { props: object }).props, content: "«GTIN»«SKU»" } } as unknown as LabelObject;
    expect(encoded([gtin, sku], [mixed, fixed]).seen).toEqual(["m"]);
  });
});

const CROWDED = FIELD_EMBED_CHARS.join("");

describe("printFields on a page with a field that holds every embed character", () => {
  const lot: Variable = { id: "v2", name: "LOT", fnNumber: 2, defaultValue: "L1", prompt: "Lot" };
  const sku: Variable = { id: "v3", name: "SKU", fnNumber: 3, defaultValue: "7" };
  const text = (id: string, content: string) =>
    ({ id, type: "text", x: 10, y: 10, rotation: 0, props: { content, fontHeight: 30, fontWidth: 0, rotation: "N" } }) as unknown as LabelObject;

  it("reports nothing at the field of an asked variable", () => {
    const objects = [text("a", "x «LOT» y"), text("b", `«SKU» ${CROWDED}`)];
    const fields = printFields({ ...doc([lot, sku]), pages: [{ objects }] }, [lot, sku], png, "labelary", true, () => null);
    expect(fields).toEqual([{ variable: lot, findings: [] }]);
  });
});

describe("printFields on a text block", () => {
  const name: Variable = { id: "v4", name: "NAME", fnNumber: 4, defaultValue: "Ab", prompt: "Name" };
  const block = { id: "b", type: "text", x: 10, y: 10, rotation: 0, props: { content: "«NAME»", fontHeight: 30, fontWidth: 0, rotation: "N", blockWidth: 200, blockLines: 1 } } as unknown as LabelObject;
  const kinds = (printed: Variable[]) =>
    printFields({ ...doc([name]), pages: [{ objects: [block] }] }, printed, png, "labelary", true, () => null).map((field) => field.findings.map((f) => f.kind));

  it("shows the cut under the field once the typed value wraps past the line cap", () => {
    expect(kinds([name])).toEqual([[]]);
    expect(kinds([{ ...name, defaultValue: "Rosa gallica officinalis" }])).toEqual([["textOverset"]]);
  });
});

describe("printFields on a row of separate labels the records do not fill", () => {
  const three = { widthMm: 94, heightMm: 30, dpmm: 8, labelsAcross: { count: 3, gapMm: 2, separate: true } };
  const lot: Variable = { id: "v2", name: "LOT", fnNumber: 2, defaultValue: "L1" };
  const text = { id: "t", type: "text", x: 10, y: 10, rotation: 0, props: { content: "«LOT»", fontHeight: 30, fontWidth: 0, rotation: "N" } } as unknown as LabelObject;
  const source = { kind: "csv" as const, filename: "t.csv", importedAt: "", encoding: "utf-8", delimiter: ",", rowCount: 2 };
  const onLabel = (labelIndex: number) => ({ ...gs1, x: 256 * labelIndex }) as LabelObject;
  const fields = (labelIndex: number, rows: string[][], activeRowIndex = 0, route: OutputRoute = png) =>
    printFields(
      { label: three, pages: [{ objects: [text, onLabel(labelIndex)] }], currentPageIndex: 0, variables: [gtin, lot], dataset: { headers: ["LOT"], rows, activeRowIndex, source }, columnMapping: { bindings: { v2: "LOT" }, headerSnapshot: ["LOT"] } },
      [gtin, lot],
      route,
      "labelary",
      true,
      () => "bwipp.GS1error",
    );

  it("asks for no variable on a label past the last record", () => {
    expect(fields(2, [["a"], ["b"]])).toEqual([]);
  });

  it("asks for the variable on a label the records reach", () => {
    expect(fields(1, [["a"], ["b"]]).map((f) => f.findings.length)).toEqual([1]);
    expect(fields(2, [["a"], ["b"], ["c"], ["d"]]).map((f) => f.findings.length)).toEqual([1]);
  });

  it("asks for the variable of a label the active print does not reach only where the route writes every record", () => {
    const rows = [["a"], ["b"], ["c"], ["d"]];
    expect(fields(2, rows, 3)).toEqual([]);
    expect(fields(2, rows, 3, { kind: "print", way: "network" })).toHaveLength(1);
    expect(fields(2, rows, 3, { kind: "file", format: "pdf", scope: "batch" })).toHaveLength(1);
    expect(fields(2, rows, 3, { kind: "file", format: "png", scope: "batch" })).toEqual([]);
  });

  it("asks for the variable of every label where a print binds no column and prints the whole row", () => {
    const unbound = printFields(
      { label: three, pages: [{ objects: [onLabel(2)] }], currentPageIndex: 0, variables: [gtin], dataset: { headers: ["LOT"], rows: [["a"]], activeRowIndex: 0, source }, columnMapping: { bindings: {}, headerSnapshot: ["LOT"] } },
      [gtin],
      { kind: "print", way: "network" },
      "labelary",
      true,
      () => null,
    );
    expect(unbound).toHaveLength(1);
  });
});

describe("printFields on a job whose active print stops short of a label", () => {
  const two = { widthMm: 62, heightMm: 30, dpmm: 8, labelsAcross: { count: 2, gapMm: 2, separate: true } };
  const cell: Variable = { id: "v2", name: "p", fnNumber: 2, defaultValue: "" };
  const note: Variable = { id: "v5", name: "NOTE", fnNumber: 5, defaultValue: "ccccc", prompt: "Note" };
  const block = { id: "b", type: "text", x: 266, y: 10, rotation: 0, positionType: "FO", props: { ...ObjectRegistry.text.defaultProps, content: "aaaaaa bbb«p»bbbbb «NOTE»", fontWidth: 10, blockWidth: 130, blockLines: 2 } } as LabelObject;
  const source = { kind: "csv" as const, filename: "t.csv", importedAt: "", encoding: "utf-8", delimiter: ",", rowCount: 3 };
  const underNote = (rows: string[][], activeRowIndex: number, route: OutputRoute) =>
    printFields(
      { label: two, pages: [{ objects: [block] }], currentPageIndex: 0, variables: [cell, note], dataset: { headers: ["name"], rows, activeRowIndex, source }, columnMapping: { bindings: { v2: "name" }, headerSnapshot: ["name"] } },
      [cell, note],
      route,
      "labelary",
      true,
      () => null,
    ).map((field) => [field.variable.name, field.findings.filter((f) => f.kind === "textOverset").length]);
  const everyRecord: OutputRoute[] = [{ kind: "print", way: "network" }, { kind: "file", format: "pdf", scope: "batch" }];

  it.each(everyRecord)("judges the block of the second label with the record that reaches it, %j", (route) => {
    const rows = [["Ab"], ["X Y"], ["Zz"]];
    expect(underNote(rows, 0, route)).toEqual([["NOTE", 0]]);
    expect(underNote([["Ab"], [""], ["Zz"]], 0, route)).toEqual([["NOTE", 1]]);
    expect(underNote(rows, 2, route)).toEqual([["NOTE", 0]]);
  });
});

describe("printFields on a page that recalls its format from the printer", () => {
  const lot: Variable = { id: "v2", name: "LOT", fnNumber: 2, defaultValue: "L1", prompt: "Lot" };
  const text = { id: "t", type: "text", x: 10, y: 10, rotation: 0, props: { content: "«LOT»", fontHeight: 30, fontWidth: 0, rotation: "N" } } as unknown as LabelObject;
  // With a value in its variable a rotated QR code is stored as a graphic, so a recall leaves it out.
  const qr = { id: "q", type: "qrcode", x: 10, y: 80, rotation: 90, props: { content: "«LOT»", magnification: 4, errorCorrection: "M", model: 2, rotation: "R" } } as unknown as LabelObject;
  const held = { label, pages: [{ objects: [text, qr], storedFormatPath: "E:JOB.ZPL", storedFormatDelivery: "setup" as const }], currentPageIndex: 0, variables: [lot], dataset: null, columnMapping: null };
  const printed = [{ ...lot, defaultValue: "TOO LONG" }];
  const refusesTyped = (resolved: { type: string; props: object }) => (resolved.type === "qrcode" && (resolved.props as { content: string }).content === "TOO LONG" ? "too long" : null);

  it("leaves a field the recall cannot fill out of a send", () => {
    expect(printFields(held, printed, { kind: "print", way: "network" }, "labelary", false, refusesTyped)).toEqual([{ variable: printed[0], findings: [] }]);
  });

  it("checks the same field for an output that draws the label", () => {
    expect(printFields(held, printed, png, "labelary", true, refusesTyped)[0]?.findings).toHaveLength(1);
  });

  it("asks once for a variable the format holds in two forms", () => {
    const upright = { ...qr, id: "u", rotation: 0, props: { ...(qr as unknown as { props: object }).props, rotation: "N" } } as unknown as LabelObject;
    const twoForms = { ...held, pages: [{ ...held.pages[0], storedFormatSlots: "forms" as const, objects: [text, upright] }] };
    expect(printFields(twoForms, printed, { kind: "print", way: "network" }, "labelary", false, () => null).map((field) => field.variable)).toEqual(printed);
  });
});

describe("printFields reports the encoding warnings of the job the send writes", () => {
  const tall = { widthMm: 100, heightMm: 150, dpmm: 8 };
  const tag: Variable = { id: "v1", name: "TAG", fnNumber: 1, defaultValue: "A1", prompt: "Tag" };
  const lot: Variable = { id: "v2", name: "LOT", fnNumber: 2, defaultValue: "L1" };
  const leaf = (id: string, type: LeafType, content: string, y: number, extra: object = {}) =>
    ({ id, type, x: 20, y, rotation: 0, positionType: "FO", props: { ...ObjectRegistry[type].defaultProps, content, ...extra } }) as LabelObject;
  const bound = leaf("lot", "text", "«LOT»", 1000);
  const source = { kind: "csv" as const, filename: "t.csv", importedAt: "", encoding: "utf-8", delimiter: ",", rowCount: 2 };
  const mapped = { dataset: { headers: ["LOT"], rows: [["a"], ["b"]], activeRowIndex: 0, source }, columnMapping: { bindings: { v2: "LOT" }, headerSnapshot: ["LOT"] } };
  const network = { kind: "print", way: "network" } as const;
  type Sent = Pick<Parameters<typeof printFields>[0], "dataset" | "columnMapping">;
  const told = (detail: string) => (objects: LabelObject[], printed: Variable[], data: Sent, page: object = {}): number[] =>
    printFields({ label: tall, pages: [{ objects: [...objects, bound], ...page }], currentPageIndex: 0, variables: [tag, lot], ...data }, printed, network, "labelary", true, () => null).map(
      (field) => field.findings.filter((f) => f.detail?.includes(detail)).length,
    );
  const conflicts = told("encode it differently");
  const brokenFb = told("breaks the ^FB block");

  it("names a mixed field beside a QR code for a send without a dataset and not for the batch", () => {
    const objects = [leaf("mixed", "text", "x«TAG»y", 400), leaf("qr", "qrcode", "«TAG»", 100)];
    expect(conflicts(objects, [tag, lot], { dataset: null, columnMapping: null })).toEqual([1]);
    expect(conflicts(objects, [tag, lot], mapped)).toEqual([0]);
  });

  it("reports the ^FB block on a slot beyond the bands only where a recall sends the typed value", () => {
    const forms = [leaf("txt", "text", "«TAG»", 20), leaf("qr", "qrcode", "«TAG»", 100), leaf("fb", "text", "«TAG»", 300, { blockWidth: 200 }), leaf("aztec", "aztec", "«TAG»", 500), leaf("bar", "gs1databar", "«TAG»", 800, { symbology: 6 })];
    const typed = [{ ...tag, defaultValue: "a\\b" }, lot];
    expect(brokenFb(forms, typed, { dataset: null, columnMapping: null })).toEqual([0]);
    // A batch that stores the format keeps the ^FD of each field for a slot no column fills.
    expect(brokenFb(forms, typed, mapped)).toEqual([0]);
    expect(brokenFb(forms, typed, mapped, { storedFormatPath: "E:JOB.ZPL", storedFormatDelivery: "setup" })).toEqual([1]);
  });
});

describe("printFields warns about an empty value only where the send writes ZPL", () => {
  const tag: Variable = { id: "v1", name: "tag", fnNumber: 1, defaultValue: "", prompt: "Tag" };
  const mixed = { id: "m", type: "text", x: 20, y: 20, rotation: 0, positionType: "FO", props: { ...ObjectRegistry.text.defaultProps, content: "ID «tag»!" } } as LabelObject;
  const kinds = (route: OutputRoute): string[] =>
    printFields({ label, pages: [{ objects: [mixed] }], currentPageIndex: 0, variables: [tag], dataset: null, columnMapping: null }, [tag], route, "labelary", true, () => null).flatMap((field) => field.findings.map((f) => f.kind));

  it("names the field the printer drops for a send over the network", () => {
    expect(kinds({ kind: "print", way: "network" })).toEqual(["embedSlotEmpty"]);
  });

  it.each<OutputRoute>([png, { kind: "file", format: "pdf", scope: "design" }, { kind: "print", way: "system" }])("stays silent for a rendered output, %j", (route) => {
    expect(kinds(route)).toEqual([]);
  });
});

describe("printFields judges a text field by the image its route carries", () => {
  const address: Variable = { id: "v1", name: "address", fnNumber: 1, defaultValue: "Main St 1\nSpringfield", prompt: "Address" };
  const code: Variable = { id: "v2", name: "code", fnNumber: 2, defaultValue: "A>8B", prompt: "Code" };
  const leaf = (type: LeafType, content: string) => ({ id: "f", type, x: 20, y: 20, rotation: 0, positionType: "FO", props: { ...ObjectRegistry[type].defaultProps, content } }) as LabelObject;
  const told = (object: LabelObject, variable: Variable, route: OutputRoute, renderer: PreviewProvider): string[] =>
    printFields({ label, pages: [{ objects: [object] }], currentPageIndex: 0, variables: [variable], dataset: null, columnMapping: null }, [variable], route, renderer, true, () => null).flatMap((field) =>
      field.findings.map((f) => f.detail ?? f.kind),
    );
  const network = { kind: "print", way: "network" } as const;
  const pdf = { kind: "file", format: "pdf", scope: "design" } as const;
  const system = { kind: "print", way: "system" } as const;
  const rendered: [OutputRoute, PreviewProvider][] = [[pdf, "labelary"], [pdf, "printer"], [system, "labelary"], [system, "printer"]];
  const captured: [OutputRoute, PreviewProvider][] = [[png, "labelary"], [png, "printer"], [pdf, "none"], [system, "none"]];
  const CUT = "U+000A in address ends the text early";
  const crowded = leaf("text", `«address» ${CROWDED}`);

  it("tells a send over the network where a line break ends a text and where a field without a free ^FE character sends its markers as typed", () => {
    expect(told(leaf("text", "«address»"), address, network, "labelary")).toEqual([CUT]);
    // The line break stays in the value, so no finding names it.
    expect(told(crowded, address, network, "labelary")).toEqual(["markerArmFailed"]);
  });

  it.each(rendered)("tells an image the renderer draws from ZPL where a line break ends a text, %j through %s", (route, renderer) => {
    expect(told(leaf("text", "«address»"), address, route, renderer)).toEqual([CUT]);
    expect(told(crowded, address, route, renderer)).toContain(CUT);
  });

  it.each(captured)("tells a capture of the canvas no finding about a line break, %j through %s", (route, renderer) => {
    expect(told(leaf("text", "«address»"), address, route, renderer)).toEqual([]);
    expect(told(crowded, address, route, renderer)).not.toContain(CUT);
  });

  it.each<[OutputRoute, PreviewProvider]>([[network, "labelary"], ...rendered, ...captured])("leaves a Code 128 its warning on every route, %j through %s", (route, renderer) => {
    expect(told(leaf("code128", "«code»"), code, route, renderer)).toEqual(['">" before an invocation character in code prints as a barcode invocation, not text']);
  });
});
