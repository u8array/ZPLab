import type { StateCreator } from 'zustand';
import { DEFAULT_PRINT_TARGET, queryChannel, queryKeyFor, type PrintTarget } from '../../lib/printTarget';
import type { LabelState } from '../labelStore';
import { selectEffectivePreviewProvider } from '../labelStore.selectors';

export interface PrintTargetSlice {
  /** Per installation like the renderer choice, so it rides the session and never the undo history or a design file. */
  printTarget: PrintTarget;
  setPrintTarget: (patch: Partial<PrintTarget>) => void;
}

/** The provider that draws the preview, and for the printer every device that may answer. */
const previewSource = (state: LabelState): string => {
  const provider = selectEffectivePreviewProvider(state);
  if (provider !== 'printer') return provider;
  const { printTarget } = state;
  // A render from the network printer stands in for a USB device that is gone.
  const standIn = queryChannel(printTarget) === 'usb' ? queryKeyFor(printTarget, 'network') : '';
  return `printer ${queryKeyFor(printTarget)} ${standIn}`;
};

export const createPrintTargetSlice: StateCreator<LabelState, [], [], PrintTargetSlice> = (set, get) => ({
  printTarget: DEFAULT_PRINT_TARGET,
  setPrintTarget: (patch) => {
    const before = previewSource(get());
    set((state) => ({ printTarget: { ...state.printTarget, ...patch } }));
    // A render from the earlier source is dropped once the source changes.
    if (previewSource(get()) !== before) get().exitPreviewMode();
  },
});
