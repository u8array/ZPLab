import { useId, useRef, useState } from "react";
import { XMarkIcon } from "@heroicons/react/16/solid";
import { useT } from "../../hooks/useT";
import { formatTemplate } from "../../lib/formatTemplate";
import { draftPlaceholderExport, placeholderPatternIssueText, type PlaceholderRefusalRow, type PlaceholderSaveOutcome } from "../../lib/placeholderExport";
import { typeLabelFor } from "../../registry/palettePresets";
import { selectKeepExportMetadata, useLabelStore } from "../../store/labelStore";
import { DialogShell } from "../ui/DialogShell";
import { inputCls, labelCls, lockedButtonCls } from "../ui/formStyles";

interface Props {
  /** Only a cancelled save leaves the dialog open. */
  onExport: (zpl: string, pattern: string) => Promise<PlaceholderSaveOutcome>;
  onClose: () => void;
}

export function PlaceholderExportDialog({ onExport, onClose }: Props) {
  const t = useT();
  const loc = t.placeholderExport;
  const label = useLabelStore((s) => s.label);
  const pages = useLabelStore((s) => s.pages);
  const variables = useLabelStore((s) => s.variables);
  const keepMetadata = useLabelStore(selectKeepExportMetadata);
  const [pattern, setPattern] = useState(() => useLabelStore.getState().placeholderPattern);
  const [saving, setSaving] = useState(false);
  const left = useRef(false);
  const titleId = useId();
  const patternId = useId();
  const noteId = useId();

  const draft = draftPlaceholderExport(label, pages, variables, pattern, keepMetadata);
  const canExport = draft.status === "ready" && !saving;
  const leave = () => {
    left.current = true;
    onClose();
  };
  const submit = () => {
    if (draft.status !== "ready" || saving) return;
    setSaving(true);
    void onExport(draft.zpl, pattern).then((outcome) => {
      if (left.current) return;
      if (outcome === "cancelled") setSaving(false);
      else leave();
    });
  };
  const where = (row: PlaceholderRefusalRow) =>
    [
      row.page === undefined ? undefined : formatTemplate(t.importReport.pageFmt, { n: String(row.page) }),
      // `||` falls back to the type label when the name is empty.
      row.object && (row.object.name || typeLabelFor(row.object.type, t)),
      row.variable === undefined ? undefined : `«${row.variable}»`,
    ]
      .filter((part) => part !== undefined)
      .join(" · ");

  return (
    <DialogShell
      onClose={leave}
      labelledBy={titleId}
      boxClassName="bg-surface border border-border rounded-lg w-[28rem] max-w-[95vw] max-h-[90vh] flex flex-col shadow-2xl"
    >
      <div className="flex shrink-0 items-center justify-between gap-2 px-4 py-3 border-b border-border">
        <h2 id={titleId} className="text-sm font-medium text-text">
          {loc.title}
        </h2>
        <button
          type="button"
          onClick={leave}
          aria-label={t.app.close}
          className="p-0.5 rounded text-muted hover:text-text hover:bg-surface-2 transition-colors"
        >
          <XMarkIcon className="w-4 h-4" />
        </button>
      </div>

      <form
        className="flex min-h-0 flex-1 flex-col"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <div className="flex min-h-0 flex-col gap-3 px-4 py-4 overflow-y-auto">
          <p className="text-xs text-text leading-relaxed">{loc.intro}</p>

          <div className="flex flex-col gap-1">
            <label htmlFor={patternId} className={labelCls}>
              {loc.pattern}
            </label>
            <input
              id={patternId}
              className={inputCls}
              value={pattern}
              onChange={(e) => setPattern(e.target.value)}
              spellCheck={false}
              autoComplete="off"
              aria-invalid={draft.status === "patternIssue" || undefined}
              aria-describedby={noteId}
              autoFocus
            />
            {draft.status === "patternIssue" ? (
              <p id={noteId} role="alert" className="text-[10px] font-mono text-red-400 leading-snug">
                {placeholderPatternIssueText(draft.issue, t)}
              </p>
            ) : (
              <p id={noteId} className="text-[10px] text-muted leading-snug">
                {loc.patternHint}
              </p>
            )}
          </div>

          {draft.status === "refused" && (
            <div className="flex flex-col gap-1.5">
              <p role="alert" className="text-xs text-red-400 leading-relaxed">{loc.refused}</p>
              <ul className="flex flex-col gap-1.5">
                {draft.rows.map((row, i) => {
                  const place = where(row);
                  return (
                    <li key={i} className="flex flex-col text-[11px] leading-snug">
                      {place !== "" && <span className="font-mono text-[10px] text-text break-words">{place}</span>}
                      <span className="text-muted">{t.placeholderRefusal[row.kind]}</span>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}

          {draft.status === "ready" && draft.importedPages.length > 0 && (
            <p className="text-[10px] text-muted leading-snug">{loc.importedPages}</p>
          )}
        </div>

        <div className="flex shrink-0 justify-end gap-2 px-4 py-3 border-t border-border">
          <button type="button" className={`${lockedButtonCls} text-muted hover:text-text hover:bg-surface-2`} onClick={leave}>
            {t.app.cancel}
          </button>
          <button type="submit" className={`${lockedButtonCls} bg-accent text-bg hover:opacity-90`} aria-disabled={!canExport} aria-busy={saving || undefined}>
            {loc.exportAction}
          </button>
        </div>
      </form>
    </DialogShell>
  );
}
