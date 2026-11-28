import { selectBatchInputs, selectEffectivePreviewProvider, type LabelState } from "../store/labelStore";
import type { OutputRoute } from "./outputChoice";

/** A batch and every drawn image cover the current page only. A PDF covers the document unless no renderer is set. */
export function writesCurrentPageOnly(s: LabelState, route: OutputRoute): boolean {
  if (route.kind === "print") return route.way === "system" || selectBatchInputs(s) !== null;
  return route.format === "png" || route.scope === "batch" || selectEffectivePreviewProvider(s) === "none";
}
