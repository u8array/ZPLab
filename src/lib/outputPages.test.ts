import { beforeEach, describe, expect, it } from "vitest";
import { useLabelStore } from "../store/labelStore";
import type { OutputRoute } from "./outputChoice";
import { writesCurrentPageOnly } from "./outputPages";
import { sendZpl } from "./sendZpl";

const send: OutputRoute = { kind: "print", way: "network" };
const pdf: OutputRoute = { kind: "file", format: "pdf", scope: "design" };
const source = { kind: "csv" as const, filename: "t.csv", importedAt: "", encoding: "utf-8", delimiter: ",", rowCount: 1 };
const text = (id: string, content: string) => ({ id, type: "text", x: 10, y: 10, rotation: 0, props: { content, fontHeight: 30, fontWidth: 0, rotation: "N" } }) as never;
const only = (route: OutputRoute) => writesCurrentPageOnly(useLabelStore.getState(), route);

beforeEach(() => {
  useLabelStore.getState().loadDesign({ widthMm: 100, heightMm: 60, dpmm: 8 }, [{ objects: [text("a", "«sku»")] }, { objects: [text("b", "two")] }], [{ id: "v1", name: "sku", fnNumber: 1, defaultValue: "D" }]);
  useLabelStore.setState({ dataset: null, columnMapping: null, previewProvider: "labelary", thirdParty: { labelary: true } });
});

describe("writesCurrentPageOnly", () => {
  it("sends the document until a batch is mapped", () => {
    expect(only(send)).toBe(false);
    expect(sendZpl(useLabelStore.getState())).toContain("two");
  });

  it("sends the current page once a batch is mapped", () => {
    useLabelStore.getState().loadDataset({ headers: ["sku"], rows: [["A1"]], source });
    useLabelStore.setState({ columnMapping: { bindings: { v1: "sku" }, headerSnapshot: ["sku"] } });
    expect(only(send)).toBe(true);
    expect(sendZpl(useLabelStore.getState())).not.toContain("two");
  });

  it("holds every drawn image to the current page", () => {
    expect(only({ kind: "print", way: "system" })).toBe(true);
    expect(only({ kind: "file", format: "png", scope: "design" })).toBe(true);
    expect(only({ kind: "file", format: "pdf", scope: "batch" })).toBe(true);
  });

  it("holds a PDF of the design to the document without a renderer", () => {
    expect(only(pdf)).toBe(false);
    useLabelStore.setState({ previewProvider: "none" });
    expect(only(pdf)).toBe(false);
  });
});
