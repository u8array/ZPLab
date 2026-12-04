import { describe, it, expect } from "vitest";
import { importZplText, joinOpenDocument } from "./zplImportService";
import { getObjectStringContent } from "./variableBinding";
import { getAllLeaves } from "../types/Group";
import { markerOf, type Variable } from "../types/Variable";
import type { LabelConfig } from "../types/LabelConfig";

const field = (fn: number, rest = "") => `^FO20,${20 * fn}^A0N,30,30^FN${fn}${rest}^FS`;
const open: Variable[] = [{ id: "v-sku", name: "field_1", fnNumber: 1, defaultValue: "S1", prompt: "sku" }];

function joined(zpl: string, held: readonly Variable[] = open) {
  const imported = importZplText(`^XA\n${zpl}\n^XZ`, 8);
  const result = joinOpenDocument(held, imported);
  return {
    slots: result.variables.map((v) => [v.name, v.fnNumber, v.defaultValue]),
    contents: result.pages.flatMap((page) => getAllLeaves(page.objects).map(getObjectStringContent)),
    findings: result.findings.map((f) => `${f.kind} ${f.command}`),
  };
}

describe("imported variables joining an open document", () => {
  it("adds the variable of a slot the document does not hold", () => {
    expect(joined(field(2, '"qty"^FD5'))).toEqual({
      slots: [["field_1", 1, "S1"], ["field_2", 2, "5"]],
      contents: [markerOf("field_2")],
      findings: [],
    });
  });

  it("binds a slot that brings no default of its own to the variable the document holds", () => {
    const held = [{ ...open[0]!, name: "sku" }];
    expect(joined(field(1), held)).toEqual({ slots: [["sku", 1, "S1"]], contents: [markerOf("sku")], findings: [] });
  });

  it("moves a slot the document holds with another default to a free slot", () => {
    expect(joined(field(1, "^FD5"))).toEqual({
      slots: [["field_1", 1, "S1"], ["field_2", 2, "5"]],
      contents: [markerOf("field_2")],
      findings: ["fnRenumbered ^FN1 → ^FN2"],
    });
  });

  it("moves the ^HV of a field with its slot, on a later label of a row too", () => {
    const asked = (zpl: string, design?: LabelConfig) => joinOpenDocument(open, importZplText(`^XA\n${zpl}\n^XZ`, 8, design)).pages[0]?.hostCommands;
    expect(asked(`${field(1, "^FD5")}^HV1,8`)).toEqual(["^HV2,8"]);
    const row: LabelConfig = { widthMm: 62, heightMm: 30, dpmm: 8, labelsAcross: { count: 2, gapMm: 2, separate: true } };
    expect(asked(`${field(1, "^FD5")}\n^FO276,20^A0N,30,30^FN101^FD5^FS^HV101,8`, row)).toEqual(["^HV102,8"]);
  });

  it("keeps a moved slot off the slots the import itself holds", () => {
    expect(joined(`${field(1, "^FD5")}\n${field(2, "^FD6")}`).slots).toEqual([["field_1", 1, "S1"], ["field_3", 3, "5"], ["field_2", 2, "6"]]);
  });

  it("renames a variable whose name the document holds on another slot", () => {
    const held = [{ ...open[0]!, name: "field_2" }];
    expect(joined(field(2, "^FD5"), held)).toEqual({
      slots: [["field_2", 1, "S1"], ["field_2_2", 2, "5"]],
      contents: [markerOf("field_2_2")],
      findings: [],
    });
  });

  it("renames in one pass where two names trade places", () => {
    const held = [{ ...open[0]!, name: "field_2" }];
    expect(joined(`${field(1, "^FD5")}\n${field(2, "^FD6")}`, held).contents).toEqual([markerOf("field_3"), markerOf("field_2_2")]);
  });

  it("binds to the held variable and reports the lost default where every slot is taken", () => {
    const held = Array.from({ length: 99 }, (_, n) => ({ id: `v${n}`, name: `field_${n + 1}`, fnNumber: n + 1, defaultValue: "held" }));
    expect(joined(field(7, "^FD5"), held)).toMatchObject({ contents: [markerOf("field_7")], findings: ["fnDefaultDropped ^FN7"] });
  });
});
