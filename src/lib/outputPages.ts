import { selectBatchInputs, type LabelState } from "../store/labelStore";
import type { OutputRoute } from "./outputChoice";

/** A batch, a PNG and the system print write the current page only. A PDF of the design writes the document. */
export function writesCurrentPageOnly(s: LabelState, route: OutputRoute): boolean {
  if (route.kind === "print") return route.way === "system" || selectBatchInputs(s) !== null;
  return route.format === "png" || route.scope === "batch";
}
