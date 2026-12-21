// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeEach } from "vitest";
import { render, cleanup, fireEvent, act } from "@testing-library/react";
import { TemplateSection } from "./TemplateSection";
import { useLabelStore } from "../../store/labelStore";
import { fallbackTranslations as en } from "../../locales";
import type { LabelObject, Page } from "@zplab/core/types/Group";

afterEach(cleanup);

const text = (id: string, marker: string): LabelObject =>
  ({ id, type: "text", x: 10, y: 10, rotation: 0, props: { content: `«${marker}»`, fontHeight: 30, fontWidth: 0, rotation: "N" } }) as unknown as LabelObject;
const qr = { id: "q", type: "qrcode", x: 10, y: 80, rotation: 0, props: { content: "«lot»", magnification: 4, errorCorrection: "M", model: 2, rotation: "N" } } as unknown as LabelObject;
const variables = [
  { id: "v1", name: "sku", fnNumber: 2, defaultValue: "" },
  { id: "v2", name: "lot", fnNumber: 1, defaultValue: "" },
  { id: "v3", name: "unused", fnNumber: 3, defaultValue: "" },
];
const csv = { kind: "csv" as const, filename: "orders.csv", importedAt: "", encoding: "utf-8", delimiter: ",", rowCount: 2 };
const state = () => useLabelStore.getState();
const setPages = (pages: Page[], currentPageIndex = 0) => {
  act(() => {
    useLabelStore.setState({ pages, currentPageIndex, variables, dataset: null, sidebarTab: "properties", printerSettingsTab: null });
  });
};

beforeEach(() => setPages([{ objects: [text("a", "sku"), text("b", "lot")] }, { objects: [text("c", "unused")] }]));

const openWays = (r: ReturnType<typeof render>) => {
  act(() => {
    fireEvent.click(r.getByRole("button", { name: /^Delivery/ }));
  });
};

const described = (element: HTMLElement): (string | null | undefined)[] =>
  (element.getAttribute("aria-describedby") ?? "").split(" ").map((id) => document.getElementById(id)?.textContent);

describe("TemplateSection", () => {
  it("is one row until the page has a name, then shows the path, this page's slots and the dataset", () => {
    const r = render(<TemplateSection locked={false} />);
    expect(r.getByText(en.template.notStored)).toBeTruthy();
    expect(r.queryByRole("button", { name: /^Delivery/ })).toBeNull();
    expect(r.queryByText(en.template.slots)).toBeNull();
    setPages([{ objects: [text("a", "sku"), text("b", "lot")], storedFormatPath: "E:JOB.ZPL" }, { objects: [text("c", "unused")] }]);
    expect(r.getByText("E:JOB.ZPL")).toBeTruthy();
    expect(r.getByText("1 lot, 2 sku")).toBeTruthy();
    expect(r.getByText(en.template.noDataset)).toBeTruthy();
    act(() => {
      useLabelStore.setState({ dataset: { headers: ["sku"], rows: [["a"], ["b"]], source: csv, activeRowIndex: 0 } });
    });
    expect(r.getByText("orders.csv · 2 rows")).toBeTruthy();
  });

  it("clears the name but keeps the drive for the next one", () => {
    setPages([{ objects: [], storedFormatPath: "R:JOB.ZPL" }]);
    const r = render(<TemplateSection locked={false} />);
    act(() => {
      fireEvent.click(r.getByRole("button", { name: en.template.clear }));
    });
    expect(state().pages[0]).not.toHaveProperty("storedFormatPath");
    fireEvent.change(r.getByLabelText(en.template.onPrinter), { target: { value: "NEW" } });
    expect(state().pages[0]?.storedFormatPath).toBe("R:NEW.ZPL");
  });

  it("keeps the delivery and the slot layout of the page while its name is emptied and typed again", () => {
    setPages([{ objects: [], storedFormatPath: "E:LBL.ZPL", storedFormatDelivery: "printer" }]);
    const r = render(<TemplateSection locked={false} />);
    const name = r.getByLabelText(en.template.onPrinter);
    fireEvent.change(name, { target: { value: "" } });
    expect(state().pages[0]?.storedFormatPath).toBe("E:LBL.ZPL");
    fireEvent.change(name, { target: { value: "N" } });
    fireEvent.blur(name);
    expect(state().pages[0]).toEqual({ objects: [], storedFormatPath: "E:N.ZPL", storedFormatDelivery: "printer" });
  });

  it("removes the format once the emptied name is left, so the next name is a new format", () => {
    setPages([{ objects: [], storedFormatPath: "E:LBL.ZPL", storedFormatDelivery: "printer" }]);
    const r = render(<TemplateSection locked={false} />);
    const name = r.getByLabelText(en.template.onPrinter);
    fireEvent.change(name, { target: { value: "" } });
    fireEvent.blur(name);
    expect(state().pages[0]).toEqual({ objects: [] });
    fireEvent.change(name, { target: { value: "N" } });
    expect(state().pages[0]).toEqual({ objects: [], storedFormatPath: "E:N.ZPL", storedFormatSlots: "forms" });
  });

  it("starts the next page on flash instead of the drive the last page cleared", () => {
    setPages([{ objects: [], storedFormatPath: "R:AAA.ZPL" }, { objects: [] }]);
    const r = render(<TemplateSection locked={false} />);
    act(() => {
      useLabelStore.setState({ currentPageIndex: 1 });
    });
    fireEvent.change(r.getByLabelText(en.template.onPrinter), { target: { value: "NEW" } });
    expect(state().pages[1]?.storedFormatPath).toBe("E:NEW.ZPL");
  });

  it("picks a drive without a name as a draft, so the page and the undo history stay untouched", () => {
    setPages([{ objects: [] }]);
    useLabelStore.temporal.getState().clear();
    const r = render(<TemplateSection locked={false} />);
    act(() => {
      fireEvent.click(r.getByRole("button", { name: en.registry.image.storage }));
    });
    act(() => {
      r.getByRole("option", { name: "R:" }).click();
    });
    expect(useLabelStore.temporal.getState().pastStates).toHaveLength(0);
    fireEvent.change(r.getByLabelText(en.template.onPrinter), { target: { value: "NEW" } });
    expect(state().pages[0]?.storedFormatPath).toBe("R:NEW.ZPL");
  });

  it("lists only the slots the stored format declares", () => {
    const hidden = { ...text("a", "sku"), includeInExport: false } as LabelObject;
    setPages([{ objects: [hidden, text("b", "lot")], storedFormatPath: "E:JOB.ZPL" }]);
    const r = render(<TemplateSection locked={false} />);
    expect(r.getByText("1 lot")).toBeTruthy();
    setPages([{ objects: [hidden], storedFormatPath: "E:JOB.ZPL" }]);
    expect(r.getByText(en.template.noSlots)).toBeTruthy();
  });

  it("lists the slot of each form a variable is written in under the name of the variable", () => {
    setPages([{ objects: [qr, text("b", "lot")], storedFormatPath: "E:JOB.ZPL", storedFormatSlots: "forms" }]);
    const r = render(<TemplateSection locked={false} />);
    expect(r.getByText("1 lot, 2001 lot")).toBeTruthy();
  });

  it("lists one slot for the variable where the page has no slot layout", () => {
    setPages([{ objects: [qr, text("b", "lot")], storedFormatPath: "E:JOB.ZPL" }]);
    const r = render(<TemplateSection locked={false} />);
    expect(r.getByText("1 lot")).toBeTruthy();
  });

  it("offers a slot for each form where a variable shares one, and lists the slots once taken", () => {
    setPages([{ objects: [qr, text("b", "lot")], storedFormatPath: "E:JOB.ZPL", storedFormatDelivery: "printer" }]);
    const r = render(<TemplateSection locked={false} />);
    const offer = r.getByRole("button", { name: en.template.separateForms });
    expect(described(offer)).toEqual([en.template.separateFormsEffectFmt.replace("{names}", "«lot»"), en.template.separateFormsHint]);
    act(() => {
      fireEvent.click(offer);
    });
    expect(state().pages[0]).toMatchObject({ storedFormatPath: "E:JOB.ZPL", storedFormatDelivery: "printer", storedFormatSlots: "forms" });
    expect(r.getByText("1 lot, 2001 lot")).toBeTruthy();
    expect(r.queryByRole("button", { name: en.template.separateForms })).toBeNull();
    expect(r.queryByText(en.template.separateFormsHint)).toBeNull();
  });

  it("names every variable a recall prints another way as its marker, in the order of the slots", () => {
    const block = { id: "m", type: "text", x: 10, y: 300, rotation: 0, props: { content: "ID «sku»", fontHeight: 30, fontWidth: 0, rotation: "N", blockWidth: 300, blockLines: 2 } } as unknown as LabelObject;
    setPages([{ objects: [block, qr, text("b", "lot")], storedFormatPath: "E:JOB.ZPL" }]);
    const r = render(<TemplateSection locked />);
    expect(r.getByText(en.template.separateFormsEffectFmt.replace("{names}", "«lot», «sku»"))).toBeTruthy();
  });

  it("names no variable under the offer where a recall prints every value as before", () => {
    setPages([{ objects: [text("a", "sku"), text("b", "lot")], storedFormatPath: "E:JOB.ZPL" }]);
    const r = render(<TemplateSection locked={false} />);
    expect(described(r.getByRole("button", { name: en.template.separateForms }))).toEqual([en.template.separateFormsHint]);
  });

  it("offers a slot for each form where a mixed block text reads the variable", () => {
    const block = { id: "m", type: "text", x: 10, y: 10, rotation: 0, props: { content: "ID «lot»", fontHeight: 30, fontWidth: 0, rotation: "N", blockWidth: 300, blockLines: 2 } } as unknown as LabelObject;
    setPages([{ objects: [block], storedFormatPath: "E:JOB.ZPL" }]);
    const r = render(<TemplateSection locked={false} />);
    expect(r.getByRole("button", { name: en.template.separateForms })).toBeTruthy();
  });

  it.each<[string, Page]>([
    ["has no variable", { objects: [], storedFormatPath: "E:JOB.ZPL" }],
    ["stores under a name ^XF cannot read", { objects: [qr, text("b", "lot")], storedFormatPath: "E:VERYLONGNAME12.ZPL" }],
  ])("offers no slot for each form where the page %s", (_, page) => {
    setPages([page]);
    const r = render(<TemplateSection locked={false} />);
    expect(r.queryByRole("button", { name: en.template.separateForms })).toBeNull();
  });

  it("disables the offer of a slot for each form while the editor is locked", () => {
    setPages([{ objects: [qr, text("b", "lot")], storedFormatPath: "E:JOB.ZPL" }]);
    const r = render(<TemplateSection locked />);
    expect((r.getByRole("button", { name: en.template.separateForms }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("opens the printer settings where the setup script is on screen", () => {
    setPages([{ objects: [], storedFormatPath: "E:JOB.ZPL", storedFormatDelivery: "setup" }]);
    const r = render(<TemplateSection locked={false} />);
    act(() => {
      fireEvent.click(r.getByRole("button", { name: `${en.template.openSetupScript}: E:JOB.ZPL` }));
    });
    expect(state().printerSettingsTab).toBe("clockTime");
  });

  it("locks the name, the drive and the clear with the editor", () => {
    setPages([{ objects: [], storedFormatPath: "E:JOB.ZPL" }]);
    const r = render(<TemplateSection locked />);
    expect((r.getByLabelText(en.template.onPrinter) as HTMLInputElement).disabled).toBe(true);
    expect((r.getByRole("button", { name: en.template.clear }) as HTMLButtonElement).disabled).toBe(true);
    expect((r.getByRole("button", { name: en.registry.image.storage }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("hands the chosen way to the page and jumps to the variables", () => {
    setPages([{ objects: [], storedFormatPath: "E:JOB.ZPL" }]);
    const r = render(<TemplateSection locked={false} />);
    openWays(r);
    act(() => {
      r.getByRole("option", { name: "Once in the setup script" }).click();
    });
    expect(state().pages[0]?.storedFormatDelivery).toBe("setup");
    act(() => {
      fireEvent.click(r.getByRole("button", { name: en.template.openVariables }));
    });
    expect(state().sidebarTab).toBe("variables");
  });

  it("blocks the recall ways for a name ^XF cannot read, or that another page stores under", () => {
    setPages([{ objects: [], storedFormatPath: "E:VERYLONGNAME12.ZPL" }]);
    const long = render(<TemplateSection locked={false} />);
    openWays(long);
    expect(long.getByRole("option", { name: "Once in the setup script" }).getAttribute("aria-disabled")).toBe("true");
    expect(long.getByRole("option", { name: "Already on the printer" }).getAttribute("aria-disabled")).toBe("true");
    cleanup();
    setPages([{ objects: [], storedFormatPath: "E:JOB.ZPL" }, { objects: [], storedFormatPath: "E:JOB.ZPL" }]);
    const twice = render(<TemplateSection locked={false} />);
    expect(twice.queryByText(en.delivery.formatNameContested)).toBeNull();
    openWays(twice);
    expect(twice.getByRole("option", { name: "Once in the setup script" }).getAttribute("aria-disabled")).toBe("true");
    cleanup();
    setPages([{ objects: [], storedFormatPath: "E:JOB.ZPL", storedFormatDelivery: "setup" }, { objects: [], storedFormatPath: "E:JOB.ZPL" }]);
    const chosen = render(<TemplateSection locked={false} />);
    expect(chosen.getByText(en.delivery.formatNameContested)).toBeTruthy();
  });
});
