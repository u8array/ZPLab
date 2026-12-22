import { describe, it, expect } from "vitest";
import bwipjs from "bwip-js/browser";
import { planGs1Fd } from "@zplab/core/lib/gs1Plan";
import {
  GS1_AI_SPECS,
  GS1_GS,
  databarFdToModelContent,
  elementStringToContent,
  gs1SeparatorFollows,
  isVariableKind,
  parseGs1ToSegments,
  segmentsToContent,
  gs1ContentToDatabarFd,
  segmentsToZplFd,
  typedGs1Shape,
  zplFdToModelContent,
  type Gs1AiSpec,
  type Gs1Segment,
} from "@zplab/core/lib/gs1";
import { dataMatrixFdToGs1Content, gs1ContentToDataMatrixFd, typedGs1DataRuns } from "@zplab/core/lib/dataMatrixFd";
import { generateBatchZpl, generateStoredFormatBlock, generateZPL } from "@zplab/core/lib/zplGenerator";
import { gs1NormalizationFindings, markerValueFindings } from "@zplab/core/lib/preflight";
import { ObjectRegistry, type LeafObject } from "@zplab/core/registry";
import type { PageLabel } from "@zplab/core/types/LabelConfig";
import type { LabelObject } from "@zplab/core/types/Group";
import { parseSingle } from "../test/helpers";

const LABEL = { widthMm: 100, heightMm: 50, dpmm: 8 } as PageLabel;

const leaf = (type: "code128" | "datamatrix", content: string): LabelObject =>
  ({ id: "o", type, x: 10, y: 10, rotation: 0, props: { ...ObjectRegistry[type].defaultProps, gs1: true, content } }) as unknown as LabelObject;

const databar = (content: string, symbology = 6): LabelObject =>
  ({ id: "o", type: "gs1databar", x: 10, y: 10, rotation: 0, props: { ...ObjectRegistry.gs1databar.defaultProps, symbology, content } }) as unknown as LabelObject;

const contentOf = (zpl: string): string =>
  (parseSingle(zpl).objects[0] as unknown as { props: { content: string } }).props.content;

const PRICE_THEN_LOT: Gs1Segment[] = [
  { ai: "8005", value: "000365" },
  { ai: "10", value: "123456" },
];

describe("the FNC1 separator after a fixed-length AI outside the predefined table", () => {
  it("writes >8 after AI 8005 in ^BC mode D", () => {
    expect(planGs1Fd("(8005)000365(10)123456", "code128").fd).toBe("(8005)000365>8(10)123456");
    expect(generateZPL(LABEL, [leaf("code128", "(8005)000365(10)123456")])).toContain("^FD(8005)000365>8(10)123456^FS");
  });

  it("writes the separator after AI 8005 in GS1 DataMatrix", () => {
    expect(planGs1Fd("(8005)000365(10)123456", "datamatrix").fd).toBe("_18005000365_110123456");
    expect(generateZPL(LABEL, [leaf("datamatrix", "(8005)000365(10)123456")])).toContain("^FD_18005000365_110123456^FS");
  });

  it("writes the separator into the raw content", () => {
    expect(segmentsToContent(PRICE_THEN_LOT)).toBe(`8005000365${GS1_GS}10123456`);
  });

  it("writes none after the last AI", () => {
    expect(planGs1Fd("(10)123456(8005)000365", "code128").fd).toBe("(10)123456>8(8005)000365");
    expect(planGs1Fd("(8005)000365", "code128").fd).toBe("(8005)000365");
    expect(planGs1Fd("(10)123456(8005)000365", "datamatrix").fd).toBe("_110123456_18005000365");
  });

  it("writes none after a predefined AI such as 01 or 17", () => {
    expect(planGs1Fd("(01)09506000134352(17)261231(8005)000365", "code128").fd).toBe("(01)09506000134352(17)261231(8005)000365");
    expect(planGs1Fd("(01)09506000134352(17)261231(8005)000365", "datamatrix").fd).toBe("_10109506000134352172612318005000365");
  });

  it("writes the separator in a raw template saved without it, for GS1 DataMatrix and ^BC mode D", () => {
    const variables = [{ id: "v", name: "lot", fnNumber: 1, defaultValue: "LOT7" }];
    expect(generateZPL(LABEL, [leaf("datamatrix", "800500036510«lot»")], variables)).toContain("^FD_18005000365_110#1#^FS");
    expect(generateZPL(LABEL, [leaf("code128", "800500036510«lot»")], variables)).toContain("^FD(8005)000365>8(10)#1#^FS");
  });

  it("writes the separator in a GS1 DataMatrix template typed as (AI)value", () => {
    const variables = [{ id: "v", name: "lot", fnNumber: 1, defaultValue: "LOT7" }];
    expect(generateZPL(LABEL, [leaf("datamatrix", "(8005)000365(10)«lot»")], variables)).toContain("^FD_18005000365_110#1#^FS");
    expect(typedGs1DataRuns("(8005)000365(10)«lot»")).toEqual(["8005000365", "10«lot»"]);
    expect(typedGs1DataRuns("(17)261231(10)«lot»")).toEqual(["1726123110«lot»"]);
  });

});

describe("the FNC1 separator of GS1 DataBar Expanded", () => {
  const LOT = [{ id: "v", name: "lot", fnNumber: 1, defaultValue: "LOT7" }];

  it("writes # after a variable AI that is not last and after a fixed AI outside the predefined table", () => {
    expect(elementStringToContent("(8005)000365(10)ABC")).toBe(`8005000365${GS1_GS}10ABC`);
    expect(generateZPL(LABEL, [databar(`10ABC${GS1_GS}8005000365`)])).toContain("^FD10ABC#8005000365^FS");
    expect(generateZPL(LABEL, [databar(`8005000365${GS1_GS}10ABC`)])).toContain("^FD8005000365#10ABC^FS");
    expect(planGs1Fd(`8005000365${GS1_GS}10ABC`, "databar").fd).toBe("8005000365#10ABC");
  });

  it("writes no GS byte, no ^FH and no _1D for the separator", () => {
    const zpl = generateZPL(LABEL, [databar(`10ABC${GS1_GS}8005000365${GS1_GS}21X`)]);
    expect(zpl).toContain("^FD10ABC#8005000365#21X^FS");
    expect(zpl).not.toContain("^FH");
    expect(zpl).not.toContain("_1D");
    expect(zpl).not.toContain(GS1_GS);
  });

  it("writes the separator into content written without it", () => {
    expect(generateZPL(LABEL, [databar("800500036510ABC")])).toContain("^FD8005000365#10ABC^FS");
    expect(generateZPL(LABEL, [databar("(8005)000365(10)ABC")])).toContain("^FD8005000365#10ABC^FS");
  });

  it("writes none after the last AI or after a predefined AI such as 01 or 17", () => {
    expect(generateZPL(LABEL, [databar("8005000365")])).toContain("^FD8005000365^FS");
    expect(generateZPL(LABEL, [databar("01095060001343521726123110ABC")])).toContain("^FD01095060001343521726123110ABC^FS");
  });

  it("writes no separator for the plain GTIN of the other symbologies", () => {
    expect(generateZPL(LABEL, [databar("09506000134352", 1)])).toContain("^FD09506000134352^FS");
  });

  it("reads # back as the separator and keeps a second export byte-identical", () => {
    expect(contentOf("^XA^FO10,10^BRN,6,2,2,100^FD8005000365#10ABC^FS^XZ")).toBe(`8005000365${GS1_GS}10ABC`);
    expect(contentOf("^XA^FO10,10^BRN,6,2,2,100^FD10ABC##8005000365^FS^XZ")).toBe(`10ABC${GS1_GS}8005000365`);
    for (const content of [`8005000365${GS1_GS}10ABC`, "800500036510ABC", "(10)ABC(8005)000365"]) {
      const first = generateZPL(LABEL, [databar(content)]);
      expect(generateZPL(LABEL, parseSingle(first).objects), content).toBe(first);
    }
  });

  it("reads the GS byte of an older export as the separator", () => {
    const old = parseSingle("^XA^FO10,10^BRN,6,2,2,100^FH_^FD10ABC_1D8005000365^FS^XZ");
    expect(generateZPL(LABEL, old.objects)).toContain("^FD10ABC#8005000365^FS");
  });

  it("reads # as the separator in field data it cannot segment", () => {
    expect(contentOf("^XA^FO10,10^BRN,6,2,2,100^FD10ABC#ZZ^FS^XZ")).toBe(`10ABC${GS1_GS}ZZ`);
    expect(contentOf("^XA^FO10,10^BRN,1,2,2,100^FD0950600013435#^FS^XZ")).toBe("0950600013435#");
  });

  it("writes the separator in a template and keeps # out of the ^FE slots", () => {
    expect(generateZPL(LABEL, [databar(`8005000365${GS1_GS}10«lot»`)], LOT)).toContain("^FE@^FD8005000365#10@1@^FS");
    expect(generateZPL(LABEL, [databar("800500036510«lot»")], LOT)).toContain("^FE@^FD8005000365#10@1@^FS");
    expect(generateZPL(LABEL, [databar(`10«lot»${GS1_GS}8005000365`)], LOT)).toContain("^FE@^FD10@1@#8005000365^FS");
    expect(generateZPL(LABEL, [databar("010950600013435210«lot»")], LOT)).toContain("^FE#^FD010950600013435210#1#^FS");
  });

  it("writes the separator into the value of a bound field, in the single export and per row", () => {
    const whole = [{ id: "v", name: "lot", fnNumber: 1, defaultValue: `8005000365${GS1_GS}10ABC` }];
    expect(generateZPL(LABEL, [databar("«lot»")], whole)).toContain("^FN1^FD8005000365#10ABC^FS");
    const batch = generateBatchZpl(LABEL, [databar("«lot»")], whole,
      { headers: ["lot"], rows: [["(10)ABC(8005)000365"]] }, { bindings: { v: "lot" } });
    expect(batch).toContain("^FN1^FD10ABC#8005000365^FS");
  });

  it("reads a bound field back with its separator and keeps a second export byte-identical", () => {
    const whole = [{ id: "v", name: "lot", fnNumber: 1, defaultValue: `8005000365${GS1_GS}10ABC` }];
    const first = generateZPL(LABEL, [databar("«lot»")], whole);
    const back = parseSingle(first);
    expect(back.variables[0]?.defaultValue).toBe(`8005000365${GS1_GS}10ABC`);
    expect(generateZPL(LABEL, back.objects, back.variables)).toBe(first);
  });

  it("warns of a # in a value, which prints as the FNC1 separator of ^BR", () => {
    const withHash = databar(`8010AB#1${GS1_GS}10X`) as LeafObject;
    expect(gs1NormalizationFindings([withHash]).map((f) => [f.kind, f.detail]))
      .toEqual([["gs1ValueInvalid", '(8010) "#" prints as the FNC1 separator of ^BR']]);
    expect(generateZPL(LABEL, [withHash])).toContain("^FD8010AB#1#10X^FS");
    expect(gs1NormalizationFindings([databar(`8010AB1${GS1_GS}10X`) as LeafObject])).toEqual([]);
    const cpid = [{ id: "v", name: "cpid", fnNumber: 1, defaultValue: "AB#1" }];
    const bound = markerValueFindings([databar(`8010«cpid»${GS1_GS}10X`) as LeafObject], { label: LABEL, variables: cpid, dataset: null, columnMapping: null });
    expect(bound.map((f) => [f.kind, f.detail]))
      .toEqual([["gs1ValueInvalid", 'defaults: (8010) "#" prints as the FNC1 separator of ^BR']]);
  });

  it("round-trips a template whose fixed-length value is a marker", () => {
    const variables = [
      { id: "g", name: "gtin", fnNumber: 1, defaultValue: "09506000134352" },
      { id: "l", name: "lot", fnNumber: 2, defaultValue: "LOT7" },
    ];
    for (const content of ["(01)«gtin»(10)«lot»(21)X", "(10)«lot»(11)«clock:y»«clock:m»«clock:d»(21)X"]) {
      const first = generateZPL(LABEL, [databar(content)], variables);
      const back = parseSingle(first);
      expect((back.objects[0] as unknown as { props: { content: string } }).props.content, content).not.toContain("#");
      expect(markerValueFindings(back.objects as LeafObject[], { label: LABEL, variables: back.variables, dataset: null, columnMapping: null }), content).toEqual([]);
      expect(generateZPL(LABEL, back.objects, back.variables), content).toBe(first);
    }
  });

  it("warns of a # in the default of a bound field and in the fixed text of a template", () => {
    const whole = [{ id: "v", name: "cpid", fnNumber: 1, defaultValue: `8010AB#1${GS1_GS}10X` }];
    expect(markerValueFindings([databar("«cpid»") as LeafObject], { label: LABEL, variables: whole, dataset: null, columnMapping: null }).map((f) => f.detail))
      .toEqual(['defaults: (8010) "#" prints as the FNC1 separator of ^BR']);
    const serial = [{ id: "s", name: "sn", fnNumber: 1, defaultValue: "X" }];
    expect(markerValueFindings([databar("(8010)AB#1(21)«sn»") as LeafObject], { label: LABEL, variables: serial, dataset: null, columnMapping: null }).map((f) => f.detail))
      .toEqual(['(8010) "#" prints as the FNC1 separator of ^BR']);
  });

  it("parses a long run of separators in linear time", () => {
    const started = performance.now();
    expect(parseGs1ToSegments(`(10)A${GS1_GS.repeat(200000)}`)).toEqual([{ ai: "10", value: "A" }]);
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it("reads a long run of unclosed markers in linear time", () => {
    const started = performance.now();
    const open = "«".repeat(200000);
    expect(gs1ContentToDatabarFd(`${open}${GS1_GS}1`)).toBe(`${open}#1`);
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it("writes # for the GS of content it cannot segment", () => {
    expect(generateZPL(LABEL, [databar(`10ABC${GS1_GS}ZZ`)])).toContain("^BRN,6,2,2,100^FD10ABC#ZZ^FS");
    expect(planGs1Fd(`10ABC${GS1_GS}ZZ`, "databar")).toMatchObject({ fd: "10ABC#ZZ", losses: [{ kind: "unparsed" }] });
    const whole = [{ id: "v", name: "lot", fnNumber: 1, defaultValue: `10ABC${GS1_GS}ZZ` }];
    expect(generateZPL(LABEL, [databar("«lot»")], whole)).toContain("^FN1^FD10ABC#ZZ^FS");
  });

  it("writes # for a GS inside a typed value", () => {
    expect(generateZPL(LABEL, [databar(`(10)AB${GS1_GS}C(21)X`)])).toContain("^BRN,6,2,2,100^FD10AB#C#21X^FS");
  });

  it("writes # in a raw template whose default does not fill a fixed-length value", () => {
    for (const defaultValue of ["2612", ""]) {
      const variables = [{ id: "e", name: "exp", fnNumber: 1, defaultValue }];
      expect(generateZPL(LABEL, [databar(`17«exp»10AB${GS1_GS}21X`)], variables), defaultValue)
        .toContain("^BRN,6,2,2,100^FE@^FD17@1@10AB#21X^FS");
    }
  });

  it("reads # as the separator when the ^FN is declared after the field or bare", () => {
    const field = "^FO10,10^BRN,6,2,2,100^FE%^FD17%1%10AB#21X^FS";
    for (const zpl of [`^XA${field}^FO0,0^FN1^FD261231^FS^XZ`, `^XA^FO0,0^FN1^FS${field}^XZ`]) {
      const back = parseSingle(zpl);
      const bar = back.objects.filter((o) => o.type === "gs1databar");
      expect((bar[0] as unknown as { props: { content: string } }).props.content, zpl).toBe(`17«field_1»10AB${GS1_GS}21X`);
      const first = generateZPL(LABEL, bar, back.variables);
      expect(first, zpl).toContain("^FE%^FD17%1%10AB#21X^FS");
      const again = parseSingle(first);
      expect(generateZPL(LABEL, again.objects.filter((o) => o.type === "gs1databar"), again.variables), zpl).toBe(first);
    }
    const declaredAfter = parseSingle(`^XA${field}^FO0,0^FN1^FD261231^FS^XZ`);
    expect(markerValueFindings(declaredAfter.objects as LeafObject[], { label: LABEL, variables: declaredAfter.variables, dataset: null, columnMapping: null })).toEqual([]);
  });

  it("keeps a second export byte-identical for content it cannot segment", () => {
    const first = generateZPL(LABEL, [databar(`10ABC${GS1_GS}ZZ${GS1_GS}`)]);
    expect(generateZPL(LABEL, parseSingle(first).objects)).toBe(first);
  });

  it("drops a trailing separator of content it cannot segment", () => {
    expect(generateZPL(LABEL, [databar(`10ABC${GS1_GS}ZZ${GS1_GS}${GS1_GS}`)])).toContain("^FD10ABC#ZZ^FS");
    const whole = [{ id: "v", name: "lot", fnNumber: 1, defaultValue: `10ABC${GS1_GS}ZZ${GS1_GS}` }];
    expect(generateZPL(LABEL, [databar("«lot»")], whole)).toContain("^FN1^FD10ABC#ZZ^FS");
  });
});

describe("the import of GS1 content and the separators it carries", () => {
  it("reads the exported element string back into the same segments", () => {
    for (const type of ["code128", "datamatrix"] as const) {
      const content = contentOf(generateZPL(LABEL, [leaf(type, "(8005)000365(10)123456")]));
      expect(content).toBe(`8005000365${GS1_GS}10123456`);
      expect(parseGs1ToSegments(content)).toEqual(PRICE_THEN_LOT);
    }
  });

  it("reads the raw form with its separator back into the same segments", () => {
    expect(zplFdToModelContent("8005000365>810123456")).toBe(`8005000365${GS1_GS}10123456`);
    expect(parseGs1ToSegments(`8005000365${GS1_GS}10123456`)).toEqual(PRICE_THEN_LOT);
    expect(dataMatrixFdToGs1Content("_18005000365_110123456", "_")).toBe(`8005000365${GS1_GS}10123456`);
  });

  it("reads content written without the separator, and writes it at the next export", () => {
    expect(parseGs1ToSegments("800500036510123456")).toEqual(PRICE_THEN_LOT);
    expect(contentOf("^XA^FO10,10^BCN,60,Y,N,N,D^FD(8005)000365(10)123456^FS^XZ")).toBe(`8005000365${GS1_GS}10123456`);
    expect(contentOf("^XA^FO10,10^BCN,60,Y,N,N,D^FD800500036510123456^FS^XZ")).toBe(`8005000365${GS1_GS}10123456`);
    expect(planGs1Fd(contentOf("^XA^FO10,10^BXN,5,200,,,,_^FD_1800500036510123456^FS^XZ"), "datamatrix").fd).toBe("_18005000365_110123456");
  });

  it("keeps the (AI)value form of a ^BC mode D import whose value does not fill its fixed-length AI", () => {
    for (const [fd, content, exported] of [
      ["(8005)00036(10)A", "(8005)00036(10)A", "(8005)00036>8(10)A"],
      ["(4307)D>8(8005)000365(91)Q", "(4307)D(8005)000365(91)Q", "(4307)D>8(8005)000365>8(91)Q"],
      ["(17)2612(10)11223344", "(17)2612(10)11223344", "(17)2612(10)11223344"],
    ] as const) {
      expect(contentOf(`^XA^FO10,10^BCN,60,Y,N,N,D^FD${fd}^FS^XZ`), fd).toBe(content);
      expect(elementStringToContent(fd.replaceAll(">8", "")), fd).toBe(content);
      expect(parseGs1ToSegments(content), fd).not.toBeNull();
      expect(generateZPL(LABEL, [leaf("code128", content)]), fd).toContain(`^FD${exported}^FS`);
    }
  });

  it("reads a separator after any AI, in the raw and in the (AI)value form", () => {
    const dateThenLot = [{ ai: "17", value: "261231" }, { ai: "10", value: "A" }];
    expect(parseGs1ToSegments(`17261231${GS1_GS}10A`)).toEqual(dateThenLot);
    expect(parseGs1ToSegments(`(17)261231${GS1_GS}(10)A`)).toEqual(dateThenLot);
    expect(parseGs1ToSegments(`8005000365${GS1_GS}10123456`)).toEqual(PRICE_THEN_LOT);
    expect(parseGs1ToSegments(`(8005)000365${GS1_GS}(10)123456`)).toEqual(PRICE_THEN_LOT);
  });

  it("reads several separators as one, in the raw and in the (AI)value form", () => {
    const lotThenSerial = [{ ai: "10", value: "ABC" }, { ai: "21", value: "X" }];
    expect(parseGs1ToSegments(`10ABC${GS1_GS}${GS1_GS}21X${GS1_GS}`)).toEqual(lotThenSerial);
    expect(parseGs1ToSegments(`(10)ABC${GS1_GS}${GS1_GS}(21)X${GS1_GS}`)).toEqual(lotThenSerial);
    expect(parseGs1ToSegments(`17261231${GS1_GS}${GS1_GS}10A${GS1_GS}`)).toEqual(parseGs1ToSegments(`(17)261231${GS1_GS}${GS1_GS}(10)A${GS1_GS}`));
  });

  it("returns null for a separator before the first AI in both forms", () => {
    expect(parseGs1ToSegments(`${GS1_GS}10A`)).toBeNull();
    expect(parseGs1ToSegments(`${GS1_GS}(10)A`)).toBeNull();
  });

  it("refuses a separator inside a fixed-length value", () => {
    expect(parseGs1ToSegments(`4307D${GS1_GS}${GS1_GS}`)).toBeNull();
    expect(parseGs1ToSegments(`4307D${GS1_GS}10A`)).toBeNull();
    const variables = [{ id: "v", name: "lot", fnNumber: 1, defaultValue: "LOT7" }];
    expect(parseGs1ToSegments(`800500036${GS1_GS}10«lot»`, variables)).toBeNull();
  });

  it("reads a GS that ends a value in the (AI)value form as the separator", () => {
    expect(parseGs1ToSegments(`(8005)000365${GS1_GS}(10)123456`)).toEqual(PRICE_THEN_LOT);
    expect(parseGs1ToSegments(`(10)ABC${GS1_GS}(21)X`)).toEqual([{ ai: "10", value: "ABC" }, { ai: "21", value: "X" }]);
    expect(parseGs1ToSegments(`(10)ABC${GS1_GS}${GS1_GS}(21)X${GS1_GS}`)).toEqual([{ ai: "10", value: "ABC" }, { ai: "21", value: "X" }]);
    expect(planGs1Fd(`(17)261231${GS1_GS}(10)A`, "code128").fd).toBe("(17)261231(10)A");
    expect(planGs1Fd(`(17)261231${GS1_GS}(10)A`, "datamatrix").fd).toBe("_11726123110A");
  });

  it("writes one separator in GS1 DataMatrix for an (AI)value import that carries a GS", () => {
    const fixed = parseSingle("^XA^FO10,10^BXN,5,200,,,,_^FD_1(8005)000365_1(10)A^FS^XZ");
    expect(generateZPL(LABEL, fixed.objects)).toContain("^FD_18005000365_110A^FS");
    const variable = parseSingle("^XA^FO10,10^BXN,5,200,,,,_^FD_1(10)ABC_1(21)X^FS^XZ");
    expect(generateZPL(LABEL, variable.objects)).toContain("^FD_110ABC_121X^FS");
  });

  it("writes one >8 in ^BC mode D for (AI)value content that carries a GS", () => {
    expect(generateZPL(LABEL, [leaf("code128", `(8005)000365${GS1_GS}(10)A`)])).toContain("^FD(8005)000365>8(10)A^FS");
    expect(generateZPL(LABEL, [leaf("code128", `(10)ABC${GS1_GS}(21)X`)])).toContain("^FD(10)ABC>8(21)X^FS");
  });

  it("keeps a second export byte-identical for both carriers", () => {
    for (const type of ["code128", "datamatrix"] as const) {
      for (const content of [`(8005)000365${GS1_GS}(10)A`, `(10)ABC${GS1_GS}(21)X`]) {
        const first = generateZPL(LABEL, [leaf(type, content)]);
        expect(generateZPL(LABEL, parseSingle(first).objects), `${type} ${content}`).toBe(first);
      }
    }
  });

  it("reads a marker in a fixed-length value before its separator", () => {
    const variables = [{ id: "v", name: "price", fnNumber: 1, defaultValue: "000365" }];
    expect(parseGs1ToSegments(`8005«price»${GS1_GS}10A`, variables)).toEqual([
      { ai: "8005", value: "«price»" },
      { ai: "10", value: "A" },
    ]);
  });
});

describe("a raw template whose fixed-length value is one variable", () => {
  const CARRIERS = [
    ["code128", (content: string) => leaf("code128", content), "^FD(8005)#1#>8(10)ABC^FS", (value: string) => `^FN8001^FD(8005)${value}>8(10)ABC^FS`],
    ["datamatrix", (content: string) => leaf("datamatrix", content), "^FD_18005#1#_110ABC^FS", (value: string) => `^FN8001^FD_18005${value}_110ABC^FS`],
    ["gs1databar", (content: string) => databar(content), "^FD8005@1@#10ABC^FS", (value: string) => `^FN8001^FD8005${value}#10ABC^FS`],
  ] as const;
  const CONTENTS = ["8005«price»10ABC", `8005«price»${GS1_GS}10ABC`];
  const VALUES = ["", "12", "000365"];
  const price = (defaultValue: string) => [{ id: "v", name: "price", fnNumber: 1, defaultValue }];

  it("writes the separator into the ^FE template for a default that is empty, short or exact", () => {
    for (const [type, make, field] of CARRIERS) {
      for (const content of CONTENTS) {
        for (const defaultValue of VALUES) {
          for (const zpl of [generateZPL(LABEL, [make(content)], price(defaultValue)), generateStoredFormatBlock(LABEL, [make(content)], price(defaultValue))]) {
            expect(zpl, `${type} ${content} ${defaultValue}`).toContain(field);
            expect(zpl, `${type} ${content} ${defaultValue}`).not.toContain("_1D");
          }
        }
      }
    }
  });

  it("sends the separator in a batch for a value that is empty, short or exact", () => {
    for (const [type, make, , sent] of CARRIERS) {
      for (const content of CONTENTS) {
        const batch = generateBatchZpl(LABEL, [make(content)], price("000365"), { headers: ["price"], rows: VALUES.map((value) => [value]) }, { bindings: { v: "price" } });
        for (const value of VALUES) expect(batch, `${type} ${content} ${value}`).toContain(sent(value));
        expect(batch, `${type} ${content}`).not.toContain("_1D");
      }
    }
  });

  it("keeps a second ^BC mode D export byte-identical when the default is empty", () => {
    const first = generateZPL(LABEL, [leaf("code128", "(8005)«price»(10)ABC")], price(""));
    expect(first).toContain("^FD(8005)#1#>8(10)ABC^FS");
    const back = parseSingle(first);
    expect(generateZPL(LABEL, back.objects, back.variables)).toBe(first);
  });

  it("segments a chain of variables without their defaults", () => {
    const variables = ["gtin", "exp", "lot"].map((name, i) => ({ id: name, name, fnNumber: i + 1, defaultValue: "" }));
    expect(parseGs1ToSegments("01«gtin»17«exp»10«lot»", variables)).toEqual([
      { ai: "01", value: "«gtin»" },
      { ai: "17", value: "«exp»" },
      { ai: "10", value: "«lot»" },
    ]);
  });

  it("asks for no (AI)value form of a raw ^BC mode D template", () => {
    const raw = leaf("code128", `8005«price»${GS1_GS}10ABC`) as LeafObject;
    expect(gs1NormalizationFindings([raw])).toEqual([]);
    expect(markerValueFindings([raw], { label: LABEL, variables: price("000365"), dataset: null, columnMapping: null })).toEqual([]);
    expect(gs1NormalizationFindings([leaf("code128", "(8005«price»(10)ABC") as LeafObject]).map((f) => f.detail))
      .toEqual(["GS1 content with a variable must be written as (AI)value"]);
  });

  it("keeps the reading by default width where the variable alone would leave an empty value", () => {
    const variables = [{ id: "v", name: "p", fnNumber: 1, defaultValue: "1234" }];
    expect(parseGs1ToSegments(`8005«p»10${GS1_GS}11261231`, variables)).toEqual([
      { ai: "8005", value: "«p»10" },
      { ai: "11", value: "261231" },
    ]);
    expect(parseGs1ToSegments(`8005«p»10${GS1_GS}11261231`, [{ id: "v", name: "p", fnNumber: 1, defaultValue: "" }])).toBeNull();
  });
});

describe("a raw template whose fixed-length value is text and a variable", () => {
  const vars = (defaults: Record<string, string>) =>
    Object.entries(defaults).map(([name, defaultValue], i) => ({ id: name, name, fnNumber: i + 1, defaultValue }));
  const exports = (object: LabelObject, variables: ReturnType<typeof vars>): string[] => [
    generateZPL(LABEL, [object], variables),
    generateBatchZpl(LABEL, [object], variables,
      { headers: variables.map((v) => v.name), rows: [variables.map(() => "1")] },
      { bindings: Object.fromEntries(variables.map((v) => [v.id, v.name])) }),
  ];
  // The batch sends the field with every embed merged, here with the value 1 of its row.
  const sent = (field: string): string => `^FN8001${field.replace(/([#@])\d\1/g, "1")}`;

  it("keeps the digits behind the variable in the value by default width", () => {
    const content = `8005«price»101${GS1_GS}17261231`;
    for (const [object, field] of [
      [leaf("code128", content), "^FD(8005)#1#101>8(17)261231^FS"],
      [leaf("datamatrix", content), "^FD_18005#1#101_117261231^FS"],
      [databar(content), "^FD8005@1@101#17261231^FS"],
    ] as const) {
      const [inline, batch] = exports(object, vars({ price: "123" }));
      expect(inline, object.type).toContain(field);
      expect(batch, object.type).toContain(sent(field));
    }
  });

  it("writes the separator after a whole-value price when a composed date precedes it", () => {
    const content = `1726«md»8005«price»${GS1_GS}10ABC`;
    for (const [object, field] of [
      [leaf("code128", content), "^FD(17)26#1#(8005)#2#>8(10)ABC^FS"],
      [leaf("datamatrix", content), "^FD_11726#1#8005#2#_110ABC^FS"],
      [databar(content), "^FD1726@1@8005@2@#10ABC^FS"],
    ] as const) {
      for (const price of ["", "12", "000365"]) {
        const [inline, batch] = exports(object, vars({ md: "1231", price }));
        expect(inline, `${object.type} ${price}`).toContain(field);
        expect(batch, `${object.type} ${price}`).toContain(sent(field));
        for (const zpl of [inline, batch]) expect(zpl, `${object.type} ${price}`).not.toContain("_1D");
      }
    }
  });

  it("reads by default width wherever that reading segments the content", () => {
    for (const [content, defaults, segments] of [
      [`8005«price»101${GS1_GS}17261231`, { price: "123" }, [{ ai: "8005", value: "«price»101" }, { ai: "17", value: "261231" }]],
      ["80050«p»17261231", { p: "00365" }, [{ ai: "8005", value: "0«p»" }, { ai: "17", value: "261231" }]],
      ["8005«p»172610AB", { p: "12" }, [{ ai: "8005", value: "«p»1726" }, { ai: "10", value: "AB" }]],
      ["8005«price»10ABC", { price: "1" }, [{ ai: "8005", value: "«price»10ABC" }]],
      ["17«yy»123121X", { yy: "26" }, [{ ai: "17", value: "«yy»1231" }, { ai: "21", value: "X" }]],
      ["17«yy»«mmdd»10AB", { yy: "26", mmdd: "1231" }, [{ ai: "17", value: "«yy»«mmdd»" }, { ai: "10", value: "AB" }]],
      ["11«clock:y»«clock:m»«clock:d»10AB", {}, [{ ai: "11", value: "«clock:y»«clock:m»«clock:d»" }, { ai: "10", value: "AB" }]],
      ["17«clock:y»«md»10«lot»", { md: "1231", lot: "" }, [{ ai: "17", value: "«clock:y»«md»" }, { ai: "10", value: "«lot»" }]],
      [`01«gtin»8005«price»${GS1_GS}10ABC`, { gtin: "09506000134352", price: "000365" },
        [{ ai: "01", value: "«gtin»" }, { ai: "8005", value: "«price»" }, { ai: "10", value: "ABC" }]],
    ] as const) {
      expect(parseGs1ToSegments(content, vars(defaults)), content).toEqual(segments);
    }
  });

  it("returns null for a clock as a whole value", () => {
    expect(parseGs1ToSegments(`11«clock:y»${GS1_GS}10AB`, [])).toBeNull();
  });

  it("parses many ambiguous values in linear time", () => {
    const started = performance.now();
    const content = `8005«p»172610AB${GS1_GS}`.repeat(500) + "ZZ";
    expect(parseGs1ToSegments(content, vars({ p: "12" }))).toBeNull();
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it("returns the segments of thousands of ambiguous values in a row", () => {
    const started = performance.now();
    const segs = parseGs1ToSegments("8005«p»1726".repeat(5000), vars({ p: "12" }));
    expect(segs).toHaveLength(5000);
    expect(segs?.at(-1)).toEqual({ ai: "8005", value: "«p»1726" });
    expect(performance.now() - started).toBeLessThan(1000);
  });
});

describe("an (AI)value template whose variable name holds a parenthesis", () => {
  const typed = (name: string): string => `(10)«${name}»(21)Z`;
  /** The document export and the setup script hold `armed`. */
  const expectBound = (object: LabelObject, name: string, armed: string): void => {
    const variables = [{ id: "v", name, fnNumber: 1, defaultValue: "AB" }];
    for (const zpl of [generateZPL(LABEL, [object], variables), generateStoredFormatBlock(LABEL, [object], variables)]) expect(zpl).toContain(armed);
    const batch = generateBatchZpl(LABEL, [object], variables, { headers: ["c"], rows: [["R1"], ["R2"]] }, { bindings: { v: "c" } });
    const data = armed.replace(/^\^FE./, "");
    for (const row of ["R1", "R2"]) expect(batch).toContain(`^FN8001${data.replace(/([#@])1\1/, row)}`);
  };
  const AI_INSIDE = ["x(21)y", "(21)"];
  const NO_AI_INSIDE = ["a(10", "x(1)y", "x(12345)y"];

  it("splits only at an AI outside the marker", () => {
    expect(parseGs1ToSegments(typed("x(21)y"), [{ id: "v", name: "x(21)y", fnNumber: 1, defaultValue: "AB" }])).toEqual([
      { ai: "10", value: "«x(21)y»" },
      { ai: "21", value: "Z" },
    ]);
    expect(typedGs1Shape(typed("x(21)y"))).toEqual([
      { ai: "10", value: "«x(21)y»" },
      { ai: "21", value: "Z" },
    ]);
  });

  it.each(AI_INSIDE)("keeps the variable %j bound in GS1 DataMatrix", (name) => {
    expectBound(leaf("datamatrix", typed(name)), name, "^FE#^FD_110#1#_121Z^FS");
  });

  it.each([...AI_INSIDE, ...NO_AI_INSIDE].flatMap((name) => [[name, 6], [name, 7]] as const))("keeps the variable %j bound in GS1 DataBar Expanded of symbology %i", (name, symbology) => {
    expectBound(databar(typed(name), symbology), name, "^FE@^FD10@1@#21Z^FS");
  });

  it.each([...AI_INSIDE, ...NO_AI_INSIDE])("keeps the variable %j bound in ^BC mode D and writes the >8", (name) => {
    expectBound(leaf("code128", typed(name)), name, "^FE#^FD(10)#1#>8(21)Z^FS");
  });

  it("splits at an AI behind an unclosed marker", () => {
    expect(parseGs1ToSegments("(10)«x(21)Z")).toEqual([
      { ai: "10", value: "«x" },
      { ai: "21", value: "Z" },
    ]);
  });

  it("reads a long run of unclosed markers in linear time", () => {
    const started = performance.now();
    expect(parseGs1ToSegments(`(10)${"«".repeat(200000)}`)).toHaveLength(1);
    expect(performance.now() - started).toBeLessThan(1000);
  });
});

describe("a ^BR value declared in a field of its own", () => {
  const BAR = "^FO20,20^BY2^BRN,6,2,2,100";
  const VALUE = "010950600013435210AB#21X";
  const DECLARED = `^FO32000,32000^FN1^FD${VALUE}^FS`;
  const defaultOf = (zpl: string): string | undefined => parseSingle(zpl).variables[0]?.defaultValue;

  it("reads # as the separator when only Expanded ^BR fields read the slot whole", () => {
    for (const zpl of [
      `^XA${DECLARED}${BAR}^FE@^FD@1@^FS^XZ`,
      `^XA${DECLARED}${BAR}^FN1^FS^XZ`,
      `^XA${BAR}^FN1^FS${DECLARED}^XZ`,
    ]) {
      const back = parseSingle(zpl);
      expect(back.variables[0]?.defaultValue, zpl).toBe(VALUE.replace("#", GS1_GS));
      const bars = back.objects.filter((o) => o.type === "gs1databar");
      expect(markerValueFindings(bars as LeafObject[], { label: LABEL, variables: back.variables, dataset: null, columnMapping: null }), zpl).toEqual([]);
      const element = planGs1Fd(back.variables[0]?.defaultValue ?? "", "databar").bwipText;
      expect(() => symbolOf({ bcid: "databarexpanded", text: element }), zpl).not.toThrow();
      const first = generateZPL(LABEL, bars, back.variables);
      expect(first, zpl).toContain(`^FN1^FD${VALUE}^FS`);
      const again = parseSingle(first);
      expect(generateZPL(LABEL, again.objects, again.variables), zpl).toBe(first);
    }
  });

  it("keeps the # of a slot that another kind of field reads too", () => {
    for (const other of ["^FO20,200^A0N,30,30^FN1^FS", `^FO20,200^BY2^BRN,6,2,2,100^FE@^FD10@1@^FS`, "^FO20,200^BY2^BRN,1,2,2,100^FN1^FS"]) {
      expect(defaultOf(`^XA${DECLARED}${BAR}^FN1^FS${other}^XZ`), other).toBe(VALUE);
    }
  });
});

// The GS1 General Specifications table of predefined lengths, by the first two digits of the AI.
const PREDEFINED_PREFIXES = new Set([
  "00", "01", "02", "03", "04", "11", "12", "13", "14", "15", "16", "17", "18", "19", "20",
  "31", "32", "33", "34", "35", "36", "41",
]);

const sampleValue = (spec: Gs1AiSpec): string => "1".repeat(isVariableKind(spec.kind) ? 1 : spec.len);

const follower = (ai: string): Gs1Segment => (ai === "10" ? { ai: "21", value: "A" } : { ai: "10", value: "A" });

function encoded(options: object, key: "sbs" | "pixs"): string {
  const cells = (bwipjs.raw(options as never) as unknown as Partial<Record<"sbs" | "pixs", number[]>>[])[0]?.[key];
  if (!cells || cells.length === 0) throw new Error(`bwip-js returned no ${key}`);
  return cells.join("");
}

const symbolOf = (options: object): string => encoded(options, "sbs");

const matrixOf = (options: object): string => encoded(options, "pixs");

describe("the separator rule over the whole catalog", () => {
  it("names a separator for exactly the AIs outside the predefined table", () => {
    for (const spec of GS1_AI_SPECS) {
      const predefined = PREDEFINED_PREFIXES.has(spec.ai.slice(0, 2));
      expect(gs1SeparatorFollows(spec.ai, false), spec.ai).toBe(!predefined);
      expect(gs1SeparatorFollows(spec.ai, true), spec.ai).toBe(false);
    }
  });

  it("lists no variable-length AI in the predefined table", () => {
    expect(GS1_AI_SPECS.filter((s) => s.predefinedLength && isVariableKind(s.kind))).toEqual([]);
  });

  it("separates 33 fixed-length AIs outside the predefined table", () => {
    const ais = GS1_AI_SPECS.filter((s) => !isVariableKind(s.kind) && gs1SeparatorFollows(s.ai, false)).map((s) => s.ai);
    expect(ais).toEqual([
      "3940", "3941", "3942", "3943", "3950", "3951", "3952", "3953", "3954", "3955",
      "402", "422", "424", "426", "4307", "4317", "4321", "4322", "4323", "4326",
      "7001", "7006", "7241", "7250", "7252", "7258", "8005", "8017", "8018", "8040", "8041", "8042", "8111",
    ]);
  });

  it("writes every carrier from the one rule and reads each form back", () => {
    for (const spec of GS1_AI_SPECS) {
      const segs = [{ ai: spec.ai, value: sampleValue(spec) }, follower(spec.ai)];
      const [first, second] = segs as [Gs1Segment, Gs1Segment];
      const separated = gs1SeparatorFollows(spec.ai, false);
      const raw = segmentsToContent(segs);
      expect(raw, spec.ai).toBe(first.ai + first.value + (separated ? GS1_GS : "") + second.ai + second.value);
      expect(segmentsToZplFd(segs), spec.ai).toBe(`(${first.ai})${first.value}${separated ? ">8" : ""}(${second.ai})${second.value}`);
      expect(gs1ContentToDataMatrixFd(raw), spec.ai).toBe(`_1${first.ai}${first.value}${separated ? "_1" : ""}${second.ai}${second.value}`);
      expect(parseGs1ToSegments(raw), spec.ai).toEqual(segs);
      expect(zplFdToModelContent(segmentsToZplFd(segs)), spec.ai).toBe(raw);
      expect(zplFdToModelContent(raw.replaceAll(GS1_GS, ">8")), spec.ai).toBe(raw);
      expect(dataMatrixFdToGs1Content(gs1ContentToDataMatrixFd(raw), "_"), spec.ai).toBe(raw);
      expect(gs1ContentToDatabarFd(raw), spec.ai).toBe(`${first.ai}${first.value}${separated ? "#" : ""}${second.ai}${second.value}`);
      expect(planGs1Fd(raw, "databar").fd, spec.ai).toBe(gs1ContentToDatabarFd(raw));
      expect(databarFdToModelContent(gs1ContentToDatabarFd(raw)), spec.ai).toBe(raw);
    }
  });

  it("writes no GS byte into ^BR field data, whether or not the content segments", () => {
    for (const spec of GS1_AI_SPECS) {
      const raw = segmentsToContent([{ ai: spec.ai, value: sampleValue(spec) }, follower(spec.ai)]);
      const typed = `(${spec.ai})${sampleValue(spec)}${GS1_GS}1(${follower(spec.ai).ai})A`;
      for (const content of [raw, typed, `${raw}${GS1_GS}ZZ`, `${GS1_GS}${raw}`]) {
        const zpl = generateZPL(LABEL, [databar(content)]);
        expect(zpl, content).not.toContain(GS1_GS);
        expect(zpl, content).not.toContain("_1D");
        expect(zpl, content).not.toContain("^FH");
      }
    }
  });

  it("places each separator where the canvas encoder places its FNC1", () => {
    for (const spec of GS1_AI_SPECS) {
      const segs = [{ ai: spec.ai, value: sampleValue(spec) }, follower(spec.ai)];
      const element = planGs1Fd(segmentsToContent(segs), "code128").bwipText;
      const wire = `^FNC1${segmentsToContent(segs).replaceAll(GS1_GS, "^FNC1")}`;
      expect(symbolOf({ bcid: "gs1-128", text: element, dontlint: true }), spec.ai)
        .toBe(symbolOf({ bcid: "code128", text: wire, parsefnc: true }));
      expect(matrixOf({ bcid: "gs1datamatrix", text: element, dontlint: true }), spec.ai)
        .toBe(matrixOf({ bcid: "datamatrix", text: wire, parsefnc: true }));
    }
  });
});
