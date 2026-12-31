import { describe, expect, it, vi } from "vitest";
import { ObjectRegistry, type LeafObject, type LeafType } from "../registry";
import { pageLabelConfig } from "../types/Group";
import type { LabelConfig } from "../types/LabelConfig";
import type { DesignVariable } from "../types/Variable";
import { gfaFromRaster } from "./imageToZpl";
import type * as ImageToZpl from "./imageToZpl";
import { generateBatchZpl } from "./zplGenerator";
import { parseZPL } from "./zplParser";

vi.mock("./imageToZpl", async (original) => {
  const actual = await original<typeof ImageToZpl>();
  return { ...actual, gfaFromRaster: vi.fn(actual.gfaFromRaster) };
});

const label: LabelConfig = { widthMm: 100, heightMm: 150, dpmm: 8 };
const leaf = (id: string, type: LeafType, content: string, extra: object, y: number): LeafObject =>
  ({ id, type, x: 20, y, rotation: 0, positionType: "FO", props: { ...ObjectRegistry[type].defaultProps, content, ...extra } }) as LeafObject;
const tag: DesignVariable = { id: "t", name: "tag", fnNumber: 1, defaultValue: "" };

describe("the graphic the parser keeps for a rotated QR code", () => {
  it("is written once per decoded graphic for a stored format that a batch recalls", () => {
    const objects = [leaf("txt", "text", "«tag»", {}, 20), leaf("qr", "qrcode", "static", { rotation: "R" }, 200)];
    const rows = Array.from({ length: 20 }, (_, k) => [`A${k}`]);
    const batch = generateBatchZpl(pageLabelConfig(label, {}), objects, [tag], { headers: ["asset"], rows }, { bindings: { t: "asset" } });
    vi.mocked(gfaFromRaster).mockClear();
    const parsed = parseZPL(batch, 8);
    expect(parsed.codeGraphics.size).toBe(rows.length + 1);
    expect(new Set(parsed.codeGraphics.values()).size).toBe(1);
    // The replays share the raster of the one decoded graphic.
    const written = vi.mocked(gfaFromRaster).mock.calls.map(([raster]) => raster);
    expect(new Set(written).size).toBe(written.length);
  });
});
