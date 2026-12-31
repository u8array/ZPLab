import { describe, it, expect } from "vitest";
import { applyDesignOps, type DesignDoc } from "./designOps";
import type { LabelObject, Page } from "../types/Group";
import type { Variable } from "../types/Variable";

const text = (id: string, content: string): LabelObject =>
  ({ id, type: "text", x: 10, y: 10, rotation: 0, props: { content, fontHeight: 30, fontWidth: 0, rotation: "N" } }) as never;
const rightBarcode = (id: string): LabelObject =>
  ({ id, type: "code128", x: 400, y: 50, rotation: 0, fieldJustify: "R", props: { content: "12345", height: 60, moduleWidth: 2 } }) as never;
const variable = (id: string, fnNumber: number, defaultValue: string): Variable => ({ id, name: id, fnNumber, defaultValue });
const overlay = { segments: [], v: 3, regenSafe: true } as never;
const doc = (): DesignDoc => ({
  label: { widthMm: 100, heightMm: 50, dpmm: 8 },
  pages: [{ objects: [text("a", "Lot «lot»")], overlay } as Page, { objects: [text("b", "plain")], overlay } as Page],
  variables: [variable("lot", 1, "L1")],
  columnMapping: { bindings: { lot: "A" } } as never,
});
const content = (page: Page, index: number) => (page.objects[index] as { props: { content: string } }).props.content;
const noProbe = () => null;

describe("applyDesignOps", () => {
  it("applies nothing when one op fails, and names the op", () => {
    const input = doc();
    const before = JSON.stringify(input);
    const result = applyDesignOps(input, [{ op: "update", id: "a", props: { content: "x" } }, { op: "remove", id: "missing" }], noProbe);
    expect(result).toMatchObject({ ok: false, opIndex: 1, errors: ["No object with id missing"] });
    expect(JSON.stringify(input)).toBe(before);
  });

  it("hands an added object the id the agent can address and drops that page's capture only", () => {
    const result = applyDesignOps(doc(), [{ op: "add", pageIndex: 1, object: { type: "text", x: 1, y: 1, props: { content: "new" } } }], noProbe);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.assignedIds.get(0)).toBe("text-3");
    expect(result.doc.pages[1]?.objects.map((o) => o.id)).toEqual(["b", "text-3"]);
    expect([...result.touched]).toEqual([1]);
    expect(result.doc.pages[0]?.overlay).toBeDefined();
    expect(result.doc.pages[1]?.overlay).toBeUndefined();
  });

  it("marks an updated object dirty, keeps the capture and measures under the page label and current variables", () => {
    const seen: { dpmm: number; variables: string[] }[] = [];
    const input = doc();
    input.pages[0]!.objects.push(rightBarcode("bc"));
    input.variables.push(variable("qty", 2, "1"));
    const result = applyDesignOps(input, [{ op: "update", id: "bc", props: { content: "«qty»" } }], (_o, ctx) => {
      seen.push({ dpmm: ctx.label.dpmm, variables: ctx.variables.map((v) => v.name) });
      return null;
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.doc.pages[0]?.objects[1]).toMatchObject({ dirty: true, props: { content: "«qty»" } });
    expect([...result.edited]).toEqual([0]);
    expect([...result.touched]).toEqual([]);
    expect(result.doc.pages.every((p) => p.overlay === overlay)).toBe(true);
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((s) => s.dpmm === 8 && s.variables.includes("qty"))).toBe(true);
  });

  it("leaves an update that changes no emitted byte out of the dirty state", () => {
    const sameContent = { op: "update", id: "a", props: { content: "Lot «lot»" } } as const;
    const neverEmitted = { op: "update", id: "b", props: { preSerialContent: "before" } } as const;
    const result = applyDesignOps(doc(), [sameContent, neverEmitted], noProbe);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.doc.pages[1]?.objects[0]).toMatchObject({ props: { preSerialContent: "before" } });
    expect(result.doc.pages.flatMap((p) => p.objects).some((o) => o.dirty)).toBe(false);
    expect([...result.edited]).toEqual([]);
  });

  it("measures under a variable the same batch adds, and that addition costs every capture", () => {
    const seen: string[][] = [];
    const input = doc();
    input.pages[0]!.objects.push(rightBarcode("bc"));
    const result = applyDesignOps(input, [{ op: "addVariable", variable: { name: "qty" } }, { op: "update", id: "bc", props: { content: "«qty»" } }], (_o, ctx) => {
      seen.push(ctx.variables.map((v) => v.name));
      return null;
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((names) => names.includes("qty"))).toBe(true);
    expect([...result.touched]).toEqual([0, 1]);
  });

  it("renames a variable through every marker without costing the captures", () => {
    const result = applyDesignOps(doc(), [{ op: "updateVariable", name: "lot", newName: "batch", comment: "c" }], noProbe);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.doc.variables[0]).toMatchObject({ name: "batch", comment: "c", defaultValue: "L1" });
    expect(content(result.doc.pages[0]!, 0)).toBe("Lot «batch»");
    expect(result.touched.size).toBe(0);
    expect(result.addedVariableIds).toEqual([]);
  });

  it("drops every capture when a default changes, and none when it is re-asserted", () => {
    const changed = applyDesignOps(doc(), [{ op: "updateVariable", name: "lot", defaultValue: "«L2»" }], noProbe);
    expect(changed.ok && changed.doc.variables[0]?.defaultValue).toBe("L2");
    expect(changed.ok && changed.doc.pages.every((p) => p.overlay === undefined)).toBe(true);
    const same = applyDesignOps(doc(), [{ op: "updateVariable", name: "lot", defaultValue: "L1" }], noProbe);
    expect(same.ok && same.doc.pages.every((p) => p.overlay !== undefined)).toBe(true);
  });

  it("sets and clears a variable's prompt and drops the captures", () => {
    const set = applyDesignOps(doc(), [{ op: "updateVariable", name: "lot", prompt: "Lot number" }], noProbe);
    expect(set.ok).toBe(true);
    if (!set.ok) return;
    expect(set.doc.variables[0]).toMatchObject({ name: "lot", prompt: "Lot number" });
    expect(set.doc.pages.every((p) => p.overlay === undefined)).toBe(true);
    const asked = { ...doc(), variables: set.doc.variables };
    const cleared = applyDesignOps(asked, [{ op: "updateVariable", name: "lot", prompt: "" }], noProbe);
    expect(cleared.ok && cleared.doc.variables[0]).toStrictEqual(variable("lot", 1, "L1"));
    expect(cleared.ok && cleared.doc.pages.every((p) => p.overlay === undefined)).toBe(true);
  });

  it("re-asserting a prompt costs no capture", () => {
    const set = applyDesignOps(doc(), [{ op: "updateVariable", name: "lot", prompt: "Lot number" }], noProbe);
    const asked = { ...doc(), variables: set.ok ? set.doc.variables : [] };
    const same = applyDesignOps(asked, [{ op: "updateVariable", name: "lot", prompt: "Lot number" }], noProbe);
    expect(same.ok && same.doc.pages.every((p) => p.overlay !== undefined)).toBe(true);
    const none = applyDesignOps(doc(), [{ op: "updateVariable", name: "lot", prompt: "" }], noProbe);
    expect(none.ok && none.doc.pages.every((p) => p.overlay !== undefined)).toBe(true);
  });

  it("adds a variable with its prompt", () => {
    const result = applyDesignOps(doc(), [{ op: "addVariable", variable: { name: "qty", prompt: "Quantity" } }], noProbe);
    expect(result.ok && result.doc.variables[1]).toMatchObject({ name: "qty", prompt: "Quantity" });
    const none = applyDesignOps(doc(), [{ op: "addVariable", variable: { name: "qty", prompt: "" } }], noProbe);
    expect(none.ok).toBe(true);
    if (none.ok) expect(none.doc.variables[1]).not.toHaveProperty("prompt");
  });

  it("names the id of an added variable, which a removed one may have held", () => {
    const input = { ...doc(), variables: [variable("var-1", 1, "L1")], columnMapping: null };
    const result = applyDesignOps(input, [{ op: "removeVariable", name: "var-1" }, { op: "addVariable", variable: { name: "qty" } }], noProbe);
    expect(result.ok && result.addedVariableIds).toEqual(["var-1"]);
  });

  it("refuses a prompt the ^FN parameter cannot carry", () => {
    expect(applyDesignOps(doc(), [{ op: "updateVariable", name: "lot", prompt: "Lot, number" }], noProbe)).toMatchObject({ ok: false, errors: ['Invalid variable prompt: "Lot, number"'] });
    expect(applyDesignOps(doc(), [{ op: "addVariable", variable: { name: "qty", prompt: "Größe" } }], noProbe)).toMatchObject({ ok: false, errors: ['Invalid variable prompt: "Größe"'] });
  });

  it("removes a variable the way the editor does: literal default, binding gone, pages regenerate", () => {
    const result = applyDesignOps(doc(), [{ op: "removeVariable", name: "lot" }], noProbe);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.doc.variables).toEqual([]);
    expect(content(result.doc.pages[0]!, 0)).toBe("Lot L1");
    expect(result.doc.columnMapping).toEqual({ bindings: {} });
    expect(result.doc.pages.every((p) => p.overlay === undefined)).toBe(true);
  });

  it("refuses a rename onto a taken name and an edit of a locked object", () => {
    const withTwo = doc();
    withTwo.variables.push(variable("sku", 2, "S"));
    expect(applyDesignOps(withTwo, [{ op: "updateVariable", name: "lot", newName: "sku" }], noProbe)).toMatchObject({ ok: false, errors: ["Duplicate variable name: sku"] });
    const locked = doc();
    locked.pages[0]!.objects[0] = { ...locked.pages[0]!.objects[0]!, locked: true } as LabelObject;
    expect(applyDesignOps(locked, [{ op: "update", id: "a", x: 5 }], noProbe)).toMatchObject({ ok: false, errors: ["a is locked; unlock it in the app first"] });
  });
});
