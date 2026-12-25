import { describe, it, expect } from "vitest";
import {
  MAX_SOURCE_CHARS,
  MAX_SOURCE_LINE_CHARS,
  MAX_SOURCE_PAGES,
  prepareSourceApply,
  sourceEditGate,
} from "./zplSourceEdit";
import { generateBatchZpl, generateMultiPageZPL } from "./zplGenerator";
import { replayRiskFindings } from "./importReport";
import { documentReplies } from "./documentReplies";
import type { LabelConfig } from "../types/LabelConfig";
import { pageLabelConfig, type LabelObject, type Page } from "../types/Group";
import { importZplText } from "./zplImportService";
import type { PrinterProfile } from "../types/PrinterProfile";
import type { Variable } from "../types/Variable";
import { toLabelObject } from "./designInput";

const label: LabelConfig = { widthMm: 70, heightMm: 40, dpmm: 8 };
const variables: Variable[] = [{ id: "v1", name: "LOT", fnNumber: 1, defaultValue: "L42" }];
const pages: Page[] = [
  {
    objects: [
      {
        id: "t1", type: "text", x: 10, y: 10, rotation: 0,
        props: { content: "Lot «LOT»", fontHeight: 30, fontWidth: 0, rotation: "N" },
      } as never,
      {
        id: "t2", type: "text", x: 10, y: 60, rotation: 0,
        props: { content: "static", fontHeight: 30, fontWidth: 0, rotation: "N" },
      } as never,
    ],
  },
];
const profile: PrinterProfile = {};

const current = (over: Partial<Parameters<typeof prepareSourceApply>[0]["current"]> = {}) => ({
  label,
  pages,
  variables,
  printerProfile: profile,
  columnMapping: null,
  ...over,
});

describe("an unchanged buffer applies losslessly", () => {
  it("re-exports byte-identically, twice", () => {
    const zpl = generateMultiPageZPL(label, pages, variables);
    const plan = prepareSourceApply({ text: zpl, current: current() });
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    const round1 = generateMultiPageZPL(plan.next.label, plan.next.pages, plan.next.variables);
    expect(round1).toBe(zpl);
    const plan2 = prepareSourceApply({ text: round1, current: current({ ...plan.next }) });
    expect(plan2.ok).toBe(true);
    if (!plan2.ok) return;
    expect(generateMultiPageZPL(plan2.next.label, plan2.next.pages, plan2.next.variables)).toBe(zpl);
  });
});

describe("the edit gate", () => {
  it("refuses a graphic payload line, naming the command", () => {
    const blob = `^XA\n^GFA,8000,8000,8,${"F".repeat(MAX_SOURCE_LINE_CHARS + 100)}^FS\n^XZ`;
    expect(sourceEditGate(blob)).toEqual({ ok: false, reason: "blobLine", command: "^GF" });
    const under = `^XA\n^FD${"a".repeat(MAX_SOURCE_LINE_CHARS - 10)}^FS\n^XZ`;
    expect(sourceEditGate(under).ok).toBe(true);
    expect(sourceEditGate(under, [{ storedFormatPath: "E:JOB.ZPL", storedFormatDelivery: "printer" }])).toEqual({ ok: false, reason: "recallOnly" });
    expect(sourceEditGate(under, [{ storedFormatPath: "E:VERYLONGNAME12.ZPL", storedFormatDelivery: "printer" }]).ok).toBe(true);
  });

  it("refuses an oversized document", () => {
    const big = "^FX pad\n".repeat(MAX_SOURCE_CHARS / 8 + 10);
    expect(sourceEditGate(big)).toEqual({ ok: false, reason: "tooLarge" });
    expect(prepareSourceApply({ text: big, current: current() })).toMatchObject({
      ok: false,
      reason: "tooLarge",
    });
    const recall = current({ pages: [{ objects: [], storedFormatPath: "E:JOB.ZPL", storedFormatDelivery: "setup" }] });
    expect(prepareSourceApply({ text: "^XA^XFE:JOB.ZPL^FS^XZ", current: recall })).toMatchObject({ ok: false, reason: "recallOnly" });
  });
});

describe("foreign text without the ZPLab sidecar", () => {
  it("inherits the open label's dpmm; a sidecar wins over it", () => {
    const foreign = "^XA^FO10,10^A0N,30,30^FDX^FS^XZ";
    const at12 = prepareSourceApply({
      text: foreign,
      current: current({ label: { ...label, dpmm: 12 } }),
    });
    expect(at12.ok).toBe(true);
    if (at12.ok) expect(at12.next.label.dpmm).toBe(12);

    const withSidecar = generateMultiPageZPL(label, pages, variables);
    const applied = prepareSourceApply({
      text: withSidecar,
      current: current({ label: { ...label, dpmm: 12 } }),
    });
    expect(applied.ok).toBe(true);
    if (applied.ok) expect(applied.next.label.dpmm).toBe(8);
  });
});

describe("setup commands in the buffer", () => {
  it("stay in the label and surface as replayRisk, never silently", () => {
    const plan = prepareSourceApply({
      text: "^XA^JZY^FO10,10^A0N,30,30^FDX^FS^XZ",
      current: current(),
    });
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(replayRiskFindings(plan.report).length).toBeGreaterThan(0);
    expect(plan.next.pages[0]?.overlay).toBeDefined();
  });
});

describe("a value-only edit of a lossy-on-reimport page applies without a dialog", () => {
  it("keeps the lossyEdit caveat out of the apply plan", () => {
    // The standalone ^FN declaration is what marks the block non-regen-safe
    // on re-import (the caveat prepareSourceApply's filter drops).
    const zpl = [
      "^XA",
      '^FXZPLLAB:{"dpmm":8,"wMm":70,"hMm":40}^FS',
      "^PW560",
      "^LL320",
      "^FN1^FDAB1234^FS",
      "^FO100,40^BY2^BCN,60,Y,N,N^FE#^FD#1#-X^FS",
      "^XZ",
    ].join("\n");
    const edited = zpl.replace("AB1234", "AB234");
    const plan = prepareSourceApply({ text: edited, baseline: zpl, current: current() });
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(plan.report.findings.filter((f) => f.kind === "lossyEdit")).toEqual([]);
  });
});

describe("deleting a command from the buffer clears its field", () => {
  it("drops the label/profile keys the baseline set and the edit removed, keeping UI-only fields", () => {
    const withCmds = "^XA^MD10^JZY^FO10,10^A0N,30,30^FDX^FS^XZ";
    const without = "^XA^FO10,10^A0N,30,30^FDX^FS^XZ";
    const cur = current({
      label: { ...label, darkness: 10 },
      printerProfile: { reprintAfterError: "Y", headTestInterval: 5 },
    });
    const plan = prepareSourceApply({ text: without, baseline: withCmds, current: cur });
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(plan.next.label.darkness).toBeUndefined();
    expect(plan.next.printerProfile.reprintAfterError).toBeUndefined();
    // Never in the baseline stream (Settings-UI only): survives untouched.
    expect(plan.next.printerProfile.headTestInterval).toBe(5);
  });

  it("keeps the geometry trio when the edit deletes the sidecar (and ^PW/^LL)", () => {
    const baseline = generateMultiPageZPL(label, pages, []);
    const without = baseline
      .split("\n")
      .filter((l) => !l.includes("^FXZPLab:") && !/^\^PW|^\^LL/.test(l))
      .join("\n");
    const plan = prepareSourceApply({ text: without, baseline, current: current() });
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    // Document identity, not a deletable command: the strip must skip it.
    expect(plan.next.label.widthMm).toBe(70);
    expect(plan.next.label.heightMm).toBe(40);
    expect(plan.next.label.dpmm).toBe(8);
  });

  it("keeps inherited fields when no baseline is given", () => {
    const plan = prepareSourceApply({
      text: "^XA^FO10,10^A0N,30,30^FDX^FS^XZ",
      current: current({ label: { ...label, darkness: 10 } }),
    });
    expect(plan.ok).toBe(true);
    if (plan.ok) expect(plan.next.label.darkness).toBe(10);
  });
});

describe("the current profile survives an apply", () => {
  it("keeps existing setup fonts when the buffer brings none", () => {
    const plan = prepareSourceApply({
      text: "^XA^FO10,10^A0N,30,30^FDX^FS^XZ",
      current: current({ printerProfile: { setupFonts: [{ path: "E:LOGO.TTF" }] } }),
    });
    expect(plan.ok).toBe(true);
    if (plan.ok) expect(plan.next.printerProfile.setupFonts).toEqual([{ path: "E:LOGO.TTF" }]);
  });

  it("adds imported setup graphics to the profile and keeps the ones the source never named", () => {
    const kept = { path: "R:OLD.GRF", gfa: "^GFA,4,4,1,00FFFF00" };
    const plan = prepareSourceApply({
      text: "~DGR:NEW.GRF,4,1,FF0000FF\n^XA^FO10,10^A0N,30,30^FDX^FS^XZ",
      current: current({ printerProfile: { setupGraphics: [kept] } }),
    });
    expect(plan.ok).toBe(true);
    if (plan.ok) expect(plan.next.printerProfile.setupGraphics).toEqual([kept, { path: "R:NEW.GRF", gfa: "^GFA,4,4,1,FF0000FF" }]);
  });
});

describe("unbalanced position and kind", () => {
  const refusalOf = (text: string) => {
    const plan = prepareSourceApply({ text, current: current() });
    expect(plan.ok).toBe(false);
    return !plan.ok && plan.reason === "unbalanced" ? plan.unbalanced : undefined;
  };

  it("stray ^XZ points at the ^XZ", () => {
    const text = "^XZ^XA^FO10,10^A0N,30,30^FDX^FS^XZ";
    expect(refusalOf(text)).toEqual({ kind: "strayXz", at: 0, cmd: "^XZ" });
  });

  it("a second ^XA blames the format it interrupts, not itself", () => {
    // The user forgot the ^XZ between two labels; deleting the second ^XA
    // would fuse them, so the marker points at the unterminated opener.
    const text = "^XA^FDa^FS^XA^FDb^FS^XZ";
    expect(refusalOf(text)).toEqual({
      kind: "unclosedXa",
      at: 0,
      cmd: "^XA",
      // Where the missing ^XZ belongs, a whole label away from the opener.
      related: { at: text.indexOf("^XA", 1), cmd: "^XA" },
    });
  });

  it("unclosed format points at its opening ^XA", () => {
    const text = "^XA^FDx^FS^XZ\n^XA^FO10,10^A0N,30,30^FDy^FS";
    expect(refusalOf(text)).toEqual({ kind: "unclosedXa", at: text.indexOf("^XA", 3), cmd: "^XA" });
  });
});

describe("format balance", () => {
  it("refuses unbalanced ^XA/^XZ instead of baking broken bytes into the overlay", () => {
    const cases = [
      "^XA^FO10,10^A0N,30,30^FDX^FS",
      "^XZ^XA^FO10,10^A0N,30,30^FDX^FS^XZ",
      "^XA^FDX^FS^XZ\n^XA^FDY^FS",
      "^XA^XA^FDX^FS^XZ",
    ];
    for (const text of cases) {
      expect(prepareSourceApply({ text, current: current() }), text).toMatchObject({
        ok: false,
        reason: "unbalanced",
      });
    }
  });

  it("judges balance through the parser, so a ^CC caret remap cannot fool it", () => {
    // Balanced under a remapped caret: must apply.
    const remapClosed = "^XA^CC/ /FO10,10/A0N,30,30/FDX/FS/XZ";
    expect(prepareSourceApply({ text: remapClosed, current: current() }).ok).toBe(true);
    // Genuinely unterminated under a remapped caret: must refuse.
    const remapOpen = "^XA^CC/ /FO10,10/A0N,30,30/FDX/FS";
    expect(prepareSourceApply({ text: remapOpen, current: current() })).toMatchObject({
      ok: false,
      reason: "unbalanced",
    });
  });
});

describe("the profile the plan carries", () => {
  it("drops the tolerance a mode change leaves behind", () => {
    const plan = prepareSourceApply({ text: "^XA^SLS,1^XZ", current: current({ printerProfile: { clockMode: "TOL", clockTolerance: 30 } }) });
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(plan.next.printerProfile).toEqual({ clockMode: "S", clockLanguage: "1" });
  });

  it("aligns the maintenance message with the alert type the buffer sets", () => {
    const printerProfile: PrinterProfile = {
      maintenanceAlert: { type: "C", print: "Y", threshold: 200, frequency: 100, units: "C" },
      maintenanceMessage: { type: "C", text: "Clean me" },
    };
    const plan = prepareSourceApply({ text: "^XA^MAR,Y,200,100,C^XZ", current: current({ printerProfile }) });
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(plan.next.printerProfile.maintenanceAlert?.type).toBe("R");
    expect(plan.next.printerProfile.maintenanceMessage?.type).toBe("R");
  });
});

describe("the page cap", () => {
  it("refuses past the MCP boundary's limit", () => {
    const many = "^XA^FO10,10^A0N,30,30^FDX^FS^XZ\n".repeat(MAX_SOURCE_PAGES + 1);
    expect(prepareSourceApply({ text: many, current: current() })).toMatchObject({
      ok: false,
      reason: "tooManyPages",
    });
  });
});

describe("implausible geometry", () => {
  it("drops a head-impossible ^PW/^LL with a finding, same bound as the sidecar", () => {
    const plan = prepareSourceApply({
      text: "^XA^PW999999^LL999999^FO10,10^A0N,30,30^FDX^FS^XZ",
      current: current(),
    });
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(plan.next.label.widthMm).toBe(70);
    expect(plan.next.label.heightMm).toBe(40);
    const partials = plan.report.findings.filter((f) => f.kind === "partial").map((f) => f.command);
    expect(partials).toContain("^PW");
    expect(partials).toContain("^LL");
  });
});

describe("degenerate buffers", () => {
  it("flags empty and content-free text apart", () => {
    expect(prepareSourceApply({ text: "   \n ", current: current() })).toEqual({
      ok: false,
      reason: "empty",
    });
    expect(prepareSourceApply({ text: "no zpl here", current: current() })).toMatchObject({
      ok: false,
      reason: "noContent",
    });
  });

  it("keeps a config-only block as an overlay-bearing page", () => {
    const plan = prepareSourceApply({ text: "^XA^PW800^XZ", current: current() });
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(plan.next.pages).toHaveLength(1);
    expect(plan.next.pages[0]?.objects).toEqual([]);
    expect(plan.next.pages[0]?.overlay).toBeDefined();
  });

  it("never returns zero pages", () => {
    // A bare setup-only stream produces no page at all, only profile fields.
    const plan = prepareSourceApply({ text: "^JZY", current: current() });
    expect(plan.ok).toBe(true);
    if (plan.ok) expect(plan.next.pages).toEqual([{ objects: [] }]);
  });

  it("refuses a format that neither asks nor draws", () => {
    expect(prepareSourceApply({ text: "^XA^XZ", current: current() })).toMatchObject({
      ok: false,
      reason: "noContent",
    });
  });
});

describe("a buffer that only queries the printer", () => {
  const applied = (text: string): string[] => {
    const plan = prepareSourceApply({ text, current: current() });
    expect(plan.ok).toBe(true);
    if (!plan.ok) return [];
    expect(plan.objectCount).toBe(0);
    return documentReplies(generateMultiPageZPL(plan.next.label, plan.next.pages, plan.next.variables)).commands;
  };

  it("applies a status request and keeps it in the export", () => {
    expect(applied("^XA\n~HS\n^XZ")).toEqual(["~HS"]);
  });

  it("applies a directory listing and keeps it in the export", () => {
    expect(applied("^XA^HWE:*.*^XZ")).toEqual(["^HWE:*.*"]);
  });

  it("keeps a bare stream of immediate commands", () => {
    expect(applied("~HS")).toEqual(["~HS"]);
    expect(applied("~HS\n~HM")).toEqual(["~HS", "~HM"]);
  });
});

describe("a source edit on a row of separate labels", () => {
  // Two labels of 240 dots, 16 dots apart.
  const row: LabelConfig = { widthMm: 62, heightMm: 30, dpmm: 8, labelsAcross: { count: 2, gapMm: 2, separate: true } };
  const sku: Variable = { id: "v-sku", name: "sku", fnNumber: 1, defaultValue: "DEF" };
  const [leaf] = importZplText("^XA\n^FO20,30^A0N,30,30^FDx^FS\n^XZ", 8).pages[0]?.objects ?? [];
  const pages = [{ objects: [{ ...leaf, dirty: undefined, repeat: true, props: { ...(leaf as { props: object }).props, content: "«sku»" } } as LabelObject] }];
  const source = generateMultiPageZPL(row, pages, [sku]);
  const slots = (zpl: string) => zpl.match(/\^FN\d+\^FD[^^]*/g) ?? [];
  const apply = (text: string, label: LabelConfig = row) =>
    prepareSourceApply({ text, baseline: source, current: { label, pages, variables: [sku], printerProfile: {}, columnMapping: null } });

  it("prints the same slots after the source is applied unchanged, with nothing to report", () => {
    const plan = apply(`${source}\n`);
    if (!plan.ok) throw new Error(plan.reason);
    expect(slots(source)).toEqual(["^FN1^FDDEF", "^FN101^FDDEF"]);
    expect(slots(generateMultiPageZPL(plan.next.label, plan.next.pages, plan.next.variables))).toEqual(slots(source));
    expect(plan.report.findings).toEqual([]);
  });

  it("reports a value typed into a later label's slot, as the labels of a row share one default", () => {
    const plan = apply(source.replace("^FN101^FDDEF", "^FN101^FDOTHER"));
    if (!plan.ok) throw new Error(plan.reason);
    expect(plan.report.findings.map((f) => `${f.kind} ${f.command}`)).toEqual(["rowDefaultDropped ^FN101"]);
  });

  it("keeps the slot of a later label as a variable of its own where the design has no such row", () => {
    const plan = apply(`${source}\n`, { ...row, labelsAcross: { count: 2, gapMm: 2 } });
    if (!plan.ok) throw new Error(plan.reason);
    expect(plan.next.variables.map((v) => v.fnNumber)).toEqual([1, 2]);
    expect(plan.report.findings.map((f) => `${f.kind} ${f.command}`)).toEqual(["rowSlotRenumbered ^FN101 → ^FN2"]);
  });
});

describe("a source apply on a page that stores each form of a variable on its own slot", () => {
  const sheet: LabelConfig = { widthMm: 100, heightMm: 60, dpmm: 8 };
  const lot: Variable = { id: "v-lot", name: "lot", fnNumber: 1, defaultValue: "A1" };
  const sku: Variable = { id: "v-sku", name: "sku", fnNumber: 2, defaultValue: "S" };
  const field = (type: string, content: string, id: string, y: number): LabelObject => toLabelObject({ type, x: 40, y, props: { content } }, id, sheet);
  const objects = [field("text", "«lot»", "a", 40), field("qrcode", "«lot»", "b", 200), field("text", "«sku»", "c", 300)];
  const forms: Page[] = [{ objects, storedFormatPath: "E:LBL.ZPL", storedFormatSlots: "forms" }];
  const source = generateMultiPageZPL(sheet, forms, [lot, sku]);
  const slotsIn = (zpl: string) => zpl.match(/\^FN\d+/g);
  const planned = (text: string, pages: Page[] = forms, baseline = source) => {
    const plan = prepareSourceApply({ text, baseline, current: { label: sheet, pages, variables: [lot, sku], printerProfile: {}, columnMapping: null } });
    if (!plan.ok) throw new Error(plan.reason);
    return plan.next;
  };
  const apply = (...input: Parameters<typeof planned>) => {
    const { label: next, pages: applied, variables } = planned(...input);
    return {
      layouts: applied.map((p) => p.storedFormatSlots),
      slots: variables.map((v) => v.fnNumber),
      replayed: generateMultiPageZPL(next, applied, variables),
      rewritten: generateMultiPageZPL(next, applied.map((p) => ({ ...p, overlay: undefined })), variables),
    };
  };
  const formsOf = (...fields: LabelObject[]): Page[] => [{ objects: fields, storedFormatPath: "E:LBL.ZPL", storedFormatSlots: "forms" }];
  const [lotText, , skuText] = objects as [LabelObject, LabelObject, LabelObject];

  it("keeps the layout, the variables and the bytes where the source is applied unchanged", () => {
    expect(slotsIn(source)).toEqual(["^FN1", "^FN2001", "^FN2"]);
    expect(apply(source)).toEqual({ layouts: ["forms"], slots: [1, 2], replayed: source, rewritten: source });
  });

  it("keeps the layout, the variables and the bytes where the apply moves the text field", () => {
    const moved = source.replace("^FO40,45", "^FO48,45");
    expect(apply(moved)).toEqual({ layouts: ["forms"], slots: [1, 2], replayed: moved, rewritten: moved });
  });

  it("keeps a form slot the apply adds as a variable of its own", () => {
    const added = source.replace("^XZ", "^FO40,380^BQN,2,4^FN2002^FDQA,S^FS\n^XZ");
    const applied = apply(added);
    expect(applied).toMatchObject({ layouts: ["forms"], slots: [1, 2, 3], replayed: added });
    expect(slotsIn(applied.rewritten)).toEqual(["^FN1", "^FN2001", "^FN2", "^FN3"]);
  });

  it("keeps the form slot as a variable of its own where the page remembers no layout", () => {
    const applied = apply(source, [{ objects, storedFormatPath: "E:LBL.ZPL" }]);
    expect(applied).toMatchObject({ layouts: [undefined], slots: [1, 3, 2], replayed: source });
    expect(slotsIn(applied.rewritten)).toEqual(["^FN1", "^FN3", "^FN2"]);
  });

  it("keeps the form slot as a variable of its own where another page stores under the same name", () => {
    const twice = [...forms, ...forms];
    const text = generateMultiPageZPL(sheet, twice, [lot, sku]);
    const applied = apply(text, twice, text);
    expect(applied).toMatchObject({ layouts: [undefined, undefined], slots: [1, 3, 2], replayed: text });
    expect(slotsIn(applied.rewritten)).toEqual(["^FN1", "^FN3", "^FN2", "^FN1", "^FN3", "^FN2"]);
  });

  it("keeps the form slot as a variable of its own where the applied text stores a second format under the name", () => {
    const second = ["^XA", "^DFE:LBL.ZPL^FS", "^FO40,40^A0N,30,0^FN1^FDA1^FS", "^FO40,200^BCN,80^FN2001^FDA1^FS", "^XZ"];
    const applied = apply([source, ...second].join("\n"));
    expect(applied).toMatchObject({ layouts: [undefined, undefined], slots: [1, 3, 2] });
  });

  it.each<[string, Page[]]>([
    ["holds one field", formsOf(lotText)],
    ["writes each variable in one form", formsOf(lotText, skuText)],
  ])("keeps the layout where the page %s, so a QR code added later stores on a slot of its own", (_title, pages) => {
    const baseline = generateMultiPageZPL(sheet, pages, [lot, sku]);
    const moved = baseline.replace("^FO40,45", "^FO48,45");
    expect(moved).not.toBe(baseline);
    expect(apply(moved, pages, baseline)).toMatchObject({ layouts: ["forms"], replayed: moved, rewritten: moved });
    const next = planned(moved, pages, baseline);
    const [page] = next.pages;
    const [variable] = next.variables;
    if (!page || !variable) throw new Error("fixture");
    const added = field("qrcode", `«${variable.name}»`, "q", 200);
    const stored = generateMultiPageZPL(next.label, [{ ...page, overlay: undefined, objects: [...page.objects, added] }], next.variables);
    expect(slotsIn(stored)).toContain("^FN2001");
  });

  it("keeps the layout where the apply removes the QR code", () => {
    const removed = source.split("\n").filter((line) => !line.includes("^BQ")).join("\n");
    expect(apply(removed)).toMatchObject({ layouts: ["forms"], slots: [1, 2], replayed: removed, rewritten: removed });
  });

  it("drops the layout where both forms share the slot of the variable", () => {
    const shared = source.replace("^FN2001", "^FN1");
    expect(slotsIn(shared)).toEqual(["^FN1", "^FN1", "^FN2"]);
    expect(apply(shared)).toMatchObject({ layouts: [undefined], replayed: shared });
    expect(planned(shared).pages[0]).not.toHaveProperty("storedFormatSlots");
  });
});

describe("a source apply on a page whose QR code is a form of a bound variable", () => {
  const sheet: LabelConfig = { widthMm: 100, heightMm: 60, dpmm: 8 };
  const tag: Variable = { id: "v-tag", name: "tag", fnNumber: 1, defaultValue: "A1" };
  const field = (type: string, id: string, y: number, comment?: string): LabelObject =>
    ({ ...toLabelObject({ type, x: 40, y, props: { content: "«tag»" } }, id, sheet), ...(comment === undefined ? {} : { comment }) });
  const applied = (onText: string | undefined, onQr: string | undefined, edit: (source: string) => string) => {
    const pages: Page[] = [{ objects: [field("text", "a", 40, onText), field("qrcode", "b", 200, onQr)], storedFormatPath: "E:LBL.ZPL", storedFormatSlots: "forms" }];
    const source = generateMultiPageZPL(sheet, pages, [tag]);
    const text = edit(source);
    expect(text).not.toBe(source);
    const columnMapping = { bindings: { "v-tag": "asset" }, headerSnapshot: ["asset"] };
    const plan = prepareSourceApply({ text, baseline: source, current: { label: sheet, pages, variables: [tag], printerProfile: {}, columnMapping } });
    if (!plan.ok) throw new Error(plan.reason);
    return plan.next;
  };
  const QR = "^FO40,200^BY";

  it.each<[string, string | undefined, string | undefined, (source: string) => string]>([
    ["moves the text", undefined, "TrackingCode", (s) => s.replace("^FO40,45", "^FO48,45")],
    ["renames the comment of the QR code", undefined, "TrackingCode", (s) => s.replace("^FXTrackingCode", "^FXShipment")],
    ["gives the QR code a comment", undefined, undefined, (s) => s.replace(QR, `^FXShipment\n${QR}`)],
    ["moves the comment of the text to the QR code", "Description", undefined, (s) => s.replace("^FXDescription\n", "").replace(QR, `^FXDescription\n${QR}`)],
  ])("keeps the QR code on the variable and its column where the apply %s", (_title, onText, onQr, edit) => {
    const next = applied(onText, onQr, edit);
    const [page] = next.pages;
    if (!page || !next.columnMapping) throw new Error("fixture");
    expect(next.variables.map((v) => v.fnNumber)).toEqual([1]);
    expect(Object.values(next.columnMapping.bindings)).toEqual(["asset"]);
    const job = generateBatchZpl(pageLabelConfig(next.label, page), page.objects, next.variables, { headers: ["asset"], rows: [["R1"]] }, next.columnMapping);
    expect(job).toContain("^FN1^FDR1^FS\n^FN2001^FDQA,R1^FS");
  });

  it("keeps a text the apply adds on the form slot as a variable of its own", () => {
    const next = applied(undefined, undefined, (s) => s.replace(/\^XZ/, "^FXOther\n^FO40,300^A0N,30,0^FN2001^FDxyz^FS\n^XZ"));
    expect(next.variables.map((v) => v.fnNumber)).toEqual([1, 2]);
  });
});
