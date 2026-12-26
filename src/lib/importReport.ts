import { DOCUMENT_FINDING, type ImportFinding, type ImportReport } from '@zplab/core/lib/importReport';
import {
  editorLossAxes,
  type EditorLossAxis,
  type EditorStateDiff,
} from '@zplab/core/lib/editorStateDiff';
import type { Translations } from '../locales';
import { catalogEntry, type ImportLossCause } from '@zplab/core/catalog';

export interface ImportResult {
  objectCount: number;
  report: ImportReport;
  /** Uploads this import added to the printer profile. */
  profileUploads?: { fonts: number; graphics: number };
  /** Settings this import changed in the printer profile. */
  profileSettings?: number;
  /** Recall rows an append import did not load. */
  droppedRows?: number;
}

type ReportStrings = Translations['importReport'];

/** ZPL tokens stay out of the locale strings (translator safety); the one
 *  loss text that names formats gets them interpolated here. */
const LOSS_SUBSTITUTIONS: readonly [string, string][] = [
  ['{rawFmts}', '^GFB/^GFC'],
  ['{hexFmt}', '^GFA'],
  ['{wrapFmts}', ':B64:/:Z64:'],
];

/** Report wording per catalog loss cause; exhaustive, so a new cause in core fails to compile here. */
const LOSS_KEY: Record<ImportLossCause, keyof ReportStrings> = {
  fontFace: 'lossFontFace',
  printerComms: 'lossPrinterComms',
  gfRawBinary: 'lossGfRawBinary',
  qrFdMode: 'lossQrFdMode',
  storedGraphic: 'lossStoredGraphic',
  shortPayload: 'lossShortPayload',
  oversizeUpload: 'lossOversizeUpload',
  oversizeFontUpload: 'lossOversizeFontUpload',
  unreplayableUpload: 'lossUnreplayableUpload',
  cachedFaceDropped: 'lossCachedFaceDropped',
  unshippableUpload: 'lossUnshippableUpload',
  unshippableFontName: 'lossUnshippableFontName',
  unshippableGraphicName: 'lossUnshippableGraphicName',
  fontVersionReplaced: 'lossFontVersionReplaced',
  recallMagnification: 'lossRecallMagnification',
  checksumMismatch: 'lossChecksumMismatch',
  fnPartialInsert: 'lossFnPartialInsert',
  recallFormat: 'lossRecallFormat',
  recallSlot: 'lossRecallSlot',
  fnSlotsTaken: 'lossFnSlotsTaken',
  recallSettings: 'lossRecallSettings',
  droppedHostCommand: 'lossDroppedHostCommand',
  fnPrompt: 'lossFnPrompt',
  fnPromptDiffers: 'lossFnPromptDiffers',
  fnValueAsWritten: 'lossFnValueAsWritten',
  fnQrRedrawn: 'lossFnQrRedrawn',
};

/** Loss description of a partial: the finding's own cause, else the catalog row's. */
function partialLoss(f: ImportFinding, tr: ReportStrings): string {
  const loss = f.loss ?? catalogEntry(f.command)?.loss;
  if (!loss) return tr.partialFallback;
  return LOSS_SUBSTITUTIONS.reduce((s, [m, v]) => s.replace(m, v), tr[LOSS_KEY[loss]]);
}

/**
 * Single source of truth for finding wording. Both the UI list and the
 * copy-as-text formatter feed off this so the user sees the same
 * description in both surfaces; without it, the two pathways drift
 * whenever someone tweaks a string in one place.
 *
 * `title` is the headline (kind + command code where useful);
 * `detail` is the secondary line (loss description for partial, raw
 * token for the others).
 */
export function describeFinding(
  f: ImportFinding,
  tr: ReportStrings,
): { title: string; detail: string } {
  if (f.kind === 'partial') {
    return {
      title: tr.partialTitleFmt.replace('{cmd}', f.command),
      detail: partialLoss(f, tr),
    };
  }
  if (f.kind === 'browserLimit') {
    if (f.reason === 'printerOnly') return { title: tr.browserLimitPrinterOnlyTitle, detail: f.command };
    if (f.reason === 'malformed') return { title: tr.browserLimitMalformedTitle, detail: f.command };
    return { title: tr.browserLimitUndecodableTitle, detail: f.command };
  }
  if (f.kind === 'replayRisk') {
    return { title: tr.replayRiskTitle, detail: f.command };
  }
  if (f.kind === 'deviceAction') {
    return { title: tr.deviceActionTitle, detail: f.command };
  }
  if (f.kind === 'hostQuery') {
    return { title: tr.hostQueryTitle, detail: f.command };
  }
  if (f.kind === 'lossyEdit') {
    return { title: tr.lossyEditTitle, detail: f.command };
  }
  if (f.kind === 'fnRenumbered') {
    return { title: tr.fnRenumberedTitleFmt.replace('{fn}', '^FN'), detail: f.command };
  }
  if (f.kind === 'fnDefaultDropped') {
    return { title: tr.fnDefaultDroppedTitleFmt.replace('{fn}', '^FN'), detail: f.command };
  }
  if (f.kind === 'rowSlotRenumbered') {
    return { title: tr.rowSlotRenumberedTitleFmt.replace('{fn}', '^FN'), detail: f.command };
  }
  if (f.kind === 'composedSlot') {
    return { title: tr.composedSlotTitle, detail: f.command };
  }
  if (f.kind === 'rowDefaultDropped') {
    return { title: tr.rowDefaultDroppedTitle, detail: f.command };
  }
  if (f.kind === 'unterminatedField') {
    return { title: tr.unterminatedFieldTitleFmt.replace('{fs}', '^FS'), detail: f.command };
  }
  if (f.kind === 'hexControl') {
    return { title: tr.hexControlTitle, detail: f.command };
  }
  if (f.kind === 'mixedPageGeometry') {
    // ^JM divergence is a mode conflict, not a size one, so it gets its own
    // headline; the command token alone is the detail (title carries meaning).
    if (f.cause === 'jm') {
      return { title: tr.mixedJmTitle, detail: f.command };
    }
    return {
      title: tr.mixedGeoTitle,
      detail: tr.mixedGeoDetailFmt.replace('{cmds}', '^PW/^LL').replace('{detail}', f.command),
    };
  }
  // Exhaustive: a new kind in core fails to compile here instead of rendering as unknown.
  f.kind satisfies 'unknown';
  return { title: tr.unknownTitle, detail: f.command };
}

// Exhaustive over EditorLossAxis: a new loss axis in core fails to compile
// here instead of silently applying without a displayed line.
const EDITOR_LOSS_KEY: Record<EditorLossAxis, keyof ReportStrings> = {
  groups: 'editorLossGroupsFmt',
  names: 'editorLossNamesFmt',
  flags: 'editorLossFlagsFmt',
  repeats: 'editorLossRepeatsFmt',
  excluded: 'editorLossExcludedFmt',
  variables: 'editorLossVariablesFmt',
  mapping: 'editorLossMappingFmt',
};

/** The source-apply loss lines; the axes come from the same derivation that
 *  gates the confirmation, so line list and gate cannot drift. */
export function describeEditorLoss(loss: EditorStateDiff, tr: ReportStrings): string[] {
  return editorLossAxes(loss).map(({ axis, n }) =>
    tr[EDITOR_LOSS_KEY[axis]].replace('{n}', String(n)),
  );
}

/** Compact "Page N: " prefix when a finding originates from a multi-page
 *  import. Single-page reports omit it to stay terse. */
function pagePrefix(f: ImportFinding, multiPage: boolean, pageFmt: string): string {
  return multiPage && f.pageIndex !== DOCUMENT_FINDING ? `${pageFmt.replace('{n}', String(f.pageIndex + 1))}: ` : '';
}

export function formatReportAsText(result: ImportResult, tr: ReportStrings): string {
  const { objectCount, report, profileUploads, profileSettings = 0 } = result;
  const findings = report.findings;
  const multiPage = findings.some((f) => f.pageIndex > 0);
  const uploads = (profileUploads?.fonts ?? 0) + (profileUploads?.graphics ?? 0);

  const lines: string[] = [
    tr.reportHeader,
    tr.reportObjectsFmt.replace('{n}', String(objectCount)),
    ...(uploads > 0 ? [tr.reportUploadsFmt.replace('{n}', String(uploads))] : []),
    ...(profileSettings > 0 ? [tr.reportSettingsFmt.replace('{n}', String(profileSettings))] : []),
    '',
  ];

  if (findings.length === 0) {
    lines.push(tr.reportClean);
    return lines.join('\n');
  }

  // One row per finding (per page-occurrence). Matches the UI list so the
  // copied text mirrors what the user sees in the modal.
  for (const f of findings) {
    const { title, detail } = describeFinding(f, tr);
    lines.push(`${pagePrefix(f, multiPage, tr.pageFmt)}${title}: ${detail}`);
  }
  return lines.join('\n');
}
