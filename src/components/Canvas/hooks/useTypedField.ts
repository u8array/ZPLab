import { useRef, useState } from "react";

/** Field props for a number typed in place of its readout. `onEnd` gets the typed value, or null when the edit is dropped. */
export function useTypedField(shown: string, onEnd: (value: number | null, byKey: boolean) => void) {
  const [draft, setDraft] = useState<string | null>(null);
  // Escape and Enter unmount the field, and the browser may still fire a blur after that.
  const endedRef = useRef(false);

  const end = (keep: boolean, byKey: boolean) => {
    if (endedRef.current) return;
    endedRef.current = true;
    const typed = Number(draft);
    // The shown value is rounded, so an unchanged draft must not be taken back as a new value.
    onEnd(keep && draft !== null && draft !== shown && draft.trim() !== "" && Number.isFinite(typed) ? typed : null, byKey);
  };

  return {
    autoFocus: true,
    value: draft ?? shown,
    onFocus: (e: React.FocusEvent<HTMLInputElement>) => e.target.select(),
    onChange: (e: React.ChangeEvent<HTMLInputElement>) => setDraft(e.target.value),
    onBlur: () => end(true, false),
    onKeyDown: (e: React.KeyboardEvent) => {
      if (e.key === "Enter") {
        // Without preventDefault the same press would click the readout button.
        e.preventDefault();
        end(true, true);
      }
      if (e.key === "Escape") {
        // Escape drops the edit without ending the preview or a position pick.
        e.preventDefault();
        end(false, true);
      }
    },
  };
}
