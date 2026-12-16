import { zplForExport } from "@zplab/core/lib/zplLabelMeta";
import { useLabelStore, selectKeepExportMetadata } from "../store/labelStore";

/** Applies the stored metadata setting to ZPL the caller already holds. */
export function finishZplExport(zpl: string): string {
  return zplForExport(zpl, selectKeepExportMetadata(useLabelStore.getState()));
}
