import { describeFinding } from '../../lib/importReport';
import type { ImportResult } from '../../lib/importReport';
import type { ImportFinding, ImportFindingKind } from '@zplab/core/lib/importReport';
import { useT } from '../../hooks/useT';

export type { ImportResult };

/** Severity colour per finding kind. Tailwind classes only. The table
 *  form over a switch keeps the kind→tone mapping in one expression
 *  and lets the compiler check exhaustiveness via the Record type. */
const TONE: Record<ImportFindingKind, string> = {
  partial: 'text-amber-400',
  browserLimit: 'text-amber-400',
  unknown: 'text-muted',
  // Higher severity: a printer-config command that runs on the device.
  replayRisk: 'text-red-400',
  // Higher severity: a transient device action that runs on the device.
  deviceAction: 'text-red-400',
  // Informational: the printer answers over the host port, the label is unchanged.
  hostQuery: 'text-muted',
  // Round-trip caveat: byte-exact replay ends at the first edit.
  lossyEdit: 'text-amber-400',
  // Informational: the field kept its data, only the slot number moved.
  fnRenumbered: 'text-muted',
  // Higher severity: a page's divergent default was discarded (99 slots full).
  fnDefaultDropped: 'text-red-400',
  // Informational: the field keeps its data on a free slot of the design.
  rowSlotRenumbered: 'text-muted',
  // Round-trip caveat: the field keeps its data and no longer names the variables it was composed of.
  composedSlot: 'text-amber-400',
  // Higher severity: a later label's own default or prompt was discarded.
  rowDefaultDropped: 'text-red-400',
  // Higher severity: later pages render at the wrong size (single-label model).
  mixedPageGeometry: 'text-red-400',
  // Content loss: the printer discards the field, so the canvas omits it too.
  unterminatedField: 'text-amber-400',
  // Content loss: the printer ends the field at the byte, so the canvas shows more than prints.
  hexControl: 'text-amber-400',
};

export function FindingRow({ finding, showPage }: { finding: ImportFinding; showPage: boolean }) {
  const t = useT();
  const { title, detail } = describeFinding(finding, t.importReport);
  return (
    <div className="flex items-start gap-2 px-3 py-2">
      {showPage && finding.pageIndex >= 0 && (
        <span className="font-mono text-[9px] uppercase tracking-wider text-muted shrink-0 mt-0.5">
          {t.importReport.pageFmt.replace('{n}', String(finding.pageIndex + 1))}
        </span>
      )}
      <div className="flex flex-col gap-0.5 flex-1 min-w-0">
        <span className={`font-mono text-[10px] font-semibold ${TONE[finding.kind]}`}>
          {title}
        </span>
        <span className="font-mono text-[10px] text-muted truncate">
          {detail}
        </span>
      </div>
    </div>
  );
}

export function ImportSummaryBody({ result, onOpenObjects }: { result: ImportResult; onOpenObjects?: (tab: 'storedFonts' | 'storedGraphics') => void }) {
  const t = useT();
  const { objectCount, report, profileSettings = 0, droppedRows = 0 } = result;
  const profileUploads = result.profileUploads ?? { fonts: 0, graphics: 0 };
  const uploads = profileUploads.fonts + profileUploads.graphics;
  const uploadTabs = [
    ...(profileUploads.fonts > 0 ? ['storedFonts' as const] : []),
    ...(profileUploads.graphics > 0 ? ['storedGraphics' as const] : []),
  ];
  const { findings } = report;
  // Only show per-row page badges when the import actually spanned multiple
  // pages. Single-page reports don't need the badge clutter.
  const multiPage = findings.some((f) => f.pageIndex > 0);

  return (
    <div className="flex flex-col gap-3 p-4 flex-1 min-h-0 overflow-y-auto">
      <p className="font-mono text-[10px] text-amber-400 leading-relaxed">
        {t.importModal.summaryFmt
          .replace('{n}', String(objectCount))
          .replace('{m}', String(findings.length))}
      </p>
      {uploads > 0 && (
        <p className="font-mono text-[10px] text-muted leading-relaxed flex items-center gap-2">
          {t.importModal.profileUploadsFmt.replace('{n}', String(uploads))}
          {onOpenObjects && uploadTabs.map((tab) => (
            <button key={tab} type="button" className="text-accent hover:underline" onClick={() => onOpenObjects(tab)}>
              {uploadTabs.length === 1 ? t.importModal.openObjects : t.printerSettings.tabs[tab]}
            </button>
          ))}
        </p>
      )}
      {profileSettings > 0 && (
        <p className="font-mono text-[10px] text-muted leading-relaxed">
          {t.importModal.profileSettingsFmt.replace('{n}', String(profileSettings))}
        </p>
      )}
      {droppedRows > 0 && (
        <p className="font-mono text-[10px] text-amber-400 leading-relaxed">
          {t.importModal.appendDroppedRowsFmt.replace('{n}', String(droppedRows))}
        </p>
      )}
      <div className="flex flex-col">
        {findings.map((f, i) => (
          <FindingRow
            key={`${f.pageIndex}-${f.kind}-${f.command}-${i}`}
            finding={f}
            showPage={multiPage}
          />
        ))}
      </div>
    </div>
  );
}
