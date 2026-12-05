import type { StageRulerGuide } from "../../lib/rulerGuides";
import { guideBadgeOrigin } from "./rulerGuideLayout";
import { useTypedField } from "./hooks/useTypedField";

interface Props {
  at: StageRulerGuide;
  value: number;
  unit: string;
  label: string;
  /** Called with the typed value, or null when the edit is dropped. */
  onEnd: (value: number | null) => void;
}

/** The typed position of a guide, shown in place of its badge. */
export function RulerGuideInput({ at, value, unit, label, onEnd }: Props) {
  const field = useTypedField(String(value), onEnd);
  const { x, y } = guideBadgeOrigin(at);
  return (
    <label
      className="absolute z-20 flex items-center gap-1 rounded border border-accent bg-surface-2 px-1 font-mono text-[10px] text-muted"
      style={{ left: x, top: y }}
      onMouseDown={(e) => e.stopPropagation()}
    >
      <input
        type="number"
        step="any"
        aria-label={`${label} (${unit})`}
        className="w-14 bg-transparent py-0.5 text-text outline-none"
        {...field}
      />
      {unit}
    </label>
  );
}
