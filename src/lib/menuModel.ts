import type { Translations } from '../locales';
import { anyProducible, type OutputFacts } from './outputChoice';
import { formatTemplate } from './formatTemplate';

/**
 * Platform-neutral application menu model. The File section is the shared
 * source both surfaces render (web DOM dropdown + desktop native menu), so its
 * items/order/labels/gating cannot drift. Edit and Help are consumed ONLY by
 * the desktop native menu; on web, undo/redo and GitHub are bespoke header
 * controls, so an item added to model.edit or model.help shows on desktop only.
 */

export type MenuItemId =
  | 'new'
  | 'addPage'
  | 'importZpl'
  | 'settings'
  | 'exportZpl'
  | 'exportBatch'
  | 'exportPlaceholders'
  | 'openDesign'
  | 'saveDesign'
  | 'importCsv'
  | 'connectData'
  | 'output'
  | 'undo'
  | 'redo'
  | 'github'
  | 'quit';

export interface MenuItemModel {
  id: MenuItemId;
  label: string;
  enabled: boolean;
}

/** Items within a section render adjacent; sections separate with a rule. */
export type MenuSection = MenuItemModel[];

export interface MenuModel {
  file: MenuSection[];
  edit: MenuSection[];
  help: MenuSection[];
}

/** Submenu titles for the native menu. `quit` labels the macOS app-submenu
 *  Quit item; on Windows/Linux quit is a File item and this is unused. */
export interface SubmenuLabels {
  file: string;
  edit: string;
  help: string;
  quit: string;
}

/** The undo timeline projected for the desktop Edit>History submenu. Lives
 *  here (not in the hook) so the pure signature/window helpers can depend on
 *  it without a lib->hooks cycle. `index` is the absolute timeline index. */
export interface HistorySubmenu {
  label: string;
  clearLabel: string;
  canClear: boolean;
  items: { index: number; label: string; current: boolean; enabled: boolean }[];
}

/** `OutputFacts` plus what only a menu asks. */
export interface MenuFlags extends OutputFacts {
  /** True under a preview and under a source session, where the editor is frozen. */
  editorFrozen: boolean;
  /** Desktop routes every data source through the connect-data wizard (one File
   *  entry); web keeps the direct CSV import as its only supported source. */
  connectDataWizard: boolean;
  canUndo: boolean;
  canRedo: boolean;
  /** Desktop convention only; a browser tab has no app-quit. */
  includeQuit: boolean;
}

export function buildMenuModel(t: Translations, f: MenuFlags): MenuModel {
  const live = !f.sourceEditing;
  const file: MenuSection[] = [
    [
      { id: 'new', label: t.app.newDesign, enabled: live },
      { id: 'addPage', label: t.app.addPage, enabled: !f.editorFrozen },
    ],
    [{ id: 'importZpl', label: t.app.importZpl, enabled: live }],
    [
      { id: 'settings', label: t.printerSettings.open, enabled: true },
      { id: 'exportZpl', label: t.app.exportZpl, enabled: f.documentEmits && live },
      ...(f.canBatchExport
        ? [{
            id: 'exportBatch' as const,
            label: formatTemplate(t.app.exportBatchZplFmt, { n: String(f.batchRowCount) }),
            enabled: f.hasObjects && live,
          }]
        : []),
      { id: 'exportPlaceholders', label: t.app.exportPlaceholders, enabled: f.documentEmits && live },
      // The dialog carries the file exports too, so the menu names the one door to all of them.
      { id: 'output', label: t.zebraPrint.outputHeading, enabled: anyProducible(f) },
    ],
    [
      { id: 'openDesign', label: t.app.openDesign, enabled: live },
      { id: 'saveDesign', label: t.app.saveDesign, enabled: f.documentEmits && live },
      f.connectDataWizard
        ? { id: 'connectData' as const, label: t.connectData.title, enabled: live }
        : { id: 'importCsv' as const, label: t.app.importCsvData, enabled: live },
    ],
    ...(f.includeQuit
      ? [[{ id: 'quit' as const, label: t.app.quitMenu, enabled: true }]]
      : []),
  ];
  const edit: MenuSection[] = [
    [
      { id: 'undo', label: t.app.undo, enabled: f.canUndo },
      { id: 'redo', label: t.app.redo, enabled: f.canRedo },
    ],
  ];
  const help: MenuSection[] = [[{ id: 'github', label: 'GitHub', enabled: true }]];
  return { file, edit, help };
}
