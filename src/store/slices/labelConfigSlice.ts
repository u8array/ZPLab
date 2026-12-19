import { labelMetaOf } from '@zplab/core/lib/zplLabelMeta';
import type { StateCreator } from 'zustand';
import { PER_LABEL_ZPL_FIELDS, type JmDensity, type LabelConfig, type StoredFormatDelivery } from '@zplab/core/types/LabelConfig';
import { recallWayIssue, withOwnFormSlots, withStoredFormatPath } from '@zplab/core/lib/storedFormat';
import type { Page } from '@zplab/core/types/Group';
import type { Variable, ColumnMapping } from '@zplab/core/types/Variable';
import type { DbSourceRef } from '@zplab/core/types/DataSource';
import { forgetImport } from '../../lib/csvImport';
import { dropLegacyFontBindings } from '@zplab/core/lib/customFonts';
import { parseDesignFile, designFileErrors } from '@zplab/core/lib/designFile';
import { selectEditorFrozen, selectSourceEditDirty, selectSourceEditing } from '../labelStore.selectors';
import { endSourceSession } from './sourceEditSlice';
import { resetDocumentUi } from './uiSlice';
import { NO_RULER_GUIDES } from '../../lib/rulerGuides';
import { joinOpenDocument, mergeSetupUploads, rebaseAppendedPageDensity, replaceImportLabel, type ZplImportResult } from '@zplab/core/lib/zplImportService';
import type { ImportFinding } from '@zplab/core/lib/importReport';
import type { PrinterProfile } from '@zplab/core/types/PrinterProfile';
import { countChangedProfileSettings } from '@zplab/core/types/PrinterProfile';
import { applyProfilePatch } from './printerProfileSlice';
import { changedConfigKeys, configPatchAffectsEmit, type WithTemporal } from '../labelStore.internals';
import { dropPageOverlays } from '@zplab/core/lib/pageOverlay';
import { rescaleDesign, rescaleParamsFor } from '../../lib/densityRescale';
import type { LabelState } from '../labelStore';

export interface LabelConfigSlice {
  label: LabelConfig;
  /** Patch the per-label config; undefined keys fall back to width/dpmm
   *  defaults at emit time. */
  setLabelConfig: (config: Partial<LabelConfig>) => void;
  /** Clear every PER_LABEL_ZPL_FIELDS override back to unset (printer default). */
  resetPerLabelConfig: () => void;
  /** Empty document on the same media: the label meta trio and the printer profile stay. */
  newDesign: () => void;
  /** Atomic file-open: resets label, pages, currentPageIndex,
   *  selectedIds, variables, columnMapping, dataset in one set() so
   *  zundo records one undo step and no intermediate state leaks.
   *  Also clears the CSV-import module cache. */
  loadDesign: (
    label: LabelConfig,
    pages: Page[],
    variables?: Variable[],
    columnMapping?: ColumnMapping | null,
    dataSource?: DbSourceRef | null,
  ) => void;
  /** Parse serialized design-file text and load it, routing a parse failure to
   *  userError; every text source (file open, MCP push) shares this path. False
   *  on a text that is no design file, so the MCP bridge can report it back. */
  loadDesignText: (text: string) => boolean;
  /** Lands imported pages and profile in one step, like opening a file.
   *  Null when refused, else the profile merge counts and the appended variables' findings. */
  applyZplImport: (input: ImportInput) => { fonts: number; graphics: number; settings: number; findings: ImportFinding[] } | null;
  /** Change print density and proportionally rescale every dot-valued field so
   *  the physical size is preserved (one undo step). `configPatch` stamps extra
   *  label fields with the same commit (a preset also carries the new size). */
  rescaleDensity: (toDpmm: number, configPatch?: Partial<LabelConfig>) => void;
  /** Switch the ^JM mode and rescale dots by the effective-density ratio so
   *  the physical size is preserved; a no-ratio switch (A vs unset) just sets. */
  rescaleJmDensity: (jmDensity: JmDensity | undefined) => void;
  /** ^DF of the current page, undefined stores nothing. The page overlay stays: export splices the head. */
  setPageStoredFormatPath: (path: string | undefined) => void;
  setPageStoredFormatDelivery: (way: StoredFormatDelivery | undefined) => void;
  separatePageFormSlots: () => void;
}

export interface ImportInput {
  mode: 'replace' | 'append';
  imported: { labelConfig: Partial<LabelConfig>; pages: Page[]; variables: Variable[]; batch?: ZplImportResult['batch'] };
  profile: Partial<PrinterProfile>;
}

/** Appended pages join the current label config, so the imported overlays and emit1dZJustify stay out.
 *  Flipping that gate would change how existing R fields grow. */
function appendPagesPatch(state: LabelState, pages: Page[]): Partial<LabelState> {
  if (pages.length === 0) return {};
  return { pages: [...state.pages, ...dropPageOverlays(pages)], currentPageIndex: state.pages.length, selectedIds: [] };
}

export const createLabelConfigSlice: StateCreator<LabelState, [], [], LabelConfigSlice> = (set, get, api) => ({
  label: { widthMm: 100, heightMm: 60, dpmm: 8 },

  setLabelConfig: (config) =>
    set((state) => (selectEditorFrozen(state) ? {} : labelConfigPatch(state, config))),

  resetPerLabelConfig: () =>
    get().setLabelConfig(
      Object.fromEntries(PER_LABEL_ZPL_FIELDS.map((k) => [k, undefined])) as Partial<LabelConfig>,
    ),

  // Like the menu: only a source-edit session blocks; a preview is superseded by loadDesign.
  newDesign: () => {
    if (selectSourceEditing(get())) return;
    get().loadDesign(labelMetaOf(get().label), []);
  },

  loadDesign: (label, pages, variables, columnMapping, dataSource) => {
    // A document replacement supersedes any active preview; exit it and load,
    // rather than no-op under the lock (which silently dropped File>Open and
    // MCP open-draft pushes, error already cleared, with no feedback).
    get().exitPreviewMode();
    // Drop the prior design's CSV cache: the raw text in the module
    // cache belongs to that file, not the one being loaded.
    forgetImport();
    // Whole-document replace via the raw store setState, NOT the dirty-tracking
    // wrapped `set`: a loaded file's `dirty` flags are authoritative, so diffing
    // the incoming pages against the current document (stable ids survive a save)
    // would falsely stamp untouched objects dirty and break overlay replay.
    api.setState({
      // Scrub legacy path-less font bindings at the load boundary so no
      // component logic or extra undo step is needed.
      label: { ...label, customFonts: dropLegacyFontBindings(label.customFonts) },
      pages: pages.length > 0 ? pages : [{ objects: [] }],
      currentPageIndex: 0,
      selectedIds: [],
      variables: variables ?? [],
      columnMapping: columnMapping ?? null,
      dataset: null,
      typedValues: {},
      dataSourceRef: dataSource ?? null,
      // Replacing the document supersedes any in-flight dataset fetch.
      datasetFetchToken: get().datasetFetchToken + 1,
      ...resetDocumentUi(),
      // Guides belong to the displaced document. A source edit rewrites the same document and keeps them.
      rulerGuides: NO_RULER_GUIDES,
      // An open source buffer and a kept restore both belong to the displaced document.
      ...endSourceSession(),
      replacedDesign: null,
    });
    // A document replacement is not an undoable step back into the previous
    // file; clearing also prevents an undo from stranding the new design's
    // non-temporal dataSourceRef on the old document.
    (api as unknown as WithTemporal).temporal.getState().clear();
  },

  loadDesignText: (text) => {
    const result = parseDesignFile(text);
    if (!result.ok) {
      get().setUserError(designFileErrors[result.error]);
      return false;
    }
    get().clearUserError();
    get().loadDesign(
      result.value.label,
      result.value.pages,
      result.value.variables,
      result.value.columnMapping,
      result.value.dataSource,
    );
    return true;
  },

  applyZplImport: ({ mode, imported, profile }) => {
    // A dirty buffer is unsaved work that exists nowhere else, so refusing beats destroying it.
    if (selectSourceEditDirty(get())) return null;
    get().exitPreviewMode();
    const merge = mergeSetupUploads(get().printerProfile, profile);
    const profilePatch = applyProfilePatch(get(), () => merge.patch);
    const settings = profilePatch ? countChangedProfileSettings(get().printerProfile, profilePatch.printerProfile) : 0;
    let findings: ImportFinding[] = [];
    // A setup-only import lands only the profile: nothing replaces the document, nothing ends a session.
    if (imported.pages.length === 0) {
      if (profilePatch) set(profilePatch);
    } else if (mode === 'replace') {
      get().loadDesign(replaceImportLabel(get().label, imported.labelConfig), imported.pages, imported.variables, imported.batch?.columnMapping);
      if (imported.batch) get().loadDataset(imported.batch.dataset);
      if (profilePatch) api.setState(profilePatch);
      // The profile and the rows belong to the same replacement as loadDesign, not to a step after it.
      (api as unknown as WithTemporal).temporal.getState().clear();
    } else {
      // The recall rows stay with the template they came with.
      const ended = endSourceSession();
      const joined = joinOpenDocument(get().variables, imported);
      findings = joined.findings;
      set((state) => ({
        // The imported ^JM re-pins each page's density before the pages append.
        ...appendPagesPatch(state, rebaseAppendedPageDensity(joined.pages, imported.labelConfig.jmDensity, state.label.jmDensity)),
        variables: joined.variables,
        ...(profilePatch ?? {}),
        ...ended,
      }));
    }
    return { ...(profilePatch ? { ...merge.changed, settings } : { fonts: 0, graphics: 0, settings: 0 }), findings };
  },

  rescaleDensity: (toDpmm, configPatch) =>
    set((state) => (selectEditorFrozen(state) ? {} : densityRescalePatch(state, toDpmm, configPatch))),

  rescaleJmDensity: (jmDensity) =>
    set((state) => {
      if (selectEditorFrozen(state)) return {};
      const p = rescaleParamsFor({ kind: 'jm', toJm: jmDensity }, state.label);
      // A and none share the effective density but not the emitted bytes, so the patch still lands.
      if (p.fromEff === p.toEff) return labelConfigPatch(state, { jmDensity });
      const { pages, label } = rescaleDesign(state.pages, state.label, p.fromEff, p.toEff, p.patch, p.includeCalibrationFields);
      return { label, pages: dropPageOverlays(pages) };
    }),

  setPageStoredFormatPath: (path) =>
    set((state) => {
      if (selectEditorFrozen(state)) return {};
      const renamed: Page[] = state.pages.map((p, i) => (i === state.currentPageIndex ? withStoredFormatPath(p, path) : p));
      // A delivery describes the name it was chosen for, so a name no recall can serve drops it.
      const pages = renamed.map((p) => {
        if (p.storedFormatDelivery === undefined || recallWayIssue(p, renamed) === undefined) return p;
        const { storedFormatDelivery: _way, ...rest } = p;
        return rest;
      });
      return pages.every((p, i) => p === state.pages[i]) ? {} : { pages };
    }),

  setPageStoredFormatDelivery: (way) =>
    set((state) => {
      if (selectEditorFrozen(state)) return {};
      const pages = state.pages.map((p, i) => {
        if (i !== state.currentPageIndex || p.storedFormatDelivery === way) return p;
        if (way !== undefined && recallWayIssue(p, state.pages) !== undefined) return p;
        const { storedFormatDelivery: _old, ...rest } = p;
        return way === undefined ? rest : { ...rest, storedFormatDelivery: way };
      });
      return pages.every((p, i) => p === state.pages[i]) ? {} : { pages };
    }),

  separatePageFormSlots: () =>
    set((state) => {
      if (selectEditorFrozen(state)) return {};
      const pages = state.pages.map((p, i) => (i === state.currentPageIndex ? withOwnFormSlots(p) : p));
      return pages.every((p, i) => p === state.pages[i]) ? {} : { pages };
    }),
});

/** A config edit as a patch, so a caller can land it in a `set()` of its own. */
export function labelConfigPatch(state: LabelState, config: Partial<LabelConfig>): Partial<LabelState> {
  // A control may re-commit the value it shows, which must not become an undo step.
  if (changedConfigKeys(state.label, config).length === 0) return {};
  const label = { ...state.label, ...config };
  // An emit-affecting config edit invalidates each page overlay's verbatim config bytes.
  if (!configPatchAffectsEmit(state.label, config)) return { label };
  return { label, pages: dropPageOverlays(state.pages) };
}

/** A density change as a patch, with `configPatch` folded into the same step. */
export function densityRescalePatch(state: LabelState, toDpmm: number, configPatch?: Partial<LabelConfig>): Partial<LabelState> {
  if (toDpmm === state.label.dpmm) return configPatch === undefined ? {} : labelConfigPatch(state, configPatch);
  const p = rescaleParamsFor({ kind: 'dpmm', toDpmm, configPatch }, state.label);
  // Rescaled geometry invalidates the captured overlay bytes.
  const { pages, label } = rescaleDesign(state.pages, state.label, p.fromEff, p.toEff, p.patch, p.includeCalibrationFields);
  return { label, pages: dropPageOverlays(pages) };
}
