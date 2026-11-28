import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as Labelary from "../lib/labelary";
import { __resetPreviewCacheForTests, useLabelStore } from "./labelStore";
import { selectBatchInputs, selectDesignText } from "./labelStore.selectors";
import { sendZpl } from "../lib/sendZpl";
import { generateMultiPageZPL } from "@zplab/core/lib/zplGenerator";
import { importZplText } from "@zplab/core/lib/zplImportService";
import { prepareSourceApply } from "@zplab/core/lib/zplSourceEdit";
import type { LabelConfig } from "@zplab/core/types/LabelConfig";
import type { ColumnMapping, Variable } from "@zplab/core/types/Variable";
import type { LabelObject, Page } from "@zplab/core/types/Group";
import { defined } from "../test/helpers";

vi.mock("../lib/labelary", async (importOriginal) => ({
  ...(await importOriginal<typeof Labelary>()),
  fetchPreview: vi.fn(async () => "blob:mock"),
}));

const label: LabelConfig = { widthMm: 100, heightMm: 60, dpmm: 8 };
const lot: Variable = { id: "v1", name: "LOT", fnNumber: 1, defaultValue: "L42", prompt: "Lot number" };
const sku: Variable = { id: "v2", name: "SKU", fnNumber: 2, defaultValue: "S1" };
const text = (id: string, content: string): LabelObject =>
  ({ id, type: "text", x: 10, y: 10, rotation: 0, props: { content, fontHeight: 30, fontWidth: 0, rotation: "N" } }) as never;
const dataset = {
  headers: ["sku"],
  rows: [["A1"], ["B2"]],
  source: { kind: "csv" as const, filename: "t.csv", importedAt: "", encoding: "utf-8", delimiter: ",", rowCount: 2 },
  activeRowIndex: 0,
};
const skuBound: ColumnMapping = { bindings: { v2: "sku" }, headerSnapshot: ["sku"] };

const labelaryPreview = { previewProvider: "labelary" as const, thirdParty: { labelary: true }, labelaryApiKeyLoaded: true, labelaryNoticeAcknowledged: true };

const state = () => useLabelStore.getState();
const history = () => useLabelStore.temporal.getState();
const job = () => sendZpl(state());

function load(pages: Page[], variables: Variable[], data?: { dataset: typeof dataset; columnMapping: ColumnMapping }) {
  state().loadDesign(label, pages, variables);
  if (data) useLabelStore.setState(data);
  history().clear();
}

function loadImported(zpl: string) {
  const r = importZplText(zpl, 8);
  load(r.pages, r.variables);
  expect(state().pages.every((p) => p.overlay)).toBe(true);
}

beforeEach(() => {
  useLabelStore.setState({ keepExportMetadata: false, previewMode: { status: "idle" }, sourceEdit: { status: "off" } });
  __resetPreviewCacheForTests();
  load([{ objects: [text("t1", "«LOT»")] }], [lot]);
});

describe("a typed value prints like an edited default", () => {
  it.each<[string, () => void]>([
    ["on an imported page", () => loadImported('^XA\n^PW800\n^LL480\n^FO50,50^A0N,30,30^FN1"Lot number"^FDL42^FS\n^FO50,120^GB200,80,3^FS\n^XZ')],
    ["on an imported page with a template field", () => loadImported('^XA\n^PW800\n^LL480\n^FO32000,32000^FN1"Lot number"^FDL42^FS\n^FO10,15^A0N,30,0^FE#^FDLot #1#^FS\n^XZ')],
    ["in a single field", () => load([{ objects: [text("t1", "«LOT»")] }], [lot])],
    ["in a batch that leaves the variable unbound", () => {
      load([{ objects: [text("t1", "«LOT»"), text("t2", "«SKU»")] }], [lot, sku], { dataset, columnMapping: skuBound });
      expect(selectBatchInputs(state())).not.toBeNull();
    }],
    ["in the recall of a template the printer holds", () => {
      load([{ objects: [text("t1", "«LOT»")], storedFormatPath: "E:JOB.ZPL", storedFormatDelivery: "setup" }], [lot]);
      expect(job()).toContain("^XFE:JOB.ZPL");
      expect(job()).not.toContain("^DF");
    }],
    ["in a template the job stores itself", () => {
      load([{ objects: [text("t1", "«LOT»")], storedFormatPath: "E:JOB.ZPL" }], [lot]);
      expect(job()).toContain("^DFE:JOB.ZPL");
    }],
  ])("%s", (_title, arrange) => {
    arrange();
    const asked = defined(state().variables.find((v) => v.prompt));
    expect(job()).toContain("L42");

    state().setTypedValue(asked.id, "X9");
    const withTyped = job();
    state().updateVariable(asked.id, { defaultValue: "X9" });

    expect(withTyped).toContain("X9");
    expect(withTyped).not.toContain("L42");
    expect(withTyped).toBe(job());
  });
});

describe("a typed value in a format the printer holds", () => {
  // An empty default keeps the rotated QR code a ^BQ slot. A value turns it into a graphic.
  const code: Variable = { id: "v3", name: "CODE", fnNumber: 3, defaultValue: "", prompt: "Code" };
  const qr = { id: "q", type: "qrcode", x: 10, y: 80, rotation: 90, props: { content: "«CODE»", magnification: 4, errorCorrection: "M", model: 2, rotation: "R" } } as never as LabelObject;
  const held = { objects: [qr], storedFormatPath: "E:JOB.ZPL", storedFormatDelivery: "setup" as const };
  const filled = () => job().split("\n").filter((line) => line.startsWith("^FN3") && line.includes("X9"));

  it("fills the slot the design stored", () => {
    load([held], [code]);
    expect(job()).toContain("^FN3");
    state().setTypedValue("v3", "X9");
    expect(filled()).toHaveLength(1);
  });

  it("fills the slot in every recall of a batch", () => {
    load([{ ...held, objects: [qr, text("t2", "«SKU»")] }], [code, sku], { dataset, columnMapping: skuBound });
    state().setTypedValue("v3", "X9");
    expect(filled()).toHaveLength(2);
  });
});

describe("setTypedValue", () => {
  it("leaves the design as it is", () => {
    const { pages, variables } = state();
    state().setTypedValue("v1", "X9");
    expect(state().pages).toBe(pages);
    expect(state().variables).toBe(variables);
    expect(history().pastStates).toHaveLength(0);
    expect(selectDesignText(state())).not.toContain("X9");
  });

  it("drops the marker delimiters of a typed value", () => {
    state().setTypedValue("v1", "«x»");
    expect(state().typedValues.v1).toEqual({ value: "x", over: "L42" });
  });

  it("forgets a value that equals the default", () => {
    state().setTypedValue("v1", "X9");
    state().setTypedValue("v1", "L42");
    expect(state().typedValues).toStrictEqual({});
  });

  it("takes the value it holds again over a new default", () => {
    state().setTypedValue("v1", "X9");
    state().updateVariable("v1", { defaultValue: "L43" });
    state().setTypedValue("v1", "X9");
    expect(state().typedValues.v1).toEqual({ value: "X9", over: "L43" });
  });

  it("writes nothing when the value is the one it holds", () => {
    state().setTypedValue("v1", "X9");
    useLabelStore.setState({ previewMode: { status: "active", url: "blob:test" } });
    const before = state().typedValues;
    state().setTypedValue("v1", "X9");
    expect(state().typedValues).toBe(before);
    expect(state().previewMode.status).toBe("active");
  });

  it("writes nothing for an unknown variable", () => {
    const before = state().typedValues;
    state().setTypedValue("gone", "X9");
    expect(state().typedValues).toBe(before);
  });

  it("ends the preview", () => {
    useLabelStore.setState({ previewMode: { status: "active", url: "blob:test" } });
    state().setTypedValue("v1", "X9");
    expect(state().previewMode.status).toBe("idle");
  });
});

describe("a typed value across document changes", () => {
  it("prints the default while it differs and the typed value again when it returns", () => {
    state().setTypedValue("v1", "X9");
    state().updateVariable("v1", { defaultValue: "L43" });
    expect(job()).toContain("L43");
    state().updateVariable("v1", { defaultValue: "L42" });
    expect(job()).toContain("X9");
  });

  it("survives a variable removal and prints again on undo", () => {
    state().setTypedValue("v1", "X9");
    state().removeVariable("v1");
    expect(state().typedValues.v1).toEqual({ value: "X9", over: "L42" });
    history().undo();
    expect(job()).toContain("X9");
  });

  it("changes no byte once no field prints the variable", () => {
    loadImported('^XA\n^PW800\n^LL480\n^FO50,50^A0N,30,30^FN1"Lot number"^FDL42^FS\n^XZ\n^XA\n^PW800\n^LL480\n^FO50,120^GB200,80,3^FS\n^XZ');
    state().removeObject(defined(state().pages[0]?.objects[0]).id);
    const design = job();
    state().setTypedValue(defined(state().variables[0]).id, "X9");
    expect(job()).toBe(design);
  });

  it("stays through a change of the row", () => {
    load([{ objects: [text("t1", "«LOT»"), text("t2", "«SKU»")] }], [lot, sku], { dataset, columnMapping: skuBound });
    state().setTypedValue("v1", "X9");
    state().setActiveRow(1);
    expect(job()).toContain("X9");
  });

  it("stays through an agent edit that adds no variable", () => {
    state().setTypedValue("v1", "X9");
    const edit = state().applyAgentOps([{ op: "updateVariable", name: "LOT", comment: "c" }]);
    expect(edit.ok).toBe(true);
    expect(job()).toContain("X9");
  });

  it("changes no byte while the field stays out of the export", () => {
    loadImported('^XA\n^PW800\n^LL480\n^FO50,50^A0N,30,30^FN1"Lot number"^FDL42^FS\n^FO50,120^GB200,80,3^FS\n^XZ');
    state().updateObject(defined(state().pages[0]?.objects[0]).id, { includeInExport: false });
    const design = job();
    state().setTypedValue(defined(state().variables[0]).id, "X9");
    expect(job()).toBe(design);
  });

  it("is dropped when an agent gives the id to a new variable", () => {
    load([{ objects: [text("t1", "«LOT»")] }], [{ ...lot, id: "var-1" }]);
    state().setTypedValue("var-1", "X9");
    const edit = state().applyAgentOps([
      { op: "removeVariable", name: "LOT" },
      { op: "addVariable", variable: { name: "BATCH", defaultValue: "L42", prompt: "Batch" } },
      { op: "add", object: { type: "text", x: 10, y: 60, props: { content: "«BATCH»" } } },
    ]);
    expect(edit.ok).toBe(true);
    expect(state().variables.map((v) => [v.id, v.name])).toEqual([["var-1", "BATCH"]]);
    expect(job()).toContain("L42");
    expect(job()).not.toContain("X9");
  });

  it("is cleared when another design loads", () => {
    state().setTypedValue("v1", "X9");
    load([{ objects: [text("t1", "«LOT»")] }], [lot]);
    expect(state().typedValues).toEqual({});
  });

  it("follows its ^FN through applied source, and an undo of the apply finds it again", () => {
    state().setTypedValue("v1", "X9");
    const zpl = generateMultiPageZPL(label, state().pages, state().variables);
    state().enterSourceEdit(zpl);
    const { pages, variables, printerProfile, columnMapping, sourceEdit } = state();
    const plan = prepareSourceApply({
      text: zpl,
      current: { label, pages, variables, printerProfile, columnMapping },
    });
    expect(plan.ok && sourceEdit.status === "editing").toBe(true);
    if (!plan.ok || sourceEdit.status !== "editing") return;
    state().applyZplSource(plan, sourceEdit.session);

    expect(state().variables[0]?.id).not.toBe("v1");
    expect(job()).toContain("X9");
    history().undo();
    expect(state().variables[0]?.id).toBe("v1");
    expect(job()).toContain("X9");
  });

  it("shows in the preview", async () => {
    const labelary = await import("../lib/labelary");
    useLabelStore.setState(labelaryPreview);
    state().setTypedValue("v1", "X9");
    await state().enterPreviewMode();
    expect(vi.mocked(labelary.fetchPreview).mock.calls.at(-1)?.[0]).toContain("X9");
  });

  it("keeps the newer preview when an older render is still on its way", async () => {
    const labelary = await import("../lib/labelary");
    const renders: ((url: string) => void)[] = [];
    const pending = () => new Promise<string>((resolve) => renders.push(resolve));
    vi.mocked(labelary.fetchPreview).mockImplementationOnce(pending).mockImplementationOnce(pending);
    useLabelStore.setState(labelaryPreview);
    const older = state().enterPreviewMode();
    state().setTypedValue("v1", "X9");
    const newer = state().enterPreviewMode();
    renders[0]?.("blob:default");
    await older;
    renders[1]?.("blob:typed");
    await newer;
    expect(state().previewMode).toEqual({ status: "active", url: "blob:typed" });
  });
});
