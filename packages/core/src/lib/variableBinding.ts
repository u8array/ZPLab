import type { LabelObject } from "../types/Group";
import { baseVariableOf, bindingId, labelIndexOf, markerOf, recordsRead, type ColumnMapping, type PrintedVariable, type Variable } from "../types/Variable";
import { extractTemplateRefs, resolveTemplateMarkers } from "./fnTemplate";
import { printStart, recordsOfPrint, recordsPerPrint, type AcrossLabel } from "./labelsAcross";
import { channelDatesFrom, hasClockMarkers, resolveClockMarkers } from "./fcTemplate";
import { clockDatesThunk, resolveMarkerChain, type CtrlParity, type ClockResolveCtx } from "./markerResolve";

// Chain internals live in markerResolve (a leaf module): this module sits in
// the registry's own init chain (typedContent/preflight/variableField import
// it), so it must never import the registry back. Capability flags therefore
// arrive as caller params (see `ctrl` / `ctrlParityOf`).
export { clockCtxFromLabel, resolveContentPreview, type ClockResolveCtx, type CtrlParity } from "./markerResolve";

/** Read `props.content` if present and string-typed; one place for the
 *  unsafe cast that consumers walking heterogeneous trees share. */
export function getObjectStringContent(obj: LabelObject): string | undefined {
  const c = (obj as { props?: { content?: unknown } }).props?.content;
  return typeof c === "string" ? c : undefined;
}

/** `preview` = actual print value, `schema` = `«name»` placeholder. */
export type RenderMode = "preview" | "schema";

/** Empty dataset cells render as empty (no defaultValue fallback). */
export function resolveVariableValue(
  variable: PrintedVariable,
  active: ActiveRow | null,
  mode: RenderMode = "preview",
): string {
  if (mode === "schema") return markerOf(baseVariableOf(variable).name);
  return (active && boundCell(variable, active)) ?? variable.defaultValue;
}

/** The cell the variable's label reads, undefined where the variable is bound to no column. */
function boundCell(variable: Pick<PrintedVariable, "id" | "source">, active: ActiveRow): string | undefined {
  const idx = boundColumnIndex(variable, active, active.mapping);
  return idx === -1 ? undefined : active.records[labelIndexOf(variable)]?.[idx] ?? "";
}

export type VariableSource = "bound" | "orphan" | "default";

/** bound=header exists in the dataset, orphan=bound to missing header, default=unbound. */
export function getVariableSource(
  variable: Pick<PrintedVariable, "id" | "source">,
  dataset: { headers: readonly string[] } | null,
  columnMapping: ColumnMapping | null,
): VariableSource {
  const header = columnMapping?.bindings[bindingId(variable)];
  if (header === undefined) return "default";
  if (!dataset) return "default";
  return dataset.headers.includes(header) ? "bound" : "orphan";
}

/** False when: no dataset, schema mode, unbound, or orphan. */
export function shouldShowFallbackTint(
  variable: Pick<PrintedVariable, "id" | "source"> | undefined,
  dataset: { headers: readonly string[] } | null,
  columnMapping: ColumnMapping | null,
  mode: RenderMode,
): boolean {
  if (mode !== "preview") return false;
  if (!dataset) return false;
  if (!variable) return false;
  return getVariableSource(variable, dataset, columnMapping) !== "bound";
}

/** Recurse leaves through applyBindingToObject; preserves group structure. */
export function applyBindingToTree<T extends LabelObject>(
  objects: readonly T[],
  variables: readonly PrintedVariable[],
  active: ActiveRow | null,
  mode: RenderMode = "preview",
  /** Shared clock context so every leaf sees the same instant and the
   *  same label-level ^SO offsets. */
  clock?: ClockResolveCtx,
  /** Per-leaf control-byte emitter parity (`ctrlParityFor`); see
   *  applyBindingToObject. */
  ctrlParityOf?: (obj: LabelObject) => CtrlParity,
): T[] {
  // Lift once per tree so all leaves share one instant + offsets.
  const now = clock?.now ?? new Date();
  const dates = clock?.dates ?? channelDatesFrom(
    now,
    clock?.secondaryOffset,
    clock?.tertiaryOffset,
  );
  const shared: ClockResolveCtx = { dates };
  return objects.map((o) => {
    const asGroup = o as unknown as { type?: string; children?: readonly T[] };
    if (asGroup.type === "group" && Array.isArray(asGroup.children)) {
      const nextChildren = applyBindingToTree(asGroup.children, variables, active, mode, shared, ctrlParityOf);
      return { ...o, children: nextChildren } as T;
    }
    return applyBindingToObject(o, variables, active, mode, shared, ctrlParityOf?.(o) ?? "literal");
  });
}

/** The records one print of the page reads, by label: one each on a row of separate labels, one alone on any other page.
 *  A print the dataset does not fill holds fewer than the row has labels. */
export interface ActiveRow {
  headers: readonly string[];
  records: readonly (readonly string[])[];
  mapping: Pick<ColumnMapping, "bindings">;
}

/** Dataset column a variable is bound to, or -1 when unbound / the header is
 *  missing from the dataset. The one place for the binding→column lookup. */
export function boundColumnIndex(
  variable: Pick<PrintedVariable, "id" | "source">,
  dataset: { headers: readonly string[] } | null,
  columnMapping: Pick<ColumnMapping, "bindings"> | null,
): number {
  const header = columnMapping?.bindings[bindingId(variable)];
  if (header === undefined || !dataset) return -1;
  return dataset.headers.indexOf(header);
}

/** Print-time resolution of `raw` for a specific dataset row: clock markers via
 *  the primary clock at `now` (offsets shift real dates, never width or
 *  validity), variable markers via the row's bound cell (an empty cell prints
 *  empty) or the default when unbound / `rowIdx < 0`. Unknown markers stay
 *  literal. */
export function resolveForRow(
  raw: string,
  rowIdx: number,
  variables: readonly PrintedVariable[],
  dataset: { headers: readonly string[]; rows: readonly (readonly string[])[] } | null,
  columnMapping: ColumnMapping | null,
  now: Date = new Date(),
): string {
  let next = raw;
  if (hasClockMarkers(next)) {
    next = resolveClockMarkers(next, channelDatesFrom(now, undefined, undefined));
  }
  const byName = new Map(variables.map((v) => [v.name, v]));
  return resolveTemplateMarkers(next, (name) => {
    const v = byName.get(name);
    if (!v) return undefined;
    if (rowIdx >= 0 && dataset) {
      const col = boundColumnIndex(v, dataset, columnMapping);
      if (col >= 0) return dataset.rows[rowIdx]?.[col] ?? "";
    }
    return v.defaultValue;
  });
}

/** The indexes of the records the label at `labelIndex` prints. */
function recordsOnLabel(labelIndex: number, variables: readonly PrintedVariable[], dataset: { rows: readonly unknown[] }): number[] {
  const perPrint = recordsRead(variables);
  return dataset.rows.flatMap((_, index) => (index % perPrint === labelIndex ? [index] : []));
}

/** The indexes of the records the markers in `texts` read, on the label the highest of their variables sits. */
export function recordsReadBy(texts: readonly string[], variables: readonly PrintedVariable[], dataset: { rows: readonly unknown[] }): number[] {
  const names = new Set(texts.flatMap(extractTemplateRefs));
  const labelIndex = variables.reduce((highest, v) => (names.has(v.name) ? Math.max(highest, labelIndexOf(v)) : highest), 0);
  return recordsOnLabel(labelIndex, variables, dataset);
}

/** Every value a variable's marker can substitute at print time: its default
 *  plus, when bound, the cells of its dataset column in the records its label prints.
 *  `variables` are those of the print. One tested place for the column-lookup/row-walk that validation consumers share. */
export function variableSubstitutions(
  variable: PrintedVariable,
  variables: readonly PrintedVariable[],
  dataset: { headers: readonly string[]; rows: readonly (readonly string[])[] } | null,
  columnMapping: ColumnMapping | null,
): string[] {
  const out = [variable.defaultValue];
  const col = boundColumnIndex(variable, dataset, columnMapping);
  if (col === -1 || !dataset) return out;
  for (const index of recordsOnLabel(labelIndexOf(variable), variables, dataset)) {
    // An empty cell prints as empty (no default fallback), so it IS a
    // substitution; a short row's missing cell prints empty too.
    out.push(dataset.rows[index]?.[col] ?? "");
  }
  return out;
}

interface ActiveDataset {
  headers: readonly string[];
  rows: readonly (readonly string[])[];
  activeRowIndex: number;
}

/** The records of the print of `label` that reads the active one, null without dataset, mapping or active record. */
export function buildActiveRow(dataset: ActiveDataset | null, columnMapping: ColumnMapping | null, label: AcrossLabel): ActiveRow | null {
  if (!dataset || !columnMapping || !dataset.rows[dataset.activeRowIndex]) return null;
  const perPrint = recordsPerPrint(label);
  const records = recordsOfPrint(dataset.rows, printStart(dataset.activeRowIndex, perPrint), perPrint);
  return { headers: dataset.headers, records, mapping: columnMapping };
}

/** The active record alone, for a reader that shows the dataset and no print. */
export function buildActiveRecord(dataset: ActiveDataset | null, columnMapping: ColumnMapping | null): ActiveRow | null {
  const record = dataset?.rows[dataset.activeRowIndex];
  return dataset && columnMapping && record ? { headers: dataset.headers, records: [record], mapping: columnMapping } : null;
}

/** The bound cell of the active record, undefined where no record is active or the variable reads no present column.
 *  A present but empty cell yields "", and unlike resolveVariableValue no default is folded in, so editor hints pick their own. */
export function activeCellValue(
  variable: Pick<Variable, "id">,
  active: ActiveRow | null,
): string | undefined {
  return active ? boundCell(variable, active) : undefined;
}

/** Identity-preserving: returns same ref when unbound or unchanged. */
export function applyBindingToObject<T extends LabelObject>(
  obj: T,
  variables: readonly PrintedVariable[],
  active: ActiveRow | null = null,
  mode: RenderMode = "preview",
  /** Lazy-initialised inside the clock branch. */
  clock?: ClockResolveCtx,
  /** Emitter parity for control bytes (`ctrlParityFor(obj)`); default keeps a
   *  chip literal, matching export on incapable types. */
  ctrl: CtrlParity = "literal",
): T {
  const content = getObjectStringContent(obj);
  if (content === undefined) return obj;

  // Content is the only source: `«name»` markers (single known marker is the
  // derived single-bind, others are templates) resolve to the variable value,
  // exactly as `fdFieldFor`/`classifyField` decide on export, so preview and
  // export can never diverge. Clock/control resolve in preview mode only
  // (export emits ^FC / ^FH itself).
  const byName = new Map(variables.map((v) => [v.name, v]));
  const next = resolveMarkerChain(
    content,
    (name) => {
      const v = byName.get(name);
      return v ? resolveVariableValue(v, active, mode) : undefined;
    },
    mode === "preview" ? clockDatesThunk(clock) : null,
    ctrl,
  );
  if (next === content) return obj;
  const props = (obj as { props: object }).props;
  return {
    ...obj,
    props: { ...props, content: next },
  } as unknown as T;
}

/** A record keyed by variable id, moved to the variables that hold the same ^FN slots. `lost` counts the entries whose variable or slot is gone. */
export function remapRecordByFn<T>(
  prevVariables: readonly Variable[],
  record: Readonly<Record<string, T>>,
  nextVariables: readonly Variable[],
): { record: Record<string, T>; lost: number } {
  const prevById = new Map(prevVariables.map((v) => [v.id, v]));
  const nextByFn = new Map(nextVariables.map((v) => [v.fnNumber, v]));
  const next: Record<string, T> = {};
  let lost = 0;
  for (const [varId, entry] of Object.entries(record)) {
    const fn = prevById.get(varId)?.fnNumber;
    const nextVar = fn === undefined ? undefined : nextByFn.get(fn);
    if (nextVar) next[nextVar.id] = entry;
    else lost++;
  }
  return { record: next, lost };
}

/** Bindings survive a source apply by the same ^FN-slot key as
 *  `variablesRenamed` in editorStateDiff; a renumbered slot loses its
 *  binding, and the diff says so. */
export function remapBindingsByFn(
  prevVariables: readonly Variable[],
  mapping: ColumnMapping | null,
  nextVariables: readonly Variable[],
): { mapping: ColumnMapping | null; lost: number } {
  if (!mapping) return { mapping: null, lost: 0 };
  const { record: bindings, lost } = remapRecordByFn(prevVariables, mapping.bindings, nextVariables);
  return { mapping: { ...mapping, bindings }, lost };
}
