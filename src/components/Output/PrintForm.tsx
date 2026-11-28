import { useState, type KeyboardEvent } from "react";
import { usePrintFields, usePrintWrites } from "../../hooks/usePrintFields";
import { useT } from "../../hooks/useT";
import type { OutputRoute } from "../../lib/outputChoice";
import type { PrintField as Field } from "../../lib/printFields";
import { inputCls } from "../Properties/styles";
import { PRINT_FORM_ID } from "./printFormSubmit";

interface FieldProps {
  field: Field;
  last: boolean;
  onWrite: (value: string) => void;
  /** Writes the value and reports whether Enter must stop at it. */
  onEnter: (value: string) => boolean;
}

function PrintField({ field, last, onWrite, onEnter }: FieldProps) {
  const t = useT();
  const { variable, findings } = field;
  const [text, setText] = useState(variable.defaultValue);
  const [printed, setPrinted] = useState(variable.defaultValue);
  if (printed !== variable.defaultValue) {
    setPrinted(variable.defaultValue);
    setText(variable.defaultValue);
  }
  const findingsId = `${PRINT_FORM_ID}-${variable.id}`;

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    // WebKit reports the Enter that commits a composition as not composing and sends key code 229.
    if (e.key !== "Enter" || e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
    const form = e.currentTarget.form;
    // While the send button is disabled, the browser drops this Enter without feedback.
    const blocked = last && [...(form?.elements ?? [])].some((el) => el instanceof HTMLButtonElement && el.disabled);
    if (blocked) onWrite(text);
    if (blocked || onEnter(text)) {
      e.preventDefault();
      e.currentTarget.select();
    } else if (!last) {
      e.preventDefault();
      const fields = [...(form?.querySelectorAll("input") ?? [])];
      fields[fields.indexOf(e.currentTarget) + 1]?.focus();
    }
  };

  return (
    <label className="flex flex-col gap-1">
      <span className="font-mono text-[10px] text-muted">{variable.prompt}</span>
      <input
        className={inputCls}
        autoComplete="off"
        enterKeyHint={last ? "go" : "next"}
        aria-invalid={findings.length > 0 || undefined}
        aria-describedby={findings.length > 0 ? findingsId : undefined}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onFocus={(e) => e.currentTarget.select()}
        // Writing on blur keeps the job from regenerating on each character.
        onBlur={() => onWrite(text)}
        onKeyDown={onKeyDown}
      />
      {findings.length > 0 && (
        <span id={findingsId} role="status" className="flex flex-col font-mono text-[10px] text-amber-400">
          {findings.map((f, i) => (
            <span key={i}>{f.detail ? `${t.preflight[f.kind]}: ${f.detail}` : t.preflight[f.kind]}</span>
          ))}
        </span>
      )}
    </label>
  );
}

/** Asks for the values the chosen output prints. */
export function PrintForm({ route }: { route: OutputRoute }) {
  const fields = usePrintFields(route);
  const { write, enter } = usePrintWrites(route);
  if (fields.length === 0) return null;
  return (
    <form
      id={PRINT_FORM_ID}
      onSubmit={(e) => e.preventDefault()}
      className="flex flex-col gap-2 px-3 py-2.5 border-b border-border shrink-0 max-h-[40vh] overflow-y-auto"
    >
      {fields.map((field, i) => (
        <PrintField key={field.variable.id} field={field} last={i === fields.length - 1} onWrite={(value) => write(field.variable.id, value)} onEnter={(value) => enter(field.variable.id, value)} />
      ))}
    </form>
  );
}
