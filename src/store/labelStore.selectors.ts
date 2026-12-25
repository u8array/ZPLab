import type { ImportFinding } from '@zplab/core/lib/importReport';
import { type LabelObject, type Page, pageEmits, pageLabelConfig, pageHostCommands } from '@zplab/core/types/Group';
import { boundColumnIndex } from '@zplab/core/lib/variableBinding';
import { printStart, recordsPerPrint } from '@zplab/core/lib/labelsAcross';
import { printDocument, printVariables } from '@zplab/core/lib/printValues';
import { isDefaultHost, resolveHost, resolveApiKey } from '../lib/labelary';
import { printReach } from '../lib/printReach';
import { queryKeyFor, readsPrinter, type PrintTransport } from '../lib/printTarget';
import type { PrinterState } from './slices/printerStateSlice';
import type { PrinterObjectsState } from './slices/printerObjectsSlice';
import type { Dataset } from './slices/dataSlice';
import type { PreviewProvider } from './slices/uiSlice';
import type { ColumnMapping, Variable } from '@zplab/core/types/Variable';
import type { LabelState } from './labelStore';
import { serializeDesign } from '@zplab/core/lib/designFile';
import type { PageState } from './labelStore.internals';
import type { SourceApplyOk, SourceDocumentState } from '@zplab/core/lib/zplSourceEdit';
import { datasetDisplayName } from '@zplab/core/types/DataSource';
import { designAsPageLabel, PER_LABEL_ZPL_FIELDS, type LabelConfig, type PageLabel } from '@zplab/core/types/LabelConfig';

// One array for every read, as a fresh one per store read loops the subscriber.
const NO_OBJECTS: LabelObject[] = [];

export const currentObjects = (state: PageState): LabelObject[] =>
  state.pages[state.currentPageIndex]?.objects ?? NO_OBJECTS;

// pageLabelConfig builds a fresh object per override, which a zustand selector
// would hand back as a new reference on every store read. Cache per (design
// label, density) so subscribers only re-render when one of them changes.
const overrideCache = new WeakMap<LabelConfig, Map<string, PageLabel>>();

type PageOverrides = Pick<Page, 'jmDensity' | 'storedFormatPath' | 'storedFormatDelivery' | 'storedFormatSlots' | 'hostCommands'>;

const resolvedPageLabel = (label: LabelConfig, page: PageOverrides | undefined): PageLabel => {
  const jm = page?.jmDensity;
  const stored = page?.storedFormatPath;
  const questions = page === undefined ? undefined : pageHostCommands(page);
  // No divergence means the design label already IS this page's resolved label.
  if ((jm === undefined || jm === label.jmDensity) && stored === undefined && questions === undefined) return designAsPageLabel(label);
  let byOverride = overrideCache.get(label);
  if (!byOverride) {
    byOverride = new Map();
    overrideCache.set(label, byOverride);
  }
  const key = JSON.stringify([jm ?? null, stored ?? null, page?.storedFormatDelivery ?? null, page?.storedFormatSlots ?? null, questions ?? null]);
  const cached = byOverride.get(key);
  if (cached) return cached;
  const built = pageLabelConfig(label, { jmDensity: jm, storedFormatPath: stored, storedFormatDelivery: page?.storedFormatDelivery, storedFormatSlots: page?.storedFormatSlots, hostCommands: questions });
  byOverride.set(key, built);
  return built;
};

/** The label as the current page prints it: its ^JM override wins so every
 *  editor-geometry root (mm<->dots, bounds, snap, preflight) and single-page
 *  emit works in this page's density. Design-scope reads keep `state.label`. */
export const currentPageLabel = (state: LabelState): PageLabel =>
  resolvedPageLabel(state.label, state.pages[state.currentPageIndex]);

/* Render source: during a source-edit session the view follows the master
 * buffer, so every renderer-facing question (objects, page label, variables,
 * page count) derives from the parsed shadow through this one seam; live
 * state otherwise. Model-facing reads keep the plain fields. */

/** The refusal of the last completed shadow parse, and the text it describes.
 *  Session-end writers null the whole shadow, so no status guard is needed. */
export const selectShadowRefusal = (s: LabelState) => s.sourceShadow?.refusal ?? null;
export const selectShadowDraft = (s: LabelState) => s.sourceShadow?.draft ?? null;
const NO_FINDINGS: readonly ImportFinding[] = [];
export const selectShadowFindings = (s: LabelState) => s.sourceShadow?.findings ?? NO_FINDINGS;

export const selectRenderPages = (s: LabelState) => s.sourceShadow?.doc?.pages ?? s.pages;

export const selectRenderVariables = (s: LabelState) =>
  s.sourceShadow?.doc?.variables ?? s.variables;

export const selectRenderDesignLabel = (s: LabelState): LabelConfig =>
  s.sourceShadow?.doc?.label ?? s.label;

export const selectRenderColumnMapping = (s: LabelState) =>
  s.sourceShadow?.doc ? s.sourceShadow.doc.columnMapping : s.columnMapping;

/** The rows the preview binds: the shadow's own when the buffer carries recall rows, else the live dataset. */
export const selectRenderDataset = (s: LabelState): Dataset | null =>
  s.sourceShadow?.doc?.dataset ?? s.dataset;

type PrintedInputs = Readonly<Parameters<typeof printVariables>>;
let printedRender: { inputs: PrintedInputs; variables: readonly Variable[] } | null = null;

/** The render variables as they print, with the typed values applied.
 *  A shadow's parsed variables carry fresh ids, so an edited source draft shows defaults. */
export const selectRenderPrintVariables = (s: LabelState): readonly Variable[] => {
  const inputs: PrintedInputs = [selectRenderVariables(s), selectRenderPages(s), s.typedValues, selectRenderDataset(s), selectRenderColumnMapping(s)];
  const last = printedRender;
  // A typed value yields a fresh array per call, so the selector hands back the same reference for the same state.
  if (last && last.inputs.every((input, i) => input === inputs[i])) return last.variables;
  const printed = printVariables(...inputs);
  // Object edits reach this path, and the readers memoise on this reference.
  const unchanged =
    last && printed !== inputs[0] && last.inputs[0] === inputs[0] &&
    printed.every((v, i) => v.defaultValue === last.variables[i]?.defaultValue);
  printedRender = { inputs, variables: unchanged ? last.variables : printed };
  return printedRender.variables;
};

/** One answer for the pane and the export to what the ZPL carries. */
export const selectKeepExportMetadata = (s: LabelState): boolean => s.keepExportMetadata;

/** The loaded rows a source apply would replace with the buffer's recall rows, null when it replaces none.
 *  A dataset an earlier recall stream loaded counts too, since the buffer text never carries rows. */
export const sourceApplyRowReplacement = (
  dataset: Dataset | null,
  plan: SourceApplyOk,
): { oldName: string; rows: number } | null =>
  plan.batch && dataset ? { oldName: datasetDisplayName(dataset.source), rows: plan.batch.dataset.rows.length } : null;

/** The document as prepareSourceApply consumes it: shadow parse and apply
 *  MUST build it identically or the preview drifts from the commit. */
export const selectSourceDocumentState = (s: LabelState): SourceDocumentState => ({
  label: s.label,
  pages: s.pages,
  variables: s.variables,
  printerProfile: s.printerProfile,
  columnMapping: s.columnMapping,
});

/** THE landing rule when a page set shrinks under a kept index: stay, else
 *  clamp to the last page. Shared by the shadow render, the source apply and
 *  page removal, so preview and commit can never land on different pages. */
export const clampPageIndex = (index: number, pageCount: number): number =>
  Math.min(index, pageCount - 1);

/** The page the user turned to, unclamped. The session's own page once it has turned one. */
export const selectViewedPageIndex = (s: LabelState): number =>
  (s.sourceEdit.status === 'editing' ? s.sourceEdit.page : undefined) ?? s.currentPageIndex;

/** The shadow can have fewer pages than the page the user turned to. */
export const selectRenderPageIndex = (s: LabelState): number =>
  clampPageIndex(selectViewedPageIndex(s), selectRenderPages(s).length);

export const selectRenderObjects = (s: LabelState): LabelObject[] =>
  selectRenderPages(s)[selectRenderPageIndex(s)]?.objects ?? NO_OBJECTS;

export const selectRenderPageLabel = (s: LabelState): PageLabel =>
  resolvedPageLabel(selectRenderDesignLabel(s), selectRenderPages(s)[selectRenderPageIndex(s)]);

/** True while any per-label print override is set; drives the reset button's
 *  visibility so its disappearance after a reset doubles as feedback. */
export const selectHasPerLabelOverrides = (s: LabelState): boolean =>
  PER_LABEL_ZPL_FIELDS.some((k) => s.label[k] !== undefined);

/** True when a Labelary network call is permitted: the integration is on
 *  AND, on the public host, the user has acknowledged the privacy notice.
 *  A custom host needs no acknowledgement (the operator owns the endpoint),
 *  mirroring {@link selectLabelaryNoticeRequired}. UI buttons read
 *  `thirdParty.labelary` and `labelaryNoticeAcknowledged` separately
 *  to distinguish "hide" (gate off) from "show notice first". */
export const canCallLabelary = (s: LabelState): boolean =>
  s.thirdParty.labelary && (!isDefaultHost(s.labelaryHost) || s.labelaryNoticeAcknowledged);

/** True when clicking a Labelary-backed action must first surface the
 *  privacy notice modal. A custom-host build implies the operator
 *  already controls the endpoint and no third-party disclosure is needed. */
export const selectLabelaryNoticeRequired = (s: LabelState): boolean =>
  isDefaultHost(s.labelaryHost) && !s.labelaryNoticeAcknowledged;

/** Effective Labelary endpoint: the runtime host/key resolved against the
 *  build env fallback. Single owner of the store-field to resolver mapping,
 *  shared by the preview overlay and the print-to-window flow. */
export const selectLabelaryEndpoint = (s: LabelState): { host: string; apiKey?: string } => ({
  host: resolveHost(s.labelaryHost),
  apiKey: resolveApiKey(s.labelaryApiKey),
});

/** Whether the build reads what the printer behind the stored way answers. */
export const selectReadsPrinter = (s: LabelState): boolean => readsPrinter(s.printTarget, printReach);

/** The provider a preview uses. The printer path needs a build that reads what the printer behind the stored way answers, Labelary needs its consent, else none. */
export const selectEffectivePreviewProvider = (s: LabelState): PreviewProvider => {
  if (s.previewProvider === 'printer' && selectReadsPrinter(s)) return 'printer';
  return s.previewProvider === 'none' || !s.thirdParty.labelary ? 'none' : 'labelary';
};

/** True while the preview overlay is taking input away from the editor.
 *  Loading and active both qualify (loading blocks edits so the snapshot
 *  isn't already stale); error and idle return false so the user can
 *  keep working after dismissing a failure. */
export const selectPreviewLocksEditor = (s: LabelState): boolean =>
  s.previewMode.status === 'loading' || s.previewMode.status === 'active';

/** True when the document exports non-trivial ZPL. Gates panel and export/save entries, while canvas
 *  affordances keep their own objects-only question. */
export const selectDocumentEmits = (s: LabelState): boolean => s.pages.some(pageEmits);

/** True while a source-edit session owns the model. Consumers that block
 *  ONLY for source edit (the preview conflict resolves by exiting the preview
 *  instead) read this; everything else reads {@link selectEditorFrozen}. */
export const selectSourceEditing = (s: LabelState): boolean =>
  s.sourceEdit.status === 'editing';

/** True while the session holds unapplied text; the guard for every path that
 *  would destroy the buffer (MCP push refusal, discard confirmation). */
export const selectSourceEditDirty = (s: LabelState): boolean =>
  s.sourceEdit.status === 'editing' && s.sourceEdit.draft !== s.sourceEdit.baseline;

/** The open document as a design file, the shape every save, push and restore exchanges. */
export const selectDesignText = (s: LabelState): string =>
  serializeDesign(s.label, s.pages, s.variables, s.columnMapping, s.dataSourceRef);

/** The document as it prints, with any typed value applied. Each call returns a fresh object while a typed value applies. */
export const printDocumentOf = (s: LabelState) =>
  printDocument({ variables: s.variables, pages: s.pages }, s.typedValues, s.dataset, s.columnMapping);

/** True while the object model is frozen against editor mutations: the
 *  preview overlay holds input, or the source buffer is Master. Every
 *  mutation/history guard reads this; preview-specific UI (the overlay
 *  itself, Escape-to-exit) keeps {@link selectPreviewLocksEditor}. */
export const selectEditorFrozen = (s: LabelState): boolean =>
  selectPreviewLocksEditor(s) || selectSourceEditing(s);

/** The dataset + mapping pair batch emit needs, or null when a batch would be
 *  no different from a single label: needs loaded rows and at least one LIVE
 *  binding (else an all-orphan mapping just prints N identical defaults). */
export const selectBatchInputs = (
  s: Pick<LabelState, "dataset" | "columnMapping" | "variables">,
): { dataset: Dataset; mapping: ColumnMapping } | null => {
  const { dataset, columnMapping } = s;
  if (!dataset || dataset.rows.length === 0) return null;
  if (!columnMapping) return null;
  const hasLiveBinding = s.variables.some(
    (v) => boundColumnIndex(v, dataset, columnMapping) !== -1,
  );
  if (!hasLiveBinding) return null;
  return { dataset: dataset, mapping: columnMapping };
};

/** The records one print of the current page reads. */
export const selectRecordsPerPrint = (s: LabelState): number => recordsPerPrint(currentPageLabel(s));

/** The first record of the print before or after the one that holds the active record, null at either end. */
export const selectPrintTarget = (s: LabelState, direction: -1 | 1): number | null => {
  if (!s.dataset) return null;
  const perPrint = selectRecordsPerPrint(s);
  const target = printStart(s.dataset.activeRowIndex, perPrint) + direction * perPrint;
  return target >= 0 && target < s.dataset.rows.length ? target : null;
};

/** Boolean form of {@link selectBatchInputs}. */
export const selectCanBatchExport = (s: LabelState): boolean =>
  selectBatchInputs(s) !== null;

/** Physical labels a batch print emits: dataset rows x per-label ^PQ
 *  (printQuantity multiplies every recall). 0 when there is no batch. */
export const selectBatchPrintCount = (s: LabelState): number => {
  const batch = selectBatchInputs(s);
  return batch ? batch.dataset.rows.length * (s.label.printQuantity ?? 1) : 0;
};

export const selectAppUpdateBusy = ({ appUpdate: { phase } }: LabelState) =>
  phase === 'checking' || phase === 'installing';

/** Nothing left to check: a restart is pending, or self-update is unavailable. */
export const selectAppUpdateSettled = ({ appUpdate: { phase } }: LabelState) =>
  phase === 'installed' || phase === 'unsupported';

// One shared object per kind, so a selector returning it reads as unchanged between renders.
const PRINTER_IDLE: PrinterState = { phase: 'idle' };
const OBJECTS_IDLE: PrinterObjectsState = { phase: 'idle' };

/** A reply only while its key still matches the target. */
const ownedByTarget = <S extends { phase: 'idle' } | { key: string }>(s: LabelState, reply: S, idle: S, transport?: PrintTransport): S =>
  'key' in reply && reply.key === queryKeyFor(s.printTarget, transport) ? reply : idle;

export const selectPrinterState = (s: LabelState, transport?: PrintTransport): PrinterState => ownedByTarget(s, s.printerState, PRINTER_IDLE, transport);

export const selectPrinterObjects = (s: LabelState): PrinterObjectsState => ownedByTarget(s, s.printerObjects, OBJECTS_IDLE);

export const selectPrinterReading = (s: LabelState): boolean => s.printerReading !== undefined;
