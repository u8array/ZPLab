// @vitest-environment jsdom
import { afterEach, beforeAll, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { Layer, Stage } from "react-konva";
import Konva from "konva";
import { KonvaObject } from "./KonvaObject";
import { stubKonvaCanvas2dWithTextWidth } from "../../test/helpers";
import { ObjectRegistry, type LeafObject } from "@zplab/core/registry";
import { dotsToPx } from "@zplab/core/lib/coordinates";

beforeAll(() => stubKonvaCanvas2dWithTextWidth((text) => text.length * 10));

afterEach(cleanup);

const noop = () => undefined;

function nodes(props: object): Konva.Text[] {
  const block = {
    id: "t", type: "text", x: 40, y: 40,
    props: { ...(ObjectRegistry.text.defaultProps as object), textMode: "tb", blockWidth: 300, blockHeight: 120, ...props },
  } as LeafObject;
  render(
    <Stage width={400} height={300}>
      <Layer>
        <KonvaObject obj={block} scale={1} dpmm={8} offsetX={0} offsetY={0} isSelected={false} onSelect={noop} onChange={noop} snap={(n) => n} />
      </Layer>
    </Stage>,
  );
  return Konva.stages.flatMap((stage) => stage.find<Konva.Text>("Text"));
}
const drawn = (props: object): string[] => nodes(props).map((node) => node.text());

it("draws each line of a ^TB text, an empty one too", () => {
  expect(drawn({ content: "one\n\nthree" })).toEqual(["one", "", "three"]);
});

it("wraps a ^TB text by the gap ^FP puts between its characters, under every field direction", () => {
  expect(drawn({ content: "AA AA", blockWidth: 100 })).toEqual(["AA AA"]);
  for (const fpDirection of [undefined, "V", "R"]) {
    cleanup();
    expect(drawn({ content: "AA AA", blockWidth: 100, fpCharGap: 30, fpDirection })).toEqual(["AA", "AA"]);
  }
});

it("counts the gap behind the last character of a ^TB line into its width", () => {
  expect(drawn({ content: "AA AA", blockWidth: 120, fpCharGap: 10 })).toEqual(["AA", "AA"]);
  cleanup();
  expect(drawn({ content: "AA AA", blockWidth: 130, fpCharGap: 10 })).toEqual(["AA AA"]);
  cleanup();
  expect(drawn({ content: "AA AA", fontWidth: 15, blockWidth: 599, fpCharGap: 80 })).toEqual(["AA", "AA"]);
  cleanup();
  expect(drawn({ content: "AA AA", fontWidth: 15, blockWidth: 600, fpCharGap: 80 })).toEqual(["AA AA"]);
});

it("draws no gap below zero", () => {
  expect(nodes({ content: "AA AA", fpCharGap: -10 }).map((node) => node.letterSpacing())).toEqual([0]);
});

const plain = { textMode: undefined, blockWidth: undefined, blockHeight: undefined };

it("draws no gap in a plain text under ^FP V", () => {
  expect(nodes({ ...plain, content: "AB", fpCharGap: 30, fpDirection: "V" }).map((node) => node.letterSpacing())).toEqual([0]);
});

it("draws the ^FP gap in dots, whatever the width of the font", () => {
  for (const mode of [{}, plain]) {
    for (const fontWidth of [15, 60]) {
      cleanup();
      const [node] = nodes({ content: "AA", fontWidth, fpCharGap: 30, ...mode });
      expect((node?.letterSpacing() ?? 0) * (node?.scaleX() ?? 0)).toBeCloseTo(dotsToPx(30, 1, 8), 5);
    }
  }
});

it("keeps a justified ^FB line inside the block where ^FP puts a gap between narrow glyphs", () => {
  const justified = { textMode: undefined, blockHeight: undefined, blockLines: 6, blockJustify: "J", content: "AA AA AA AA", fontWidth: 15, fpCharGap: 80 };
  for (const blockWidth of [400, 560]) {
    cleanup();
    const words = nodes({ ...justified, blockWidth });
    const left = Math.min(...words.map((node) => node.x()));
    for (const node of words) {
      const width = (node.text().length * 10 + node.letterSpacing() * (node.text().length - 1)) * node.scaleX();
      expect(node.x() - left + width).toBeLessThanOrEqual(dotsToPx(blockWidth, 1, 8) + 1e-6);
    }
  }
});

it("draws a ^TB text as written under a field direction, which the block does not follow", () => {
  expect(drawn({ content: "ab\ncd", fpDirection: "V" })).toEqual(["ab", "cd"]);
  cleanup();
  expect(drawn({ content: "abc", fpDirection: "R" })).toEqual(["abc"]);
});
