// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { generateMultiPageZPL } from "@zplab/core/lib/zplGenerator";
import { importZplText } from "@zplab/core/lib/zplImportService";
import { FIELD_EMBED_CHARS } from "@zplab/core/types/embedChar";

describe("a stored session whose fields carry no ^FE character", () => {
  it("reads the ^FE character off the bytes of each field when the store rehydrates the session, so a recall fills the slot the field embeds", async () => {
    const text = `^FO20,20^A0N,30,0^FC%,{,#^FE<^FD%Y ${FIELD_EMBED_CHARS.join("")} <1<^FS`;
    const imported = importZplText(["^XA", "^DFE:LBL.ZPL", "^FO20,400^BY2^BCN,100,Y,N,N^FN1^FDA>B^FS", text, "^XZ"].join("\n"), 8);
    const state = JSON.parse(
      JSON.stringify({ label: { widthMm: 100, heightMm: 150, dpmm: 8 }, printerProfile: {}, variables: imported.variables, pages: imported.pages, currentPageIndex: 0 }),
    ) as { pages: { objects: { embedChar?: string }[] }[] };
    for (const object of state.pages[0]?.objects ?? []) delete object.embedChar;
    localStorage.clear();
    // The stored session predates the version that keeps the ^FE character.
    localStorage.setItem("zpl-designer-session", JSON.stringify({ state, version: 23 }));
    vi.resetModules();
    const { useLabelStore } = await import("./labelStore");
    const { label, pages, variables } = useLabelStore.getState();
    const [page] = pages;
    if (!page) throw new Error("fixture");
    expect(page.objects.map((o) => o.embedChar)).toEqual([undefined, "<"]);
    const zpl = generateMultiPageZPL(label, [page, { ...page, overlay: undefined, storedFormatDelivery: "printer" }], variables, variables);
    expect(zpl).toContain("^XFE:LBL.ZPL\n^FN1^FDA>B^FS");
  }, 30_000);
});
