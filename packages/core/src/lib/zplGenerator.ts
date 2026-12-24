import { mmToDots } from './coordinates';
import { CONTROL_BYTES_RE } from './binaryText';
import { unsafeRawFieldSpans } from './zplParser/helpers';
import { hostCommandTokens, isFieldHostCommand, splitHostCommands, type HostCommandPlacement } from './hostCommands';
import { rewriteRawFieldSpans } from './zplParser/decoders/gfa';
import { clocksUnarmed, embedsUnarmed, emittedTemplatePayload, getEntry, RAW_FD_FORM, takesSlot, writesField } from '../registry';
import { fdField, fnDeclaration, hostPlaceholderField, stripZplCommandChars } from '../registry/zplHelpers';
import { printerAnchoredX } from './printerAnchor';
import { stripZplParamChars } from './zplParams';
import { storageKey, storageRefMatchesPath } from './storagePath';
import { batchComposes, formatDelivery, formsTakeOwnSlots, keepsNamedFormat, namedFormatPath, ownDataFollowsReaders, recallOnlyPath, recallSupplies } from './storedFormat';
import {
  extractTemplateRefs,
  hasTemplateMarkers,
  pickEmbedChar,
} from './fnTemplate';
import { hasClockMarkers } from './fcTemplate';
import { boundColumnIndex, getObjectStringContent, resolveVariableValue, type ActiveRow } from './variableBinding';
import { classifyField, fieldVariableRefs, singleBinds } from './variableField';
import { HOST_PLACEHOLDER_FIELD_REFUSALS, HOST_PLACEHOLDER_REFUSALS, patternEdgeCount, type HostPlaceholderPattern } from './hostPlaceholder';
import { err, ok, type Result } from './result';
import { fnConsumerBuckets } from './gs1ModeDFns';
import { NO_SLOT_WRITES, ownDataWrites, slotFormOf, slotLayout, slotLayouts, variablesReformedByOwnSlots, withFormSlots, type SlotLayout } from './slotForms';
import { composedForBlock, composedForRecall, type ComposedSlots, type RecallComposed } from './composedFields';
import { resolveControlMarkers } from '../types/controlKey';
import { clockCtxFromLabel } from './markerResolve';
import { formatLabelMetaComment, labelMetaOf, stripSidecarComments, zplForExport } from './zplLabelMeta';
import { designAsPageLabel, jmDensityOf } from '../types/LabelConfig';
import type { ClockOffset, CustomFontMapping, JmDensity, LabelConfig, PageLabel } from '../types/LabelConfig';
import type { SlotWrites, ZplEmitContext } from '../types/ZplEmit';
import { baseVariableOf, formSlotOf, type DesignVariable, type PrintedVariable, type Variable } from '../types/Variable';
import { exportableLeaves, isGroup, pageLabelConfig, withoutStoredFormat, type LabelObject, type LeafObject, type Page } from '../types/Group';
import { printedPage, printedRow, reachedRow, type PrintedRow, type RepeatCtx } from './repeatCopies';
import { labelsReached, printsOf, recordsPerPrint, variablesOnRow } from './labelsAcross';
import { designIdOf, repeatCopySource } from './repeatCopyId';
import { isOverlayConsistent, MIN_DF_SPAN, MIN_JM_SPAN, type BlockOverlay, type DfSpan, type FormatHead, type JmSpan, type OverlayFrame, type UploadSegment } from './zplOverlay/overlay';
import type { SourceSpan } from './zplParser/types';
import { reconstructBlockHead, storedFormatSpanOf } from './zplHeadScan';
import type { ObjectBoundsCtx } from './objectBounds';
import { emittedAnchorDots } from './emittedAnchor';
import { formatFontDownloadFromPath } from './customFonts';
import { graphicUploadLine, storedGraphicShips, uploadKey, type ImageProps } from '../registry/image';

function formatDownloadObject(m: CustomFontMapping): string | undefined {
  if (!m.embedInZpl || !m.path) return undefined;
  return formatFontDownloadFromPath(m.path);
}

/** Render a leaf to its field bytes, prefixed with its ^FX comment when set.
 *  Shared by the model generator and the overlay regeneration path so the two
 *  never drift on comment handling. */
function emitFieldBody(obj: LeafObject, emitCtx: ZplEmitContext): string {
  const zpl = getEntry(obj.type)?.toZPL(obj, emitCtx) ?? '';
  return obj.comment ? `^FX${stripZplCommandChars(obj.comment)}\n${zpl}` : zpl;
}

/** Every reason a placeholder export gives, grouped by what it refuses. Each kind is one wire value. */
export const PLACEHOLDER_EXPORT_REFUSALS = {
  /** Why an object cannot go out: its entry's refusal, an unknown type, a colliding comment, or its place off the label. */
  object: [...HOST_PLACEHOLDER_REFUSALS, 'unknownType', 'commentCollides', 'droppedField'],
  /** Why the data of a field cannot carry its placeholders. */
  field: HOST_PLACEHOLDER_FIELD_REFUSALS,
  /** Why a page cannot go out. */
  page: ['separateLabels', 'recallPage', 'storedFormat', 'hostVerification'],
  /** Why the finished ZPL cannot go out. The pattern then occurs outside every field, so no page is named. */
  document: ['patternInZpl', 'patternInMetadata'],
} as const;

export const PLACEHOLDER_EXPORT_REFUSAL_KINDS = [
  ...PLACEHOLDER_EXPORT_REFUSALS.object,
  ...PLACEHOLDER_EXPORT_REFUSALS.field,
  ...PLACEHOLDER_EXPORT_REFUSALS.page,
  ...PLACEHOLDER_EXPORT_REFUSALS.document,
] as const;
export type PlaceholderExportRefusalKind = (typeof PLACEHOLDER_EXPORT_REFUSAL_KINDS)[number];

export interface PlaceholderExportRefusal {
  kind: PlaceholderExportRefusalKind;
  pageIndex?: number;
  objectId?: string;
  variable?: string;
}

/** A verdict of a placeholder export: the refusals, or the number of pattern edges the accepted field data holds. */
interface PlaceholderVerdict<R = PlaceholderExportRefusal> {
  refusals: R[];
  patternEdges: number;
}

/** Why a page cannot go into a placeholder export, undefined where it can. */
function placeholderPageRefusal(label: PageLabel): (typeof PLACEHOLDER_EXPORT_REFUSALS.page)[number] | undefined {
  // A label of a separate row names its variables with a mark that no host knows.
  if (recordsPerPrint(label) > 1) return 'separateLabels';
  if (recallOnlyPath(label) !== undefined) return 'recallPage';
  // A stored format without ^FN prints nothing and keeps the values of one fill.
  if (label.storedFormatPath !== undefined) return 'storedFormat';
  // ^HV names an ^FN slot, and a placeholder export has none.
  return splitHostCommands(label.hostCommands).field.length > 0 ? 'hostVerification' : undefined;
}

/** The verdict on one leaf as the page emits it. */
function placeholderLeafVerdict(
  obj: LeafObject,
  emitCtx: ZplEmitContext,
  pattern: HostPlaceholderPattern,
): PlaceholderVerdict<Omit<PlaceholderExportRefusal, 'pageIndex' | 'objectId'>> {
  const entry = getEntry(obj.type);
  const commented = obj.comment && patternEdgeCount(stripZplCommandChars(obj.comment), pattern) > 0 ? [{ kind: 'commentCollides' as const }] : [];
  const readsVariable = fieldVariableRefs(obj, emitCtx.variables ?? []).length > 0;
  // An object of an unknown type writes nothing, so its placeholder would go missing.
  const unfit = readsVariable ? (entry ? entry.hostPlaceholderRefusal(obj) : 'unknownType') : null;
  if (unfit) return { refusals: [...commented, { kind: unfit }], patternEdges: 0 };
  const data = entry?.fieldData(obj, emitCtx);
  const field = data && hostPlaceholderField(data, emitCtx, pattern, getObjectStringContent(obj) ?? data.content);
  if (field && !field.ok) return { refusals: [...commented, ...field.error], patternEdges: 0 };
  return { refusals: commented, patternEdges: field ? field.value.patternEdges : 0 };
}

/** The verdict on one page, asked before any of it is written. */
function placeholderPageVerdict(label: PageLabel, row: PrintedRow, pattern: HostPlaceholderPattern, pageIndex: number): PlaceholderVerdict {
  const unfit = placeholderPageRefusal(label);
  if (unfit) return { refusals: [{ pageIndex, kind: unfit }], patternEdges: 0 };
  const { shifted, emitCtx } = planRow(label, row, undefined, pattern);
  // A leaf the label home or the label top pushes off the label emits nothing, so its placeholder would go missing.
  const kept = new Set(exportableLeaves(shifted).map((o) => o.id));
  const dropped = exportableLeaves(row.objects).filter((leaf) => !kept.has(leaf.id) && fieldVariableRefs(leaf, row.variables).length > 0);
  const leaves = exportableLeaves(shifted).map((leaf) => ({ leaf, verdict: placeholderLeafVerdict(leaf, emitCtx, pattern) }));
  // A copy on a row of labels reports as the object of the design.
  const at = (leaf: LeafObject) => ({ pageIndex, objectId: designIdOf(leaf.id) });
  return {
    refusals: [
      ...dropped.map((leaf) => ({ ...at(leaf), kind: 'droppedField' as const })),
      ...leaves.flatMap(({ leaf, verdict }) => verdict.refusals.map((refusal) => ({ ...at(leaf), ...refusal }))),
    ],
    patternEdges: leaves.reduce((n, { verdict }) => n + verdict.patternEdges, 0),
  };
}

const endsField = (zpl: string): boolean => /\^FS\s*$/i.test(zpl);

interface SlotPlan {
  writes: SlotWrites;
  /** Whether the block stores under the name of the page. */
  named: boolean;
  /** The plain variables of the row, handed to the emit context. */
  plain?: ReadonlySet<number>;
}

/** ^FO x/y maximum (spec p. 201). */
const FO_MAX = 32000;
const ZERO_FRAME: OverlayFrame = { homeX: 0, homeY: 0, top: 0 };

/** An unpositioned ^FN declaration prints as a stray field at the origin (ZD230), so it
 *  parks at the farthest point ^FO can address and still supplies the ^FE default. What the
 *  printer adds (^LH, ^LT) or rescales (^MU) is taken out; ^LS pulls x back only, so y parks too. */
function fnDeclarationOrigin(label: LabelConfig, frame: OverlayFrame = ZERO_FRAME): string {
  const mu = label.muResampling;
  const ratio = mu ? mu.outputDpi / mu.formatDpi : 1;
  const far = Math.min(FO_MAX, Math.floor(FO_MAX / ratio));
  const park = (n: number): number => Math.min(FO_MAX, Math.max(0, n));
  return `^FO${park(far - frame.homeX)},${park(far - frame.homeY - frame.top)}`;
}

/** Plan header ^FN declarations and ^SO clock offsets for inline-embed templates, plus the emit context. */
export function planTemplateHeader(
  shifted: LabelObject[],
  label: LabelConfig,
  variables: readonly Variable[],
  frame: OverlayFrame | undefined,
  bareFnSlots?: ReadonlySet<number>,
  /** A placeholder export declares no slot and arms no ^FE. */
  hostPattern?: HostPlaceholderPattern,
  slotPlan?: SlotPlan,
): { headerLines: string[]; emitCtx: ZplEmitContext } {
  const slotWrites = slotPlan?.writes;
  const origin = fnDeclarationOrigin(label, frame);
  // O(N+V) vs O(N*V) per-marker re-scan.
  const varsByName = new Map(variables.map((v) => [v.name, v]));
  const buckets = fnConsumerBuckets(shifted, variables);
  const fields = exportableLeaves(shifted).filter((o) => writesField(o, variables, clockCtxFromLabel(label)));
  const finished = (fn: number): boolean => slotWrites?.has(fn) === true || slotPlan?.plain?.has(fn) === true;
  const plainSharedFns = slotPlan ? new Set([...buckets.plainShared].filter((fn) => !finished(fn))) : buckets.plainShared;

  const templatePayloads: string[] = [];
  let armsClock = false;
  // Referenced Variable per fn, so the header declares exactly what this
  // page's templates use.
  const templateVarsByFn = new Map<number, Variable>();
  const singleBindFns = new Set<number>();
  // Group exclusion cascades: a hidden single-bind must not suppress the
  // header default its visible template co-consumer depends on.
  for (const leaf of fields) {
    const c = getObjectStringContent(leaf);
    if (c === undefined) continue;
    // Content == exactly one known marker is single-bind: emitted inline as
    // ^FN by fdFieldFor, so it must NOT also be declared in the header block.
    const cls = classifyField(c, variables);
    if (cls.kind === "single") {
      singleBindFns.add(cls.variable.fnNumber);
      continue;
    }
    const scan = emittedTemplatePayload(leaf, c, variables);
    // Chips-only payloads arm no ^FE (they emit as invocations/bytes), so
    // their literals must not constrain the embed-char pick.
    if (hasTemplateMarkers(resolveControlMarkers(c))) {
      templatePayloads.push(scan);
      // A field that finds no ^FE character embeds nothing, so it declares no slot. Its data still counts for the pick.
      if (!embedsUnarmed(leaf, variables)) {
        for (const name of extractTemplateRefs(c)) {
          const v = varsByName.get(name);
          if (v) templateVarsByFn.set(v.fnNumber, v);
        }
      }
    }
    armsClock ||= hasClockMarkers(c) && !clocksUnarmed(leaf, variables, hostPattern);
  }
  // FN-definition lines and their defaults never arm ^FE (firmware honours it
  // only for the next ^FD), so only the armed template payloads need the scan.
  const pickedEmbedChar =
    templatePayloads.length > 0 ? pickEmbedChar(templatePayloads) : '#';
  const headerLines: string[] = [];
  const emitCtx: ZplEmitContext = { label, variables, anchoredX: (o) => printerAnchoredX(o as LabelObject, label, variables) };
  if (plainSharedFns.size > 0) emitCtx.rawFdFns = plainSharedFns;
  if (slotWrites) emitCtx.slotWrites = slotWrites;
  if (slotPlan?.plain) emitCtx.plainFields = slotPlan.plain;
  if (bareFnSlots && bareFnSlots.size > 0) emitCtx.bareFnSlots = bareFnSlots;
  if (hostPattern) emitCtx.placeholderExport = { pattern: hostPattern };

  if (!hostPattern) {
    const formOf = slotFormOf(slotWrites ?? NO_SLOT_WRITES, variables, fields, buckets);
    for (const [fn, v] of [...templateVarsByFn].sort(([a], [b]) => a - b)) {
      if (singleBindFns.has(fn)) continue;
      // A recall-supplied slot still needs a field to land in; a ^FD here would seal it against the recall (ZD230).
      if (emitCtx.bareFnSlots?.has(fn)) {
        headerLines.push(`${origin}${fnDeclaration(v)}^FS`);
        continue;
      }
      const def = formOf(v).write(v.defaultValue);
      // A stored empty ^FD prints as a stray field once a recall fills the slot, as measured on the ZD230.
      headerLines.push(`${origin}${fnDeclaration(v)}${slotPlan?.named && def === '' ? '^FS' : fdField(def)}`);
    }
    if (pickedEmbedChar !== null) emitCtx.embedChar = pickedEmbedChar;
  }

  if (armsClock) {
    // ^SO precedes the per-field ^FC armings so the offsets are set when the firmware activates the clock chars.
    // ^SO stays set on the printer, so a label that arms a clock writes it again.
    const so2 = formatSetOffset(2, label.secondaryClockOffset);
    const so3 = formatSetOffset(3, label.tertiaryClockOffset);
    if (so2) headerLines.push(so2);
    if (so3) headerLines.push(so3);
  }

  return { headerLines, emitCtx };
}

/** ^SOa,b,c,d,e,f,g where a=clock# (2 or 3), then wire order
 *  months,days,years,hours,minutes,seconds. Returns null when the
 *  offset is absent or all-zero (in which case the channel falls
 *  back to the primary RTC and the command is redundant). */
function formatSetOffset(
  clock: 2 | 3,
  offset: ClockOffset | undefined,
): string | null {
  if (!offset) return null;
  const slots = [
    offset.months ?? 0,
    offset.days ?? 0,
    offset.years ?? 0,
    offset.hours ?? 0,
    offset.minutes ?? 0,
    offset.seconds ?? 0,
  ];
  if (slots.every((v) => v === 0)) return null;
  return `^SO${clock},${slots.join(',')}`;
}

/** Head-less replay block, once a density decision is due: self-declares
 *  target -> keep, latch wire; contradiction, or due with no self-declaration
 *  -> regenerate; nothing due (target === wire) -> replay as-is. */
function headlessAction(
  selfDeclared: JmDensity | undefined,
  target: JmDensity,
  wireJm: JmDensity | undefined,
): 'keep' | 'regenerate' | 'replay' {
  if (selfDeclared === target) return 'keep';
  return selfDeclared !== undefined || target !== wireJm ? 'regenerate' : 'replay';
}

/** Each page becomes its own ^XA..^XZ block (separate labels to the printer).
 *  A page imported with a source-patch overlay replays its original bytes
 *  verbatim except for edited/added/removed objects; everything else
 *  regenerates from the model. Any inconsistency falls back to regeneration.
 *  For a format the printer holds, the slots come from `design` and their values from `variables`. */
export function generateMultiPageZPL(
  label: LabelConfig,
  pages: Page[],
  variables: readonly DesignVariable[] = [],
  design: readonly DesignVariable[] = variables,
): string {
  return generateMultiPageZplWithMap(label, pages, variables, design).text;
}

/** Document-absolute [start, end) of one leaf's emitted bytes: `text.slice(start, end)`
 *  is exactly what the export carries for that object (its ^FX comment included). */
export interface EmitSpan {
  pageIndex: number;
  objectId: string;
  start: number;
  end: number;
}

/** One page's block in the export text. `formatStart` is the offset of its ^XA, or of the block on a replayed first page. */
export interface BlockSpan extends SourceSpan {
  formatStart: number;
}

/** Cuts the blocks the way the parser cuts pages: from each ^XA to the next, the first from the start. */
export function blockPageSpans(blocks: readonly BlockSpan[], length: number): SourceSpan[] {
  return blocks.map((b, i) => ({ start: i === 0 ? 0 : b.formatStart, end: blocks[i + 1]?.formatStart ?? length }));
}

/** The export text plus one span per emitted leaf and one block range per page, from
 *  the same emit walk (never a re-parse). Spans are ascending and non-overlapping;
 *  hidden/excluded/dropped leaves have none. */
export function generateMultiPageZplWithMap(
  label: LabelConfig,
  designPages: Page[],
  variables: readonly DesignVariable[] = [],
  design: readonly DesignVariable[] = variables,
): { text: string; spans: EmitSpan[]; blocks: BlockSpan[] } {
  return emitDocument(label, designPages, variables, design);
}

/** The design as ZPL a host system fills by text: every variable is its placeholder in a plain ^FD. A refusal anywhere yields no ZPL. */
export function generatePlaceholderZpl(
  label: LabelConfig,
  designPages: Page[],
  variables: readonly DesignVariable[],
  pattern: HostPlaceholderPattern,
  keepMetadata = false,
): Result<string, PlaceholderExportRefusal[]> {
  const verdicts = printedRows(label, designPages, variables).map(({ page, row }, pageIndex) =>
    placeholderPageVerdict(pageLabelConfig(label, page), row, pattern, pageIndex));
  const refusals = verdicts.flatMap((v) => v.refusals);
  if (refusals.length > 0) {
    const seen = new Set<string>();
    return err(refusals.filter((r) => {
      const key = JSON.stringify([r.pageIndex, r.objectId, r.kind, r.variable]);
      return !seen.has(key) && seen.add(key);
    }));
  }
  const { text } = emitDocument(label, designPages, variables, variables, pattern);
  const plain = stripSidecarComments(text);
  const inFields = verdicts.reduce((n, v) => n + v.patternEdges, 0);
  const inPlain = patternEdgeCount(plain, pattern);
  // A half of the pattern beyond the fields sits in a command.
  const outside: PlaceholderExportRefusal[] = [
    ...(inPlain === inFields ? [] : [{ kind: 'patternInZpl' as const }]),
    ...(keepMetadata && patternEdgeCount(text, pattern) !== inPlain ? [{ kind: 'patternInMetadata' as const }] : []),
  ];
  return outside.length > 0 ? err(outside) : ok(zplForExport(text, keepMetadata));
}

/** The pages whose imported bytes a placeholder export drops, since it writes every page from the model. */
export function pagesLosingImportedBytes(pages: readonly Page[]): number[] {
  return pages.flatMap((page, pageIndex) => (page.overlay && isOverlayConsistent(page.overlay) ? [pageIndex] : []));
}

/** Every page with the row it prints, so replay, upload ledger and regeneration share one object list. */
function printedRows(label: LabelConfig, designPages: Page[], variables: readonly DesignVariable[]): { page: Page; row: PrintedRow }[] {
  return designPages.map((p) => {
    const { page, row } = printedPage(p, label, variables);
    return { page, row: askedWhereEmitted(pageLabelConfig(label, p), row) };
  });
}

function emitDocument(
  label: LabelConfig,
  designPages: Page[],
  variables: readonly DesignVariable[],
  design: readonly DesignVariable[],
  /** When set, the document is a placeholder export. */
  hostPattern?: HostPlaceholderPattern,
): { text: string; spans: EmitSpan[]; blocks: BlockSpan[] } {
  const printed = printedRows(label, designPages, variables);
  const pages = printed.map((p) => p.page);
  let out = '';
  const spans: EmitSpan[] = [];
  const blocks: BlockSpan[] = [];
  // ^JM persists on the wire, so a block only declares a density the preceding
  // blocks didn't set. `undefined` means nothing declared one yet, so a block
  // inheriting its ^JM from outside this export gets the declaration back.
  let wireJm: JmDensity | undefined;
  // A recalled format sets whatever density it stored, so the block after it declares its own.
  let wireUnknown = false;
  const ledger = uploadLedger(pages);
  const shippedFonts = new Set<string>();
  printed.forEach(({ page: p, row }, pageIndex) => {
    const pageLabel = pageLabelConfig(label, p);
    const carried = new Set((p.overlay?.segments ?? []).flatMap((seg) => (seg.kind === 'upload' ? [seg.key] : [])));
    const policy = ledger.policyFor(carried);
    const recallPath = recallOnlyPath(pageLabel);
    const formed = recallPath === undefined && keepsNamedFormat(pageLabel) ? formedRow(pageLabel, row) : undefined;
    const written = formed?.row ?? row;
    const slotPlan = formed?.plan ?? ownDataPlan(pageLabel, row);
    const regenPage = () => generateZplBlock(pageLabel, written, undefined, policy.omit, shippedFonts, hostPattern, slotPlan);
    if (recallPath !== undefined) {
      // The printer holds the format, so the job keeps only the uploads it still ships and fills every slot.
      const held = generateZplBlock(askingFieldQuestions(pageLabel), row, undefined, policy.omit, shippedFonts);
      ledger.settle(carried, held.uploads ?? []);
      if (out.length > 0 && !out.endsWith('\n')) out += '\n';
      const base = out.length;
      const recalls = heldRecalls(pageLabel, row, design, NO_ROWS, NO_BINDINGS);
      const asks = recallHostCommands(pageLabel, 'first');
      out += `${held.preamble ?? ''}${recallBlock(recallPath, recallFields(recalls), asks)}`;
      const lead = (held.preamble?.length ?? 0) + asks.immediate.reduce((n, line) => n + line.length + 1, 0);
      blocks.push({ start: base, end: out.length, formatStart: base + lead });
      wireUnknown = true;
      return;
    }
    let emitted: PageBlock;
    if (hostPattern) {
      // Captured bytes would replay their ^FN slots, so a page of a placeholder export comes from the model alone.
      emitted = regenPage();
    } else {
      try {
        const reformed = p.overlay && formed && formsTakeOwnSlots(pageLabel) !== (p.overlay.slotsInForms === true) ? reformedSlots(pageLabel, p.overlay, row) : undefined;
        emitted = emitPageBlock(pageLabel, { ...p, objects: written.objects }, written.variables, policy, shippedFonts, slotPlan, reformed);
      } catch (err) {
        // A throw here is an unexpected bug, not an expected inconsistency (those
        // are handled internally); warn instead of failing silently, then regenerate.
        console.warn('emitPageBlock failed, regenerating page from model', err);
        emitted = regenPage();
      }
    }
    // Unset means full density, so a page after a ^JMB page resets the wire;
    // while nothing is declared yet there is nothing to reset.
    const target = pageLabel.jmDensity ?? (wireJm || wireUnknown ? 'A' : undefined);
    // A replayed block whose head the parser never recorded (or whose bytes
    // moved) has no place to splice a declaration; a density-only scan of its
    // bytes (cold path) decides instead of always regenerating.
    if (!emitted.head) {
      const cold = reconstructBlockHead(emitted.block);
      const action = target === undefined ? 'keep' : headlessAction(cold.density, target, wireUnknown ? undefined : wireJm);
      // Bytes that disagree on the ^DF regenerate too: there is no head to splice.
      if (action === 'regenerate' || cold.storedFormat?.path !== pageLabel.storedFormatPath) {
        emitted = regenPage();
      } else if (action === 'keep' && target !== undefined) {
        // applyJmDensity can't read a head-less block, so latch the wire here.
        wireJm = target;
      }
    }
    if (emitted.head && !emitted.head.dfSpans?.length && pageLabel.storedFormatPath !== undefined && wouldStoreAHostCommand(emitted.block, emitted.head)) {
      emitted = regenPage();
    }
    const stored = applyStoredFormat(emitted, pageLabel.storedFormatPath);
    emitted = { ...emitted, block: stored.block, head: stored.head };
    const applied = applyJmDensity(emitted, pageLabel.jmDensity, !wireUnknown && target === wireJm ? undefined : target);
    const block = applied.block;
    // Track what the block actually carries, not the intent: an unreachable
    // head would leave the next block believing a density the wire never got.
    wireJm = applied.wireJm ?? wireJm;
    wireUnknown = false;
    // An overlay page already carries the inter-block separator captured at
    // import (the splitter folds it into the preceding block). Only insert a
    // newline when the previous block didn't end with one (a fresh or
    // fallback page), so multi-page round-trips stay byte-identical and stable.
    if (out.length > 0 && !out.endsWith('\n')) out += '\n';
    const base = out.length;
    const sep = block.includes('\r\n') ? '\r\n' : '\n';
    ledger.settle(carried, emitted.uploads ?? []);
    const preamble = emitted.replayed ? ledger.shipFor(p.objects).map((l) => `${l}${sep}`).join('') : '';
    out += preamble + block;
    // A regenerated block's ^XA sits behind the preamble it sends ahead.
    const lead = emitted.replayed ? 0 : (emitted.preamble?.length ?? 0);
    blocks.push({ start: base, end: out.length, formatStart: base + preamble.length + lead });
    for (const s of emitted.spans) {
      // The ^JM edits are in the bytes the ^DF edits left, so they apply second.
      const moved = shiftSpan(shiftSpan(s, stored.edits), applied.edits);
      spans.push({
        pageIndex,
        objectId: s.objectId,
        start: base + preamble.length + moved.start,
        end: base + preamble.length + moved.end,
      });
    }
  });
  return { text: out, spans, blocks };
}


/** One page's emitted bytes plus the format head they carry (`undefined` when unknown). */
interface PageBlock {
  block: string;
  head: FormatHead | undefined;
  spans: ObjectSpan[];
  /** Every line ahead of ^XA, each with its newline, so a recall job can keep them and drop the rest. */
  preamble?: string;
  replayed?: true;
  /** Keys of the graphic uploads the block's bytes ship, replayed or emitted. */
  uploads?: readonly string[];
}

/** How a replayed block treats its upload segments: `omit` names keys the wire already holds. */
interface UploadPolicy {
  omit: ReadonlySet<string>;
  keep: (seg: UploadSegment) => boolean;
}

/** Tracks, block by block, which upload keys the wire holds and which a block carried but dropped. */
function uploadLedger(pages: readonly Page[]) {
  const edited = pages.some(pageEdited);
  const state = edited ? classifyUploads(pages) : undefined;
  const held = new Set<string>();
  const lost = new Set<string>();
  const hold = (keys: readonly string[]) => {
    for (const key of keys) if (!state?.divergent.has(key)) held.add(key);
  };
  return {
    /** A block never omits its own keys, since it may drop its upload bytes and then has to ship them. */
    policyFor(carried: ReadonlySet<string>): UploadPolicy {
      const omit = new Set([...held].filter((key) => !carried.has(key)));
      return {
        omit,
        keep: (seg) => !omit.has(seg.key) && !seg.short && (!state || state.replayable.has(seg.key)),
      };
    },
    /** Records what a block shipped. Keys it carried but dropped fall due for a later recall. */
    settle(carried: ReadonlySet<string>, shipped: readonly string[]): void {
      hold(shipped);
      for (const key of carried) if (!held.has(key)) lost.add(key);
    },
    /** ~DY lines a replayed block owes the wire. Untouched, only what a regenerated block lost. */
    shipFor(objects: LabelObject[]): string[] {
      const shipped = graphicUploadLines(objects, (key) => !held.has(key) && (edited || lost.has(key)));
      hold(shipped.keys);
      return shipped.lines;
    },
  };
}

/** Block-relative [start, end) of one leaf's emitted bytes. */
interface ObjectSpan {
  objectId: string;
  start: number;
  end: number;
}

/** Density the head declares: the last VALID `^JM` wins, mirroring the parser
 *  (which ignores an invalid one rather than letting it clear the density).
 *  Undefined when nothing readable is declared. */
function declaredJm(block: string, head: FormatHead): JmDensity | undefined {
  for (let i = head.jmSpans.length - 1; i >= 0; i--) {
    const span = head.jmSpans[i];
    if (!span) continue;
    const v = jmDensityOf(block.slice(span.start + MIN_JM_SPAN, span.end), span.delim);
    if (v) return v;
  }
  return undefined;
}

/** True while the head's offsets still land, in bounds and in order, on the
 *  commands they were recorded for; a shifted or malformed head fails so the
 *  caller regenerates instead of splicing bytes it never owned. */
function headMatches(block: string, head: FormatHead): boolean {
  const nameAt = (at: number): string => block.slice(at + 1, at + 3).toUpperCase();
  if (head.at > block.length) return false;
  if (head.at > 0 && (block[head.at - 3] !== head.caret || nameAt(head.at - 3) !== 'XA')) {
    return false;
  }
  let cursor = 0;
  for (const s of head.jmSpans) {
    if (s.start < cursor || s.end < s.start + MIN_JM_SPAN || s.end > block.length) return false;
    if (block[s.start] !== (s.caret) || nameAt(s.start) !== 'JM') return false;
    cursor = s.end;
  }
  cursor = 0;
  for (const s of head.dfSpans ?? []) {
    if (s.start < cursor || s.end < s.start + MIN_DF_SPAN || s.end > block.length) return false;
    if (block[s.start] !== s.caret || nameAt(s.start) !== 'DF') return false;
    // The payload is re-read too: a span stretched past its line would cut the bytes behind it.
    const payload = block.slice(s.start + MIN_DF_SPAN, s.end);
    if (payload.includes(s.caret) || /[\r\n]/.test(payload)) return false;
    cursor = s.end;
  }
  return true;
}

/** A span after `edits` (all in the span's own offsets): an edit before it moves it, one inside it grows it. */
function shiftSpan<S extends { start: number; end: number }>(span: S, edits: readonly HeadEdit[]): S {
  let start = span.start;
  let end = span.end;
  for (const e of edits) {
    if (e.at <= span.start) {
      start += e.delta;
      end += e.delta;
    } else if (e.at < span.end) {
      end += e.delta;
    }
  }
  return { ...span, start, end };
}

/** The head after `edits`; `at` sits just past the ^XA, which no edit touches. */
function shiftHead(head: FormatHead, edits: readonly HeadEdit[], dfSpans: readonly DfSpan[] | undefined): FormatHead {
  return {
    ...head,
    jmSpans: head.jmSpans.map((s) => shiftSpan(s, edits)),
    dfSpans,
  };
}

/** The head's leading run of questions: a ^DF or ^JM goes behind it, and a format question past it would be stored
 *  with the format. The run ends at the first byte that is not a question, so no ^CC sits inside it. */
function headHostCommandRun(block: string, head: FormatHead): { anchor: number; storesAQuestion: boolean } {
  const tail = block.slice(head.at);
  let anchor = 0;
  let leading = true;
  let storesAQuestion = false;
  // A design file without the recorded tilde may store a question behind a ^CT remap.
  for (const t of hostCommandTokens(tail, { caretChar: head.caret, tildeChar: head.tilde ?? '~', delimiterChar: ',' })) {
    leading &&= tail.slice(anchor, t.start).trim() === '' && !isFieldHostCommand(t.id);
    if (leading) anchor = t.end;
    else if (!isFieldHostCommand(t.id)) storesAQuestion = true;
  }
  return { anchor: head.at + anchor, storesAQuestion };
}

const headAnchor = (block: string, head: FormatHead): number => headHostCommandRun(block, head).anchor;
const wouldStoreAHostCommand = (block: string, head: FormatHead): boolean => headHostCommandRun(block, head).storesAQuestion;

/** Rewrites, cuts or inserts the block's ^DF so it names `path`. Untouched bytes replay as they are;
 *  once the model differs it owns the head, and a second declaration is cut with the first rewritten. */
function applyStoredFormat(
  emitted: PageBlock,
  path: string | undefined,
): { block: string; head: FormatHead | undefined; edits: HeadEdit[] } {
  const { block, head } = emitted;
  if (!head) return { block, head, edits: [] };
  const spans = head.dfSpans ?? [];
  const first = spans[0];
  if (!first) {
    if (path === undefined) return { block, head, edits: [] };
    // At the head (p.174), behind the questions the block asks first, where a ^JM inserted later lands too.
    const at = headAnchor(block, head);
    const injected = `${head.caret}DF${path}`;
    const edits = [{ at, delta: injected.length }];
    return {
      block: `${block.slice(0, at)}${injected}${block.slice(at)}`,
      head: shiftHead(head, edits, [{ start: at, end: at + injected.length, caret: head.caret, path }]),
      edits,
    };
  }
  const named = storedFormatSpanOf(spans);
  if (path !== undefined && named?.path === path) return { block, head, edits: [] };
  // Spans the model never took (unusable paths) are not the user clearing the field.
  if (path === undefined && !named) return { block, head, edits: [] };
  let out = block;
  const edits: HeadEdit[] = [];
  // Back to front, so the earlier offsets stay valid; a cut takes the line break with it.
  for (const [i, s] of [...spans.entries()].reverse()) {
    const keep = i === 0 && path !== undefined;
    const lineBreak = block.startsWith('\r\n', s.end) ? 2 : block.startsWith('\n', s.end) ? 1 : 0;
    const cutEnd = keep ? s.end : s.end + lineBreak;
    const replacement = keep ? `${s.caret}DF${path}` : '';
    out = `${out.slice(0, s.start)}${replacement}${out.slice(cutEnd)}`;
    edits.unshift({ at: s.start, delta: replacement.length - (cutEnd - s.start) });
  }
  const next = path === undefined ? undefined : [{ start: first.start, end: first.start + MIN_DF_SPAN + path.length, caret: first.caret, path }];
  return { block: out, head: shiftHead(head, edits, next), edits };
}

interface HeadEdit {
  at: number;
  delta: number;
}

/** Rewrites a block's head to the target density; the model wins over any
 *  existing declaration. `target` folds in the running wire state (undefined = nothing to add). */
function applyJmDensity(
  emitted: PageBlock,
  pageJm: JmDensity | undefined,
  target: JmDensity | undefined,
): { block: string; wireJm: JmDensity | undefined; edits: HeadEdit[] } {
  const { block, head } = emitted;
  if (!head) return { block, wireJm: undefined, edits: [] };
  const declared = declaredJm(block, head);
  if (declared !== undefined) {
    const want = pageJm ?? 'A';
    if (declared === want) return { block, wireJm: want, edits: [] };
    // Every declaration in the head is rewritten, not just the last: leaving a
    // stale one behind would make the density depend on emit order. Back to
    // front so the earlier spans keep their offsets.
    let rewritten = block;
    const edits: HeadEdit[] = [];
    for (const s of [...head.jmSpans].reverse()) {
      const params = block.slice(s.start + MIN_JM_SPAN, s.end);
      // ^JM takes one parameter; anything past the delimiter is unmodelled, so
      // carry it rather than dropping bytes the source had. Per-span delimiter so
      // a ^CD retarget mid-head splits at the right byte.
      const tailAt = params.indexOf(s.delim);
      const tail = tailAt < 0 ? '' : params.slice(tailAt);
      const replacement = `${s.caret}JM${want}${tail}`;
      edits.push({ at: s.start, delta: replacement.length - (s.end - s.start) });
      rewritten = `${rewritten.slice(0, s.start)}${replacement}${rewritten.slice(s.end)}`;
    }
    return { block: rewritten, wireJm: want, edits };
  }
  if (!target) return { block, wireJm: undefined, edits: [] };
  // Behind the head's last ^JM or ^DF, whichever comes later, since an unreadable ^JM must not
  // outrank a fresh one and a density ahead of the ^DF would sit outside the stored format.
  // With no spans, the head behind any question is the injection point.
  const lastDf = head.dfSpans?.[head.dfSpans.length - 1];
  const tail = [head.jmSpans[head.jmSpans.length - 1], lastDf].filter((s) => s !== undefined).sort((a, b) => a.end - b.end).pop();
  const at = tail?.end ?? headAnchor(block, head);
  const caret = tail?.caret ?? head.caret;
  const injected = `${caret}JM${target}`;
  return {
    block: `${block.slice(0, at)}${injected}${block.slice(at)}`,
    wireJm: target,
    edits: [{ at, delta: injected.length }],
  };
}

/** `replayable`: keys still recalled by unchanged exported objects that agree on the raster, so their imported
 *  upload bytes may replay. `divergent`: keys whose shipping objects disagree, so every recall page ships its own. */
function classifyUploads(pages: readonly Page[]): { replayable: ReadonlySet<string>; divergent: ReadonlySet<string> } {
  const recalled = new Set<string>();
  const bytesByKey = new Map<string, string | undefined>();
  const changed = new Set<string>();
  const divergent = new Set<string>();
  for (const page of pages) {
    for (const obj of exportableLeaves(page.objects)) {
      if (obj.type !== 'image') continue;
      const p = obj.props as ImageProps;
      const key = uploadKey(p);
      if (!key) continue;
      recalled.add(key);
      if (obj.dirty) changed.add(key);
      if (!storedGraphicShips(p)) continue;
      if (bytesByKey.has(key) && bytesByKey.get(key) !== p._gfaCache) divergent.add(key);
      bytesByKey.set(key, p._gfaCache);
    }
  }
  return { replayable: new Set([...recalled].filter((key) => !changed.has(key) && !divergent.has(key))), divergent };
}

/** ~DY lines for the exported stored graphics, one per file; `wanted` narrows them to keys the wire lacks. */
function graphicUploadLines(objects: LabelObject[], wanted?: (key: string) => boolean): { lines: string[]; keys: string[] } {
  const lines: string[] = [];
  const keys: string[] = [];
  for (const obj of exportableLeaves(objects)) {
    if (obj.type !== 'image') continue;
    const p = obj.props as ImageProps;
    const key = uploadKey(p);
    if (!key || keys.includes(key) || (wanted && !wanted(key))) continue;
    const dy = graphicUploadLine(p);
    if (!dy) continue;
    // Claimed only once the ~DY exists, else objects sharing the key recall a file nobody sent.
    keys.push(key);
    lines.push(dy);
  }
  return { lines, keys };
}

/** Whether any exported object of the page was changed, added, removed, hidden or reordered since
 *  import; a page without an overlay is regenerated, so it counts as changed. */
function pageEdited(page: Page): boolean {
  const overlay = page.overlay;
  if (!overlay) return true;
  const segmentObjectOrder = overlay.segments.flatMap((s) => (s.kind === 'object' ? [s.objectId] : []));
  const linked = new Set(segmentObjectOrder);
  const exportable = exportableLeaves(page.objects);
  const live = exportable.filter((l) => linked.has(l.id)).length;
  return (
    exportable.some((l) => l.dirty || !linked.has(l.id)) ||
    live < linked.size ||
    linkedOrderChanged(segmentObjectOrder, exportable)
  );
}

function linkedOrderChanged(segmentObjectOrder: readonly string[], exportable: readonly LabelObject[]): boolean {
  const exportableIds = new Set(exportable.map((l) => l.id));
  const segmentIds = new Set(segmentObjectOrder);
  const liveLinkedOrder = exportable.filter((l) => segmentIds.has(l.id)).map((l) => l.id);
  const segmentLiveOrder = segmentObjectOrder.filter((id) => exportableIds.has(id));
  return liveLinkedOrder.some((id, i) => id !== segmentLiveOrder[i]);
}

/** The slots an overlay declares outside its fields, as the design numbers them. `filled` holds the slots whose declaration carries data. */
function overlaySlots(overlay: BlockOverlay): { onDesign: (slots: readonly number[]) => number[]; declared: Set<number>; filled: Set<number> } {
  const moved = new Map(overlay.movedSlots);
  const onDesign = (slots: readonly number[]): number[] => slots.map((slot) => moved.get(slot) ?? slot);
  return { onDesign, declared: new Set(onDesign(overlay.bareSlots ?? [])), filled: new Set(onDesign(overlay.filledSlots ?? [])) };
}

/** The leaves the row gives other slots than the import gave the slots their source bytes name. */
function offRowSlots(label: PageLabel, overlay: BlockOverlay, objects: LabelObject[], variables: readonly PrintedVariable[]): Set<string> {
  const reads = new Map(slotLeaves(label, objects, variables).map((leaf) => [leaf.id, classifyField(getObjectStringContent(leaf) ?? '', variables)]));
  const off = new Set<string>();
  const left = new Set<number>();
  const { onDesign, declared } = overlaySlots(overlay);
  for (const cls of reads.values()) if (cls.kind === 'single') declared.add(cls.variable.fnNumber);
  for (const seg of overlay.segments) {
    // Bytes that name no slot have none the row could move.
    if (seg.kind !== 'object' || !seg.slots) continue;
    const cls = reads.get(seg.objectId);
    const given = cls?.kind === 'single' ? [cls.variable] : cls?.kind === 'template' ? cls.refs : [];
    const stated = onDesign(seg.slots.fn === undefined ? [] : [seg.slots.fn]);
    const named = new Set([...stated, ...onDesign(seg.slots.embeds ?? [])]);
    if (given.every((v) => named.has(v.fnNumber))) continue;
    off.add(seg.objectId);
    for (const slot of stated) left.add(slot);
  }
  // A mixed field that embeds a slot another field declares goes out again once that slot is left.
  for (const [id, cls] of reads) {
    if (cls.kind === 'template' && cls.refs.some((v) => left.has(v.fnNumber) && !declared.has(v.fnNumber))) off.add(id);
  }
  return off;
}

interface ReformedSlots {
  reformedDeclaration: boolean;
  leaves: ReadonlySet<string>;
}

function reformedSlots(label: PageLabel, overlay: BlockOverlay, row: PrintedRow): ReformedSlots | undefined {
  const { filled } = overlaySlots(overlay);
  const filledFields = new Set(overlay.segments.flatMap((seg) => (seg.kind === 'object' && seg.slots?.filled ? [seg.objectId] : [])));
  if (filled.size === 0 && filledFields.size === 0) return undefined;
  const { shared, inForms } = slotLayouts(row, rowAsWritten(label));
  // A lone bind writes its own form into a shared slot, so the check takes the form of the field, not the form of the slot.
  const loneData = ({ row: of, readers, lone }: SlotLayout) => {
    const boundOf = singleBinds(of.variables);
    return new Map(
      readers.flatMap((leaf) => {
        const variable = boundOf(getObjectStringContent(leaf) ?? '');
        return variable ? [[leaf.id, lone(leaf, variable.fnNumber).write(variable.defaultValue)] as const] : [];
      }),
    );
  };
  const formed = loneData(inForms);
  return {
    reformedDeclaration: row.variables.some((v) => filled.has(v.fnNumber) && shared.slot(v).write(v.defaultValue) !== inForms.slot(v).write(v.defaultValue)),
    leaves: new Set([...loneData(shared)].flatMap(([id, data]) => (!filledFields.has(id) || formed.get(id) === data ? [] : [id]))),
  };
}

/** Overlay replay plus the head those bytes carry, so the ^JM pass patches a
 *  parser-recorded position, not an inferred one. Label is pre-resolved (^JM override folded in). */
function emitPageBlock(
  label: PageLabel,
  page: Page,
  variables: readonly PrintedVariable[],
  /** Absent for a lone block, which then replays every upload it holds. */
  policy?: UploadPolicy,
  shippedFonts?: Set<string>,
  slotPlan?: SlotPlan,
  reformed?: ReformedSlots,
): PageBlock {
  const regen = () => generateZplBlock(label, { objects: page.objects, variables }, undefined, policy?.omit, shippedFonts, undefined, slotPlan);
  const overlay = page.overlay;
  if (!overlay || !isOverlayConsistent(overlay) || reformed?.reformedDeclaration) return regen();

  const exportable = exportableLeaves(page.objects);
  const exportableById = new Map(exportable.map((l) => [l.id, l]));
  const segmentObjectOrder = overlay.segments.flatMap((s) =>
    s.kind === 'object' ? [s.objectId] : [],
  );
  const segmentIds = new Set(segmentObjectOrder);

  // Order guard: segments are pinned to source order, so a reorder/reparent
  // (z-order, group, ungroup) that changes the relative order of segment-linked
  // objects can't be expressed by per-segment patching; regenerate in model order.
  if (linkedOrderChanged(segmentObjectOrder, exportable)) return regen();
  const segmentLiveOrder = segmentObjectOrder.filter((id) => exportableById.has(id));
  // New objects are appended after all segments, so they must sit at the model
  // tail. If a segment-linked object follows a new one in model order, appending
  // would reorder it; fall back to full regeneration (model order).
  // A copy prints right behind the segment of the leaf it repeats,
  // unless that segment holds the end of its format, then it goes to the tail.
  const insideFormat = new Set(overlay.segments.flatMap((s) => (s.kind === 'object' && !/\^XZ/i.test(s.text) ? [s.objectId] : [])));
  const segmentBehind = (l: LabelObject): string | undefined => {
    const source = repeatCopySource(l.id);
    return source !== null && insideFormat.has(source) ? source : undefined;
  };
  let sawNew = false;
  for (const l of exportable) {
    if (segmentBehind(l) !== undefined) continue;
    if (!segmentIds.has(l.id)) sawNew = true;
    else if (sawNew) return regen();
  }

  // Unsafe counted spans: linked segments re-emit from their wrapped model
  // bytes, unlinked ones (e.g. a ~DY no ^XG consumes) rewrite in place.
  // Detection runs on the joined block so earlier-segment remaps thread.
  const unsafeSpans = unsafeRawFieldSpans(overlay.segments.map((seg) => seg.text).join(''));
  const binarySegIds = new Set<string>();
  const rewrittenSegs = new Map<number, string>();
  let fullRegen = false;
  let segOffset = 0;
  overlay.segments.forEach((seg, i) => {
    const from = segOffset;
    const to = (segOffset += seg.text.length);
    const inSeg = unsafeSpans.filter((sp) => sp.start < to && sp.end > from);
    if (inSeg.some((sp) => sp.start < from || sp.end > to)) {
      fullRegen = true;
      return;
    }
    if (seg.kind === 'object') {
      if (inSeg.length > 0 || CONTROL_BYTES_RE.test(seg.text)) binarySegIds.add(seg.objectId);
      return;
    }
    if (inSeg.length === 0 && !CONTROL_BYTES_RE.test(seg.text)) return;
    const rewritten = rewriteRawFieldSpans(
      seg.text,
      inSeg.map((sp) => ({
        ...sp,
        start: sp.start - from,
        dataStart: sp.dataStart - from,
        formatStart: sp.formatStart - from,
        formatEnd: sp.formatEnd - from,
        end: sp.end - from,
      })),
    );
    // Residual control junk outside counted fields has no safe form.
    if (CONTROL_BYTES_RE.test(rewritten)) {
      fullRegen = true;
      return;
    }
    rewrittenSegs.set(i, rewritten);
  });
  if (fullRegen) return regen();

  // Only a format under the name of the page gives a leaf another slot than its source bytes name.
  const offSlot = slotPlan?.named ? offRowSlots(label, overlay, page.objects, variables) : new Set<string>();
  const staleSlot = (id: string): boolean => offSlot.has(id) || reformed?.leaves.has(id) === true;
  const dirtyLeaves = exportable.filter(
    (l) => segmentIds.has(l.id) && (l.dirty || binarySegIds.has(l.id) || staleSlot(l.id)),
  );
  const newLeaves = exportable.filter((l) => !segmentIds.has(l.id));

  // A verbatim replay of text-safe segments is byte-safe; a regeneration in a
  // non-regenSafe block is not, so fall back wholesale the moment an edit
  // (dirty or new) exists there.
  if ((dirtyLeaves.length > 0 || newLeaves.length > 0) && !overlay.regenSafe) {
    return regen();
  }
  // A delete or hide is neither dirty nor new, so the gate above misses it.
  // It is still an edit of a non-regenSafe block, and it can expose a dropped field's raw bytes.
  const removedFromExport = segmentLiveOrder.length < segmentObjectOrder.length;
  if (removedFromExport && (overlay.droppedField || !overlay.regenSafe)) {
    return regen();
  }

  // One shared emit context so a picked ^FE covers dirty and new leaves alike.
  const dirtyShifted = shiftIntoFrame(dirtyLeaves, overlay.frame, label, variables);
  const newShifted = shiftIntoFrame(newLeaves, overlay.frame, label, variables);
  const { headerLines, emitCtx } = planTemplateHeader(
    [...dirtyShifted, ...newShifted],
    label,
    variables,
    overlay.frame,
    undefined,
    undefined,
    slotPlan,
  );

  // No ^A@->^A{alias} rewrite on the regen path: a regenerated direct-path ^A@
  // is valid and order-independent, whereas aliasing would break when the
  // block's ^CW sits after the field. Aliasing is a whole-document
  // normalization that only the model generator needs.
  const dirtyShiftedById = new Map(dirtyShifted.map((o) => [o.id, o]));
  const newFields = newShifted.filter((o): o is LeafObject => !isGroup(o));
  const copiesBehind = new Map<string, LeafObject[]>();
  const tailFields: LeafObject[] = [];
  for (const field of newFields) {
    const source = segmentBehind(field);
    if (source === undefined) tailFields.push(field);
    else copiesBehind.set(source, [...(copiesBehind.get(source) ?? []), field]);
  }

  const out: string[] = [];
  let spans: ObjectSpan[] = [];
  let offset = 0;
  const push = (text: string): void => {
    out.push(text);
    offset += text.length;
  };
  // The block's own separator for every injected line, or a CRLF page exports mixed;
  // re-joining generated bodies is safe since fields encode line breaks as \&.
  const sep = overlay.segments.some((s) => s.text.includes('\r\n')) ? '\r\n' : '\n';
  let headerEmitted = false;
  const emitHeaderOnce = () => {
    if (headerEmitted) return;
    headerEmitted = true;
    if (headerLines.length > 0) push(`${headerLines.join(sep)}${sep}`);
  };

  const generatedBody = (leaf: LeafObject): string => emitFieldBody(leaf, emitCtx).replaceAll('\n', sep);

  const replayedUploads: string[] = [];
  for (const [i, seg] of overlay.segments.entries()) {
    if (seg.kind !== 'object') {
      if (seg.kind === 'upload') {
        if (policy && !policy.keep(seg)) continue;
        replayedUploads.push(seg.key);
      }
      push(rewrittenSegs.get(i) ?? seg.text);
      continue;
    }
    // object segment
    const live = exportableById.get(seg.objectId);
    if (!live) continue; // deleted or hidden
    const copies = copiesBehind.get(seg.objectId) ?? [];
    const replays = !live.dirty && !binarySegIds.has(seg.objectId) && !staleSlot(seg.objectId);
    if (!replays || copies.length > 0) emitHeaderOnce(); // template/clock header precedes the first regenerated field
    const shifted = dirtyShiftedById.get(seg.objectId);
    let body: string | undefined;
    if (replays) body = seg.text;
    else if (shifted && !isGroup(shifted)) body = generatedBody(shifted);
    if (body !== undefined) {
      const start = offset;
      push(body);
      spans.push({ objectId: seg.objectId, start, end: offset });
      // A field that only the end of its format closed needs `^FS` before the copy behind it.
      if (copies.length > 0 && !endsField(body)) push('^FS');
    }
    for (const copy of copies) {
      push(sep);
      const start = offset;
      push(generatedBody(copy));
      spans.push({ objectId: copy.id, start, end: offset });
    }
  }

  let result = out.join('');

  if (tailFields.length > 0) {
    const entries: { objectId?: string; text: string }[] = [];
    if (!headerEmitted && headerLines.length > 0) {
      entries.push(...headerLines.map((text) => ({ text })));
    }
    for (const o of tailFields) entries.push({ objectId: o.id, text: generatedBody(o) });
    const block = entries.map((e) => e.text).join(sep);
    // New fields go inside the block, just before ^XZ. ZPL command letters are
    // case-insensitive; check the common uppercase form first, then a regex on
    // the original for a rare lowercase terminator (matching the original keeps
    // slice indices accurate, unlike toUpperCase which can grow e.g. ß into SS).
    let idx = result.lastIndexOf('^XZ');
    if (idx < 0) idx = [...result.matchAll(/\^[xX][zZ]/g)].pop()?.index ?? -1;
    const at = idx >= 0 ? idx : result.length + sep.length;
    // Appending straight behind a field ^XZ closed would make the printer drop it.
    // A regenerated or deleted tail already ends in ^FS, so the bytes decide, not the flag.
    const lead = overlay.openTail && !endsField(result.slice(0, at)) ? `^FS${sep}` : '';
    const grown = lead.length + block.length + sep.length;
    spans = spans.flatMap((s) =>
      s.start >= at
        ? [{ ...s, start: s.start + grown, end: s.end + grown }]
        : // A degenerate stream can carry its last ^XZ inside an object's bytes, so
          // the splice tears it apart and no contiguous span describes it anymore.
          s.end > at
          ? []
          : [s],
    );
    let insOff = at + lead.length;
    for (const e of entries) {
      if (e.objectId !== undefined) {
        spans.push({ objectId: e.objectId, start: insOff, end: insOff + e.text.length });
      }
      insOff += e.text.length + sep.length;
    }
    result =
      idx >= 0 ? `${result.slice(0, idx)}${lead}${block}${sep}${result.slice(idx)}` : `${result}${sep}${lead}${block}`;
  }

  const head = overlay.head;
  // Appended spans are pushed last but can precede shifted ones; contract is ascending.
  spans.sort((a, b) => a.start - b.start);
  return { block: result, head: head && headMatches(result, head) ? head : undefined, spans, replayed: true, uploads: replayedUploads };
}

/** Where a batch stores its template when the design names none ^XF could recall: R: is volatile RAM, matching a single run. */
const BATCH_TEMPLATE_PATH = 'R:LBL.ZPL';

/** The label with only its field questions, for a recall whose block asks the rest. */
const askingFieldQuestions = (label: PageLabel): PageLabel => ({ ...label, hostCommands: splitHostCommands(label.hostCommands).field });

function recallBlock(path: string, fields: readonly string[], asks: HostCommandPlacement): string {
  return [...asks.immediate, '^XA', ...asks.head, `^XF${path}`, ...fields, ...asks.field, '^XZ'].join('\n');
}

/** What a recall block asks: the immediate and head questions once per job, the field questions only where the printer
 *  already holds the format. */
function recallHostCommands(label: PageLabel, block: 'first' | 'repeat'): HostCommandPlacement {
  const { immediate, head, field } = splitHostCommands(label.hostCommands);
  const once = block === 'first';
  return { immediate: once ? immediate : [], head: once ? head : [], field: formatDelivery(label) === 'printer' ? field : [] };
}

interface RecallEntry {
  fn: number;
  /** What the slot holds for one print, or its default where there is none. */
  valueOf: (print: ActiveRow | null) => string;
  transform: (s: string) => string;
}

const NO_ROWS = { headers: [] as readonly string[], rows: [] as readonly (readonly string[])[] };
const NO_BINDINGS = { bindings: {} as Record<string, string> };

const shiftedByLabelHome = (label: PageLabel, objects: LabelObject[], variables: readonly Variable[]): LabelObject[] =>
  shiftObjectsByHome(objects, label.labelHomeX ?? 0, label.labelHomeY ?? 0, label.labelTop ?? 0, label, variables);

const slotLeaves = (label: LabelConfig, shifted: LabelObject[], variables: readonly Variable[]): LeafObject[] =>
  exportableLeaves(shifted).filter((o) => takesSlot(o, variables, clockCtxFromLabel(label)));

const rowAsWritten = (label: PageLabel) => (row: PrintedRow): { objects: LabelObject[]; readers: LeafObject[] } => {
  const objects = shiftedByLabelHome(label, row.objects, row.variables);
  return { objects, readers: slotLeaves(label, objects, row.variables) };
};

const slotReaders = (label: PageLabel, row: PrintedRow): LeafObject[] => rowAsWritten(label)(row).readers;

/** The leaves of a row its writer emits. The label home or the label top drops a leaf whose origin it moves off the label. */
export const emittedLeaves = (label: PageLabel, row: PrintedRow): LeafObject[] => exportableLeaves(shiftedByLabelHome(label, row.objects, row.variables));

/** The row a block that stores a format writes, in the slot layout of that format. */
function formedRow(label: PageLabel, row: PrintedRow, readers: readonly LeafObject[] = slotReaders(label, row)): { row: PrintedRow; plan: SlotPlan } {
  const named = keepsNamedFormat(label);
  const formed = formsTakeOwnSlots(label) ? withFormSlots(row, readers, named) : { row, writes: NO_SLOT_WRITES };
  return { row: formed.row, plan: { writes: formed.writes, named } };
}

/** The plan of a block no recall fills. */
function ownDataPlan(label: PageLabel, row: PrintedRow): SlotPlan {
  return { writes: ownDataFollowsReaders(label, recordsPerPrint(label) > 1) ? ownDataWrites(row, slotReaders(label, row)) : NO_SLOT_WRITES, named: false };
}

/** The row with each prompt on the first label whose field takes a slot. */
function askedWhereEmitted(label: PageLabel, row: PrintedRow): PrintedRow {
  if (!row.variables.some((v) => v.prompt !== undefined)) return row;
  const emitted = slotReaders(label, row);
  const read = new Set(emitted.flatMap((leaf) => extractTemplateRefs(getObjectStringContent(leaf) ?? '')));
  const asked = new Set<Variable>();
  const asking = new Set<PrintedVariable>();
  for (const v of row.variables) {
    const base = baseVariableOf(v);
    if (base.prompt === undefined || read.has(base.name) || !read.has(v.name) || asked.has(base)) continue;
    asked.add(base);
    asking.add(v);
  }
  return asking.size === 0 ? row : { ...row, variables: row.variables.map((v) => (asking.has(v) ? { ...v, prompt: baseVariableOf(v).prompt } : v)) };
}

const emittedRow = (objects: LabelObject[], ctx: RepeatCtx & { label: PageLabel }, reach?: number): PrintedRow => askedWhereEmitted(ctx.label, printedRow(objects, ctx, reach));

/** The leaves of a page that take a slot in its stored format. */
export function storedFormatSlotLeaves(label: PageLabel, objects: LabelObject[], variables: readonly DesignVariable[]): LeafObject[] {
  const row = printedRow(objects, { label, variables });
  return slotReaders(label, row);
}

/** The stored template and the slots a recall supplies: the mapped and the composed ones while the job stores the format itself,
 *  every slot once the printer holds it, since a stored ^FD seals its slot against the recall (ZD230). */
function planRecalls(
  label: PageLabel,
  emitted: PrintedRow,
  dataset: { headers: readonly string[] },
  columnMapping: { bindings: Record<string, string> },
  shippedFonts?: Set<string>,
  composed?: RecallComposed,
): { template: PageBlock; path: string; recalls: RecallEntry[]; row: PrintedRow } {
  const { row, plan } = formatRow(label, emitted, composed);
  const composedData = composed?.data;
  // The row holds the copies of a repeating object, so they donate like any leaf.
  const { objects, variables } = row;
  const identity = (s: string) => s;
  // Only leaves that emit an ^FN in the stored template may donate their
  // transform: an excluded or home-dropped leaf or a rotated QR shipped as
  // ^GFA would stamp a foreign encoding onto the surviving co-consumer.
  const shifted = shiftedByLabelHome(label, objects, variables);
  const leaves = slotLeaves(label, shifted, variables);
  // Same shifted tree the template's own header pass classifies; the donor
  // filter above is the narrower "emits an ^FN" question.
  const formOf = slotFormOf(plan.writes, variables, leaves, fnConsumerBuckets(shifted, variables));
  const entries: RecallEntry[] = [];
  for (const v of variables) {
    const composed = composedData?.get(v.fnNumber);
    if (composed) {
      entries.push({ fn: v.fnNumber, valueOf: composed, transform: identity });
      continue;
    }
    const colIdx = boundColumnIndex(v, dataset, columnMapping);
    if (!recallSupplies(label, colIdx !== -1)) continue;
    // The recall writes a value as the field of the stored format reads it.
    entries.push({ fn: v.fnNumber, valueOf: (print) => resolveVariableValue(v, print), transform: formOf(v).write });
  }

  // Supplied slots stay bare in the stored format; the recall fills them.
  const bareFns = new Set(entries.map((e) => e.fn));
  const path = namedFormatPath(label) ?? BATCH_TEMPLATE_PATH;
  const template = generateZplBlock({ ...askingFieldQuestions(label), storedFormatPath: path }, row, bareFns, undefined, shippedFonts, undefined, plan);
  // A recall for a slot the stored format never declares prints as a stray field (ZD230).
  const stored = declaredSlots(template.block);
  return { template, path, recalls: entries.filter((e) => stored.has(e.fn)), row };
}

/** The slots a block this generator wrote declares. */
function declaredSlots(block: string): Set<number> {
  return new Set([...block.matchAll(/\^FN(\d+)/g)].map((m) => Number(m[1])));
}

/** The variables behind the slots the page's stored format declares, in slot order. A row of separate labels has one for every label.
 *  Read off the emitted block, so no walk can disagree with it. */
export function storedFormatSlotVariables(label: PageLabel, objects: LabelObject[], variables: readonly DesignVariable[]): PrintedVariable[] {
  const printed = printedRow(objects, { label, variables });
  // Only the document path stores under a name ^XF cannot recall, and it writes the row unchanged.
  const { template, row } = keepsNamedFormat(label) ? planRecalls(label, printed, NO_ROWS, NO_BINDINGS) : { template: generateZplBlock(label, printed), row: printed };
  const declared = declaredSlots(template.block);
  return row.variables.filter((v) => declared.has(v.fnNumber)).sort((a, b) => a.fnNumber - b.fnNumber);
}

/** The variables a recall of the page prints another way once each form takes its own slot. */
export function storedFormatReformedVariables(label: PageLabel, objects: LabelObject[], variables: readonly DesignVariable[]): Variable[] {
  return variablesReformedByOwnSlots(slotLayouts(printedRow(objects, { label, variables }), rowAsWritten(label)));
}

function heldRecalls(
  label: PageLabel,
  row: PrintedRow,
  design: readonly DesignVariable[],
  dataset: Parameters<typeof planRecalls>[2],
  columnMapping: Parameters<typeof planRecalls>[3],
): RecallEntry[] {
  const typed = new Map(row.variables.map((v) => [v.fnNumber, v]));
  // The objects of the row resolve with the design's variables too, as a typed value changes no name.
  const designRow = { objects: row.objects, variables: variablesOnRow(label, design) };
  return planRecalls(label, designRow, dataset, columnMapping).recalls.map((e) => {
    const v = typed.get(formSlotOf(e.fn)?.rowSlot ?? e.fn);
    return v ? { ...e, valueOf: (print) => resolveVariableValue(v, print) } : e;
  });
}

type Records = readonly (readonly string[])[];

/** The bytes every slot takes for one print. */
function recallFields(recalls: readonly RecallEntry[], print: ActiveRow | null = null): string[] {
  // fdField applies ^FH hex-escape for ^/~ so fields don't terminate early.
  return recalls.map(({ fn, valueOf, transform }) => `^FN${fn}${fdField(transform(valueOf(print)))}`);
}

/** The ^DF frame the setup script stores for a page, every slot bare and the preamble stripped. */
export function generateStoredFormatBlock(label: PageLabel, objects: LabelObject[], variables: readonly DesignVariable[] = []): string {
  const { template } = planRecalls(label, emittedRow(objects, { label, variables }), NO_ROWS, NO_BINDINGS);
  return template.block.slice(template.preamble?.length ?? 0);
}

const NO_COMPOSED_SLOTS: ComposedSlots = new Map();

/** A row the records do not fill, as a format of its own. `recalled` are the composed slots the recall of a full row fills. */
function shortRowBlock(
  label: PageLabel,
  objects: LabelObject[],
  variables: readonly DesignVariable[],
  print: ActiveRow,
  reach: number,
  block: 'first' | 'repeat',
  shippedUploads: ReadonlySet<string>,
  shippedFonts: Set<string>,
  recalled: ComposedSlots,
): string {
  const emitted = emittedRow(objects, { label, variables }, reach);
  const valued = { ...emitted, variables: emitted.variables.map((v) => ({ ...v, defaultValue: resolveVariableValue(v, print) })) };
  const composed = composedForBlock(...composingOf(label, valued), recalled);
  // A recall asks the field questions through its format, so a short row asks them itself.
  const hostCommands = block === 'first' ? label.hostCommands : splitHostCommands(label.hostCommands).field;
  const inline = { ...withoutStoredFormat(label), hostCommands };
  return generateZplBlock(inline, composed.row, undefined, shippedUploads, shippedFonts, undefined, { writes: composed.writes, named: false, plain: composed.plain }).block;
}

/** The ^FE character the fields of the row share, undefined where their data leaves none free. */
const pageEmbedChar = (label: PageLabel, row: PrintedRow): string | undefined => planRow(label, row).emitCtx.embedChar;

const composingOf = (label: PageLabel, row: PrintedRow) => [label, row, slotReaders(label, row), pageEmbedChar(label, row)] as const;

/** The mixed fields a batch of the page sends as finished data. None where the job fills a format slot by slot. */
const batchComposed = (label: PageLabel, emitted: PrintedRow): RecallComposed | undefined =>
  recallOnlyPath(label) === undefined && batchComposes(label) ? composedForRecall(...composingOf(label, emitted)) : undefined;

/** The row the format of a page stores, with the fields a batch composes. */
const formatRow = (label: PageLabel, emitted: PrintedRow, composed?: RecallComposed): { row: PrintedRow; plan: SlotPlan } =>
  formedRow(label, composed?.row ?? emitted, composed?.readers);

/** The job a page prints in, inline or batch. */
export type PageJob = 'inline' | 'batch';

export interface WrittenRow {
  /** The block that writes the row: an inline block, the format a recall from outside the job fills, the format the recalls of a batch fill, or the short last print of a batch. */
  block: 'inline' | 'stored' | 'format' | 'short';
  layout: SlotLayout;
  /** The slots whose field holds its finished data. */
  finished: ReadonlySet<number>;
}

const NO_FINISHED: ReadonlySet<number> = new Set();

/** The rows the page writes its slots from in `job`. Every job where none is named. `reach` is how many labels the short last print fills, all of them where unset. */
export function writtenRows(label: PageLabel, printed: PrintedRow, job?: PageJob, reach?: number): WrittenRow[] {
  const row = askedWhereEmitted(label, printed);
  const named = keepsNamedFormat(label);
  const rows: WrittenRow[] = [];
  // A field that holds its finished data writes it as it is.
  const layoutOf = (of: PrintedRow, writes: SlotPlan['writes'], finished: ReadonlySet<number>): SlotLayout =>
    slotLayout(of, rowAsWritten(label)(of), finished.size === 0 ? writes : new Map([...writes, ...[...finished].map((slot) => [slot, RAW_FD_FORM] as const)]));
  if (!named && job !== 'batch') rows.push({ block: 'inline', layout: layoutOf(row, ownDataPlan(label, row).writes, NO_FINISHED), finished: NO_FINISHED });
  if (!named && job === 'inline') return rows;
  const composed = batchComposed(label, row);
  const format = formatRow(label, row, composed);
  const finished = new Set(composed?.data.keys());
  const layout = layoutOf(format.row, format.plan.writes, finished);
  if (named && job !== 'batch') rows.push({ block: 'stored', layout, finished });
  if (job !== 'inline') rows.push({ block: 'format', layout, finished });
  // A batch writes a row its records do not fill as a block that stores no format.
  if (job !== 'inline' && recordsPerPrint(label) > 1) {
    const short = reach === undefined ? row : reachedRow(row, label, reach);
    const block = composedForBlock(...composingOf(label, short), composed?.slots ?? NO_COMPOSED_SLOTS);
    const held = new Set([...block.plain, ...block.writes.keys()]);
    rows.push({ block: 'short', layout: layoutOf(block.row, NO_SLOT_WRITES, held), finished: held });
  }
  return rows;
}

/** One recall block per print of the dataset, led by the ^DF template unless the page says the printer holds it.
 *  A print reads one record, or one for every label of a row where each label is its own. */
export function generateBatchZpl(
  // Page-resolved: batch recalls one page's objects, so the caller must hand
  // in the label that page prints at.
  label: PageLabel,
  objects: LabelObject[],
  variables: readonly DesignVariable[],
  dataset: {
    headers: readonly string[];
    rows: Records;
  },
  columnMapping: { bindings: Record<string, string> },
  design: readonly DesignVariable[] = variables,
): string {
  const emitted = emittedRow(objects, { label, variables });
  const stores = recallOnlyPath(label) === undefined;
  const composed = batchComposed(label, emitted);
  const shippedFonts = new Set<string>();
  const { template, path, recalls: planned } = planRecalls(label, emitted, dataset, columnMapping, shippedFonts, composed);
  const recalls = stores ? planned : heldRecalls(label, emitted, design, dataset, columnMapping);
  const shippedUploads = new Set(template.uploads);
  const blocks = printsOf(dataset.rows, recordsPerPrint(label)).map((records, i) => {
    // The job asks once, in its first block.
    const block = i === 0 ? 'first' : 'repeat';
    const print = { headers: dataset.headers, records, mapping: columnMapping };
    const reach = labelsReached(label, print);
    if (reach !== undefined) return shortRowBlock(label, objects, variables, print, reach, block, shippedUploads, shippedFonts, composed?.slots ?? NO_COMPOSED_SLOTS);
    return recallBlock(path, recallFields(recalls, print), recallHostCommands(label, block));
  });
  const lead = stores ? template.block : (template.preamble ?? '').trimEnd();
  return [...(lead === '' ? [] : [lead]), ...blocks].join('\n');
}

/** Home-relative to a parsed ^LH/^LT frame, not the label's own home/top (see OverlayFrame). */
export function shiftIntoFrame(objects: LabelObject[], frame: OverlayFrame | undefined, label: PageLabel, variables: readonly Variable[]): LabelObject[] {
  return frame ? shiftObjectsByHome(objects, frame.homeX, frame.homeY, frame.top, label, variables) : objects;
}

/** Subtract label home/top from each object so emit matches the editor, the
 *  inverse of the parser folding ^LH/^LT into absolute coords. Leaves whose
 *  emitted origin goes negative are dropped (Zebra rejects negative ^FO/^FT and
 *  clamping would relocate them silently). Identity when no shift applies. */
function shiftObjectsByHome(
  objects: LabelObject[],
  homeX: number,
  homeY: number,
  top: number,
  label: PageLabel,
  variables: readonly Variable[],
): LabelObject[] {
  if (homeX === 0 && homeY === 0 && top === 0) return objects;
  const ctx: ObjectBoundsCtx = { label, variables };
  const shiftOrDrop = (obj: LabelObject): LabelObject[] => {
    if (isGroup(obj)) {
      return [{ ...obj, children: obj.children.flatMap(shiftOrDrop) }];
    }
    const shifted = { ...obj, x: obj.x - homeX, y: obj.y - homeY - top };
    const anchor = emittedAnchorDots(shifted, ctx);
    return anchor.x < 0 || anchor.y < 0 ? [] : [shifted];
  };
  return objects.flatMap(shiftOrDrop);
}

/** Template header lines plus the per-object field bodies, shared by the full
 *  generator and selection copy so the two never drift. Applies the label
 *  home/top shift (dropping negative origins) and the template/clock emit
 *  context, but emits no ^XA / label config / ^XZ. */
export function planFieldEmission(label: PageLabel, objects: LabelObject[], variables: readonly DesignVariable[] = []): { headerLines: string[]; bodies: EmittedBody[] } {
  const row = emittedRow(objects, { label, variables });
  return planRowEmission(label, row, undefined, undefined, ownDataPlan(label, row));
}

function planRowEmission(label: PageLabel, row: PrintedRow, bareFnSlots?: ReadonlySet<number>, hostPattern?: HostPlaceholderPattern, slotPlan?: SlotPlan): { headerLines: string[]; bodies: EmittedBody[] } {
  const { shifted, headerLines, emitCtx } = planRow(label, row, bareFnSlots, hostPattern, slotPlan);
  return {
    headerLines,
    bodies: exportableLeaves(shifted).map((o) => ({ objectId: o.id, text: emitFieldBody(o, emitCtx) })),
  };
}

/** The objects a row emits, the header lines ahead of them and the context its emitters read. */
function planRow(
  label: PageLabel,
  row: PrintedRow,
  bareFnSlots?: ReadonlySet<number>,
  hostPattern?: HostPlaceholderPattern,
  slotPlan?: SlotPlan,
): { shifted: LabelObject[]; headerLines: string[]; emitCtx: ZplEmitContext } {
  const homeX = label.labelHomeX ?? 0;
  const homeY = label.labelHomeY ?? 0;
  const top = label.labelTop ?? 0;
  const { variables } = row;
  const shifted = shiftObjectsByHome(row.objects, homeX, homeY, top, label, variables);
  return { shifted, ...planTemplateHeader(shifted, label, variables, { homeX, homeY, top }, bareFnSlots, hostPattern, slotPlan) };
}

/** One leaf's emitted field bytes, id-attributed for the span map. */
export interface EmittedBody {
  objectId: string;
  text: string;
}

/** Positional-command slots with trailing empties dropped, so unset
 *  params fall back to the printer's own defaults on the wire. */
export function trimTrailingEmptySlots(slots: readonly string[]): string[] {
  const trimmed = [...slots];
  while (trimmed.length > 0 && trimmed[trimmed.length - 1] === "") trimmed.pop();
  return trimmed;
}

export function generateZPL(
  label: LabelConfig,
  objects: LabelObject[],
  variables: readonly DesignVariable[] = [],
): string {
  // Public single-block entry: callers own the page scope (generateMultiPageZPL
  // folds ^JM itself, the app passes currentPageLabel), so the brand starts here.
  const pageLabel = designAsPageLabel(label);
  const row = emittedRow(objects, { label: pageLabel, variables });
  return generateZplBlock(pageLabel, row, undefined, undefined, undefined, undefined, ownDataPlan(pageLabel, row)).block;
}

/** Model emit plus the format head it wrote. The head is exact by construction
 *  rather than searched for; the ^A@ aliasing at the end only rewrites body
 *  bytes, so the offsets survive it. */
function generateZplBlock(
  label: PageLabel,
  row: PrintedRow,
  bareFnSlots?: ReadonlySet<number>,
  omitUploads?: ReadonlySet<string>,
  /** Shared across a document's blocks so a font ships once. A replayed block's own ~DY stays invisible to it, which costs size only. */
  shippedFonts = new Set<string>(),
  hostPattern?: HostPlaceholderPattern,
  slotPlan?: SlotPlan,
): PageBlock {
  // ^PW/^LL are physical head dots, see deriveUnitScale, while the body's object
  // dots emit in the effective ^JM scale.
  const widthDots = mmToDots(label.widthMm, label.dpmm);
  const heightDots = mmToDots(label.heightMm, label.dpmm);

  const lines: string[] = [];

  // ~DY ships font bytes before ^XA so ^CW/^A resolve against them.
  for (const m of label.customFonts ?? []) {
    if (!m.path || !m.embedInZpl || shippedFonts.has(storageKey(m.path))) continue;
    const line = formatDownloadObject(m);
    if (!line) continue;
    lines.push(line);
    shippedFonts.add(storageKey(m.path));
  }

  const uploads = graphicUploadLines(row.objects, omitUploads && ((key) => !omitUploads.has(key)));
  lines.push(...uploads.lines);

  // ~SD is immediate (not EEPROM), emit before ^XA so it applies to this label.
  if (label.instantDarkness !== undefined) {
    const v = String(label.instantDarkness).padStart(2, '0');
    lines.push(`~SD${v}`);
  }

  // ~JS is immediate/transient like ~SD; emit before ^XA.
  if (label.backfeedSequence) lines.push(`~JS${label.backfeedSequence}`);
  const questions = splitHostCommands(label.hostCommands);
  lines.push(...questions.immediate);

  const preambleLines = lines.length;
  lines.push('^XA');
  const lineStart = () => lines.reduce((n, l) => n + l.length + 1, 0);
  // Offset just past the ^XA: every preceding line plus its newline.
  const headAt = lineStart() - 1;
  lines.push(...questions.head);
  // ^DF stores everything after it, so it comes first (p.174), and without ^FS
  // (p.269: a terminator ahead of ^JM disables the density).
  let dfSpans: DfSpan[] | undefined;
  if (label.storedFormatPath) {
    const df = `^DF${label.storedFormatPath}`;
    dfSpans = [{ start: lineStart(), end: lineStart() + df.length, caret: '^', path: label.storedFormatPath }];
    lines.push(df);
  }
  // ^JM must precede the first ^FS (p269), and the sidecar comment below
  // already closes with one; emit it first.
  const jmSpans: JmSpan[] = [];
  if (label.jmDensity) {
    const jm = `^JM${label.jmDensity}`;
    jmSpans.push({ start: lineStart(), end: lineStart() + jm.length, delim: ',', caret: '^' });
    lines.push(jm);
  }
  // Leading geometry sidecar: recovers exact width/height/dpmm on re-import,
  // which plain ^PW/^LL (dots, no dpmm) can't. A comment, so print is unaffected.
  lines.push(formatLabelMetaComment(labelMetaOf(label)));
  // a=D since model is dots-canonical.
  if (label.muResampling) {
    lines.push(`^MUD,${label.muResampling.formatDpi},${label.muResampling.outputDpi}`);
  }
  lines.push(
    `^PW${widthDots}`,
    `^LL${heightDots}`,
    '^CI28',
  );

  if (label.mediaMode) lines.push(`^MM${label.mediaMode}`);
  if (label.mediaType) lines.push(`^MT${label.mediaType}`);
  if (label.mediaTracking) lines.push(`^MN${label.mediaTracking}`);

  const rsSlots = trimTrailingEmptySlots([
    label.rfidTagType?.toString() ?? '',
    label.rfidPosition ?? '',
    label.rfidVoidLength?.toString() ?? '',
    label.rfidRetries?.toString() ?? '',
    label.rfidErrorHandling ?? '',
    '',
    '',
    label.rfidVoidSpeed?.toString() ?? '',
  ]);
  if (rsSlots.length > 0) lines.push(`^RS${rsSlots.join(',')}`);
  if (label.rfidEpcBits !== undefined) {
    const parts = label.rfidEpcPartitions ? `,${label.rfidEpcPartitions.join(',')}` : '';
    lines.push(`^RB${label.rfidEpcBits}${parts}`);
  }
  if (label.rfidReadPower !== undefined || label.rfidWritePower !== undefined) {
    const slots = trimTrailingEmptySlots([
      label.rfidReadPower?.toString() ?? '',
      label.rfidWritePower?.toString() ?? '',
    ]);
    lines.push(`^RW${slots.join(',')}`);
  }
  if (label.maxLabelLength !== undefined) lines.push(`^ML${label.maxLabelLength}`);
  // Positional pair; default the unset slot to "N" (no motion).
  if (label.mediaFeedPowerUp || label.mediaFeedHeadClose) {
    const p1 = label.mediaFeedPowerUp ?? 'N';
    const p2 = label.mediaFeedHeadClose ?? 'N';
    lines.push(`^MF${p1},${p2}`);
  }
  if (label.suppressBackfeed) lines.push('^XB');
  // ^PR positional; backfeed-only still has to repeat print in the slew slot.
  const fallback = label.printSpeed ?? label.slewSpeed ?? label.backfeedSpeed;
  if (fallback !== undefined) {
    const parts = [fallback];
    if (label.slewSpeed !== undefined || label.backfeedSpeed !== undefined) {
      parts.push(label.slewSpeed ?? fallback);
    }
    if (label.backfeedSpeed !== undefined) parts.push(label.backfeedSpeed);
    lines.push(`^PR${parts.join(',')}`);
  }
  // darkness=0 is valid (baseline); check undefined explicitly.
  if (label.darkness !== undefined) lines.push(`^MD${label.darkness}`);
  if (label.printOrientation) lines.push(`^PO${label.printOrientation}`);
  if (label.mirror) lines.push(`^PM${label.mirror}`);
  if (label.mapClear) lines.push(`^MC${label.mapClear}`);
  // slewDotRows=0 is a valid explicit "no slew"; check undefined.
  if (label.slewDotRows !== undefined) lines.push(`^PF${label.slewDotRows}`);
  if (label.slewToHome) lines.push('^PH');
  if (label.programmablePause) lines.push('^PP');
  // ^LH / ^LT subtract below from per-field absolute (x,y) so emit matches editor.
  const homeX = label.labelHomeX ?? 0;
  const homeY = label.labelHomeY ?? 0;
  const top = label.labelTop ?? 0;
  if (homeX !== 0 || homeY !== 0) lines.push(`^LH${homeX},${homeY}`);
  if (top !== 0) lines.push(`^LT${top}`);
  if (label.labelShift) lines.push(`^LS${label.labelShift}`);

  // ^CW alias->path; skip empty (in-progress UI rows would emit malformed lines).
  if (label.customFonts?.length) {
    for (const f of label.customFonts) {
      // Free-text settings reaching a parameter slot: without this an alias or
      // path carrying ^ ~ or , ends the line early and the rest executes.
      if (f.alias && f.path) {
        lines.push(`^CW${stripZplParamChars(f.alias)},${stripZplParamChars(f.path.trim())}`);
      }
    }
  }

  // ^CF f,h,w positional; trim trailing empty slots.
  if (
    label.defaultFontId ||
    label.defaultFontHeight !== undefined ||
    label.defaultFontWidth !== undefined
  ) {
    const slots = trimTrailingEmptySlots([
      stripZplParamChars(label.defaultFontId ?? ""),
      label.defaultFontHeight !== undefined ? String(label.defaultFontHeight) : "",
      label.defaultFontWidth !== undefined ? String(label.defaultFontWidth) : "",
    ]);
    lines.push(`^CF${slots.join(",")}`);
  }

  const { headerLines, bodies } = planRowEmission(label, row, bareFnSlots, hostPattern, slotPlan);
  lines.push(...headerLines);
  const bodyIdByLine = new Map<number, string>();
  for (const b of bodies) {
    bodyIdByLine.set(lines.length, b.objectId);
    lines.push(b.text);
  }

  // ^PQ q,p,r,o (defaults q=1 p=0 r=0 o=N); emit if q>1 or any extended set.
  const pq = label.printQuantity ?? 1;
  const pause = label.pauseCount ?? 0;
  const reps = label.replicates ?? 0;
  const override = label.overridePauseCount ?? 'N';
  const pqExtended = pause !== 0 || reps !== 0 || override !== 'N';
  if (pqExtended) {
    lines.push(`^PQ${pq},${pause},${reps},${override}`);
  } else if (pq > 1) {
    lines.push(`^PQ${pq}`);
  }

  lines.push(...questions.field);
  lines.push('^XZ');

  // Per-line aliasing so the span offsets stay true against the final bytes;
  // the ^A@ pattern never crosses a newline, so this matches a whole-text pass.
  const fonts = designFonts(label);
  const aliased =
    fonts.paths.length === 0 ? lines : lines.map((l) => aliasFontPathsLine(l, fonts));
  const spans: ObjectSpan[] = [];
  let off = 0;
  aliased.forEach((l, i) => {
    const objectId = bodyIdByLine.get(i);
    if (objectId !== undefined) spans.push({ objectId, start: off, end: off + l.length });
    off += l.length + 1;
  });

  return {
    block: aliased.join('\n'),
    head: { caret: '^', at: headAt, jmSpans, ...(dfSpans ? { dfSpans } : {}) },
    spans,
    preamble: aliased.slice(0, preambleLines).map((l) => `${l}\n`).join(''),
    uploads: uploads.keys,
  };
}

interface DesignFonts {
  aliasByPath: Map<string, string>;
  paths: string[];
}

function designFonts(label: LabelConfig): DesignFonts {
  const aliasByPath = new Map<string, string>();
  const paths: string[] = [];
  for (const m of label.customFonts ?? []) {
    if (!m.path) continue;
    paths.push(m.path);
    if (m.alias) aliasByPath.set(storageKey(m.path), m.alias);
  }
  return { aliasByPath, paths };
}

/** Model generator only: the overlay keeps direct paths, or a ^A would point at a ^CW not yet sent. */
function aliasFontPathsLine(line: string, fonts: DesignFonts): string {
  return line.replace(
    /\^A@([NIRB]),(\d+),(\d+),([^^\n]+?)(?=\^|\n|$)/g,
    (full, rot, h, w, ref) => {
      const path = fonts.paths.find((p) => storageRefMatchesPath(ref, p));
      const alias = path && fonts.aliasByPath.get(storageKey(path));
      return alias ? `^A${alias}${rot},${h},${w}` : full;
    },
  );
}
