// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import type { LeafObject } from "@zplab/core/registry";
import { printEncodeIssue } from "../../lib/printEncode";
import { canvasEncoder } from "./barcodePreflight";

const ean = (content: string) =>
  ({ id: `e-${content}`, type: "ean13", x: 0, y: 0, rotation: 0, props: { content, height: 50, moduleWidth: 2, printInterpretation: false, checkDigit: false, rotation: "N" } }) as unknown as LeafObject;

describe("canvasEncoder", () => {
  it("passes the print check's finding through", () => {
    const letters = ean("ABC");
    expect(printEncodeIssue(letters, 8)).not.toBeNull();
    expect(canvasEncoder(6, 8)(letters, letters).error).toBe(printEncodeIssue(letters, 8));
  });

  it("reports no finding for a value the print check encodes", () => {
    const digits = ean("5901234123457");
    expect(canvasEncoder(6, 8)(digits, digits).error).toBeNull();
  });
});
