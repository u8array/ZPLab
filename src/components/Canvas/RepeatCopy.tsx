import type { Ref } from "react";
import { Group } from "react-konva";
import type Konva from "konva";
import type { LeafObject } from "@zplab/core/registry";
import { KonvaObject } from "./KonvaObject";

interface Props {
  leaf: LeafObject;
  scale: number;
  dpmm: number;
  offsetX: number;
  offsetY: number;
  /** Set while the source is selected and movable. */
  movingRef?: Ref<Konva.Group>;
  /** A click selects the object this copy repeats. */
  onSelect: (add: boolean) => void;
}

const inert = { isSelected: false, onChange: () => undefined, snap: (dots: number) => dots };

/** One leaf a repeating object prints on another label of the row. */
export function RepeatCopy({ leaf, movingRef, onSelect, ...view }: Props) {
  return (
    <Group name="repeat-copy" ref={movingRef}>
      {/* Locked, so a copy stays with its source. */}
      <KonvaObject obj={{ ...leaf, locked: true }} {...view} {...inert} onSelect={onSelect} />
    </Group>
  );
}
