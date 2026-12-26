import { payloadSettings } from "./payloadProps";
import { overlayText, type BlockOverlay } from "./zplOverlay/overlay";
import { prefixCharsAt, spellPrefix } from "./zplCanonicalPrefixes";
import type { ParsedPage, PageSource, SourceSpan } from "./zplParser/types";
import { parseZPL, type FontLossReason, type ImportFinding, type ImportReport, type ParsedZPL, type UnbalancedFormat } from "./zplParser";
import { DOCUMENT_FINDING, overlayBound, reportOf, riskPageIndexes } from "./importReport";
import { fieldHostSlots, needsOpenFormat, renumberFieldHostCommands } from "./hostCommands";
import { pageEmits, pageHasContent, pageHostCommands } from "../types/Group";

import { dropPageOverlays } from "./pageOverlay";
import { mergeSetupEntries } from "./setupEntries";
import { releaseStaged, stageImages, type CachedImage } from "./imageCache";
import { newId } from "./ids";
import type { ImportLossCause } from "../catalog";
import { extractTemplateRefs, renameTemplateMarkers } from "./fnTemplate";
import { PER_FORMAT_ZPL_FIELDS, type CustomFontMapping, type JmDensity, type LabelConfig, type PageLabel } from "../types/LabelConfig";
import { isSetupDownload, isSetupPath, SETUP_UPLOAD_MAX_CHARS, type PrinterProfile, type SetupGraphic } from "../types/PrinterProfile";
import { exportableLeaves, getAllLeaves, pageLabelConfig, type LabelObject, type Page, isGroup } from "../types/Group";
import { baseVariableOf, composedSlotOf, formSlot, formSlotOf, isLoneMarker, isUsableSlot, nameOnSlot, nextFreeFnNumber, rowSlotOf, slotOnLabel, uniqueVariableName, type ColumnMapping, type PrintedVariable, type Variable } from "../types/Variable";
import type { FdForm } from "../types/ObjectType";
import { recordsPerPrint } from "./labelsAcross";
import { homeLabelIndex, printedRow, type PrintedRow } from "./repeatCopies";
import { clockCtxFromLabel, getObjectStringContent } from "./variableBinding";
import { isRotatedQr, rotatedQrGraphic } from "./qrGraphic";
import { layoutReads, NO_SLOT_WRITES, ownDataLayouts, ownDataWrites, slotLayout, slotLayouts, valueInForm, withFormSlots, type RowAsWritten, type SlotLayout } from "./slotForms";
import { contestedFormatKeys, formsTakeOwnSlots, keepsNamedFormat, ownDataFollowsReaders } from "./storedFormat";
import { storageKey } from "./storagePath";
import { renameLeafMarkers, substituteTemplateMarkersMap } from "./templateObjects";
import type { DatasetInput } from "../types/DataSource";
import { BARCODE_1D_TYPES, loneBindForm, takesSlot, type LeafObject } from "../registry";
import { setupGraphicFits, storedGraphicShips, uploadKey, type ImageProps } from "../registry/image";
import { verifiedZJustifyCombo } from "../registry/zplHelpers";
import { footprintDots } from "./printerAnchor";

/** The closer takes the prefix a ^CC left in force, and the head offsets move with the wrapper. */
function wrapBareOverlay(overlay: BlockOverlay): BlockOverlay {
  const text = overlayText(overlay);
  const sep = text.includes("\r\n") ? "\r\n" : "\n";
  const open = `^XA${sep}`;
  const close = /\r?\n$/.test(text) ? "" : sep;
  const shift = <T extends { start: number; end: number }>(s: T): T => ({ ...s, start: s.start + open.length, end: s.end + open.length });
  const head = overlay.head
    ? { ...overlay.head, at: 3, jmSpans: overlay.head.jmSpans.map(shift), dfSpans: overlay.head.dfSpans?.map(shift) }
    : undefined;
  return { ...overlay, segments: [{ kind: "raw", text: open }, ...overlay.segments, { kind: "raw", text: `${close}${spellPrefix("^XZ", prefixCharsAt(text))}` }], head };
}
export interface ZplImportResult {
  labelConfig: Partial<LabelConfig>;
  /** Setup-Script fields extracted from the import. Caller decides
   *  whether to overwrite the active printer profile (e.g. only when
   *  the user explicitly opts in); design imports should typically
   *  NOT auto-apply these so a shared `.zpl` can't silently
   *  reconfigure the user's printer. */
  printerProfile: Partial<PrinterProfile>;
  pages: Page[];
  /** Per page of `pages` (not the setup-routed list). */
  pageSources: PageSource[];
  variables: Variable[];
  report: ImportReport;
  /** True when ^XA blocks diverge in ^PW/^LL or ^JM density, which the
   *  single-label design shows only once, so other pages render/preflight
   *  wrong. Interactive import ignores it; the MCP tools reject on it. */
  mixedPageGeometry: boolean;
  /** First imbalance from the parser; the source editor refuses on it. */
  unbalanced: UnbalancedFormat | null;
  decodedImages: readonly CachedImage[];
  /** ^XF recall blocks of the stream's one ^DF template, folded into rows bound to its ^FN slots. */
  batch?: { dataset: DatasetInput; columnMapping: ColumnMapping };
}

const FONT_LOSS = {
  versionReplaced: "fontVersionReplaced",
  faceDropped: "cachedFaceDropped",
} as const satisfies Record<FontLossReason, ImportLossCause>;

function fontRefusal(f: { path: string; download?: string }): ImportLossCause | undefined {
  if (!isSetupPath(f.path)) return "unshippableFontName";
  if (f.download === undefined) return undefined;
  if (f.download.length > SETUP_UPLOAD_MAX_CHARS) return "oversizeFontUpload";
  return isSetupDownload(f.download) ? undefined : "unreplayableUpload";
}

/** Document findings have no page, so the parser's partials map cannot dedup them. */
function noteDocumentLoss(findings: ImportFinding[], command: string, loss: ImportLossCause, span?: SourceSpan): void {
  if (findings.some((f) => f.pageIndex === DOCUMENT_FINDING && f.command === command && f.loss === loss)) return;
  findings.push({ kind: "partial", command, pageIndex: DOCUMENT_FINDING, loss, span });
}

/** A slot as the source wrote it. */
interface ImportedSlot {
  sourceFn: number;
  kept: Variable;
  labelIndex: number;
}

/** A slot the source wrote, with the design slot it stands for. */
interface RowSlot {
  written: Variable;
  designFn: number;
  labelIndex: number;
}

/** Where a slot of a page ends: a mate or borrowed slot shares `kept` of an earlier page, an own slot gets a variable on its design slot or on `free`, a literal slot gets none. */
type Placement = { kind: "mate"; kept: Variable } | { kind: "borrowed"; kept: Variable } | { kind: "own"; free?: number } | { kind: "literal" };

interface PlacedSlot extends RowSlot {
  read: string;
  place: Placement;
}

/** The slot of a later label on the design's row of `perPrint` labels, null for any other slot.
 *  A composed slot stands for the slot its field has on the first label. */
const onRowOf = (fnNumber: number, perPrint: number): ReturnType<typeof rowSlotOf> => {
  const slot = rowSlotOf(fnNumber) ?? composedSlotOf(fnNumber);
  return slot && slot.labelIndex >= 1 && slot.labelIndex < perPrint ? slot : null;
};

const FORM_SLOT_FOLDED = "a form slot folded onto its variable";

type SlotValueReader = (slot: number, value: string) => string | undefined;

/** The one value among `readings`. Undefined where they differ. */
function agreed(readings: Iterable<string>): string | undefined {
  const [value, ...others] = new Set(readings);
  return others.length === 0 ? value : undefined;
}

/** The slot values of a block in the slot layout its page writes. The parser reads a slot as the shared layout writes it. */
interface ValuesInLayout {
  read: SlotValueReader;
  /** By each slot the page writes in another form than the source held it in: whether `kept` stands for the value the slot holds as `value` and the page writes it as other bytes. */
  rewrites: ReadonlyMap<number, (value: string, kept: string) => boolean>;
}

function valuesInLayout(block: ParsedPage, shared: SlotLayout, layout: SlotLayout): ValuesInLayout {
  // A slot that fields read in more than one form holds bytes that each form reads as another value. The import reads no value from it.
  const derived = layout.row.variables.slice(block.variables.length);
  const split = new Set(derived.map(baseVariableOf));
  // A slot the block wrote under the number of a derived slot would take that slot's form.
  const taken = new Set(derived.map((v) => v.fnNumber));
  const forms = new Map(block.variables.filter((v) => !split.has(v) && !taken.has(v.fnNumber)).map((v) => [v.fnNumber, { written: shared.slot(v), target: layout.slot(v) }]));
  const rewrites = new Map([...forms].flatMap(([slot, { written, target }]) => {
    const rewritten = (value: string, kept: string): boolean => {
      const data = written.write(value);
      return written.write(kept) === data && target.write(kept) !== data;
    };
    return written.key === target.key ? [] : [[slot, rewritten] as const];
  }));
  return {
    read: (slot, value) => {
      const form = forms.get(slot);
      return form && valueInForm(form.written, form.target, value);
    },
    rewrites,
  };
}

const rowOf = (block: ParsedPage): PrintedRow => ({ objects: block.objects, variables: block.variables });
// The parser gives a QR code a rotation only from the graphic its source drew, so such a code reads no slot, whatever its value encodes to.
const asParsed = (row: PrintedRow): RowAsWritten => ({ objects: row.objects, readers: getAllLeaves(row.objects).filter((leaf) => !isRotatedQr(leaf) && takesSlot(leaf, row.variables)) });

/** The slot values of a named format in the layout of forms. */
function valuesInForms(block: ParsedPage): ValuesInLayout {
  const { shared, inForms } = slotLayouts(rowOf(block), asParsed);
  return valuesInLayout(block, shared, inForms);
}

const namesRead = (leaf: LabelObject): string[] => extractTemplateRefs(getObjectStringContent(leaf) ?? "");

/** The index of the label of the row a field lies on, measured with the defaults of `variables`. */
function labelOf(variables: readonly Variable[], printed: LabelConfig): (leaf: LeafObject) => number {
  const ctx = { label: pageLabelConfig(printed, {}), variables };
  return (leaf) => homeLabelIndex(leaf, ctx);
}

/** The slot values of a block no recall fills, undefined where that block writes every slot as the shared layout does. */
function ownDataValues(block: ParsedPage): ValuesInLayout | undefined {
  const { shared, ownData } = ownDataLayouts(rowOf(block), asParsed(rowOf(block)));
  const values = valuesInLayout(block, shared, ownData);
  return values.rewrites.size > 0 ? values : undefined;
}

/** The form a layout writes the data of each field in. A field alone on a slot holds its own data, a field that embeds the slot reads the data the slot declares. */
const dataForms = (layout: SlotLayout): { leaf: LeafObject; variable: PrintedVariable; form: FdForm }[] =>
  layoutReads(layout).map(({ leaf, variable, lone }) => ({ leaf, variable, form: lone ? layout.lone(leaf, variable.fnNumber) : layout.slot(variable) }));

/** The form the source held the data of each field of a block in, by the slot the field reads. */
type HeldData = ReadonlyMap<number, readonly { leaf: string; form: FdForm }[]>;

function heldData(block: ParsedPage): HeldData {
  const source = rowOf(block);
  const held = new Map<number, { leaf: string; form: FdForm }[]>();
  for (const { leaf, variable, form } of dataForms(slotLayout(source, asParsed(source), NO_SLOT_WRITES))) {
    const ofSlot = held.get(variable.fnNumber);
    if (ofSlot) ofSlot.push({ leaf: leaf.id, form });
    else held.set(variable.fnNumber, [{ leaf: leaf.id, form }]);
  }
  return held;
}

const readersOf = (page: ParsedPage, variable: Variable): LeafObject[] => getAllLeaves(page.objects).filter((leaf) => namesRead(leaf).includes(variable.name));

/** Whether the job shows the slot of `written` to hold the finished data of a field. A bare lone field of a stored format that a recall fills. */
function holdsComposedData(page: ParsedPage, recalls: readonly ParsedPage[], written: Variable): boolean {
  if (composedSlotOf(written.fnNumber) === null || page.storedFormatPath === undefined) return false;
  if (written.prompt !== undefined || written.defaultValue !== "") return false;
  const readers = readersOf(page, written);
  const filled = recalls.some((block) => block.recall?.declarations.some((v) => v.fnNumber === written.fnNumber));
  return filled && readers.length > 0 && readers.every((leaf) => isLoneMarker(getObjectStringContent(leaf) ?? ""));
}

/** Whether every field of the page that reads the variable lies on the label at `labelIndex` of the row. */
function readOnLabel(variable: Variable, labelIndex: number, page: ParsedPage, printed: LabelConfig): boolean {
  const home = labelOf(page.variables, printed);
  return readersOf(page, variable).every((leaf) => home(leaf) === labelIndex);
}

/** Whether every field of the page that reads `inForm` is a lone bind that writes the value of `inForm` and the value of `own` to the same bytes. */
function writesAlike(page: ParsedPage, inForm: Variable, own: Variable): boolean {
  return readersOf(page, inForm).every((leaf) => {
    const { write } = loneBindForm(leaf);
    // The slots hold decoded values, and one payload decodes to more than one spelling.
    return isLoneMarker(getObjectStringContent(leaf) ?? "") && write(inForm.defaultValue) === write(own.defaultValue);
  });
}

/** Whether the source tells the slot of `written` from `variable` by a prompt or a name of its own. A slot the open design knows as a form is told apart by a prompt alone. */
function namedApart(page: ParsedPage, written: Variable, variable: Variable, known: boolean): boolean {
  if (written.prompt !== undefined && written.prompt !== variable.prompt) return true;
  const inForm = page.slotNames.get(written.fnNumber);
  return !known && inForm !== undefined && inForm !== page.slotNames.get(variable.fnNumber);
}

/** Whether the job proves the slot of `written` an extra form of `variable`. */
function provesForm(page: ParsedPage, recalls: readonly ParsedPage[], written: Variable, variable: Variable, known: boolean): boolean {
  if (namedApart(page, written, variable, known)) return false;
  const onSlot = (block: ParsedPage, slot: Variable): Variable | undefined => block.variables.find((v) => v.fnNumber === slot.fnNumber);
  const alike = (block: ParsedPage): boolean => {
    const inForm = onSlot(block, written);
    const own = onSlot(block, variable);
    return !inForm || (own !== undefined && writesAlike(block, inForm, own));
  };
  const valued = (block: ParsedPage): boolean => onSlot(block, written) !== undefined && (onSlot(block, variable)?.defaultValue ?? "") !== "";
  return [page, ...recalls].every(alike) && (known || recalls.some(valued));
}

/** The slots among `asked` that the writer gives the fields that read them in the block. */
function slotsTheWriterGives(block: ParsedPage, bands: ReadonlyMap<number, number>, named: boolean, asked: Iterable<number> = bands.keys()): ReadonlySet<number> {
  const leaves = getAllLeaves(block.objects);
  const onSlot = (slot: number): Variable | undefined => block.variables.find((v) => v.fnNumber === slot);
  const asVariable = new Map<string, string>();
  for (const [slot, variableSlot] of bands) {
    const written = onSlot(slot);
    const variable = onSlot(variableSlot);
    if (written && variable) asVariable.set(written.name, variable.name);
  }
  const folded: PrintedRow = { objects: leaves.map((leaf) => renameLeafMarkers(leaf, asVariable)), variables: block.variables.filter((v) => !bands.has(v.fnNumber)) };
  const { row } = withFormSlots(folded, asParsed(folded).readers, named);
  const reads = (leaf: LabelObject | undefined, variables: readonly Variable[], slot: number): boolean =>
    leaf !== undefined && namesRead(leaf).some((name) => variables.find((v) => v.name === name)?.fnNumber === slot);
  return new Set([...asked].filter((slot) => leaves.every((leaf, k) => reads(leaf, block.variables, slot) === reads(row.objects[k], row.variables, slot))));
}

/** The slots of the page that are an extra form of one of its variables, each with that variable as its value.
 *  `recalls` are the blocks that recall the page, each a replay of its fields with the values of the block. */
function formsOf(page: ParsedPage, recalls: readonly ParsedPage[], known: ReadonlySet<number> | undefined): ReadonlyMap<Variable, Variable> {
  const inBand = new Map<Variable, Variable>();
  for (const written of page.variables) {
    const form = formSlotOf(written.fnNumber);
    const variable = form && page.variables.find((v) => v.fnNumber === form.rowSlot);
    if (variable) inBand.set(written, variable);
  }
  if (inBand.size === 0) return inBand;
  // A field takes part of its form from its payload, which a stored format leaves to its recalls.
  const given = slotsTheWriterGives(recalls[0] ?? page, new Map([...inBand].map(([written, variable]) => [written.fnNumber, variable.fnNumber])), keepsNamedFormat(page));
  // The writer leaves ^HV on the slot of the variable, so a fold would move the question off the slot it names.
  const asked = new Set(fieldHostSlots(page.hostCommands));
  const forms = [...inBand].filter(
    ([written, variable]) => given.has(written.fnNumber) && !asked.has(written.fnNumber) && readersOf(page, written).length > 0 && provesForm(page, recalls, written, variable, known?.has(written.fnNumber) === true),
  );
  return new Map(forms);
}

/** The page's slots by the design slot each stands for. `printed` is the open design at the density and size the page prints with.
 *  `forms` are the slots that fold, see `formsOf`. */
function designSlotsOf(
  page: ParsedPage,
  printed: LabelConfig | undefined,
  forms: ReadonlyMap<Variable, Variable>,
): { slots: RowSlot[]; folded: RowSlot[]; inForm: RowSlot[] } {
  const placed = page.variables.map((v) => {
    const onRow = printed ? onRowOf(v.fnNumber, recordsPerPrint(printed)) : null;
    return { v, onRow: onRow && printed && readOnLabel(v, onRow.labelIndex, page, printed) ? onRow : null };
  });
  const held = new Set(placed.flatMap(({ v, onRow }) => (onRow ? [] : [v.fnNumber])));
  const slots: RowSlot[] = [];
  const folded: RowSlot[] = [];
  const inForm: RowSlot[] = [];
  for (const { v, onRow } of placed) {
    const variable = forms.get(v);
    if (variable) {
      const variableOnRow = placed.find((p) => p.v === variable)?.onRow;
      inForm.push({ written: v, designFn: variableOnRow?.fnNumber ?? variable.fnNumber, labelIndex: variableOnRow?.labelIndex ?? 0 });
      continue;
    }
    if (!onRow) {
      slots.push({ written: v, designFn: v.fnNumber, labelIndex: 0 });
      continue;
    }
    // A later label folds onto its design slot, or takes it where the page holds none.
    (held.has(onRow.fnNumber) ? folded : slots).push({ written: v, designFn: onRow.fnNumber, labelIndex: onRow.labelIndex });
    held.add(onRow.fnNumber);
  }
  return { slots, folded, inForm };
}

/** A replayed slot-only block, with its values by ^FN slot. */
interface RecallRow {
  pageIndex: number;
  values: ReadonlyMap<number, string>;
}

interface RecallFold {
  templateIndex: number;
  rows: RecallRow[];
}

/** Whether a block that recalls the template folds as a row. */
const foldsAsRow = (row: RecallRow | undefined, columns: ReadonlySet<number>): boolean =>
  row !== undefined && columns.size > 0 && [...row.values.keys()].every((fn) => columns.has(fn));

/** The slot-only blocks the parser replayed, as rows of the one template they all recall.
 *  Null when they recall more than one template, none, or one without slots, since a global dataset binds one design. */
function foldRecallPages(pages: readonly ParsedPage[]): RecallFold | null {
  const recalled = new Set(pages.flatMap((p) => (p.recall?.slotsOnly ? [p.recall.pageIndex] : [])));
  const [templateIndex] = recalled;
  if (templateIndex === undefined || recalled.size > 1 || pages[templateIndex]?.variables.length === 0) return null;
  // A question outside the template would go out once per row, so the stream stays as pages. A device action
  // between blocks carries no answer and folds.
  if (pages.some((page, i) => i !== templateIndex && page.hostCommands.length > 0)) return null;
  const rows = pages.flatMap((page, pageIndex) =>
    page.recall?.pageIndex === templateIndex && page.recall.slotsOnly
      ? [{ pageIndex, values: new Map(page.variables.map((v) => [v.fnNumber, v.defaultValue])) }]
      : [],
  );
  return { templateIndex, rows };
}

/** What the import decided for a source page that is not folded into a row. */
interface PagePlan {
  index: number;
  /** A recall as its own bytes, without the fields it replays. */
  page: ParsedPage;
  literal: ReadonlyMap<string, string>;
  nameRemap: ReadonlyMap<string, string>;
  slots: readonly ImportedSlot[];
  /** A slot that borrows a variable reads the default of that variable. */
  borrowed: ReadonlySet<Variable>;
  /** The slots of later labels whose default the row dropped. */
  dropped: ReadonlySet<number>;
  /** The slots that take a variable another page holds, by the text they read or by an empty default on either side. */
  shared: ReadonlySet<number>;
  /** The reader of the page's slot values in the layout the page writes, unset where that is the shared layout. */
  values?: ValuesInLayout;
  /** Set where a row of separate labels prints the page, so each label writes a slot of its own. */
  held?: HeldData;
  /** Unset for a bare page that exports nothing. */
  emitted?: Omit<Page, "objects">;
}

/** The slot layout the writer gives a row of the page in a block no recall fills. */
function layoutAsWritten(label: PageLabel, row: PrintedRow): SlotLayout {
  if (keepsNamedFormat(label)) return slotLayouts(row, asParsed)[formsTakeOwnSlots(label) ? "inForms" : "shared"];
  const printedAs = asParsed(row);
  return slotLayout(row, printedAs, ownDataWrites(row, printedAs.readers));
}

/** By each slot of the source: whether a row of separate labels writes a field that reads the slot other bytes for `kept` than the source held for `value`. Undefined for a page without the data its source held.
 *  `objects`, `label` and `variables` are the page as a design holds it. The writer of that design gives each label a slot of its own. */
function rewritesOnRow({ page, nameRemap, held }: PagePlan, objects: LabelObject[], label: PageLabel, variables: readonly Variable[]): Map<number, (value: string, kept: string) => boolean> | undefined {
  if (!held) return undefined;
  const layout = layoutAsWritten(label, printedRow(objects, { label, variables }));
  const writtenIn = new Map(dataForms(layout).map(({ leaf, variable, form }) => [`${leaf.id} ${baseVariableOf(variable).name}`, form]));
  return new Map(page.variables.map((source) => {
    const name = nameRemap.get(source.name) ?? source.name;
    const fields = (held.get(source.fnNumber) ?? []).flatMap(({ leaf, form }) => {
      const written = writtenIn.get(`${leaf} ${name}`);
      return written ? [{ held: form, written }] : [];
    });
    return [source.fnNumber, (value: string, kept: string) => fields.some((field) => field.written.write(kept) !== field.held.write(value))] as const;
  }));
}

/** The ids of the variables a rotated QR code of the page reads, where the design under `variables` draws that code as another graphic than `held` has for it. `held` is the graphic the parser read for each code. */
function codesRedrawn(held: ReadonlyMap<string, string>, page: ParsedPage, fields: LeafObject[], printed: LabelConfig | undefined, variables: readonly Variable[]): Set<string> {
  const row = printed ? printedRow(fields, { label: pageLabelConfig(printed, {}), variables }) : { objects: fields, variables };
  const clock = clockCtxFromLabel(printed ?? page.labelConfig);
  const redrawn = new Set<string>();
  for (const leaf of getAllLeaves(row.objects)) {
    const source = isRotatedQr(leaf) ? held.get(leaf.id) : undefined;
    if (source === undefined || source === rotatedQrGraphic(leaf, row.variables, clock)?.gfa) continue;
    for (const name of namesRead(leaf)) {
      const read = row.variables.find((v) => v.name === name);
      if (read) redrawn.add(baseVariableOf(read).id);
    }
  }
  return redrawn;
}

/** The form slots of each format the open design stores in the slot layout of forms, by storage key. */
export type StoredFormSlots = ReadonlyMap<string, ReadonlySet<number>>;

/** Imports into the open design at its density, folding the slots of its row of separate labels onto their variables. */
export function importIntoDesign(zpl: string, design: LabelConfig, storedForms?: StoredFormSlots): ZplImportResult {
  return importZplText(zpl, design.dpmm, design, storedForms);
}

/** `open` is the open design the slots are read against. */
export function importZplText(zpl: string, dpmm: number, open?: LabelConfig, storedForms?: StoredFormSlots): ZplImportResult {
  // Single pass: stream-persistent state carries across ^XA blocks, see
  // resetFormatScopedState, and the parser owns the page boundaries,
  // prefix-aware unlike a literal ^XA split.
  const r = parseZPL(zpl, dpmm, { captureOverlay: true });
  // storedGraphicShips below reads the cache.
  const imageOwner = newId();
  stageImages(imageOwner, r.decodedImages);
  try {
    return assembleImport(r, dpmm, open, storedForms);
  } finally {
    releaseStaged(imageOwner);
  }
}

function assembleImport(r: ParsedZPL, dpmm: number, open: LabelConfig | undefined, storedForms: StoredFormSlots | undefined): ZplImportResult {
  const perPrint = open ? recordsPerPrint(open) : 1;
  const printedOf = (page: ParsedPage): LabelConfig | undefined => open && replaceImportLabel(open, { ...page.labelConfig, dpmm: r.labelConfig.dpmm ?? dpmm });
  const recordsOf = (page: ParsedPage): number => {
    const printed = printedOf(page);
    return printed ? recordsPerPrint(printed) : 1;
  };
  const pages: Page[] = [];
  const pageSources: PageSource[] = [];
  const findings: ImportFinding[] = [];
  // Variables are document-level. Pages merge by design slot only when their ^FD defaults read as one text and the prompts do not conflict. ^FN is scoped per ^XA format.
  const variables: Variable[] = [];
  let zNormalized = false;
  const variablesByDesignFn = new Map<number, Variable[]>();
  // The text of a kept default whose page reads its bytes as another text.
  const asRead = new Map<Variable, string>();
  const readingOf = (kept: Variable): string => asRead.get(kept) ?? kept.defaultValue;
  // Renumbering avoids every design slot the source writes, as overlays replay the original bytes.
  const usedFns = new Set([...r.sourceFnNumbers].map((fn) => onRowOf(fn, perPrint)?.fnNumber ?? fn));
  const fold = foldRecallPages(r.pages);
  const rowByPage = new Map(fold?.rows.map((row) => [row.pageIndex, row]));
  // A row folds only once the template has a column for every slot it fills, so nothing it carries vanishes.
  const folded = new Set<number>();
  // Findings address the pages the import returns, which skip the folded rows.
  const foldedBefore: number[] = [];
  const outIndex = (i: number): number => i - (foldedBefore[i] ?? folded.size);
  const findingKey = (f: ImportFinding): string => `${f.kind}|${f.command}|${"loss" in f ? f.loss ?? "" : ""}`;
  // Filled from the template page's findings below, so a folded row repeats none of them.
  const rowFindingKeys = new Set<string>();
  // Rows are keyed by the slot as written, so the template's renumbered variables keep their source slot.
  let templateSlots: ImportedSlot[] = [];
  let templateColumns: ReadonlySet<number> = new Set();
  let templatePerPrint = 1;
  // The labels of the template's row whose fields read a variable, by its name.
  const templateReads = new Map<string, Set<number>>();
  const templateVariableIds = new Set<string>();
  const recallsOf = new Map<number, { block: ParsedPage; row: RecallRow | undefined }[]>();
  r.pages.forEach((block, at) => {
    if (!block.recall) return;
    const ofPage = recallsOf.get(block.recall.pageIndex) ?? [];
    recallsOf.set(block.recall.pageIndex, ofPage);
    ofPage.push({ block, row: rowByPage.get(at) });
  });
  const contested = contestedFormatKeys(r.pages);
  const plans: PagePlan[] = [];

  r.pages.forEach((source, i) => {
    foldedBefore[i] = folded.size;
    if (fold && foldsAsRow(rowByPage.get(i), templateColumns)) {
      folded.add(i);
      // The template's page is what stays visible, so a row's own findings land there, one per cause.
      for (const f of source.findings) {
        if (f.kind === "lossyEdit") continue;
        const key = findingKey(f);
        if (rowFindingKeys.has(key)) continue;
        rowFindingKeys.add(key);
        findings.push({ ...f, pageIndex: outIndex(fold.templateIndex) });
      }
      return;
    }
    // Its overlay covers only its own bytes, so the replayed objects go and the slot declarations return.
    let page = source;
    if (source.recall) {
      const { objects: [o0, o1], variables: [v0, v1], declarations } = source.recall;
      page = {
        ...source,
        objects: [...source.objects.slice(0, o0), ...source.objects.slice(o1)],
        variables: [...source.variables.slice(0, v0), ...declarations, ...source.variables.slice(v1)],
      };
    }
    const keptHere: ImportedSlot[] = [];
    // A slot of the template that borrows a variable is no column of the batch.
    const borrowing: ImportedSlot[] = [];
    const movedSlots = new Map<number, number>();
    // Objects link to their variable by marker NAME. When this page's variable
    // merges into an earlier page's (same ^FN number) under a different name,
    // OR a new fnNumber's name collides and gets disambiguated, its `«name»`
    // markers must be renamed to the kept variable's name.
    const nameRemap = new Map<string, string>();
    const printed = printedOf(page);
    const recalls = recallsOf.get(i) ?? [];
    // A recall that stays a page replays the slot as written. A form slot folds only where every recall folds as a row.
    const asRows = (columns: ReadonlySet<number>): boolean => recalls.every(({ row }) => foldsAsRow(row, columns));
    const declared = new Set(page.variables.map((v) => v.fnNumber));
    const storedKey = page.storedFormatPath === undefined ? undefined : storageKey(page.storedFormatPath);
    const known = storedKey === undefined || contested.has(storedKey) ? undefined : storedForms?.get(storedKey);
    const forms = asRows(declared) ? formsOf(page, recalls.map(({ block }) => block), known) : new Map<Variable, Variable>();
    const design = designSlotsOf(page, printed, forms);
    const keptByDesignFn = new Map<number, Variable>();
    // A variable no slot can hold keeps its value as written.
    const literal = new Map<string, string>();
    // A variable borrowed from another page keeps the default and prompt of that page.
    const borrowed = new Set<Variable>();
    const dropped = new Set<number>();
    const shared = new Set<number>();
    const ownValues = page.variables.length > 0 && ownDataFollowsReaders(page) ? ownDataValues(page) : undefined;
    /** Whether the form slots fold onto their variables. `columns` are the slots of the page that get a variable of it. */
    const foldWith = (columns: readonly RowSlot[]): boolean => {
      const own = new Set(columns.map(({ designFn }) => designFn));
      const written = [...columns, ...design.folded.filter(({ designFn }) => own.has(designFn)), ...design.inForm].map((slot) => slot.written.fnNumber);
      return design.inForm.every(({ designFn }) => own.has(designFn)) && asRows(new Set(written));
    };
    const judged = recalls[0]?.block ?? page;
    const everySlot = new Set(judged.variables.map((v) => v.fnNumber));
    const layoutOn = new Map<boolean, boolean>();
    /** Whether the page is in the layout of forms where its form slots fold as `formsFold` says. */
    const inFormsOn = (formsFold: boolean): boolean => {
      if (!layoutOn.has(formsFold)) {
        // A slot two forms read disproves the layout the design knew.
        const foldedBands = new Map(formsFold ? [...forms].map(([written, variable]) => [written.fnNumber, variable.fnNumber] as const) : []);
        const keepsLayout = known !== undefined && slotsTheWriterGives(judged, foldedBands, keepsNamedFormat(page), everySlot).size === everySlot.size;
        layoutOn.set(formsFold, page.storedFormatPath !== undefined && ((formsFold && design.inForm.length > 0) || keepsLayout));
      }
      return layoutOn.get(formsFold) === true;
    };
    const isColumn = ({ place }: PlacedSlot): boolean => place.kind === "mate" || place.kind === "own" || (place.kind === "borrowed" && i !== fold?.templateIndex);
    /** The slot with the text `reader` reads from it and the place it ends at among the slots in `taken`. The number a slot takes joins `taken`. */
    const placeSlot = (slot: RowSlot, reader: ValuesInLayout | undefined, taken: number[]): PlacedSlot => {
      const { written, designFn } = slot;
      const read = reader?.read(written.fnNumber, written.defaultValue) ?? written.defaultValue;
      const at = (place: Placement): PlacedSlot => ({ ...slot, read, place });
      const slotMates = variablesByDesignFn.get(designFn) ?? [];
      // An empty default is a bare slot declaration, not a divergent value, as the parser's in-page backfill reads it.
      // A template's slots are batch columns, so they share no variable with another page while a slot is free.
      const mate = i === fold?.templateIndex ? undefined : slotMates.find(
        (m) =>
          !templateVariableIds.has(m.id) &&
          (readingOf(m) === read || m.defaultValue === "" || written.defaultValue === "") &&
          (m.prompt === written.prompt || m.prompt === undefined || written.prompt === undefined),
      );
      if (mate) return at({ kind: "mate", kept: mate });
      if (slotMates.length === 0 && isUsableSlot(designFn)) {
        taken.push(designFn);
        return at({ kind: "own" });
      }
      const free = nextFreeFnNumber(taken);
      // All 99 slots taken: merge into the first slot mate, else print the value as written.
      if (free === null) return at(slotMates[0] ? { kind: "borrowed", kept: slotMates[0] } : { kind: "literal" });
      taken.push(free);
      return at({ kind: "own", free });
    };
    const keepSlot = (slot: PlacedSlot): void => {
      const { written, designFn, labelIndex, read, place } = slot;
      const { fnNumber: sourceFn, name: writtenName } = written;
      const name = nameOnSlot(writtenName, sourceFn, designFn);
      const v = { ...written, fnNumber: designFn, name };
      if (place.kind === "mate") {
        const mate = place.kept;
        if (mate.defaultValue === "" && v.defaultValue !== "") {
          mate.defaultValue = v.defaultValue;
          if (read !== v.defaultValue) asRead.set(mate, read);
        }
        if (mate.prompt === undefined && v.prompt !== undefined) mate.prompt = v.prompt;
        if (writtenName !== mate.name) nameRemap.set(writtenName, mate.name);
        keptHere.push({ sourceFn, kept: mate, labelIndex });
        shared.add(sourceFn);
        keptByDesignFn.set(designFn, mate);
        if (mate.fnNumber !== designFn) movedSlots.set(sourceFn, slotOnLabel(mate.fnNumber, labelIndex));
        return;
      }
      if (place.kind === "borrowed") {
        const first = place.kept;
        keptByDesignFn.set(designFn, first);
        if (first.fnNumber !== designFn) movedSlots.set(sourceFn, slotOnLabel(first.fnNumber, labelIndex));
        borrowed.add(first);
        (isColumn(slot) ? keptHere : borrowing).push({ sourceFn, kept: first, labelIndex });
        if (writtenName !== first.name) nameRemap.set(writtenName, first.name);
        findings.push({ kind: "fnDefaultDropped", command: `^FN${sourceFn}`, pageIndex: outIndex(i) });
        return;
      }
      if (place.kind === "literal") {
        literal.set(writtenName, v.defaultValue);
        findings.push({ kind: "partial", command: `^FN${sourceFn}`, pageIndex: outIndex(i), loss: "fnSlotsTaken" });
        return;
      }
      const fnNumber = place.free ?? designFn;
      if (place.free !== undefined) {
        const to = slotOnLabel(place.free, labelIndex);
        movedSlots.set(sourceFn, to);
        const kind = holdsComposedData(page, recalls.map(({ block }) => block), written) ? "composedSlot" : isUsableSlot(designFn) ? "fnRenumbered" : "rowSlotRenumbered";
        findings.push({ kind, command: `^FN${sourceFn} → ^FN${to}`, pageIndex: outIndex(i) });
      }
      const uniqueName = uniqueVariableName(v.name, variables);
      if (uniqueName !== writtenName) nameRemap.set(writtenName, uniqueName);
      const kept: Variable = { ...v, name: uniqueName, fnNumber };
      variables.push(kept);
      if (read !== v.defaultValue) asRead.set(kept, read);
      keptHere.push({ sourceFn, kept, labelIndex });
      keptByDesignFn.set(designFn, kept);
      usedFns.add(fnNumber);
      variablesByDesignFn.set(designFn, [...(variablesByDesignFn.get(designFn) ?? []), kept]);
    };
    const placedThrough = (reader: ValuesInLayout | undefined) => {
      const taken = [...usedFns];
      const slots = design.slots.map((slot) => placeSlot(slot, reader, taken));
      const formsFold = foldWith(slots.filter(isColumn));
      return { reader, slots, formsFold, inForms: inFormsOn(formsFold) };
    };
    // A page out of the layout of forms with a column for every slot stays out of it wherever its slots end.
    const formsValues = keepsNamedFormat(page) && inFormsOn(foldWith(design.slots)) ? valuesInForms(judged) : undefined;
    const throughForms = formsValues && placedThrough(formsValues);
    // A format that leaves the layout of forms where its slots are read through it compares its bytes.
    const placed = throughForms?.inForms ? throughForms : placedThrough(ownValues);
    placed.slots.forEach(keepSlot);
    for (const { written, designFn, labelIndex } of design.folded) {
      const kept = keptByDesignFn.get(designFn);
      if (!kept) continue;
      const read = placed.reader?.read(written.fnNumber, written.defaultValue) ?? written.defaultValue;
      // The labels of a row share one default and one prompt.
      if (!borrowed.has(kept)) {
        if (kept.defaultValue === "") {
          kept.defaultValue = written.defaultValue;
          if (read !== written.defaultValue) asRead.set(kept, read);
        }
        if (kept.prompt === undefined && written.prompt !== undefined) kept.prompt = written.prompt;
      }
      // Each label holds the default in the form of its own fields, so the labels compare the text they read.
      const ownDefault = written.defaultValue !== "" && read !== readingOf(kept);
      const ownPrompt = written.prompt !== undefined && written.prompt !== kept.prompt;
      if (ownDefault || ownPrompt) findings.push({ kind: "rowDefaultDropped", command: `^FN${written.fnNumber}`, pageIndex: outIndex(i) });
      if (ownDefault) dropped.add(written.fnNumber);
      nameRemap.set(written.name, kept.name);
      // A later label is a column of the batch only where its design slot is one.
      if (keptHere.some((slot) => slot.kept === kept)) keptHere.push({ sourceFn: written.fnNumber, kept, labelIndex });
      if (kept.fnNumber !== designFn) movedSlots.set(written.fnNumber, slotOnLabel(kept.fnNumber, labelIndex));
    }
    // A form slot is a column through its variable alone.
    const columned = design.inForm.flatMap((slot) => {
      const kept = keptByDesignFn.get(slot.designFn);
      return kept && keptHere.some((own) => own.kept === kept) ? [{ ...slot, kept }] : [];
    });
    const { formsFold, inForms } = placed;
    if (!formsFold) for (const { written } of design.inForm) keepSlot(placeSlot({ written, designFn: written.fnNumber, labelIndex: 0 }, placed.reader, [...usedFns]));
    let overlay = page.overlay;
    let pageFindings = page.findings;
    for (const { written, kept, labelIndex, designFn } of formsFold ? columned : []) {
      nameRemap.set(written.name, kept.name);
      keptHere.push({ sourceFn: written.fnNumber, kept, labelIndex });
      const form = formSlotOf(written.fnNumber);
      if (form && kept.fnNumber !== designFn) movedSlots.set(written.fnNumber, formSlot(slotOnLabel(kept.fnNumber, labelIndex), form.form));
      // A replayed field would read a slot no variable has, so an edit rewrites the page.
      if (overlay?.regenSafe) {
        overlay = { ...overlay, regenSafe: false };
        pageFindings = [...pageFindings, { kind: "lossyEdit", command: FORM_SLOT_FOLDED, pageIndex: i }];
      }
    }
    if (i === fold?.templateIndex) {
      templatePerPrint = recordsOf(page);
      templateSlots = keptHere;
      templateColumns = new Set(keptHere.map((slot) => slot.sourceFn));
      for (const slot of keptHere) templateVariableIds.add(slot.kept.id);
      for (const f of pageFindings) if (f.kind !== "hexControl") rowFindingKeys.add(findingKey(f));
      if (page.recallFormatPath !== undefined) rowFindingKeys.add(findingKey({ kind: "partial", command: `^XF${page.recallFormatPath}`, pageIndex: i }));
    }
    // A recall that stays a page is flagged by the format it recalled. A stored block's own ^XF is stored text.
    if (page.recallFormatPath !== undefined) {
      findings.push({ kind: "partial", command: `^XF${page.recallFormatPath}`, pageIndex: outIndex(i), span: page.recallFormatSpan, ...(page.storedFormatPath === undefined ? { loss: "recallFormat" } : {}) });
    }
    // A bare page usually carries just fonts and profile, but a wrapper-less paste of real fields lands here too
    // and must not be dropped. Re-export adds the ^XA/^XZ wrapper, so the overlay goes unless the page asks.
    const jmDensity = page.labelConfig.jmDensity;
    const storedFormatPath = page.storedFormatPath;
    // A bare host command replays, so this one bare case keeps its overlay, wrapped only where a command needs the format.
    const questions = pageHostCommands(page);
    const bareQuery = page.bare === true && r.unbalanced === null && overlay !== undefined && questions !== undefined;
    const plan: PagePlan = { index: i, page, literal, nameRemap, slots: [...keptHere, ...borrowing], borrowed, dropped, shared };
    // A document writes a format in that layout only under a name that ^XF recalls.
    const namedInForms = inForms && keepsNamedFormat(page);
    plan.values = namedInForms ? formsValues : ownValues;
    if (recordsOf(page) > 1) plan.held = heldData(page);
    if (!page.bare || pageHasContent(page)) {
      const wrapped = bareQuery && overlay !== undefined && needsOpenFormat(overlayText(overlay)) ? wrapBareOverlay(overlay) : overlay;
      const asked = questions === undefined ? {} : { hostCommands: renumberFieldHostCommands(questions, (slot) => movedSlots.get(slot)) };
      const layout = inForms ? { storedFormatSlots: 'forms' as const } : {};
      const own = { jmDensity, storedFormatPath, ...layout, ...asked };
      const replayed = wrapped && { ...wrapped, ...(movedSlots.size > 0 ? { movedSlots: [...movedSlots] } : {}), ...(namedInForms ? { slotsInForms: true as const } : {}) };
      plan.emitted = page.bare && !bareQuery ? own : { ...own, overlay: replayed };
    }
    plans.push(plan);
    for (const f of pageFindings) {
      // A bare page without its overlay replays nothing, so the findings bound to those bytes go with it.
      if (page.bare && !bareQuery && overlayBound(f)) continue;
      findings.push({ ...f, pageIndex: outIndex(f.pageIndex) });
    }
  });

  const valuesOf = new Map(plans.flatMap(({ index, values }) => (values ? [[index, values] as const] : [])));
  const templateIndex = fold?.templateIndex ?? -1;
  const templateValues = valuesOf.get(templateIndex);
  const templateValue = templateValues?.read;
  const asWritten = new Set<string>();
  const asWrittenKey = (index: number, kept: Variable): string => `${index}|${kept.id}`;
  // A variable holds a slot on each label of a row and a value in each recall.
  const noteAsWritten = (index: number, { sourceFn, kept }: ImportedSlot): void => {
    const key = asWrittenKey(index, kept);
    if (asWritten.has(key)) return;
    asWritten.add(key);
    findings.push({ kind: "partial", command: `^FN${sourceFn}`, pageIndex: outIndex(index), loss: "fnValueAsWritten" });
  };
  // A variable has one default for the whole document, so every page that reads it must agree.
  const defaultsRead = new Map<Variable, Set<string>>();
  for (const { index, page, slots, borrowed, dropped } of valuesOf.size > 0 ? plans : []) {
    const values = valuesOf.get(index);
    const written = new Map(page.variables.map((v) => [v.fnNumber, v.defaultValue]));
    for (const { sourceFn, kept } of slots) {
      if (dropped.has(sourceFn)) continue;
      const raw = (borrowed.has(kept) ? undefined : written.get(sourceFn)) ?? kept.defaultValue;
      if (raw === "") continue;
      const value = values?.read(sourceFn, raw) ?? raw;
      defaultsRead.set(kept, (defaultsRead.get(kept) ?? new Set()).add(value));
    }
  }
  const texts = new Map<Variable, string>();
  for (const [variable, values] of defaultsRead) {
    const text = agreed(values);
    if (text !== undefined && text !== variable.defaultValue) texts.set(variable, text);
  }
  const textOf = (v: Variable): string => texts.get(v) ?? v.defaultValue;
  const underWritten = { variables: variables as readonly Variable[], defaultOf: (v: Variable): string => v.defaultValue };
  const underTexts = { variables: variables.map((v) => ({ ...v, defaultValue: textOf(v) })), defaultOf: textOf };
  // The design measures a field under the name its variable keeps.
  const fieldsOf = (plan: PagePlan): LeafObject[] => getAllLeaves(plan.page.objects).map((leaf) => renameLeafMarkers(leaf, plan.nameRemap));
  const onRows = (texts.size > 0 ? plans : []).flatMap((plan) => {
    const printed = printedOf(plan.page);
    const read = plan.slots.filter(({ kept }) => texts.has(kept));
    if (!printed || recordsPerPrint(printed) === 1 || read.length === 0) return [];
    return [{ plan, printed, read, fields: fieldsOf(plan), written: new Map(plan.page.variables.map((v) => [v.fnNumber, v.defaultValue])) }];
  });
  /** The variables of a page for which the row writes some field other bytes than the source held, under one choice of defaults. */
  const rewrittenUnder = ({ plan, printed, read, fields, written }: (typeof onRows)[number], defaults: typeof underWritten): Variable[] => {
    // A named format writes the value as written as other bytes for each slot a form reads, which would void every doubt, so its fields count in the report alone.
    const rewrites = ownDataFollowsReaders(plan.page) ? rewritesOnRow(plan, fields, pageLabelConfig(printed, {}), defaults.variables) : undefined;
    if (!rewrites) return [];
    return read.flatMap(({ sourceFn, kept }) => {
      const value = written.get(sourceFn);
      return value && !plan.dropped.has(sourceFn) && rewrites.get(sourceFn)?.(value, defaults.defaultOf(kept)) ? [kept] : [];
    });
  };
  // A row of separate labels places a field by the default of its variable and gives each label a slot of its own.
  // So a text is doubted where it would move a field to another label or print a field otherwise than its source did.
  // Two forms that come to share the slot of a label are such a case, as on one label.
  const doubted = new Set<Variable>();
  for (const row of onRows) {
    const [before, after] = [labelOf(variables, row.printed), labelOf(underTexts.variables, row.printed)];
    for (const leaf of row.fields) {
      const names = namesRead(leaf);
      const readers = row.read.filter(({ kept }) => names.includes(kept.name));
      if (readers.length > 0 && before(leaf) !== after(leaf)) for (const { kept } of readers) doubted.add(kept);
    }
    for (const kept of rewrittenUnder(row, underTexts)) doubted.add(kept);
  }
  // A doubted text gives way to the value as written, unless that value prints a field otherwise too.
  const rewrittenAsWritten = new Set(onRows.flatMap((row) => (row.read.some(({ kept }) => doubted.has(kept)) ? rewrittenUnder(row, underWritten) : [])));
  /** Whether a page that shares the variable declares other bytes for it in a slot a field reads. The value as written is then taken to print that field otherwise. */
  const sharedInOtherBytes = (variable: Variable): boolean =>
    plans.some(({ page, slots, shared }) =>
      slots.some(({ sourceFn, kept }) => {
        const source = kept === variable && shared.has(sourceFn) ? page.variables.find((v) => v.fnNumber === sourceFn) : undefined;
        return source !== undefined && source.defaultValue !== "" && source.defaultValue !== variable.defaultValue && readersOf(page, source).length > 0;
      }));
  // A rotated QR code is drawn from the default and reads no slot, so a text is not taken where it would draw a code otherwise that the value as written draws as its source held it.
  const coded = (texts.size > 0 ? plans : []).flatMap((plan) => {
    const fields = fieldsOf(plan);
    if (!fields.some(isRotatedQr)) return [];
    const printed = printedOf(plan.page);
    const redrawnUnder = (defaults: readonly Variable[]): Set<string> => codesRedrawn(r.codeGraphics, plan.page, fields, printed, defaults);
    const byTexts = redrawnUnder(underTexts.variables);
    return [{ plan, redrawnUnder, byTexts, byWritten: byTexts.size > 0 ? redrawnUnder(variables) : undefined }];
  });
  const drawnAsWritten = new Set<Variable>();
  for (const { byTexts, byWritten } of coded) {
    if (!byWritten) continue;
    for (const id of byTexts) {
      const kept = variables.find((v) => v.id === id);
      if (kept && !byWritten.has(id)) drawnAsWritten.add(kept);
    }
  }
  for (const [variable, text] of texts) {
    if (drawnAsWritten.has(variable)) continue;
    if (doubted.has(variable) && !rewrittenAsWritten.has(variable) && !sharedInOtherBytes(variable)) continue;
    variable.defaultValue = text;
  }
  // A code the design still draws otherwise names the slot of each variable it reads whose text is not the value as written.
  // The measurement under the texts or under the values as written holds where every text was taken or none, and the import measures again only otherwise.
  const taken = [...texts].filter(([variable, text]) => variable.defaultValue === text).length;
  const named = new Set<string>();
  for (const { plan, redrawnUnder, byTexts, byWritten } of coded) {
    const ids = taken === texts.size ? byTexts : (taken === 0 ? byWritten : undefined) ?? redrawnUnder(variables);
    for (const variable of texts.keys()) {
      if (!ids.has(variable.id)) continue;
      const holds = ({ kept }: ImportedSlot): boolean => kept === variable;
      // A slot number belongs to its page. A page without a slot of the variable leaves the finding to the first page that holds one.
      const holder = plan.slots.some(holds) ? plan : plans.find(({ slots }) => slots.some(holds));
      const slot = holder?.slots.find(holds);
      const key = `${holder?.index}|${variable.id}`;
      if (!holder || !slot || named.has(key)) continue;
      named.add(key);
      findings.push({ kind: "partial", command: `^FN${slot.sourceFn}`, pageIndex: outIndex(holder.index), loss: "fnQrRedrawn" });
    }
  }

  // Nothing changes the parse before this loop.
  const objectsOf = r.pages.map((page) => page.objects);
  for (const { index, page, literal, nameRemap, emitted } of plans) {
    const objects = literal.size > 0 ? substituteTemplateMarkersMap(page.objects, literal) : page.objects;
    objectsOf[index] = objects;
    // Rename this page's content markers onto the kept variable names.
    // Defensive walk into groups; the parser does not produce groups, but the
    // helper is shape-agnostic.
    if (nameRemap.size > 0) {
      rewireBindings(objects, nameRemap);
    }
    if (index === fold?.templateIndex) {
      const printed = printedOf(page);
      const ctx = printed && { label: pageLabelConfig(printed, {}), variables };
      for (const leaf of getAllLeaves(objects)) {
        const labelIndex = ctx ? homeLabelIndex(leaf, ctx) : 0;
        for (const name of extractTemplateRefs(getObjectStringContent(leaf) ?? "")) {
          templateReads.set(name, (templateReads.get(name) ?? new Set()).add(labelIndex));
        }
      }
    }
    // ^FO/^FT + rotation N (ZD230-verified mirror); rotated z needs the
    // axis-aware shift first. Text unshifted (import measurement fragile).
    for (const o of objects) {
      if (!BARCODE_1D_TYPES.has(o.type) || !verifiedZJustifyCombo(o)) continue;
      const fp = footprintDots(o, { ...page.labelConfig, dpmm: r.labelConfig.dpmm ?? dpmm }, variables);
      if (fp) {
        o.x -= fp.w;
        zNormalized = true;
      }
    }
    if (!emitted) continue;
    pages.push({ objects, ...emitted });
    pageSources.push({ span: page.span, objectSpans: page.objectSpans, objectFrames: page.objectFrames });
  }

  // Single-label design: block 0 wins where it speaks. Other settings fall through from the first
  // block that sets them, as driver dumps carry ^PW/^LL/^MM only in the job block. The ^PQ family
  // falls through only from a folded row, and the parser carries it across ^XA, so a row's own value differs from the page before.
  const labelConfig: Partial<LabelConfig> = { ...r.pages[0]?.labelConfig };
  const perFormat = new Set<string>(PER_FORMAT_ZPL_FIELDS);
  r.pages.forEach((page, i) => {
    const before = r.pages[i - 1]?.labelConfig as Record<string, unknown> | undefined;
    for (const [k, v] of Object.entries(page.labelConfig)) {
      const rowSet = folded.has(i) && JSON.stringify(before?.[k]) !== JSON.stringify(v);
      if (v === undefined || (perFormat.has(k) && !rowSet) || k in labelConfig) continue;
      (labelConfig as Record<string, unknown>)[k] = v;
    }
  });
  // The stream carried z on a 1D field, so the target firmware supports
  // it; without the gate a later edit would regenerate z-less shifted bytes.
  if (zNormalized) labelConfig.emit1dZJustify = true;
  // Fonts stay document-wide.
  if (r.labelConfig.customFonts) labelConfig.customFonts = r.labelConfig.customFonts;
  else delete labelConfig.customFonts;
  // The dpmm sidecar is a page-0 preamble that overrides size.
  if (r.labelConfig.dpmm !== undefined) {
    labelConfig.dpmm = r.labelConfig.dpmm;
    labelConfig.widthMm = r.labelConfig.widthMm;
    labelConfig.heightMm = r.labelConfig.heightMm;
  }

  // Dedup ^CW font entries by alias (a re-stated alias resolves to the last
  // definition, as on the printer).
  const fontEntries = labelConfig.customFonts ?? [];
  const byAlias = new Map<string, CustomFontMapping>();
  for (const m of fontEntries) {
    if (m.alias) byAlias.set(m.alias, m);
  }
  if (byAlias.size > 0) {
    labelConfig.customFonts = [...byAlias.values()];
  }

  // A row of separate labels is judged by the page as the design holds it, where every field lies on the label its writer finds it on.
  const designLabel = open && replaceImportLabel(open, labelConfig);
  for (const plan of plans) {
    const { index, page, slots, dropped, values, emitted } = plan;
    const onRow = designLabel && rewritesOnRow(plan, objectsOf[index] ?? [], pageLabelConfig(designLabel, emitted ?? {}), variables);
    if (!onRow && !values) continue;
    const written = new Map(page.variables.map((v) => [v.fnNumber, v.defaultValue]));
    for (const slot of slots) {
      const fn = slot.sourceFn;
      const own = written.get(fn);
      // The row names a default it drops where it drops it.
      if (!own || dropped.has(fn)) continue;
      const kept = slot.kept.defaultValue;
      // On the row the default stands for the slot as the value the parser read or as the text the fields of the source read from it.
      const rewritten = onRow ? (kept === own || kept === (values?.read(fn, own) ?? own)) && onRow.get(fn)?.(own, kept) : values?.rewrites.get(fn)?.(own, kept);
      if (rewritten) noteAsWritten(index, slot);
    }
  }

  // A field reads a few settings from its payload, which only the replayed rows carry, so the first
  // row's settings become the design's. Nothing else is taken: a row ran under its own block's stream state.
  if (fold && folded.size > 0) {
    // Paired from the end, as the parser's replay comparison is.
    const templateObjects = objectsOf[fold.templateIndex] ?? [];
    const rowObjects = fold.rows.filter((row) => folded.has(row.pageIndex)).map((row) => r.pages[row.pageIndex]?.objects ?? []);
    const rowLength = rowObjects[0]?.length ?? 0;
    const paired = templateObjects.slice(templateObjects.length - rowLength);
    const settingsOf = (o: LabelObject): string => JSON.stringify(payloadSettings(o));
    let disagree = false;
    paired.forEach((obj, k) => {
      const first = rowObjects[0]?.[k];
      if (!first || isGroup(obj) || isGroup(first) || first.type !== obj.type) return;
      obj.props = { ...obj.props, ...payloadSettings(first) } as typeof obj.props;
      const expected = settingsOf(first);
      if (rowObjects.some((objs) => objs.length === rowLength && objs[k] !== undefined && settingsOf(objs[k] as LabelObject) !== expected)) disagree = true;
    });
    if (disagree) findings.push({ kind: "partial", command: `^XF${r.pages[fold.rows[0]?.pageIndex ?? 0]?.recallFormatPath ?? ""}`, pageIndex: outIndex(fold.templateIndex), loss: "recallSettings" });
  }
  const slotsOf = new Map<Variable, ImportedSlot[]>();
  for (const slot of templateSlots) slotsOf.set(slot.kept, [...(slotsOf.get(slot.kept) ?? []), slot]);
  const templateVars = [...slotsOf.keys()];
  const reformedOf = new Map(templateVars.flatMap((kept) => {
    const reformed = asWritten.has(asWrittenKey(templateIndex, kept)) ? [] : (slotsOf.get(kept) ?? []).flatMap((slot) => {
      const rewrites = templateValues?.rewrites.get(slot.sourceFn);
      return rewrites ? [{ slot, rewrites }] : [];
    });
    return reformed.length > 0 ? [[kept, reformed] as const] : [];
  }));
  const foldedRows = fold?.rows.filter((row) => folded.has(row.pageIndex)) ?? [];
  // A recall of the design's row of separate labels carries one record for every label.
  const recordsOfRecall = (values: ReadonlyMap<number, string>): string[][] =>
    Array.from({ length: templatePerPrint }, (_, labelIndex) =>
      templateVars.map((kept) => {
        const own = slotsOf.get(kept) ?? [];
        const slotOn = (index: number) => own.find((s) => s.labelIndex === index);
        // A variable no field of the template reads stays on the first label, and a label without a slot of its own prints the design slot.
        const read = templateReads.get(kept.name)?.has(labelIndex) ?? labelIndex === 0;
        const slot = read ? slotOn(labelIndex) ?? slotOn(0) : undefined;
        if (!slot) return "";
        const filled = values.get(slot.sourceFn);
        // A slot the block left out prints the template's own ^FD, as on the printer.
        if (filled === undefined) return kept.defaultValue;
        // The slots of a variable on one label hold one value.
        // A value read from them counts only where every slot of the variable on that label that holds a value in the row reads it.
        const readings = templateValue && own.flatMap((s) => {
          const held = s.labelIndex === slot.labelIndex ? values.get(s.sourceFn) : undefined;
          return held === undefined ? [] : [templateValue(s.sourceFn, held) ?? held];
        });
        const cell = (readings && agreed(readings)) ?? filled;
        const raising = reformedOf.get(kept)?.find(({ slot: s, rewrites }) => {
          const held = s.labelIndex === slot.labelIndex ? values.get(s.sourceFn) : undefined;
          return held !== undefined && rewrites(held, cell);
        });
        if (raising) {
          noteAsWritten(templateIndex, raising.slot);
          reformedOf.delete(kept);
        }
        return cell;
      }),
    );
  const batchRows = foldedRows.flatMap((row) => recordsOfRecall(row.values));
  const batch: ZplImportResult["batch"] | undefined =
    fold && foldedRows.length > 0
      ? {
          dataset: {
            headers: templateVars.map((v) => v.name),
            rows: batchRows,
            source: { kind: "zpl", formatPath: r.pages[fold.templateIndex]?.storedFormatPath ?? "", importedAt: new Date().toISOString(), rowCount: batchRows.length },
          },
          columnMapping: { bindings: Object.fromEntries(templateVars.map((v) => [v.id, v.name])), headerSnapshot: templateVars.map((v) => v.name) },
        }
      : undefined;

  const printerProfile: Partial<PrinterProfile> = { ...r.printerProfile };
  // A design font claims only the upload it ships. An upload it merely references stays provisioning.
  const setupFonts = r.uploadedFonts.filter((f) => !r.embeddedFontPaths.has(f.path));
  for (const f of r.fontLosses) noteDocumentLoss(findings, f.command, FONT_LOSS[f.reason], f.span);
  // Refused here with a finding, or the whole profile patch fails and every field it carried drops in silence.
  const carriedFonts = setupFonts.flatMap(({ via, ...f }) => {
    const refusal = fontRefusal(f);
    if (refusal === undefined) return [f];
    noteDocumentLoss(findings, via, refusal);
    return [];
  });
  if (carriedFonts.length > 0) printerProfile.setupFonts = carriedFonts;
  const shipped = new Set(
    objectsOf.flatMap((objects) => exportableLeaves(objects)).flatMap((leaf) => {
      const props = leaf.props as ImageProps;
      const key = leaf.type === "image" && storedGraphicShips(props) ? uploadKey(props) : undefined;
      return key ? [`${key}\n${props._gfaCache ?? ""}`] : [];
    }),
  );
  const setupGraphics: SetupGraphic[] = [];
  for (const g of r.uploadedGraphics) {
    if (shipped.has(`${g.path}\n${g.gfa}`)) continue;
    if (!isSetupPath(g.path)) {
      noteDocumentLoss(findings, g.via, "unshippableGraphicName");
      continue;
    }
    const fit = setupGraphicFits(g.gfa);
    if (fit !== "ok") {
      noteDocumentLoss(findings, g.via, fit === "tooLarge" ? "oversizeUpload" : "unshippableUpload");
      continue;
    }
    setupGraphics.push({ path: g.path, gfa: g.gfa });
  }
  if (setupGraphics.length > 0) printerProfile.setupGraphics = setupGraphics;

  if (r.mixedPageGeometry) {
    const sizes = [
      ...new Set(
        r.pages
          .map((p) => p.labelSize)
          .filter((sz) => sz.widthMm !== undefined || sz.heightMm !== undefined)
          .map((sz) => `${sz.widthMm ?? ''}x${sz.heightMm ?? ''}`),
      ),
    ];
    findings.push({ kind: 'mixedPageGeometry', command: sizes.join(', '), pageIndex: 0, cause: 'size' });
  }

  // ^JM is per-format on the wire; the single-label model folds it to the
  // first object-bearing block's density (unset there means full density).
  let jmDiverges = false;
  const anchorIndex = objectsOf.findIndex((objects) => objects.length > 0);
  if (anchorIndex >= 0) {
    const anchorJm = r.pages[anchorIndex]?.labelConfig.jmDensity;
    if (anchorJm === undefined) delete labelConfig.jmDensity;
    else labelConfig.jmDensity = anchorJm;
  }
  // Pages carry their density only as an override from the design (unset = A),
  // so a block that prints at A under a B-folded design is pinned to 'A'.
  const designJm: JmDensity = labelConfig.jmDensity ?? 'A';
  for (const page of pages) {
    const pageJm: JmDensity = page.jmDensity ?? 'A';
    if (pageJm === designJm) delete page.jmDensity;
    else page.jmDensity = pageJm;
  }
  const keptHalf = labelConfig.jmDensity === 'B';
  for (const [i, page] of r.pages.entries()) {
    if (i <= anchorIndex || objectsOf[i]?.length === 0) continue;
    if ((page.labelConfig.jmDensity === 'B') !== keptHalf) {
      // Same page as the row's other findings, once per cause.
      const at = folded.has(i) && fold ? outIndex(fold.templateIndex) : outIndex(i);
      if (!findings.some((f) => f.kind === 'mixedPageGeometry' && f.cause === 'jm' && f.pageIndex === at)) {
        findings.push({ kind: 'mixedPageGeometry', command: '^JM', pageIndex: at, cause: 'jm' });
      }
      jmDiverges = true;
    }
  }

  const report = reportOf(findings);

  return {
    ...(batch ? { batch } : {}),
    labelConfig,
    printerProfile,
    pages,
    pageSources,
    variables,
    report,
    mixedPageGeometry: r.mixedPageGeometry || jmDiverges,
    unbalanced: r.unbalanced,
    decodedImages: r.decodedImages,
  };
}

/** Whether a variable on a slot the open document holds is that variable. Its default and prompt are unset or those of the document. */
const declaresOpenSlot = (open: Variable, joining: Variable): boolean =>
  (joining.defaultValue === "" || joining.defaultValue === open.defaultValue) && (joining.prompt === undefined || joining.prompt === open.prompt);

/** The imported pages and variables as they join an open document. */
export function joinOpenDocument(
  open: readonly Variable[],
  imported: { pages: Page[]; variables: readonly Variable[] },
): { pages: Page[]; variables: Variable[]; findings: ImportFinding[] } {
  const variables = [...open];
  const findings: ImportFinding[] = [];
  const renames = new Map<string, string>();
  const moves = new Map<number, number>();
  const used = new Set([...open, ...imported.variables].map((v) => v.fnNumber));
  const pageReading = (name: string): number => {
    const at = imported.pages.findIndex((page) => getAllLeaves(page.objects).some((leaf) => extractTemplateRefs(getObjectStringContent(leaf) ?? "").includes(name)));
    return at < 0 ? DOCUMENT_FINDING : at;
  };
  for (const joining of imported.variables) {
    const held = open.find((v) => v.fnNumber === joining.fnNumber);
    const free = held && !declaresOpenSlot(held, joining) ? nextFreeFnNumber([...used]) : null;
    if (held && free === null) {
      if (joining.name !== held.name) renames.set(joining.name, held.name);
      if (!declaresOpenSlot(held, joining)) findings.push({ kind: "fnDefaultDropped", command: `^FN${joining.fnNumber}`, pageIndex: pageReading(joining.name) });
      continue;
    }
    const fnNumber = free ?? joining.fnNumber;
    const moved = fnNumber !== joining.fnNumber;
    if (moved) {
      moves.set(joining.fnNumber, fnNumber);
      findings.push({ kind: "fnRenumbered", command: `^FN${joining.fnNumber} → ^FN${fnNumber}`, pageIndex: pageReading(joining.name) });
    }
    const name = uniqueVariableName(nameOnSlot(joining.name, joining.fnNumber, fnNumber), variables);
    if (name !== joining.name) renames.set(joining.name, name);
    used.add(fnNumber);
    variables.push({ ...joining, fnNumber, name });
  }
  if (renames.size === 0 && moves.size === 0) return { pages: imported.pages, variables, findings };
  // A slot moves on every label of its row.
  const movedTo = (slot: number): number | undefined => {
    const onRow = rowSlotOf(slot);
    const to = moves.get(onRow?.fnNumber ?? slot);
    return to === undefined ? undefined : slotOnLabel(to, onRow?.labelIndex ?? 0);
  };
  const pages = structuredClone(imported.pages).map((page) => {
    rewireBindings(page.objects, renames);
    return page.hostCommands === undefined ? page : { ...page, hostCommands: renumberFieldHostCommands(page.hostCommands, movedTo) };
  });
  return { pages, variables, findings };
}

/** Whether the stream is worth committing: content on a page, a setting, or a profile value. */
export function documentHasContent(imported: ZplImportResult): boolean {
  return (
    imported.pages.some(pageHasContent) ||
    Object.keys(imported.labelConfig).length > 0 ||
    Object.keys(imported.printerProfile).length > 0
  );
}

/** Current label patched with the imported stream, except ^JM, which the
 *  import always sets (absent means full density): inheriting the open
 *  document's mode would reinterpret every imported dot at the wrong scale. */
export function replaceImportLabel(
  current: LabelConfig,
  imported: Partial<LabelConfig>,
): LabelConfig {
  const merged = { ...current, ...imported };
  if (imported.jmDensity === undefined) delete merged.jmDensity;
  return merged;
}

/** Re-pin appended pages to their true ^JM density against the joined design.
 *  Append drops the import's own design density, so a page whose folded
 *  density differs from the target must carry it as an explicit override. */
export function rebaseAppendedPageDensity(
  pages: Page[],
  importJmDensity: JmDensity | undefined,
  designJmDensity: JmDensity | undefined,
): Page[] {
  const designJm = designJmDensity ?? 'A';
  const importJm = importJmDensity ?? 'A';
  return pages.map((p) => {
    const pageJm = p.jmDensity ?? importJm;
    return pageJm === designJm ? { ...p, jmDensity: undefined } : { ...p, jmDensity: pageJm };
  });
}

export function mergeSetupUploads(
  current: Partial<PrinterProfile>,
  imported: Partial<PrinterProfile>,
): { patch: Partial<PrinterProfile>; changed: { fonts: number; graphics: number } } {
  const patch = { ...imported };
  const changed = { fonts: 0, graphics: 0 };
  if (imported.setupFonts) {
    const r = mergeSetupEntries(current.setupFonts, imported.setupFonts);
    patch.setupFonts = r.merged;
    changed.fonts = r.changed;
  }
  if (imported.setupGraphics) {
    const r = mergeSetupEntries(current.setupGraphics, imported.setupGraphics);
    patch.setupGraphics = r.merged;
    changed.graphics = r.changed;
  }
  return { patch, changed };
}

/** Routing for imported setup commands. */
export type SetupCommandChoice = "keep" | "setupScript" | "remove";

/** Apply a SetupCommandChoice to a parsed import (pure). The label re-emits
 *  setup commands only via overlay raw bytes, so routing them out drops those
 *  pages' overlays: model regen never emits setup commands. */
export function routeSetupCommands(
  choice: SetupCommandChoice,
  result: ZplImportResult,
): { printerProfile: Partial<PrinterProfile>; pages: Page[]; keptPageIndexes: number[] } {
  if (choice === "keep") {
    return {
      printerProfile: result.printerProfile,
      pages: result.pages,
      keptPageIndexes: result.pages.map((_p, i) => i),
    };
  }
  const riskPages = riskPageIndexes(result.report);
  // A routed page left empty (setup-only block) must not survive as a blank
  // page; keptPageIndexes lets the report drop/remap its findings.
  const dropped = dropPageOverlays(result.pages, (_p, i) => riskPages.has(i));
  const pages: Page[] = [];
  const keptPageIndexes: number[] = [];
  dropped.forEach((p, i) => {
    if (pageEmits(p) || !riskPages.has(i)) {
      pages.push(p);
      keptPageIndexes.push(i);
    }
  });
  if (choice === "setupScript") {
    return { printerProfile: result.printerProfile, pages, keptPageIndexes };
  }
  // remove: every other profile field is replayRisk-derived, so keeping only the uploads strips exactly those.
  const { setupFonts, setupGraphics } = result.printerProfile;
  const printerProfile: Partial<PrinterProfile> = {
    ...(setupFonts ? { setupFonts } : {}),
    ...(setupGraphics ? { setupGraphics } : {}),
  };
  return { printerProfile, pages, keptPageIndexes };
}

/** In-place rewrite of cross-block variable references on freshly-parsed objects
 *  (not yet in the store, so mutation is safe). Renames `«name»` content markers
 *  to the kept (merged or renumbered) variable's name. The pages must NOT be
 *  marked dirty: their captured bytes stay valid as-is, and an unedited later
 *  page would otherwise lose its original ^FD default on export. */
function rewireBindings(
  objects: LabelObject[],
  nameRemap: ReadonlyMap<string, string>,
): void {
  for (const obj of objects) {
    const leaf = obj as { props?: { content?: string } };
    if (typeof leaf.props?.content === "string") {
      // Single pass against original names: a cross-block swap can't cascade.
      leaf.props.content = renameTemplateMarkers(leaf.props.content, nameRemap);
    }
    if (obj.type === "group" && "children" in obj) {
      rewireBindings(obj.children, nameRemap);
    }
  }
}
