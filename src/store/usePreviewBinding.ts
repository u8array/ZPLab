import { useLabelStore, selectRenderVariables, selectRenderPrintVariables, selectRenderPageLabel, selectRenderColumnMapping, selectRenderDataset } from "./labelStore";
import { variablesOnRow } from "@zplab/core/lib/labelsAcross";
import {
  buildActiveRow,
  clockCtxFromLabel,
  resolveContentPreview,
  type ActiveRow,
  type ClockResolveCtx,
} from "@zplab/core/lib/variableBinding";
import type { PrintedVariable, Variable } from "@zplab/core/types/Variable";

export interface PreviewBinding {
  /** The variables a print of the page holds, with any typed value. */
  variables: readonly PrintedVariable[];
  designVariables: readonly Variable[];
  /** The records the print holding the active one reads, or null without a dataset/mapping. */
  active: ActiveRow | null;
  /** Label-level ^SO2/^SO3 clock offsets. */
  clock: ClockResolveCtx;
  /** Content string -> its builder-preview substitution: variable DEFAULTS +
   *  label clock, explicitly NO dataset row (the builders' validation semantics).
   *  Named to keep it from being mistaken for an `active`-aware resolver. */
  resolveDefaults: (content: string, opts?: { resolveCtrl?: boolean }) => string;
}

/** The one seam for "what would this print": every preview consumer (builders,
 *  canvas, preflight) derives the same binding context from the store here
 *  instead of assembling variables/dataset/clock ad hoc per call site. */
export function usePreviewBinding(): PreviewBinding {
  const designVariables = useLabelStore(selectRenderVariables);
  const typedVariables = useLabelStore(selectRenderPrintVariables);
  const dataset = useLabelStore(selectRenderDataset);
  const columnMapping = useLabelStore(selectRenderColumnMapping);
  const label = useLabelStore(selectRenderPageLabel);
  const variables = variablesOnRow(label, typedVariables);
  const active = buildActiveRow(dataset, columnMapping, label);
  const clock = clockCtxFromLabel(label);
  return {
    variables,
    designVariables,
    active,
    clock,
    resolveDefaults: (content, opts) => resolveContentPreview(content, designVariables, clock, opts),
  };
}
