import { create, useStore } from 'zustand';
import { temporal } from 'zundo';
import { persist, createJSONStorage } from 'zustand/middleware';
import { sessionCopyStorage } from './sessionCopy';
import { dirtyTracking } from './dirtyTracking';
import type { ObjectChanges } from '@zplab/core/types/LabelObject';
import { PRINTER_PROFILE_FIELDS, repairPrinterProfile } from '@zplab/core/types/PrinterProfile';
import {
  visitLeavesInPages,
  foldSerialLeaf,
  fixTlc39SlotsLeaf,
  migrateGs1DatabarLeaf,
  bindSingleMarkerLeaf,
  safeUniqueNameById,
} from '@zplab/core/lib/objectTree';
import { sanitiseLoadedVariables } from '@zplab/core/lib/loadedVariables';
import { insertReverseBackingBoxes, pageNeedsReverseBacking } from '@zplab/core/lib/reverseBacking';
import { dropLegacyFontBindings } from '@zplab/core/lib/customFonts';
import { removeVariables } from '@zplab/core/lib/variableRemoval';
import { pinBareFontDriveLeaf, reconstructLegacyHeads, recordLegacyReads } from '@zplab/core/lib/designFile';
import type { DesignFilePage } from '@zplab/core/lib/designFile';
import type { CustomFontMapping, JmDensity, LabelConfig } from '@zplab/core/types/LabelConfig';
import { findObjectById, type LabelObject, type Page } from '@zplab/core/types/Group';
import { documentUsage, fileDeletability, liveUsage, usageOfDesignText, type BlockingOwner, type LiveUsage, type Usage } from '@zplab/core/lib/liveUsage';
import {
  createPrinterProfileSlice,
  type PrinterProfileSlice,
} from './slices/printerProfileSlice';
import { createUiSlice, type CanvasSettings, type UiSlice } from './slices/uiSlice';
import { createPrintTargetSlice, type PrintTargetSlice } from './slices/printTargetSlice';
import { readLegacyPrintTarget } from '../lib/printTarget';
import { createSelectionSlice, type SelectionSlice } from './slices/selectionSlice';
import { createPreviewSlice, type PreviewSlice } from './slices/previewSlice';
import { createPrinterStateSlice, type PrinterStateSlice } from './slices/printerStateSlice';
import { createPrinterObjectsSlice, type PrinterObjectsSlice } from './slices/printerObjectsSlice';
import { createDataSlice, type DataSlice } from './slices/dataSlice';
import { createDbSlice, type DbSlice } from './slices/dbSlice';
import { createVariablesSlice, type VariablesSlice } from './slices/variablesSlice';
import { createLabelConfigSlice, type LabelConfigSlice } from './slices/labelConfigSlice';
import { createObjectSlice, type ObjectSlice } from './slices/objectSlice';
import { createAppUpdateSlice, type AppUpdateSlice } from './slices/appUpdateSlice';
import { createFeedbackSlice, type FeedbackSlice } from './slices/feedbackSlice';
import { createLifecycleSlice, type LifecycleSlice } from './slices/lifecycleSlice';
import { createSourceEditSlice, type SourceEditSlice } from './slices/sourceEditSlice';
import { createRestoreSlice, type ReplacedDesign, type RestoreSlice } from './slices/restoreSlice';
import { createAgentEditSlice, type AgentEditSlice } from './slices/agentEditSlice';
import { type ColumnMapping, type Variable } from '@zplab/core/types/Variable';

export { __resetPreviewCacheForTests } from './slices/previewSlice';
export type { ObjectChanges };

/** Composed store shape; intersection of every slice. */
export type LabelState =
  & ObjectSlice
  & PrinterProfileSlice
  & PrintTargetSlice
  & UiSlice
  & SelectionSlice
  & PreviewSlice
  & PrinterStateSlice
  & PrinterObjectsSlice
  & DataSlice
  & DbSlice
  & VariablesSlice
  & LabelConfigSlice
  & AppUpdateSlice
  & FeedbackSlice
  & LifecycleSlice
  & SourceEditSlice
  & RestoreSlice
  & AgentEditSlice;

export {
  currentObjects,
  currentPageLabel,
  canCallLabelary,
  selectLabelaryNoticeRequired,
  selectReadsPrinter,
  selectEffectivePreviewProvider,
  selectPreviewLocksEditor,
  selectEditorFrozen,
  selectSourceEditing,
  selectSourceEditDirty,
  selectDocumentEmits,
  selectShadowRefusal,
  selectShadowFindings,
  selectShadowDraft,
  selectRenderPages,
  selectRenderVariables,
  selectRenderPrintVariables,
  selectRenderColumnMapping,
  selectRenderDesignLabel,
  selectRenderPageIndex,
  selectViewedPageIndex,
  selectRenderObjects,
  selectRenderPageLabel,
  selectSourceDocumentState,
  sourceApplyRowReplacement,
  selectRenderDataset,
  selectHasPerLabelOverrides,
  selectBatchInputs,
  selectCanBatchExport,
  selectBatchPrintCount,
  selectRecordsPerPrint,
  selectPrintTarget,
  selectKeepExportMetadata,
  selectAppUpdateBusy,
  selectAppUpdateSettled,
  selectPrinterState,
  selectPrinterReading,
  selectPrinterObjects,
} from './labelStore.selectors';
import { clampPageIndex, currentObjects, selectEditorFrozen } from './labelStore.selectors';

type CanvasFlag = { [K in keyof CanvasSettings]: CanvasSettings[K] extends boolean ? K : never }[keyof CanvasSettings];

// Persisted canvasSettings replace the defaults wholesale, so a missing flag needs a backfill.
function backfillCanvasFlag(s: Record<string, unknown>, key: CanvasFlag, value: boolean): Record<string, unknown> {
  const cs = s.canvasSettings;
  if (!cs || typeof cs !== 'object' || key in cs) return s;
  return { ...s, canvasSettings: { ...(cs as Record<string, unknown>), [key]: value } };
}

export function migrateLegacy(persistedState: unknown, version: number): unknown {
  if (!persistedState || typeof persistedState !== 'object') return persistedState;
  let s = persistedState as Record<string, unknown>;

  // v0→v1: top-level objects array → pages
  if (version < 1 && Array.isArray(s.objects) && !Array.isArray(s.pages)) {
    s = { ...s, pages: [{ objects: s.objects }], currentPageIndex: 0 };
  }

  // v1→v2: viewRotation was added after version 1 shipped; patch it if absent.
  if (version < 2) {
    const cs = s.canvasSettings;
    if (cs && typeof cs === 'object' && !('viewRotation' in cs)) {
      s = { ...s, canvasSettings: { ...(cs as Record<string, unknown>), viewRotation: 0 } };
    }
  }

  // v2→v3: `circle` was folded into `ellipse` with `lockAspect:true`. Old
  // saves still carry `type:'circle'` with `props.diameter`; rewrite them so
  // the rest of the app only ever sees the unified ellipse shape.
  if (version < 3) {
    s = { ...s, pages: migrateCirclesInPages(s.pages) };
  }

  // v3→v4: canvasSettings.dataRenderMode added for the schema/preview toggle.
  // Default to 'preview' so existing sessions keep showing data-substituted
  // canvas exactly as before.
  if (version < 4) {
    const cs = s.canvasSettings;
    if (cs && typeof cs === 'object' && !('dataRenderMode' in cs)) {
      s = { ...s, canvasSettings: { ...(cs as Record<string, unknown>), dataRenderMode: 'preview' } };
    }
  }

  // v4→v5: Setup-Script fields move out of labelConfig into a new
  // printerProfile slice (see PrinterProfile.ts). Extract any of the
  // 14 profile fields that lived on `label`, hoist them onto a fresh
  // `printerProfile`, and strip them from the label so the per-label
  // config no longer carries per-installation state.
  if (version < 5) {
    const label = s.label;
    if (label && typeof label === 'object') {
      const profileFields = new Set<string>(PRINTER_PROFILE_FIELDS);
      const profile: Record<string, unknown> = {};
      const nextLabel: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(label as Record<string, unknown>)) {
        if (profileFields.has(k)) profile[k] = v;
        else nextLabel[k] = v;
      }
      s = { ...s, label: nextLabel, printerProfile: profile };
    }
  }

  // Invariant: rehydrated state must carry `printerProfile`, else
  // every `s.printerProfile.foo` selector throws. Later migrations
  // assume this shape and don't re-seed it.
  if (!('printerProfile' in (s as Record<string, unknown>))) {
    s = { ...s, printerProfile: {} };
  }

  // v5→v6: gs1databar props.moduleWidth → props.magnification.
  if (version < 6) {
    visitLeavesInPages(s.pages, migrateGs1DatabarLeaf);
  }

  // v6→v7: ^MA/^MI type codes corrected to match spec (R/C instead of
  // H/R). The legacy 'H' meant "head cleaning"; the spec letter is 'C'.
  // 'R' (replacement) was already correct.
  if (version < 7) {
    const pp = (s as Record<string, unknown>).printerProfile;
    if (pp && typeof pp === 'object') {
      s = { ...s, printerProfile: migrateMaintenanceTypeCodes(pp as Record<string, unknown>) };
    }
  }

  // v7→v8: scrub the path-less font bindings.
  if (version < 8) {
    const label = s.label;
    if (label && typeof label === 'object') {
      const l = label as Record<string, unknown>;
      if (Array.isArray(l.customFonts)) {
        s = {
          ...s,
          label: {
            ...l,
            customFonts: dropLegacyFontBindings(l.customFonts as CustomFontMapping[]),
          },
        };
      }
    }
  }

  // v8→v9: paletteRows replaced the old paletteFavorites and gained a stable
  // `id` (the sortable/reorder key). Saves from before the field rehydrate with
  // id=undefined, collapsing every sortable id to `palrow-undefined`, so dnd-kit
  // keeps only the last row. Drop the dead favorites key and backfill ids,
  // guaranteeing uniqueness so the fallback can't recreate the collision.
  if (version < 9) {
    if ('paletteFavorites' in s) {
      s = { ...s };
      delete (s as Record<string, unknown>).paletteFavorites;
    }
    if (Array.isArray(s.paletteRows)) {
      const seen = new Set<string>();
      s = {
        ...s,
        paletteRows: (s.paletteRows as unknown[]).map((r, i) => {
          const row = r && typeof r === 'object' ? (r as Record<string, unknown>) : {};
          const type = typeof row.type === 'string' ? row.type : 'text';
          let id = typeof row.id === 'string' && row.id ? row.id : '';
          if (!id || seen.has(id)) {
            let n = i;
            do {
              id = `${type}-${n++}`;
            } while (seen.has(id));
          }
          seen.add(id);
          return { ...row, id };
        }),
      };
    }
  }

  // v9→v10: reverse text dropped its synthesized self-background ^GB for a
  // spec-true ^FR knockout. Give every legacy reverse text a real black box
  // behind it so the white-on-black look survives the model change.
  if (version < 10 && Array.isArray((s as Record<string, unknown>).pages)) {
    const label = (s as Record<string, unknown>).label as
      | Pick<LabelConfig, 'customFonts' | 'defaultFontId'>
      | undefined;
    s = {
      ...s,
      pages: ((s as Record<string, unknown>).pages as unknown[]).map((pg) => {
        const p = pg && typeof pg === 'object' ? (pg as Record<string, unknown>) : {};
        if (!Array.isArray(p.objects)) return p;
        const objects = p.objects as LabelObject[];
        const next: Record<string, unknown> = {
          ...p,
          objects: insertReverseBackingBoxes(objects, label),
        };
        if (pageNeedsReverseBacking(objects, label)) delete next.overlay;
        return next;
      }),
    };
  }

  // v10→v11: the standalone `serial` object type became a text field mode
  // (props.serial). Rewrite persisted serial objects, or they rehydrate with a
  // type that has no registry entry and silently render/emit nothing. Mirrors
  // designFile.migrateSerialToTextMode for the live localStorage session. Also
  // remap the palette variant id `serial` → `text-serial`, else that saved row
  // no longer resolves (resolveAddable returns null) and vanishes from the list.
  if (version < 11) {
    s = { ...s, pages: migrateSerialTypeInPages(s.pages) };
    if (Array.isArray(s.paletteRows)) {
      s = {
        ...s,
        paletteRows: (s.paletteRows as unknown[]).map((r) =>
          r && typeof r === "object" && (r as { variant?: unknown }).variant === "serial"
            ? { ...(r as object), variant: "text-serial" }
            : r,
        ),
      };
    }
  }

  // v11→v12: single-bind `variableId` dissolved into the content model. A field
  // bound to a variable becomes content === «name» (classifies as single-bind on
  // emit, byte-identical), and the variableId field is dropped. Overlays are kept:
  // the captured bytes don't change, and the overlay doesn't key on variableId.
  if (version < 12 && Array.isArray(s.pages)) {
    const vars = Array.isArray(s.variables)
      ? (s.variables as { id?: unknown; name?: unknown; fnNumber?: unknown }[])
      : [];
    // Resolve the unique, marker-safe name PER ID first (renames the variables),
    // so duplicate legacy names don't collapse two ids onto one marker.
    const nameById = safeUniqueNameById(vars);
    s = { ...s, pages: migrateSingleBindInPages(s.pages, nameById) };
  }

  // v12→v13: the favorites palette dropped the curated-type/variant/fixed row
  // model for a flat one-object-per-row list. A row's `variant` already was an
  // AddableEntry id, so it becomes `entryId`; `type`/`fixed` are dropped. The
  // view key `'list'` (which was the favorites tab) is renamed to `'favorites'`.
  if (version < 13) {
    if (Array.isArray(s.paletteRows)) {
      // entryId is unique per favorites list now (a row is pinned or not), so
      // collapse legacy duplicates: the old model allowed two rows of one
      // variant, which would otherwise both vanish on a single star-unpin.
      const seen = new Set<string>();
      s = {
        ...s,
        paletteRows: (s.paletteRows as unknown[]).flatMap((r) => {
          const row = r && typeof r === 'object' ? (r as Record<string, unknown>) : {};
          const id = typeof row.id === 'string' ? row.id : '';
          const entryId =
            typeof row.entryId === 'string'
              ? row.entryId
              : typeof row.variant === 'string'
                ? row.variant
                : '';
          if (!id || !entryId || seen.has(entryId)) return [];
          seen.add(entryId);
          return [{ id, entryId }];
        }),
      };
    }
    if (s.paletteView === 'list') s = { ...s, paletteView: 'favorites' };
  }

  // v13→v14: canvasSettings.smartSnapEnabled added; default true so existing
  // sessions keep object snapping on (it was implicitly on whenever grid snap
  // was off). Without this patch the persisted canvasSettings (which replaces
  // the default wholesale) would rehydrate the flag as undefined → snap off.
  if (version < 14) {
    s = backfillCanvasFlag(s, 'smartSnapEnabled', true);
  }

  // v14→v15: dataset model generalised beyond CSV; persisted keys renamed
  // csvMapping → columnMapping and canvasSettings.csvRenderMode → dataRenderMode.
  if (version < 15) {
    if ('csvMapping' in s) {
      const { csvMapping, ...rest } = s;
      s = { ...rest, columnMapping: csvMapping };
    }
    const cs = s.canvasSettings;
    if (cs && typeof cs === 'object' && 'csvRenderMode' in cs) {
      const { csvRenderMode, ...restCs } = cs as Record<string, unknown>;
      s = { ...s, canvasSettings: { ...restCs, dataRenderMode: csvRenderMode } };
    }
  }

  // v15→v16: TLC39 props move to the real ^BT slots (w2/h2, wideRatio);
  // emit and canvas read the new shape unguarded.
  if (version < 16 && Array.isArray(s.pages)) {
    visitLeavesInPages(s.pages, fixTlc39SlotsLeaf);
  }

  // v17→v18: the same drive pin the .zpld lane applies at schema v6.
  if (version < 18 && Array.isArray(s.pages)) {
    visitLeavesInPages(s.pages, pinBareFontDriveLeaf);
  }

  // v18→v19: the print target moves from loose browser keys into the session. Persist writes the
  // merged state back only after a migration, so the takeover has to run here and not at slice init.
  if (version < 19 && !('printTarget' in s)) {
    s = { ...s, printTarget: readLegacyPrintTarget() };
  }

  // v19→v20: a persisted canvasSettings without the new flag needs a backfill.
  if (version < 20) {
    s = backfillCanvasFlag(s, 'selectionGuidesEnabled', true);
  }

  // v20→v21: a persisted print target without the server printer needs a backfill.
  if (version < 21) {
    const pt = s.printTarget;
    if (pt && typeof pt === 'object' && !('serverPrinter' in pt)) {
      s = { ...s, printTarget: { ...(pt as Record<string, unknown>), serverPrinter: '' } };
    }
  }

  // v24→v25: canvasSettings persisted before the flag existed get actionBarEnabled=true.
  if (version < 25) {
    s = backfillCanvasFlag(s, 'actionBarEnabled', true);
  }

  // Unconditional rather than version-gated: main-era sessions persist at the current
  // version but carry legacy overlays whose head ^JM or ^DF rode only in the bytes, so
  // a full regen would drop them. Latch both back the way a load does.
  if (Array.isArray(s.pages)) {
    const label = s.label as { jmDensity?: JmDensity; dpmm?: number } | undefined;
    reconstructLegacyHeads(s.pages as DesignFilePage[], label);
    recordLegacyReads(s.pages as DesignFilePage[], label?.dpmm);
  }

  // Unconditional like the head latch: marker-safe names and unique ^FN slots on every rehydrate.
  if (Array.isArray(s.variables) && Array.isArray(s.pages)) {
    const variables = s.variables as Variable[];
    const { pages, unplaced } = sanitiseLoadedVariables(variables, s.pages as Page[]);
    if (pages !== s.pages) s = { ...s, pages };
    // A session cannot be refused like a file: a variable left without a slot is removed the editor's way.
    if (unplaced.length > 0) {
      const mapping = (s.columnMapping as ColumnMapping | null | undefined) ?? null;
      const doc = removeVariables({ variables, pages, columnMapping: mapping }, new Set(unplaced.map((v) => v.id)));
      s = { ...s, variables: doc.variables, pages: doc.pages, ...(doc.columnMapping !== mapping ? { columnMapping: doc.columnMapping } : {}) };
    }
  }

  // A session closed during a source edit kept the index of a page only the shadow had.
  if (Array.isArray(s.pages) && s.pages.length > 0 && typeof s.currentPageIndex === 'number') {
    s = { ...s, currentPageIndex: clampPageIndex(s.currentPageIndex, s.pages.length) };
  }

  // A legacy snapshot that breaks the schema would crash the slice's safeParse on the next patch.
  const profile = (s as Record<string, unknown>).printerProfile;
  if (profile && typeof profile === 'object') {
    s = { ...s, printerProfile: repairPrinterProfile(profile as Record<string, unknown>) };
  }

  return s;
}

function migrateMaintenanceTypeCodes(pp: Record<string, unknown>): Record<string, unknown> {
  const out = { ...pp };
  const remap = (obj: unknown): unknown => {
    if (!obj || typeof obj !== 'object') return obj;
    const o = obj as Record<string, unknown>;
    if (o.type === 'H') return { ...o, type: 'C' };
    return obj;
  };
  if (out.maintenanceAlert) out.maintenanceAlert = remap(out.maintenanceAlert);
  if (out.maintenanceMessage) out.maintenanceMessage = remap(out.maintenanceMessage);
  return out;
}

function migrateSerialTypeInPages(pages: unknown): unknown {
  visitLeavesInPages(pages, foldSerialLeaf);
  return pages;
}

function migrateSingleBindInPages(
  pages: unknown,
  nameById: ReadonlyMap<string, string>,
): unknown {
  visitLeavesInPages(pages, (leaf) => bindSingleMarkerLeaf(leaf, nameById));
  return pages;
}

function migrateCirclesInPages(pages: unknown): unknown {
  if (!Array.isArray(pages)) return pages;
  return pages.map((page) => {
    if (!page || typeof page !== 'object') return page;
    const p = page as { objects?: unknown };
    if (!Array.isArray(p.objects)) return page;
    return { ...p, objects: p.objects.map(migrateCircleObject) };
  });
}

function migrateCircleObject(obj: unknown): unknown {
  if (!obj || typeof obj !== 'object') return obj;
  const o = obj as { type?: unknown; props?: unknown; children?: unknown };
  if (Array.isArray(o.children)) {
    return { ...o, children: o.children.map(migrateCircleObject) };
  }
  if (o.type !== 'circle' || !o.props || typeof o.props !== 'object') return obj;
  const cp = o.props as { diameter?: number; thickness?: number; filled?: boolean; color?: 'B' | 'W' };
  const d = typeof cp.diameter === 'number' ? cp.diameter : 100;
  return {
    ...o,
    type: 'ellipse',
    props: {
      width: d,
      height: d,
      thickness: typeof cp.thickness === 'number' ? cp.thickness : 3,
      filled: cp.filled === true,
      color: cp.color === 'W' ? 'W' : 'B',
      lockAspect: true,
    },
  };
}

/** localStorage persist subset. `thirdParty` is intentionally OUT: the
 *  build-time env (VITE_THIRD_PARTY_*) is the single source of truth. */
export const persistPartialize = (state: LabelState) => ({
  label: state.label,
  printerProfile: state.printerProfile,
  printTarget: state.printTarget,
  pages: state.pages,
  currentPageIndex: state.currentPageIndex,
  locale: state.locale,
  theme: state.theme,
  labelaryNoticeAcknowledged: state.labelaryNoticeAcknowledged,
  labelaryHost: state.labelaryHost,
  previewProvider: state.previewProvider,
  canvasSettings: state.canvasSettings,
  rulerGuides: state.rulerGuides,
  paletteRows: state.paletteRows,
  paletteView: state.paletteView,
  showZplCommands: state.showZplCommands,
  keepExportMetadata: state.keepExportMetadata,
  placeholderPattern: state.placeholderPattern,
  mcpServerEnabled: state.mcpServerEnabled,
  mcpServerPort: state.mcpServerPort,
  variables: state.variables,
  columnMapping: state.columnMapping,
  dataSourceRef: state.dataSourceRef,
  dbProfiles: state.dbProfiles,
});

/** zundo undo-timeline subset; narrower than persist. currentPageIndex rides
 *  the snapshot so undo/redo keep it in range when the page count changes, but
 *  it is excluded from change-detection (see TEMPORAL_VIEW_KEYS) so plain page
 *  navigation is not itself an undoable step. */
export const temporalPartialize = (state: LabelState) => ({
  label: state.label,
  printerProfile: state.printerProfile,
  pages: state.pages,
  currentPageIndex: state.currentPageIndex,
  variables: state.variables,
  columnMapping: state.columnMapping,
  // dataSourceRef is deliberately NOT temporal: it pairs with the (equally
  // non-temporal) dataset, and an undo must not silently drop the saved DB
  // link while the fetched rows stay on the canvas.
});

type TemporalSlice = ReturnType<typeof temporalPartialize>;

/** Partialized fields that are restored with a snapshot but do not, on their
 *  own, constitute a new undoable step. Switching the active page is view
 *  state, not a document edit. */
const TEMPORAL_VIEW_KEYS = new Set<keyof TemporalSlice>(["currentPageIndex"]);

/** zundo records on every set() unless equality reports the tracked slice
 *  unchanged. The store is identity-preserving, so a shallow ref-compare
 *  suppresses phantom history entries from selection-only (or other
 *  non-document) sets that leave the partialized fields untouched. Keys are
 *  read from `partialize` itself (minus the view-only ones) so a new tracked
 *  field is change-triggering by default and can never be silently dropped. */
const temporalEquality = (a: TemporalSlice, b: TemporalSlice) =>
  (Object.keys(a) as (keyof TemporalSlice)[]).every(
    (k) => TEMPORAL_VIEW_KEYS.has(k) || a[k] === b[k],
  );

export const useLabelStore = create<LabelState>()(
  temporal(
    dirtyTracking(
    persist(
    (set, get, store) => ({
      ...createObjectSlice(set, get, store),
      ...createPrinterProfileSlice(set, get, store),
      ...createPrintTargetSlice(set, get, store),
      ...createUiSlice(set, get, store),
      ...createSelectionSlice(set, get, store),
      ...createPreviewSlice(set, get, store),
      ...createPrinterStateSlice(set, get, store),
      ...createPrinterObjectsSlice(set, get, store),
      ...createDataSlice(set, get, store),
      ...createDbSlice(set, get, store),
      ...createVariablesSlice(set, get, store),
      ...createLabelConfigSlice(set, get, store),
      ...createAppUpdateSlice(set, get, store),
      ...createFeedbackSlice(set, get, store),
      ...createLifecycleSlice(set, get, store),
      ...createSourceEditSlice(set, get, store),
      ...createRestoreSlice(set, get, store),
      ...createAgentEditSlice(set, get, store),
    }),
    {
      name: 'zpl-designer-session',
      // Bumped for every rehydrate repair: persist runs migrate only on a version change.
      version: 25,
      migrate: (persistedState, version) => migrateLegacy(persistedState, version) as LabelState,
      storage: createJSONStorage(sessionCopyStorage),
      partialize: persistPartialize,
      skipHydration: true,
    }
    )
    ),
    {
      limit: 100,
      partialize: temporalPartialize,
      equality: temporalEquality,
    }
  )
);

// During create() the wrappers' get() is still undefined, so persist's own hydration threw inside the undo and
// dirty wrappers and never wrote a migration back. Hydrating here lands in a finished store.
void useLabelStore.persist.rehydrate();
// The hydrating set is not an undo step.
useLabelStore.temporal.getState().clear();

// First-deselect latch for pristineEmptyIds: one subscription instead of a
// prune in each of the dozen actions that write selectedIds. Dropping out of
// the selection once ends the untouched-field grace for good.
useLabelStore.subscribe((state, prev) => {
  if (state.selectedIds === prev.selectedIds || state.pristineEmptyIds.length === 0) return;
  const sel = new Set(state.selectedIds);
  const next = state.pristineEmptyIds.filter((id) => sel.has(id));
  if (next.length !== state.pristineEmptyIds.length) {
    useLabelStore.setState({ pristineEmptyIds: next });
  }
});

// The selection is not part of an undo step, so every writer that drops its objects prunes it here.
useLabelStore.subscribe((state, prev) => {
  if (state.pages === prev.pages || state.selectedIds.length === 0) return;
  const objects = currentObjects(state);
  const kept = state.selectedIds.filter((id) => findObjectById(objects, id) !== undefined);
  if (kept.length !== state.selectedIds.length) useLabelStore.setState({ selectedIds: kept });
});

export const useCurrentObjects = () => useLabelStore(currentObjects);

/** Non-reactive sibling of `useCurrentObjects` for use inside event handlers
 *  and callbacks where a one-time read is wanted. */
export const getCurrentObjects = (): LabelObject[] =>
  currentObjects(useLabelStore.getState());

// Wraps zundo so undo/redo become no-ops while the editor is frozen;
// `canUndo`/`canRedo` still reflect real history for button state.
const noopHistoryAction = () => {
  /* editor frozen */
};
/** zundo mutates pastStates and futureStates in place, so only the snapshots are stable keys. */
const historyUsage = new WeakMap<object, Usage>();

function usageOfSnapshot(snapshot: Partial<LabelState>): Usage {
  const cached = historyUsage.get(snapshot);
  if (cached) return cached;
  // A step's setupFonts entry may outlive the bytes, since the stored fonts tab flags it as missing.
  const usage = documentUsage(snapshot.pages ?? [], snapshot.label ?? {});
  historyUsage.set(snapshot, usage);
  return usage;
}

const replacedUsage = new WeakMap<ReplacedDesign, Usage>();

/** The slot holds serialized text, so its claim is parsed once per slot. */
function usageOfReplaced(slot: ReplacedDesign): Usage {
  const cached = replacedUsage.get(slot);
  if (cached) return cached;
  const usage = usageOfDesignText(slot.text);
  replacedUsage.set(slot, usage);
  return usage;
}

function useOwners(): { live: LiveUsage; history: Usage[] } {
  const { pastStates, futureStates } = useHistory();
  const history = [...pastStates, ...futureStates].map(usageOfSnapshot);
  const pages = useLabelStore((s) => s.pages);
  const label = useLabelStore((s) => s.label);
  const printerProfile = useLabelStore((s) => s.printerProfile);
  const clipboard = useLabelStore((s) => s.clipboard);
  const replaced = useLabelStore((s) => s.replacedDesign);
  const live = liveUsage({
    document: documentUsage(pages, label),
    profile: printerProfile,
    history,
    restore: replaced ? usageOfReplaced(replaced) : undefined,
    clipboard: documentUsage([{ objects: clipboard }], {}),
  });
  return { live, history };
}

export type DeleteBlock = BlockingOwner | 'frozen';

/** Deleting prunes undo steps, so a frozen editor blocks it. */
export const useFileDeletability = (): ((kind: keyof Usage, key: string) => { blockedBy: DeleteBlock | undefined; historySteps: number }) => {
  const { live, history } = useOwners();
  const frozen = useLabelStore(selectEditorFrozen);
  return (kind, key) => {
    const found = fileDeletability(live, history, kind, key);
    return { ...found, blockedBy: found.blockedBy ?? (frozen ? 'frozen' : undefined) };
  };
};

/** A kept step would restore a reference to a file that is gone. */
export function forgetHistoryUsing(kind: keyof Usage, key: string): number {
  const { pastStates, futureStates } = useLabelStore.temporal.getState();
  const keeps = (snapshot: Partial<LabelState>) => !usageOfSnapshot(snapshot)[kind].has(key);
  const past = pastStates.filter(keeps);
  const future = futureStates.filter(keeps);
  const dropped = pastStates.length - past.length + futureStates.length - future.length;
  if (dropped > 0) useLabelStore.temporal.setState({ pastStates: past, futureStates: future });
  return dropped;
}

export const useHistory = () => {
  const history = useStore(useLabelStore.temporal);
  const locked = useLabelStore(selectEditorFrozen);
  if (!locked) return history;
  return { ...history, undo: noopHistoryAction, redo: noopHistoryAction };
};
