import { valueFindings } from "@zplab/core/lib/valueFindings";
import { askedByZplJob, askedVariables } from "@zplab/core/lib/printValues";
import { buildActiveRow, clockCtxFromLabel } from "@zplab/core/lib/variableBinding";
import { fieldVariableRefs, findingsByVariable } from "@zplab/core/lib/variableField";
import { recallOnlyPath } from "@zplab/core/lib/storedFormat";
import { storedFormatSlotLeaves } from "@zplab/core/lib/zplGenerator";
import type { PreflightFinding } from "@zplab/core/lib/preflight";
import type { LeafObject } from "@zplab/core/registry";
import { exportableLeaves, pageLabelConfig } from "@zplab/core/types/Group";
import { effectiveDpmm } from "@zplab/core/types/LabelConfig";
import { baseVariableOf, type Variable } from "@zplab/core/types/Variable";
import { printedRow, reachedRow } from "@zplab/core/lib/repeatCopies";
import { labelsReached } from "@zplab/core/lib/labelsAcross";
import { selectBatchInputs, type LabelState } from "../store/labelStore";
import type { PreviewProvider } from "../store/slices/uiSlice";
import { imageOf, sendsZpl, writesEveryRecord, type OutputRoute } from "./outputChoice";

/** An asked variable holding the value it prints, and the findings on that value. */
export interface PrintField {
  variable: Variable;
  findings: readonly PreflightFinding[];
}

/** Two findings read the same under a field when kind and detail match, whichever object raised them. */
export const sameFindingLine = (a: PreflightFinding, b: PreflightFinding): boolean => a.kind === b.kind && a.detail === b.detail;

/** The encoder's error for a resolved barcode at the page's density, null when it encodes. */
export type PrintEncoder = (resolved: LeafObject, dpmm: number) => string | null;

type Document = Pick<LabelState, "label" | "pages" | "currentPageIndex" | "variables" | "dataset" | "columnMapping">;

/** The fields the route asks for, each with the findings on its value. */
export function printFields(doc: Document, printed: readonly Variable[], route: OutputRoute, renderer: PreviewProvider, currentPageOnly: boolean, encode: PrintEncoder): PrintField[] {
  const { label, pages, variables, dataset, columnMapping } = doc;
  const written = currentPageOnly ? pages.slice(doc.currentPageIndex, doc.currentPageIndex + 1) : pages;
  // The design's variables decide which slots are asked.
  const asked = sendsZpl(route)
    ? askedByZplJob(variables, written, label, dataset, columnMapping)
    : askedVariables(variables, written, dataset, columnMapping);
  if (asked.length === 0) return [];
  const askedIds = new Set(asked.map((v) => v.id));
  const found = new Map<string, PreflightFinding[]>();
  const read = new Set<string>();
  const batch = selectBatchInputs(doc);
  for (const page of written) {
    const pageLabel = pageLabelConfig(label, page);
    const dpmm = effectiveDpmm(pageLabel);
    // Only the slots of the format the printer holds take a typed value.
    const reached = sendsZpl(route) && recallOnlyPath(pageLabel) !== undefined ? new Set(storedFormatSlotLeaves(pageLabel, page.objects, variables).map((leaf) => leaf.id)) : null;
    const active = buildActiveRow(dataset, columnMapping, pageLabel);
    // Every label of a row prints its own record, and a job of fewer records than labels reaches only as many.
    const print = writesEveryRecord(route) ? batch && { records: batch.dataset.rows } : active;
    const row = printedRow(page.objects, { label: pageLabel, variables: printed }, labelsReached(pageLabel, print));
    const leaves = exportableLeaves(row.objects).filter((leaf) => reached?.has(leaf.id) ?? true);
    const activeReach = labelsReached(pageLabel, active);
    const inActivePrint = activeReach === undefined ? null : new Set(exportableLeaves(reachedRow(row, pageLabel, activeReach).objects).map((leaf) => leaf.id));
    const previewed = inActivePrint ? leaves.filter((leaf) => inActivePrint.has(leaf.id)) : leaves;
    // Only a field of an asked variable shows a finding, so the encoder runs on that field alone.
    const shown = new Set(leaves.filter((leaf) => fieldVariableRefs(leaf, row.variables).some((v) => askedIds.has(baseVariableOf(v).id))).map((leaf) => leaf.id));
    for (const leaf of leaves) for (const v of fieldVariableRefs(leaf, row.variables)) read.add(baseVariableOf(v).id);
    const job = writesEveryRecord(route) && batch ? "batch" : "inline";
    const findings = valueFindings(leaves, leaves, previewed, { label: pageLabel, job, variables: row.variables, active, clock: clockCtxFromLabel(pageLabel), dataset, columnMapping, image: imageOf(route, renderer) }, (leaf, resolved) => ({
      error: shown.has(leaf.id) ? encode(resolved, dpmm) : null,
      approximated: false,
    }));
    // An output that sends no ZPL draws the resolved text, so the embedSlotEmpty finding does not apply.
    const raised = sendsZpl(route) ? findings : findings.filter((f) => f.kind !== "embedSlotEmpty");
    for (const [id, own] of findingsByVariable(raised, leaves, row.variables)) {
      const seen = found.get(id) ?? [];
      for (const f of own) if (!seen.some((known) => sameFindingLine(known, f))) seen.push(f);
      found.set(id, seen);
    }
  }
  return printed.filter((v) => askedIds.has(v.id) && read.has(v.id)).map((variable) => ({ variable, findings: found.get(variable.id) ?? [] }));
}
