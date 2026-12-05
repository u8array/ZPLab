import { useState } from "react";
import { Tooltip } from "../ui/Tooltip";
import { useTypedField } from "./hooks/useTypedField";

interface Props {
  zoom: number;
  label: string;
  onEnter: (zoom: number) => void;
}

export function ZoomEntry({ zoom, label, onEnter }: Props) {
  const [editing, setEditing] = useState(false);
  // A blur has already moved the focus, so a key is the only way back to the readout.
  const [refocus, setRefocus] = useState(false);
  const percent = String(Math.round(zoom * 100));

  if (editing) {
    return (
      <ZoomField
        shown={percent}
        label={label}
        onEnd={(typed, byKey) => {
          setEditing(false);
          setRefocus(byKey);
          if (typed !== null) onEnter(typed / 100);
        }}
      />
    );
  }
  return (
    <Tooltip content={label}>
      <button
        autoFocus={refocus}
        onClick={() => setEditing(true)}
        className="font-mono text-[10px] text-muted hover:text-accent w-10 text-center transition-colors"
      >
        {percent}%
      </button>
    </Tooltip>
  );
}

function ZoomField({ shown, label, onEnd }: { shown: string; label: string; onEnd: (percent: number | null, byKey: boolean) => void }) {
  const field = useTypedField(shown, onEnd);
  return (
    <label className="flex w-10 items-center justify-center font-mono text-[10px] text-muted">
      <input type="text" inputMode="numeric" aria-label={label} className="w-6 bg-transparent text-right text-text outline-none" {...field} />%
    </label>
  );
}
