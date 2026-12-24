// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { FpSettings } from "./FpSettings";
import { ObjectRegistry } from "@zplab/core/registry";
import type { TextProps } from "@zplab/core/registry/text";

afterEach(cleanup);

const gapInput = (props: Partial<TextProps>): HTMLInputElement | null =>
  render(<FpSettings props={{ ...(ObjectRegistry.text.defaultProps as TextProps), fpCharGap: 10, ...props }} onChange={vi.fn()} />).container.querySelector("input");

it("locks the gap under ^FP V in a plain text and a ^FB block, and leaves it open for a ^TB block and under ^FP R", () => {
  expect(gapInput({ fpDirection: "V" })?.disabled).toBe(true);
  cleanup();
  expect(gapInput({ fpDirection: "V", blockWidth: 200, blockLines: 2 })?.disabled).toBe(true);
  cleanup();
  expect(gapInput({ fpDirection: "V", textMode: "tb", blockWidth: 200, blockHeight: 60 })?.disabled).toBe(false);
  cleanup();
  expect(gapInput({ fpDirection: "R" })?.disabled).toBe(false);
});
