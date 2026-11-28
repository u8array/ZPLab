import { isValidVariablePrompt, sanitiseVariableSlots, type Variable } from "../types/Variable";
import { sanitiseVariableNames } from "./objectTree";
import { dropPageOverlays } from "./pageOverlay";

/** The variable invariants every loader restores: marker-safe unique names, unique ^FN slots
 *  and a prompt ^FN can carry. Run after reconstructLegacyHeads, which reads the overlays for
 *  the ^JM latch that a slot move here drops. */
export function sanitiseLoadedVariables<P extends { overlay?: unknown }>(
  variables: { name?: unknown; fnNumber?: unknown; prompt?: unknown }[],
  pages: P[],
): { pages: P[]; unplaced: Variable[] } {
  sanitiseVariableNames(variables, pages);
  for (const v of variables) if (typeof v.prompt !== "string" || !isValidVariablePrompt(v.prompt)) delete v.prompt;
  const { moved, unplaced } = sanitiseVariableSlots(variables);
  return { pages: moved.length > 0 ? dropPageOverlays(pages) : pages, unplaced: unplaced as Variable[] };
}
