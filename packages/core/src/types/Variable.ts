import { z } from "zod";
import { CLOCK_BODY_RE } from "./clockMarker";
import { CTRL_BODY_RE } from "./controlKey";
import { markedForLabel, unmarked } from "./LabelMark";
import { LABELS_ACROSS_MAX } from "./LabelConfig";

/** The slots a variable of a design may take, the classic ZPL ^FN bounds. */
export const FN_NUMBER_MIN = 1;
export const FN_NUMBER_MAX = 99;
/** The last slot ^FN takes, spec p.200. */
const FN_SOURCE_MAX = 9999;

export const variableSchema = z.object({
  id: z.string(),
  name: z.string(),
  fnNumber: z.number().int().min(FN_NUMBER_MIN).max(FN_NUMBER_MAX),
  defaultValue: z.string(),
  comment: z.string().optional(),
  prompt: z.string().optional(),
});

export type Variable = z.infer<typeof variableSchema>;

/** A variable as a print holds it, with its source on a row of separate labels. */
export type PrintedVariable = Variable & { source?: { variable: Variable; labelIndex: number } };

/** A variable no label derived, the only kind a row may derive from. */
export type DesignVariable = Variable & { source?: never };

/** The id of the variable a printed one derives from. */
export const bindingId = (variable: Pick<PrintedVariable, "id" | "source">): string => variable.source?.variable.id ?? variable.id;

/** The variable a printed one derives from. */
export const baseVariableOf = (variable: PrintedVariable): Variable => variable.source?.variable ?? variable;

/** The index of the label whose record the variable reads. */
export const labelIndexOf = (variable: Pick<PrintedVariable, "source">): number => variable.source?.labelIndex ?? 0;

/** How many records a print reads, one more than the highest label index. */
export const recordsRead = (variables: readonly PrintedVariable[]): number => variables.reduce((n, v) => Math.max(n, labelIndexOf(v) + 1), 1);

// The slots of a label lie above every slot of the label before, so a slot names its variable without the design.
// A full row of LABELS_ACROSS_MAX labels reaches ^FN1999, inside the 0 to 9999 of the spec, p.200.
const ROW_FN_STEP = FN_NUMBER_MAX + 1;

/** The slot the label at `labelIndex` of a row has for a slot of the design. */
export const slotOnLabel = (fnNumber: number, labelIndex: number): number => labelIndex * ROW_FN_STEP + fnNumber;

/** The slot of the design and the label a slot of a row stands for, null for any other slot. */
export function rowSlotOf(fnNumber: number): { fnNumber: number; labelIndex: number } | null {
  const labelIndex = Math.floor(fnNumber / ROW_FN_STEP);
  const base = fnNumber % ROW_FN_STEP;
  return labelIndex >= 1 && labelIndex < LABELS_ACROSS_MAX && isUsableSlot(base) ? { fnNumber: base, labelIndex } : null;
}

/** Whether a source may write the slot, from `FN_NUMBER_MIN` to `FN_SOURCE_MAX`. */
export const isWritableSlot = (fnNumber: number): boolean => Number.isInteger(fnNumber) && fnNumber >= FN_NUMBER_MIN && fnNumber <= FN_SOURCE_MAX;

/** The name a variable takes from its slot where the source gives none. */
export const defaultVariableName = (fnNumber: number): string => `field_${fnNumber}`;

/** The name of a variable whose slot moved. A name taken from the slot follows it. */
export const nameOnSlot = (name: string, from: number, to: number): string => (name === defaultVariableName(from) ? defaultVariableName(to) : name);

/** The variable the label at `labelIndex` of a row prints, with a slot of its own. Only the first label asks its prompt. */
export function variableOnLabel(variable: DesignVariable, labelIndex: number): PrintedVariable {
  if (labelIndex === 0) return variable;
  const { prompt: _asked, ...rest } = variable;
  return {
    ...rest,
    id: markedForLabel(variable.id, labelIndex),
    name: markedForLabel(variable.name, labelIndex),
    fnNumber: slotOnLabel(variable.fnNumber, labelIndex),
    source: { variable, labelIndex },
  };
}

// A form slot lies in a band above every slot of a row.
const FORM_BAND_STEP = 2000;

/** How many extra forms of a variable take a slot of their own. */
export const FORM_BANDS = 3;

/** The slot the extra form `form` of a variable has for the slot of its row. */
export const formSlot = (rowSlot: number, form: number): number => form * FORM_BAND_STEP + rowSlot;

/** The row slot and extra form a form slot stands for, null for any other slot. */
export function formSlotOf(fnNumber: number): { rowSlot: number; form: number } | null {
  const form = Math.floor(fnNumber / FORM_BAND_STEP);
  const rowSlot = fnNumber % FORM_BAND_STEP;
  return form >= 1 && form <= FORM_BANDS && (isUsableSlot(rowSlot) || rowSlotOf(rowSlot) !== null) ? { rowSlot, form } : null;
}

/** The variable a field reads where it writes `variable` in its extra form `form`, under an id and a name the row has free. It asks no prompt. */
export function variableInForm(variable: PrintedVariable, form: number, free: Pick<Variable, "id" | "name">): PrintedVariable {
  const { prompt: _asked, ...rest } = variable;
  return {
    ...rest,
    ...free,
    fnNumber: formSlot(variable.fnNumber, form),
    source: { variable: baseVariableOf(variable), labelIndex: labelIndexOf(variable) },
  };
}

// A composed field takes its slot in the band above every form slot.
const COMPOSED_BAND = (FORM_BANDS + 1) * FORM_BAND_STEP;

/** How many composed fields of one label take a slot of their own. */
export const COMPOSED_SLOTS = FN_NUMBER_MAX;

/** The slot of the composed field `index` of the label at `labelIndex`, with `index` from 1 to `COMPOSED_SLOTS`. */
export const composedSlot = (index: number, labelIndex: number): number => COMPOSED_BAND + slotOnLabel(index, labelIndex);

/** The slot the composed field has on the first label and the label a composed slot lies on, null for any other slot. */
export function composedSlotOf(fnNumber: number): { fnNumber: number; labelIndex: number } | null {
  const inBand = fnNumber - COMPOSED_BAND;
  const labelIndex = Math.floor(inBand / ROW_FN_STEP);
  const index = inBand % ROW_FN_STEP;
  return labelIndex >= 0 && labelIndex < LABELS_ACROSS_MAX && isUsableSlot(index) ? { fnNumber: composedSlot(index, 0), labelIndex } : null;
}

/** The number of the plain field `index`, from 1. It lies above every slot. */
export const plainFieldNumber = (index: number): number => FN_SOURCE_MAX + index;

/** The variable a composed field reads, under an id and a name the row has free. */
export function composedVariable(slot: number, defaultValue: string, free: Pick<Variable, "id" | "name">): PrintedVariable {
  return { ...free, fnNumber: slot, defaultValue };
}

export interface VariableInput {
  /** Kept when given: a file's column mapping addresses the variable by it. */
  id?: string;
  name: string;
  defaultValue?: string;
  /** Explicit slot. When omitted, the store assigns the next free number. */
  fnNumber?: number;
  comment?: string;
  prompt?: string;
}

/** Length of the quoted ^FN parameter, spec p.200. */
export const PROMPT_MAX_LENGTH = 255;

/** A blank text counts as no prompt. */
const asksNothing = (prompt: string): boolean => prompt.trim() === "";

/** The quoted ^FN parameter takes ASCII letters, the digits 1 to 9 and spaces, and needs a non-space character. */
export function isValidVariablePrompt(prompt: string): boolean {
  return prompt.length <= PROMPT_MAX_LENGTH && /^[A-Za-z1-9 ]+$/.test(prompt) && !asksNothing(prompt);
}

/** Whether a caller's prompt has to be refused. */
export function isRefusedPrompt(prompt: string | undefined): boolean {
  return prompt !== undefined && !asksNothing(prompt) && !isValidVariablePrompt(prompt);
}

/** The variable with this prompt, or without the prompt field for a blank text. */
export function withPrompt(variable: Variable, prompt: string): Variable {
  const { prompt: _previous, ...rest } = variable;
  return asksNothing(prompt) ? rest : { ...rest, prompt };
}

/** Whether two states of a variable generate the same ZPL. */
export function emitsSameBytes(before: Variable, after: Variable): boolean {
  return before.fnNumber === after.fnNumber && before.defaultValue === after.defaultValue && before.prompt === after.prompt;
}

/** Lowest unused fnNumber in [1, 99], or null when all 99 taken. */
export function nextFreeFnNumber(used: readonly number[]): number | null {
  const taken = new Set(used);
  for (let n = FN_NUMBER_MIN; n <= FN_NUMBER_MAX; n++) {
    if (!taken.has(n)) return n;
  }
  return null;
}

// Names matching the shared clock-body grammar are reserved: `classifyMarkerBody`
// short-circuits on that exact shape before resolving variable names. A longer
// name like `clock:Year` is never a clock marker and stays a valid variable.

/** A variable name must round-trip as a `«name»` content marker, so it can carry
 *  no marker delimiters / newline, and must not collide with a clock body. The
 *  name is the single-bind identity since `variableId` was removed, so this
 *  guards the data model, not just the UI. */
export function isValidVariableName(name: string): boolean {
  const trimmed = name.trim();
  if (trimmed === '') return false;
  if (/[«»\n]/.test(trimmed)) return false;
  if (CLOCK_BODY_RE.test(trimmed)) return false;
  if (CTRL_BODY_RE.test(trimmed)) return false;
  // The mark names the variable of another label on a row.
  if (unmarked(trimmed) !== null) return false;
  return true;
}

/** Wrap a marker body (a variable name or a clock token like `clock:Y`) in the
 *  `«…»` content-marker delimiters. Single source for marker construction,
 *  paired with `stripMarkerDelimiters`. */
export function markerOf(body: string): string {
  return `«${body}»`;
}

// Marker RECOGNITION grammar, single source next to markerOf (construction):
// the body forbids `»` so adjacent markers can't merge. Consumers must not
// re-declare it; independent copies invite grammar drift.

/** Fresh global scan regex per call (stateful `lastIndex`, never share one). */
export const markerRe = (): RegExp => /«([^»]+)»/g;

/** Whole string is exactly one marker: the single-bind shape. */
export const SINGLE_MARKER_RE = /^«([^»]+)»$/;

export function isLoneMarker(content: string): boolean {
  return SINGLE_MARKER_RE.test(content);
}

/** Strip variable-marker delimiters from a literal value. A default/fallback
 *  can't carry a `«…»` marker: preview would resolve it while single-bind export
 *  emits it verbatim (a phantom re-bind / silent drift). Single source for that
 *  strip, shared by every variable mutator. */
export function stripMarkerDelimiters(value: string): string {
  return value.replace(/[«»]/g, '');
}

/** True iff names+fnNumbers are valid (marker-safe), in-range, and unique. */
export function validateVariablesUnique(variables: readonly Variable[]): boolean {
  const names = new Set<string>();
  const fns = new Set<number>();
  for (const v of variables) {
    const trimmed = v.name.trim();
    if (!isValidVariableName(trimmed) || names.has(trimmed)) return false;
    names.add(trimmed);
    if (!isUsableSlot(v.fnNumber) || fns.has(v.fnNumber)) return false;
    fns.add(v.fnNumber);
  }
  return true;
}

export const isUsableSlot = (fn: unknown): fn is number =>
  typeof fn === "number" && Number.isInteger(fn) && fn >= FN_NUMBER_MIN && fn <= FN_NUMBER_MAX;

/** A ^FN slot carries one recall value: a variable without a usable slot of its own
 *  (missing, out of range, or already taken by an earlier one) gets the lowest free
 *  slot; `unplaced` are those left when the 99 slots are gone. */
export function sanitiseVariableSlots<V extends { fnNumber?: unknown }>(variables: V[]): { moved: V[]; unplaced: V[] } {
  const taken = new Set<number>();
  const unslotted: V[] = [];
  for (const v of variables) {
    const fn = v.fnNumber;
    if (isUsableSlot(fn) && !taken.has(fn)) taken.add(fn);
    else unslotted.push(v);
  }
  const moved: V[] = [];
  let free = FN_NUMBER_MIN;
  for (const v of unslotted) {
    while (taken.has(free)) free++;
    if (free > FN_NUMBER_MAX) break;
    v.fnNumber = free;
    taken.add(free);
    moved.push(v);
  }
  return { moved, unplaced: unslotted.slice(moved.length) };
}

/** Pairs variables across a reparse by ^FN slot, the only identity the wire carries. */
export function matchVariablesByFn(
  prev: readonly Variable[],
  next: readonly Variable[],
): { kept: { from: Variable; to: Variable }[]; dropped: Variable[] } {
  const nextByFn = new Map(next.map((v) => [v.fnNumber, v]));
  const kept: { from: Variable; to: Variable }[] = [];
  const dropped: Variable[] = [];
  for (const from of prev) {
    const to = nextByFn.get(from.fnNumber);
    if (to) kept.push({ from, to });
    else dropped.push(from);
  }
  return { kept, dropped };
}

/** Append `_2`, `_3`, ... until unique. */
export function uniqueVariableName(
  base: string,
  existing: readonly Variable[],
): string {
  const taken = new Set(existing.map((v) => v.name));
  if (!taken.has(base)) return base;
  let i = 2;
  while (taken.has(`${base}_${i}`)) i++;
  return `${base}_${i}`;
}

/** `var_N` with lowest N that yields a unique name. */
export function nextDefaultVariableName(existing: readonly Variable[]): string {
  const taken = new Set(existing.map((v) => v.name));
  let i = 1;
  while (taken.has(`var_${i}`)) i++;
  return `var_${i}`;
}

/** Parse options remembered so re-import uses the same delimiter/encoding/
 *  header decision. Omission = default (auto-detect, UTF-8, header present). */
export const csvParseOptionsPersistedSchema = z.object({
  delimiter: z.string().optional(),
  hasHeaderRow: z.boolean().optional(),
  skipRows: z.number().int().min(0).optional(),
  encoding: z.string().optional(),
});
export type CsvParseOptionsPersisted = z.infer<typeof csvParseOptionsPersistedSchema>;

export const columnMappingSchema = z.object({
  /** variable.id -> header name. Missing entries fall back to defaultValue. */
  bindings: z.record(z.string(), z.string()),
  /** Headers the mapping was made against; differing re-imports trigger warning. */
  headerSnapshot: z.array(z.string()),
  /** Parse options at last apply; optional for back-compat. */
  parseOptions: csvParseOptionsPersistedSchema.optional(),
});
export type ColumnMapping = z.infer<typeof columnMappingSchema>;

/** Mapping <-> headers compatibility. Headerless: column-count match.
 *  Header-row: order-independent name-set match. */
export function isMappingCompatibleWith(
  mapping: ColumnMapping,
  headers: readonly string[],
): boolean {
  const headerless = mapping.parseOptions?.hasHeaderRow === false;
  if (headerless) return mapping.headerSnapshot.length === headers.length;
  if (mapping.headerSnapshot.length !== headers.length) return false;
  const known = new Set(mapping.headerSnapshot);
  for (const h of headers) if (!known.has(h)) return false;
  return true;
}

/** parseOptions kept when a mapping moves onto a named-header (db/excel) source:
 *  delimiter/encoding/skipRows survive for a later CSV re-import, but hasHeaderRow
 *  is dropped so it can't poison {@link isMappingCompatibleWith}. */
export function dbExcelParseOptions(
  opts: CsvParseOptionsPersisted | undefined,
): CsvParseOptionsPersisted | undefined {
  if (!opts) return undefined;
  const { hasHeaderRow: _drop, ...rest } = opts;
  void _drop;
  return Object.keys(rest).length === 0 ? undefined : rest;
}

/** Loose header match: case-insensitive, collapse spaces/dashes/underscores. */
export function normalizeHeaderForMatch(s: string): string {
  return s.toLowerCase().replace(/[\s_-]+/g, "");
}

/** variable.id -> headerName via normalizeHeaderForMatch; each header
 *  consumed at most once, ties go to first variable. */
export function suggestColumnMapping(
  variables: readonly Variable[],
  headers: readonly string[],
): Record<string, string> {
  const taken = new Set<string>();
  const bindings: Record<string, string> = {};
  for (const v of variables) {
    const normName = normalizeHeaderForMatch(v.name);
    const match = headers.find(
      (h) => !taken.has(h) && normalizeHeaderForMatch(h) === normName,
    );
    if (match !== undefined) {
      bindings[v.id] = match;
      taken.add(match);
    }
  }
  return bindings;
}
