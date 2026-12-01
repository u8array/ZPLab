// @vitest-environment jsdom
import { afterEach, beforeAll, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { Layer, Stage } from "react-konva";
import Konva from "konva";
import { KonvaObject } from "./KonvaObject";
import { stubKonvaCanvas2dWithTextWidth } from "../../test/helpers";
import { ObjectRegistry, type LeafObject } from "@zplab/core/registry";

beforeAll(() => stubKonvaCanvas2dWithTextWidth((text) => text.length * 10));

afterEach(cleanup);

const noop = () => undefined;

it("draws a serial text with the seed it prints", () => {
  const seeded = {
    id: "t", type: "text", x: 40, y: 40,
    props: { ...(ObjectRegistry.text.defaultProps as object), content: "A B-1", serial: { increment: 1, zplMode: "SN" } },
  } as LeafObject;
  render(
    <Stage width={400} height={300}>
      <Layer>
        <KonvaObject obj={seeded} scale={1} dpmm={8} offsetX={0} offsetY={0} isSelected={false} onSelect={noop} onChange={noop} snap={(n) => n} />
      </Layer>
    </Stage>,
  );
  expect(Konva.stages.flatMap((stage) => stage.find<Konva.Text>("Text").map((node) => node.text()))).toEqual(["AB1"]);
});
