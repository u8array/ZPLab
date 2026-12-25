import { LABEL_META_KEYS } from "./zplLabelMeta";
import type { CachedImage } from "./imageCache";
import { documentHasContent, importIntoDesign, type ZplImportResult, mergeSetupUploads, replaceImportLabel } from "./zplImportService";
import { repairPrinterProfile, SETUP_UPLOAD_FIELDS } from "../types/PrinterProfile";
import type { ImportReport, UnbalancedFormat } from "./zplParser";
import type { SourceSpan } from "./zplParser/types";
import type { LabelConfig } from "../types/LabelConfig";
import type { PrinterProfile } from "../types/PrinterProfile";
import type { Page } from "../types/Group";
import { carryAcrossApply, storedFormSlots } from "./sourceApplyCarry";
import type { ColumnMapping, Variable } from "../types/Variable";
import { diffEditorState, type EditorStateDiff } from "./editorStateDiff";
import { remapBindingsByFn } from "./variableBinding";
import { recallOnlyPath } from "./storedFormat";

/** A textarea freezes on one megabyte-scale ^GF/~DY payload line long before
 *  the parser would mind. Sized well above a whole single-line foreign label
 *  (driver dumps replay through the overlay with their original line breaks),
 *  below a full-bleed graphic payload. */
export const MAX_SOURCE_LINE_CHARS = 64 * 1024;
export const MAX_SOURCE_CHARS = 512 * 1024;
/** Past this the document is a paste accident, and render/persist costs grow
 *  past interactive. The MCP boundary shares it as its envelope page cap. */
export const MAX_SOURCE_PAGES = 1000;

export type SourceGate =
  | { ok: true }
  | { ok: false; reason: "blobLine" | "tooLarge" | "recallOnly"; command?: string };

export function sourceEditGate(zpl: string, pages: readonly Pick<Page, "storedFormatPath" | "storedFormatDelivery">[] = []): SourceGate {
  // The recall carries no layout, so an apply would empty the page it came from.
  if (pages.some((p) => recallOnlyPath(p) !== undefined)) return { ok: false, reason: "recallOnly" };
  if (zpl.length > MAX_SOURCE_CHARS) return { ok: false, reason: "tooLarge" };
  let start = 0;
  while (start < zpl.length) {
    let end = zpl.indexOf("\n", start);
    if (end === -1) end = zpl.length;
    if (end - start > MAX_SOURCE_LINE_CHARS) {
      const cmd = /^[\^~][A-Z@][A-Z0-9]?/.exec(zpl.slice(start, start + 3));
      return { ok: false, reason: "blobLine", ...(cmd ? { command: cmd[0] } : {}) };
    }
    start = end + 1;
  }
  return { ok: true };
}

/** The document fields a source apply replaces, as one shape for the input
 *  snapshot, the committable result and the store's atomic set. */
export interface SourceDocumentState {
  label: LabelConfig;
  pages: Page[];
  variables: Variable[];
  printerProfile: PrinterProfile;
  columnMapping: ColumnMapping | null;
}

export interface SourceApplyInput {
  text: string;
  /** The session's untouched buffer: keys it set that the edit removed were
   *  deleted by the user and clear (the ^JM absent-means-cleared rule,
   *  generalized). */
  baseline?: string;
  current: SourceDocumentState;
}

/** A refusal plus what the editor needs to point at it. The plan's refusal
 *  arm IS this shape, so callers store it without re-projecting fields. */
export type SourceRefusalInfo =
  | { reason: "empty" | "noContent" | "tooLarge" | "tooManyPages" | "recallOnly" }
  | { reason: "blobLine"; command?: string }
  | { reason: "unbalanced"; unbalanced: UnbalancedFormat };

export type SourceApplyPlan = ({ ok: false } & SourceRefusalInfo) | SourceApplyOk;

/** The refusal vocabulary, shared by every surface that names one. */
export type SourceRefusal = SourceRefusalInfo['reason'];

export interface SourceApplyOk {
  ok: true;
  /** The complete post-apply document state, atomically committable. */
  next: SourceDocumentState;
  report: ImportReport;
  /** Objects the buffer parsed to; carried-over excluded subtrees are not imports. */
  objectCount: number;
  loss: EditorStateDiff;
  /** From the text parse, not the baseline parse. */
  images: readonly CachedImage[];
  /** The stretch of the text each page of `next` was parsed from, in page order. */
  pageSpans: readonly SourceSpan[];
  /** Uploads the apply adds to the printer profile, which the canvas cannot show. */
  profileUploads: { fonts: number; graphics: number };
  /** Rows the buffer's ^XF recall blocks folded into, replacing the document's data. */
  batch?: ZplImportResult["batch"];
}

/** Keys the baseline stream set that the edited stream dropped were deleted
 *  by the user; `keep` names the fields no buffer edit may clear. */
function stripDeletedKeys<T extends object>(
  merged: T,
  baselineKeys: readonly string[],
  editedKeys: ReadonlySet<string>,
  keep: readonly string[],
): T {
  const gone = new Set(baselineKeys.filter((k) => !editedKeys.has(k) && !keep.includes(k)));
  if (gone.size === 0) return merged;
  return Object.fromEntries(Object.entries(merged).filter(([k]) => !gone.has(k))) as T;
}

/** Turn an edited source buffer into a committable document state. Pure: the
 *  caller decides whether to commit. Refuses (empty/noContent/gate/unbalanced/
 *  page cap) instead of healing; setup commands stay in the label ("keep"),
 *  their replayRisk findings ride along in the report instead of a routing
 *  prompt; `next.pages` is never empty. */
export function prepareSourceApply(input: SourceApplyInput): SourceApplyPlan {
  const { current } = input;
  if (input.text.trim() === "") return { ok: false, reason: "empty" };
  const gate = sourceEditGate(input.text, current.pages);
  if (!gate.ok) return gate;

  // Same dpmm path as the import modal: a ZPLab ^FX sidecar in the text wins,
  // foreign text inherits the open label's density.
  const imported = importIntoDesign(input.text, current.label, storedFormSlots(current));
  // The parser is the only ^CC-aware lexer, so the balance verdict is its: an
  // open format never prints, and its overlay would replay the broken bytes.
  if (imported.unbalanced) {
    return { ok: false, reason: "unbalanced", unbalanced: imported.unbalanced };
  }
  if (imported.pages.length > MAX_SOURCE_PAGES) return { ok: false, reason: "tooManyPages" };
  const objectCount = imported.pages.reduce((s, p) => s + p.objects.length, 0);
  if (!documentHasContent(imported)) return { ok: false, reason: "noContent" };

  let label = replaceImportLabel(current.label, imported.labelConfig);
  const uploads = mergeSetupUploads(current.printerProfile, imported.printerProfile);
  let printerProfile = { ...current.printerProfile, ...uploads.patch };
  // An empty baseline (authoring from scratch) has no keys to strip.
  if (input.baseline !== undefined && input.baseline !== '' && input.baseline !== input.text) {
    const base = importIntoDesign(input.baseline, current.label);
    label = stripDeletedKeys(
      label,
      Object.keys(base.labelConfig),
      new Set(Object.keys(imported.labelConfig)),
      LABEL_META_KEYS,
    );
    printerProfile = stripDeletedKeys(
      printerProfile,
      Object.keys(base.printerProfile),
      new Set(Object.keys(imported.printerProfile)),
      SETUP_UPLOAD_FIELDS,
    );
  }

  // The merge re-adds keys a handler deleted and can pair fields the schema forbids.
  printerProfile = repairPrinterProfile(printerProfile, imported.printerProfile);

  const { pages, variables } = carryAcrossApply({
    current,
    baseline: input.baseline,
    text: input.text,
    importedLabel: label,
    imported: imported.pages,
    importedVariables: imported.variables,
    pageSources: imported.pageSources,
  });
  const remapped = remapBindingsByFn(current.variables, current.columnMapping, variables);
  // Recall rows bring their own mapping, so every saved binding goes.
  const mappingLost = imported.batch ? Object.keys(current.columnMapping?.bindings ?? {}).length : remapped.lost;
  const loss = diffEditorState(
    { pages: current.pages, variables: current.variables },
    { pages, variables },
    mappingLost,
  );

  // lossyEdit describes overlay-replay quality for FUTURE canvas edits, not a
  // loss of this apply; the import modal keeps it, this dialog not.
  const findings = imported.report.findings.filter((f) => f.kind !== "lossyEdit");
  return {
    ok: true,
    next: {
      label,
      pages: pages.length > 0 ? pages : [{ objects: [] }],
      variables,
      printerProfile,
      columnMapping: imported.batch?.columnMapping ?? remapped.mapping,
    },
    report: { ...imported.report, findings },
    objectCount,
    loss,
    images: imported.decodedImages,
    pageSpans: imported.pageSources.map((s) => s.span),
    profileUploads: uploads.changed,
    ...(imported.batch ? { batch: imported.batch } : {}),
  };
}
