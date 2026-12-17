import { describe, expect, it, vi } from "vitest";
import { ObjectRegistry, type LeafObject, type LeafType } from "../registry";
import { pageLabelConfig } from "../types/Group";
import type { DesignVariable } from "../types/Variable";
import type * as StoredFormat from "./storedFormat";
import { valueFindings } from "./valueFindings";
import { generateBatchZpl } from "./zplGenerator";

// Inverted, so a reader that asks something other than the generator asks shows.
vi.mock("./storedFormat", async (original) => {
  const actual = await original<typeof StoredFormat>();
  return { ...actual, batchComposes: (page: Parameters<typeof actual.batchComposes>[0]) => !actual.batchComposes(page) };
});

const label = { widthMm: 100, heightMm: 150, dpmm: 8 };
const leaf = (id: string, type: LeafType, content: string, y: number): LeafObject =>
  ({ id, type, x: 20, y, rotation: 0, positionType: "FO", props: { ...ObjectRegistry[type].defaultProps, content } }) as LeafObject;
const tag: DesignVariable = { id: "t", name: "tag", fnNumber: 1, defaultValue: "A1" };
const dataset = { headers: ["asset"], rows: [["R1"], ["R2"]] };
const columnMapping = { bindings: { t: "asset" }, headerSnapshot: ["asset"] };
const objects = [leaf("mixed", "text", "x«tag»y", 400), leaf("qr", "qrcode", "«tag»", 100)];

describe("the warning asks the generator whether the batch of a page composes", () => {
  it("stays away from a mixed field beside a QR code once the batch under the name of the page composes it", () => {
    const page = pageLabelConfig(label, { storedFormatPath: "E:LBL.ZPL" });
    expect(generateBatchZpl(page, objects, [tag], dataset, columnMapping)).toContain("^FN8001^FDxR1y^FS");
    const env = { label: page, job: "batch" as const, variables: [tag], active: null, dataset, columnMapping };
    const found = valueFindings(objects, objects, objects, env, () => ({ error: null, approximated: false }));
    expect(found.filter((f) => f.detail?.includes("encode it differently"))).toEqual([]);
  });
});
