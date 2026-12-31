import { storageRefMatchesPath } from "../storagePath";
import { getAllLeaves, type LabelObject } from "../../types/Group";
import type { BrowserLimitReason, SourceSpan, FontLoss } from "./types";
import type { ImportLossCause } from "../../catalog/schema";
import type { LabelConfig } from "../../types/LabelConfig";
import type { CachedImage } from "../imageCache";
import type { DecodedGraphic } from "./types";
import type { PrinterProfile, SetupFont } from "../../types/PrinterProfile";
import { isTrueTypeFileName } from "../customFonts";
import type { Variable } from "../../types/Variable";
import type { TextProps } from "../../registry/text";
import type { SerialMode } from "../../registry/serialField";
import type { Code49Props } from "../../registry/code49";
import type { Gs1DatabarProps } from "../../registry/gs1databar";
import type { DataMatrixProps } from "../../registry/datamatrix";
import type { MaxicodeProps } from "../../registry/maxicode";
import { CODABLOCK_DEFAULT_COLUMNS, type CodablockProps } from "../../registry/codablock";
import type { ZplRotation } from "../../registry/rotation";
import { DEFAULT_CLOCK_CHARS, type ClockChars } from "../fcTemplate";
import { effectiveDpmm } from "../../types/LabelConfig";
import { CMD_HEAD_LEN, getDecoder, hasTruncatingByte } from "./helpers";
import { storagePathMatcher } from "../storagePath";
import type { UploadedGraphic } from "./types";
import type { FieldSlots } from "../zplOverlay/overlay";

/** A partial import of one command for one cause, anchored at that command's own bytes. */
export interface PartialNote {
  command: string;
  loss?: ImportLossCause;
  span?: SourceSpan;
}

/** Pending ^GB stash so a filled-black box commits just before the following
 *  field, sitting behind it (e.g. the black box an ^FR text knocks out of). */
export interface PendingReverseBg {
  x: number;
  y: number;
  w: number;
  h: number;
  t: number;
  color: "B" | "W";
  rounding: number;
  reverseFlag: boolean | undefined;
  comment?: string;
  /** ^FO vs ^FT at the stashed ^GB, so a deferred box commit anchors correctly. */
  positionType?: "FO" | "FT";
  /** z-justification at the stashed ^GB ('R' = right corner). */
  justify?: "L" | "R";
  /** Overlay capture only: source span of the ^GB field, recorded at its ^FS so
   *  the box it later produces on its deferred commit can be linked to its
   *  original bytes. */
  span?: { start: number; end: number };
}

/** The reasons a field can lower a page's byte-exact promise. One vocabulary,
 *  so a producer and the import report cannot word the same cause differently. */
export const REGEN_LOSSY_REASONS = {
  code128: "a Code 128 escape stream the export re-escapes",
  qr: "QR field data or settings the export normalises",
  fnEmbed: "an ^FN embed form the export normalises",
  shortGraphic: "a graphic payload shorter than its declared count, which the export re-emits at its real length",
} as const;

export type RegenLossyReason = (typeof REGEN_LOSSY_REASONS)[keyof typeof REGEN_LOSSY_REASONS];

/** A dropped field: its opener token and where its bytes end (before a trailing ^FX run). */
export interface UnterminatedField {
  opener: SourceSpan;
  end: number;
}

/** A bucketed token's text, or the escape it holds, with the span it was located at. */
export interface SpannedToken {
  command: string;
  span?: SourceSpan;
}

export interface BrowserLimitToken extends SpannedToken {
  reason: BrowserLimitReason;
}

/** A question the design keeps: spelled as the generator spells it, since the block may regenerate without the remap that spelled the source. */
export interface HostQueryToken extends SpannedToken {
  canonical: string;
}

/** Shared parse accumulators; pages slice the arrays via offset marks, the
 *  document-wide fields hand back via `ParsedZPL`. */
export interface ParserResult {
  objects: LabelObject[];
  labelConfig: Partial<LabelConfig>;
  printerProfile: Partial<PrinterProfile>;
  variables: Variable[];
  /** One entry per command and cause, first-seen span; swapped per page. */
  partials: Map<string, PartialNote>;
  /** The block's first ^XF path as written. Reset per page. */
  recallFormatPath?: string;
  recallFormatSpan?: SourceSpan;
  /** The ^DF page whose tokens this block's recall replayed at its ^XZ, the replay's object and
   *  variable ranges in the result arrays, and the block's own bare slot values. */
  recall?: { pageIndex: number; objects: [number, number]; variables: [number, number]; declarations: Variable[] };
  /** Span of the token currently being processed; the loop updates it. */
  tokenSpan?: SourceSpan;
  /** Untrimmed end of that token: a counted payload may end in bytes that read as whitespace. */
  tokenEnd?: number;
  /** The current token's command as the source wrote it, live prefix char included. */
  tokenCommand: string;
  /** Last span per bare command code; notePartial anchors partials here. */
  lastSpanByCmd: Map<string, SourceSpan>;
  /** Trimmed end of the token before the current one: where an open field's
   *  bytes stop when the next opener or ^XZ arrives. */
  prevTokenEnd: number;
  /** Fields the printer discards: content after ^FO/^FT with no ^FS before the next opener. */
  unterminated: UnterminatedField[];
  /** ^FH escapes of a byte the printer ends the text field at. */
  hexControl: SpannedToken[];
  browserLimit: BrowserLimitToken[];
  decodedImages: CachedImage[];
  codeGraphics: Map<string, string>;
  unknown: SpannedToken[];
  replayRisk: SpannedToken[];
  deviceAction: SpannedToken[];
  /** Commands the printer answers over the host port, such as ~HS. */
  hostQuery: HostQueryToken[];
  /** Every in-range ^FN slot the tokenizer saw, including on fields that end
   *  up passthrough-only (no Variable). Import renumbering must avoid these:
   *  overlays replay the original bytes. */
  sourceFnNumbers: Set<number>;
}

/** Label-frame state from ^LH / ^LT / ^LR; per spec these are persistent
 *  printer defaults that survive ^XZ until overridden or power-cycled. */
export interface LabelFrameState {
  lhX: number;
  lhY: number;
  ltY: number;
  /** ^LR persists across labels per spec (printer default). Per-field
   *  ^FR lives on `field` (resets at ^FS). */
  lrActive: boolean;
}

/** `fnComment` snapshots pending comment at ^FN so a later ^FX between
 *  ^FN and ^FS doesn't pollute the variable's auto-name. */
export interface CommentState {
  pending: string | undefined;
  /** The ^FX run right before the current token: any other token ends it. An
   *  opener takes its start as the field's start; a discard hands its text on. */
  run: { start: number; text: string } | null;
  fnNumber: number | null;
  fnComment: string | undefined;
}

/** Command-format state, mixed scope: embedChar/clockChars reset at ^XA and
 *  fhActive at page close; prefix/delimiter chars, unitScale, and ciDecoder
 *  are printer-persistent and carry across pages. */
export interface FormatState {
  embedChar: string;
  clockChars: ClockChars;
  fhActive: boolean;
  fhDelimiter: string;
  ciDecoder: TextDecoder;
  // Command prefix characters, mutated by ^CC/~CC, ^CT/~CT, ^CD/~CD.
  // The tokenizer reads caretChar/tildeChar on every char scan so mid-stream
  // changes take effect on the very next command.
  caretChar: string;
  tildeChar: string;
  delimiterChar: string;
  /** ^MU a-slot dot multiplier: 1 (D), dpmm*25.4 (I), dpmm (M).
   *  Internal model is dots-canonical; I/M sources get scaled on read.
   *  Survives ^XA per spec (^MU carries field-by-field until overridden). */
  unitScale: number;
  /** ^MU a-slot mode, kept so ^JM can re-derive unitScale (both persist). */
  muMode: 'D' | 'I' | 'M';
  /** ^JM density; persistent across formats (p269). Resolved at each ^XA by a
   *  format-head lookahead (last ^JM before the first ^FS wins), so ^MU-scaled
   *  reads already see the final density and never need a late-^JM replay. */
  jmDensity?: 'A' | 'B';
  /** True while the stream sits in a format head (^XA up to the first ^FS), the
   *  only place a ^JM declares a density (p269). A wrapper-less body counts as
   *  its own head; between ^XZ and the next ^XA nothing does. */
  inFormatHead: boolean;
}

/** ^MU a-slot scale for object/body dot reads, at the EFFECTIVE (^JM-adjusted)
 *  density: I = eff·25.4, M = eff, D = 1. ^PW/^LL bypass this and read at the
 *  PHYSICAL density instead (ZD230-verified, ^JM-independent). */
export function deriveUnitScale(
  format: Pick<FormatState, "muMode" | "jmDensity">,
  dpmm: number,
): number {
  const eff = effectiveDpmm({ dpmm, jmDensity: format.jmDensity });
  return format.muMode === "I" ? eff * 25.4 : format.muMode === "M" ? eff : 1;
}

/** Persistent defaults for following fields (^CF, ^FW, ^FB, ^BY). */
export interface DefaultsState {
  cfHeight: number;
  cfWidth: number;
  cfFontId: string | undefined;
  fwRotation: TextProps["rotation"];
  /** ^FW z: default justification for fields whose ^FO/^FT omits z. */
  fwJustify: "L" | "R";
  fbWidth: number;
  fbLines: number;
  fbSpacing: number;
  fbJustify: TextProps["blockJustify"];
  fbHangingIndent: number;
  /** >0 marks ^TB (text block) mode, carrying the block height in dots.
   *  ^TB shares fbWidth for the wrap width but emits/decodes differently. */
  tbHeight: number;
  /** 0 = no ^BY height; barcode handlers fall back to 100. */
  byModuleWidth: number;
  byHeight: number;
}

/** `deletedWhileNamed` is provisional: the pass end decides whether the finished design still wants it. */
type DownloadedFontStatus = "live" | "deleted" | "deletedWhileNamed";

export interface DownloadedFont {
  digest: string;
  status: DownloadedFontStatus;
  /** From the download command or the ~DY format code, the only places the stream states it. */
  kind: "truetype" | "bitmap" | "scalable" | "encoding";
  /** The download command, for the findings the profile boundary raises. */
  via: string;
  /** The download rebuilt from its parsed header and payload, kept when the cache holds no face the emitter could rebuild it from. */
  download?: string;
}

/** The cache serves a TrueType face only, and only under a name ^A@ accepts, spec p.63. */
export const cacheServes = (kind: DownloadedFont["kind"], path: string): boolean => kind === "truetype" && isTrueTypeFileName(path);

/** ^CW aliases + ~DY uploads; span the whole parse across ^XA blocks. */
export interface FontsState {
  aliases: Map<string, string>;
  /** storageKey -> what this stream put there. A ^ID keeps the digest, so a later
   *  upload to the same path is still a replacement. */
  downloadedFonts: Map<string, DownloadedFont>;
  fontLosses: FontLoss[];
  downloadedGraphics: Map<string, UploadedGraphic>;
  /** Paths a ^A@ named directly, with or without a drive, so a later upload there
   *  reads as a replacement. */
  referencedFontPaths: Set<string>;
}

/** Per-field accumulator, consumed and reset when ^FS or ^XZ closes the field.
 *  The handler modules maintain it; the orchestrator's page scope keeps what
 *  only the token loop can see (source offsets for the overlay). */
export interface FieldState {
  // Position (^FO / ^FT, pre-shift, before label.lh*/lt* offsets)
  x: number;
  y: number;
  positionIsFT: boolean;
  /** ^FO/^FT z-justification: 'R' (z=1) anchors graphics at the right corner. */
  justify: "L" | "R";
  // Type discriminator + pending ^FD payload
  fieldType: string | null;
  pendingFD: string | null;
  /** First truncating ^FH escape in the pending data, judged at flush. */
  pendingHexControl: SpannedToken | null;
  /** An ^RF or ^WT came since the last ^FS, so the field's ^FD is tag content. */
  encodesTag: boolean;
  /** The opener token's span, null until ^FO/^FT; content since it is what a missing ^FS loses. */
  openedAt: SourceSpan | null;
  /** objects.length at the opener: graphics push at their command, so a discard truncates back to it. */
  objBase: number;
  /** The reverse-bg stash pending at the opener, so a discard tells its own stash from an inherited one. */
  bgAtOpen: PendingReverseBg | null;
  /** Content with no object to count: a ^GF or recall whose object push was skipped. */
  inkWithoutObject: boolean;
  /** ^FN seen since this opener. Such a slot dies with the field, while a slot
   *  armed before the opener survives it, measured on a format recalled by ^XF. */
  fnArmedSinceOpener: boolean;
  /** See consumeOneShotArms. */
  feArmed: boolean;
  /** See consumeOneShotArms. */
  fcArmed: boolean;
  /** ^FR: single-field reverse, reset at ^FS. */
  frActive: boolean;
  /** ^FP direction (H/V/R); per-field, reset to 'H' at ^FS. */
  fpDirection: "H" | "V" | "R";
  /** ^FP inter-character gap in dots; per-field, reset to 0 at ^FS. */
  fpCharGap: number;
  // Text-field cached params
  textRot: TextProps["rotation"];
  textH: number;
  textW: number;
  // Barcode pending (set by ^B*, consumed by flushField)
  bcHeight: number;
  bcInterp: boolean;
  bcInterpAbove: boolean;
  bcCheck: boolean;
  bcMsiCheckMode: "C" | "D" | undefined;
  bcMsiHriCheck: boolean;
  bcRotation: ZplRotation;
  /** ^BC m as parsed: A maps to `mode`, D to `gs1`. */
  bcMode: "A" | "D" | undefined;
  bcCode49Mode: Code49Props["mode"];
  /** ^B4 h as sent, or null when omitted; resolved at ^FS. */
  bcCode49Mult: number | null;
  // ^GS symbol pending
  symRot: ZplRotation;
  symH: number;
  symW: number;
  // GS1 Databar pending
  gsSymbology: Gs1DatabarProps["symbology"];
  gsSegments: number | undefined;
  /** ^BR p[2] magnification multiplier (1-10). Per spec NOT a dot
   *  quantity; kept separate from `defaults.byModuleWidth` so a stray
   *  ^BR doesn't overwrite real dot widths from ^BY. */
  gsMagnification: number | undefined;
  // 2D matrix pending
  qrMag: number;
  qrModel: 1 | 2;
  /** ^BQ header verdicts, applied only if a field flushes: a ^BQ without ^FD
   *  makes no object and prints nothing, so it reports nothing either. */
  qrHeaderPartial: boolean;
  qrHeaderLossy: boolean;
  dmDim: number;
  dmQuality: DataMatrixProps["quality"];
  /** ^BX escape char (g param); set => GS1 DataMatrix field data. */
  dmEscape: string | undefined;
  /** ^BX a param, normalized by the BX handler. */
  dmAspect: DataMatrixProps["aspectRatio"];
  /** ^BX c/r params: forced symbol size; undefined = auto. */
  dmCols: number | undefined;
  dmRows: number | undefined;
  // Stacked-2D pending
  pdfRowHeight: number;
  pdfSecurity: number;
  pdfColumns: number;
  aztecMag: number;
  maxicodeMode: MaxicodeProps["mode"];
  maxicodeNumber: number;
  maxicodeTotal: number;
  mpdfRowHeight: number;
  mpdfMode: number;
  cbRowHeight: number;
  cbColumns: number;
  cbSecurity: CodablockProps["securityLevel"];
  // TLC39 pending
  tlcModuleWidth: number | undefined;
  tlcWideRatio: number;
  tlcHeight: number;
  tlcMicroPdfModuleWidth: number;
  tlcMicroPdfRowHeight: number;
  // Pending font reference (^A@ or ^A{id}), mutually exclusive
  pendingPrinterFontName: string | undefined;
  pendingFontId: string | undefined;
  // ^SN / ^SF serialisation pending
  snPending: boolean;
  snIncrement: number;
  snMode: SerialMode["zplMode"];
  /** Mask and increment of an ^SF as written, null for ^SN. */
  sf: { mask: string; increment: string } | null;
}

export type FnDefaultCandidate = { value: string; decoded: boolean } | null;

export interface ParserState {
  result: ParserResult;
  label: LabelFrameState;
  comment: CommentState;
  format: FormatState;
  defaults: DefaultsState;
  fonts: FontsState;
  reverseBg: PendingReverseBg | null;
  /** Stash boxes committed during the current token; the loop resets it. */
  reverseBgCommits: number;
  field: FieldState;
  /** ^FN slots declared without a field, positioned or not: marker-less by design,
   *  so the serial orphan sweep must not remove them, and their raw bytes make regen lossy. */
  declaredFns: Set<number>;
  /** The slots of `declaredFns` the bytes of this format name themselves. */
  bareFns: Set<number>;
  filledFns: Set<number>;
  /** The slots the bytes of the last flushed field name. */
  fieldSlots: FieldSlots | undefined;
  /** The prompt each ^FN slot of this format keeps, applied at page close since a later embed may create the variable. */
  fnPrompts: Map<number, string>;
  /** The name the source gives a slot of this format, by the number of the slot. */
  fnNames: Map<number, string>;
  /** ^FN slots whose single-bind marker a post-^FS ^SN stripped. Orphan
   *  cleanup runs at page close, not here: the slot is shared, so a later
   *  field or embed may still reference the variable (spec p.200). */
  serialStrippedFns: Set<number>;
  /** Index into result.variables where the current ^XA format's slots begin.
   *  ^FN is per-format scoped, so find-or-reuse must not reach into an earlier
   *  page's variables; advanced at each page close. */
  varScopeStart: number;
  /** True once the stream's first ^XA opened a format. A ^JM before it has no
   *  head for the lookahead to latch onto, so the ^JM handler reports it partial
   *  instead of silently dropping it. */
  sawXa: boolean;
  /** Why a regen would rewrite some field's bytes, so the page is only
   *  byte-exact through its overlay. Carries the reason, not just the fact:
   *  the import report names it, and several symbologies can set it. */
  fdRegenLossy: RegenLossyReason | undefined;
  /** Per ^FN slot: the bound consumers' default candidate. `null` = consumers
   *  disagreed; `decoded` = at least one consumer actually decoded (a bare
   *  wire-form echo must not override a header declaration). */
  fnDefaultCandidates: Map<number, FnDefaultCandidate>;
  /** Slot values of the recall block whose template is replaying, each standing in for its field's own ^FD.
   *  Non-null while replaying, when a token's bytes lie in the template block and must not link to this page. */
  recall: ReadonlyMap<number, string> | null;
  /** Control byte a slot declaration carried, checked once the replay types the field it fills. */
  declaredHexControl: Map<number, SpannedToken>;
  /** Each field's ^FO/^FT anchor in dots, since an I or B rotated ^FO field folds its data's ink width into its model position. */
  anchorById: Map<string, [number, number]>;
  /** Decoded graphics by token offset, null for a refused one, filled by decodeGraphicOnce. */
  graphicMemo: Map<number, DecodedGraphic | null>;
  /** Names in result.variables, kept in step so a stream of thousands of slots names each in constant time. */
  variableNames: Set<string>;
  /** Next suffix to try per base name, so a stream of thousands of pages does not probe from 2 on each. */
  nameSuffix: Map<string, number>;
}

/** Payload chars kept in a finding; the rest becomes an ellipsis so one multi-KB blob does not drown out the import report. */
export const IMPORT_FINDING_PAYLOAD_LIMIT = 80;

// Trim first so a trailing line break cannot push a short payload over the limit.
export function payloadSummary(prefix: string, rest: string): string {
  const text = rest.trimEnd();
  return text.length > IMPORT_FINDING_PAYLOAD_LIMIT
    ? `${prefix}${text.slice(0, IMPORT_FINDING_PAYLOAD_LIMIT)}…`
    : `${prefix}${text}`;
}

/** trimEnd: `token` carries `rest` up to the next command, which in multi-line
 *  ZPL includes the trailing newline (noise in this diagnostic surface). */
export function pushBrowserLimit(result: ParserResult, token: string, reason: BrowserLimitReason): void {
  result.browserLimit.push({ command: token.trimEnd(), span: result.tokenSpan, reason });
}

/** Whether the stream has named this file so far. A ^ID clears the alias map, so it cannot answer this. */
export function fontNamedSoFar(s: ParserState, uploadPath: string): boolean {
  const refs = [
    ...(s.result.labelConfig.customFonts ?? []).flatMap((m) => (m.path ? [m.path] : [])),
    ...s.fonts.referencedFontPaths,
  ];
  return refs.some((ref) => storageRefMatchesPath(ref, uploadPath));
}

/** What the finished design names: aliases plus the paths its fields carry. */
function finalFontRefs(s: ParserState): string[] {
  return [
    ...(s.result.labelConfig.customFonts ?? []).flatMap((m) => (m.path ? [m.path] : [])),
    ...getAllLeaves(s.result.objects).flatMap((leaf) => {
      const ref = (leaf.props as { printerFontName?: string }).printerFontName;
      return ref ? [ref] : [];
    }),
  ];
}

/** The uploads the finished design can still ship.
 *  A ^ID drops an upload unless the design named it before the delete and still names it now. */
export function resolveLiveFonts(s: ParserState): (SetupFont & { via: string })[] {
  const refs = finalFontRefs(s);
  const live: (SetupFont & { via: string })[] = [];
  for (const [path, font] of s.fonts.downloadedFonts) {
    if (font.status === "deleted") continue;
    if (font.status === "deletedWhileNamed" && !refs.some((r) => storageRefMatchesPath(r, path))) continue;
    if (font.download !== undefined) live.push({ path, via: font.via, download: font.download });
    else if (cacheServes(font.kind, path)) live.push({ path, via: font.via });
  }
  return live;
}

/** ^ID runs in stream order, so a later recall of a deleted upload must miss like on the printer. */
export function deleteStoredObjects(s: ParserState, pattern: string): void {
  if (!pattern) return;
  const matches = storagePathMatcher(pattern);
  for (const path of [...s.fonts.downloadedGraphics.keys()]) {
    if (matches(path)) s.fonts.downloadedGraphics.delete(path);
  }
  for (const [path, font] of s.fonts.downloadedFonts) {
    if (matches(path)) font.status = fontNamedSoFar(s, path) ? "deletedWhileNamed" : "deleted";
  }
  // The alias stops resolving for later fields; customFonts stays, earlier fields still map through it.
  for (const [alias, path] of [...s.fonts.aliases]) {
    if (matches(path)) s.fonts.aliases.delete(alias);
  }
}

/** Partial-command funnel: dedup set plus first-seen span, recorded at the
 *  source instead of a loop-side growth watch (which fails wrong on paths
 *  that skip it). A partial names a command code, so it anchors at that
 *  command's own bytes, not the token that happened to raise it. */
export function notePartial(result: ParserResult, code: string, loss?: ImportLossCause): void {
  const key = `${code} ${loss ?? ""}`;
  if (result.partials.has(key)) return;
  const span = result.lastSpanByCmd.get(code.slice(1)) ?? result.tokenSpan;
  result.partials.set(key, { command: code, loss, span });
}

/** Something the printer would put on the label for the open field: data, an
 *  object pushed at its command, a reverse-bg stash of its own, or ink with no object. */
export function fieldHasContent(s: ParserState): boolean {
  return (
    s.field.pendingFD !== null ||
    s.result.objects.length > s.field.objBase ||
    s.reverseBg !== s.field.bgAtOpen ||
    s.field.inkWithoutObject
  );
}

/** Reserves the lowest free name for `base`, probing from the remembered suffix. */
export function claimVariableName(s: ParserState, base: string): string {
  let name = base;
  if (s.variableNames.has(base)) {
    let i = s.nameSuffix.get(base) ?? 2;
    while (s.variableNames.has(`${base}_${i}`)) i++;
    s.nameSuffix.set(base, i + 1);
    name = `${base}_${i}`;
  }
  s.variableNames.add(name);
  return name;
}

/** Frees a variable name so the lowest free suffix is handed out again, as a linear probe would. */
export function releaseVariableName(s: ParserState, name: string): void {
  s.variableNames.delete(name);
  const m = /^(.*)_(\d+)$/.exec(name);
  if (!m || m[1] === undefined || m[2] === undefined) return;
  const hint = s.nameSuffix.get(m[1]);
  const freed = Number(m[2]);
  // Suffixes start at 2, so a lower number is part of the base name.
  if (hint !== undefined && freed >= 2 && freed < hint) s.nameSuffix.set(m[1], freed);
}

/** A positioned ^FN without its own ^FD is the batch template's stored-format
 *  placeholder, so the flush adopts an empty ^FD instead of dropping the field. */
export function slotAdoptsEmptyFd(s: ParserState): boolean {
  return s.field.fieldType !== null && s.field.pendingFD === null && s.comment.fnNumber !== null;
}

/** Whether the field ^XZ closes puts something on the label, an adopted slot
 *  included. Such a field prints, so appending behind it needs an ^FS first. */
export function openTailHasContent(s: ParserState): boolean {
  return fieldHasContent(s) || slotAdoptsEmptyFd(s);
}

/** Span of `rest[index..index+length)` of the token being processed. Absent before any token. */
export function spanInRest(s: ParserState, index: number, length: number): SourceSpan | undefined {
  const token = s.result.tokenSpan;
  if (!token) return undefined;
  const start = token.start + CMD_HEAD_LEN + index;
  return { start, end: start + length };
}

/** ^TB rides on a text field. A later barcode flips the type but leaves tbHeight set. */
export function isTbField(s: ParserState): boolean {
  return s.defaults.tbHeight > 0 && s.field.fieldType === "text";
}

/** Text only: a barcode takes control bytes as payload, spec p.146, and ^TB breaks the line at
 *  them. The decoded data must carry the byte, as ^SN may have replaced the escaped data. */
export function truncatesAtHexControl(s: ParserState, decoded: string): boolean {
  return s.field.fieldType === "text" && !isTbField(s) && hasTruncatingByte(decoded);
}

/** Marks the open field as printing something the model has no object for. */
export function noteFieldInk(s: ParserState): void {
  s.field.inkWithoutObject = true;
}

/** Drops the armed slot alone, for the field that dies without ever reaching a ^FD. */
export function dropArmedSlot(s: ParserState): void {
  s.comment.fnNumber = null;
  s.comment.fnComment = undefined;
}

/** The arms that bind to the next ^FD only (spec p.191, p.1614): ^FN, ^FE, ^FC, ^SN/^SF. */
export function consumeOneShotArms(s: ParserState): void {
  dropArmedSlot(s);
  s.field.feArmed = false;
  s.field.fcArmed = false;
  s.field.snPending = false;
  s.field.sf = null;
}

/** Default text height: ^CF override, else ZPL baseline 30. */
export function getDefaultTextH(defaults: DefaultsState): number {
  return defaults.cfHeight || 30;
}

/** Default text width: ^CF override, else 0 (= auto-from-height). */
export function getDefaultTextW(defaults: DefaultsState): number {
  return defaults.cfWidth || 0;
}

/** A field the stream gave data but no field type prints as text in the ^CF defaults. */
export function openDefaultText(field: FieldState, defaults: DefaultsState): void {
  field.fieldType = "text";
  field.textH = getDefaultTextH(defaults);
  field.textW = getDefaultTextW(defaults);
  field.textRot = defaults.fwRotation;
}

/** ^FO vs ^FT discriminator for emit sites. */
export function getPosType(field: FieldState): "FT" | "FO" {
  return field.positionIsFT ? "FT" : "FO";
}

/** m=D is UCC/EAN, the GS1-128 form. */
export const bcIsGs1 = (field: Pick<FieldState, "bcMode">): boolean => field.bcMode === "D";

/** Sticky per-field symbology state (GS1/^BX modes, the ^BQ header verdicts)
 *  would act on any later field, so every flush path drops it. */
export function resetSymbologyModeFlags(field: FieldState): void {
  field.qrHeaderPartial = false;
  field.qrHeaderLossy = false;
  field.bcMode = undefined;
  field.dmEscape = undefined;
  field.dmQuality = 200;
  field.bcMsiCheckMode = undefined;
  field.bcMsiHriCheck = false;
}

/** Reset the field-scoped ^FB/^TB block defaults. They bind to a single field
 *  and clear at its ^FS (and at an ^XA that closes with a field left open). */
export function resetFieldBlockDefaults(defaults: DefaultsState): void {
  defaults.fbWidth = 0;
  defaults.fbLines = 1;
  defaults.fbSpacing = 0;
  defaults.fbJustify = "L";
  defaults.fbHangingIndent = 0;
  defaults.tbHeight = 0;
}

/** Format-scoped reset at an ^XA boundary; printer-persistent state (^MU,
 *  ^CC/^CT/^CD, ^CI, ^CW/fonts, ^CF/^BY, ^LH/^LT/^LR) carries on. Field state
 *  resets too: a page closing mid-field must not leak a dangling ^FH/^FB. */
export function resetFormatScopedState(s: ParserState): void {
  s.result.partials = new Map();
  s.result.lastSpanByCmd = new Map();
  s.result.recallFormatPath = undefined;
  s.result.recallFormatSpan = undefined;
  s.result.recall = undefined;
  s.varScopeStart = s.result.variables.length;
  s.serialStrippedFns.clear();
  s.declaredFns.clear();
  s.bareFns.clear();
  s.filledFns.clear();
  s.fnPrompts.clear();
  s.fnNames.clear();
  s.declaredHexControl.clear();
  s.comment.pending = undefined;
  s.comment.run = null;
  s.comment.fnNumber = null;
  s.comment.fnComment = undefined;
  // A field still open here belongs to an unclosed format, which the unbalanced marker reports.
  s.field = freshFieldState();
  s.field.objBase = s.result.objects.length;
  // ^FW justify persists across ^XA (like fwRotation); a later page's first
  // position-less field must inherit it, not the fresh-state 'L'.
  s.field.justify = s.defaults.fwJustify;
  s.format.fhActive = false;
  s.fdRegenLossy = undefined;
  s.fnDefaultCandidates = new Map();
  resetFieldBlockDefaults(s.defaults);
}

export function createParserState(): ParserState {
  return {
    result: {
      objects: [],
      labelConfig: {},
      printerProfile: {},
      variables: [],
      partials: new Map<string, PartialNote>(),
      lastSpanByCmd: new Map<string, SourceSpan>(),
      prevTokenEnd: 0,
      tokenCommand: "",
      unterminated: [],
      hexControl: [],
      browserLimit: [],
      decodedImages: [],
      codeGraphics: new Map<string, string>(),
      unknown: [],
      replayRisk: [],
      deviceAction: [],
      hostQuery: [],
      sourceFnNumbers: new Set<number>(),
    },
    label: {
      lhX: 0,
      lhY: 0,
      ltY: 0,
      lrActive: false,
    },
    comment: {
      pending: undefined,
      run: null,
      fnNumber: null,
      fnComment: undefined,
    },
    format: {
      embedChar: "#",
      clockChars: { ...DEFAULT_CLOCK_CHARS },
      fhActive: false,
      fhDelimiter: "_",
      ciDecoder: getDecoder("utf-8"),
      caretChar: "^",
      tildeChar: "~",
      delimiterChar: ",",
      unitScale: 1,
      muMode: "D",
      inFormatHead: false,
    },
    defaults: {
      cfHeight: 0,
      cfWidth: 0,
      cfFontId: undefined,
      fwRotation: "N",
      fwJustify: "L",
      fbWidth: 0,
      fbLines: 1,
      fbSpacing: 0,
      fbJustify: "L",
      fbHangingIndent: 0,
      tbHeight: 0,
      byModuleWidth: 2,
      byHeight: 0,
    },
    fonts: {
      aliases: new Map<string, string>(),
      downloadedFonts: new Map<string, DownloadedFont>(),
      fontLosses: [],
      downloadedGraphics: new Map<string, UploadedGraphic>(),
      referencedFontPaths: new Set<string>(),
    },
    reverseBg: null,
    reverseBgCommits: 0,
    declaredFns: new Set<number>(),
    bareFns: new Set<number>(),
    filledFns: new Set<number>(),
    fieldSlots: undefined,
    fnPrompts: new Map(),
    fnNames: new Map(),
    serialStrippedFns: new Set<number>(),
    varScopeStart: 0,
    sawXa: false,
    fdRegenLossy: undefined,
    fnDefaultCandidates: new Map(),
    recall: null,
    declaredHexControl: new Map(),
    variableNames: new Set(),
    graphicMemo: new Map(),
    anchorById: new Map(),
    nameSuffix: new Map(),
    field: freshFieldState(),
  };
}

/** Pristine per-field state; also used at ^XA so a field left half-open by a
 *  missing ^FS cannot leak across the page boundary. */
export function freshFieldState(): FieldState {
  return {
    x: 0,
    y: 0,
    positionIsFT: false,
    justify: "L",
    fieldType: null,
    pendingFD: null,
    pendingHexControl: null,
    encodesTag: false,
    openedAt: null,
    objBase: 0,
    bgAtOpen: null,
    inkWithoutObject: false,
    fnArmedSinceOpener: false,
    feArmed: false,
    fcArmed: false,
    frActive: false,
    fpDirection: "H",
    fpCharGap: 0,
    textRot: "N",
    textH: 30,
    textW: 0,
    bcHeight: 100,
    bcInterp: true,
    bcInterpAbove: false,
    bcCheck: false,
    bcMsiCheckMode: undefined,
    bcMsiHriCheck: false,
    bcRotation: "N",
    bcMode: undefined,
    bcCode49Mode: "A",
    bcCode49Mult: null,
    symRot: "N",
    symH: 30,
    symW: 30,
    gsSymbology: 1,
    gsSegments: undefined,
    gsMagnification: undefined,
    qrMag: 4,
    qrModel: 2,
    qrHeaderPartial: false,
    qrHeaderLossy: false,
    dmDim: 5,
    dmQuality: 200,
    dmEscape: undefined,
    dmAspect: undefined,
    dmCols: undefined,
    dmRows: undefined,
    pdfRowHeight: 10,
    pdfSecurity: 0,
    pdfColumns: 0,
    aztecMag: 4,
    maxicodeMode: 2,
    maxicodeNumber: 1,
    maxicodeTotal: 1,
    mpdfRowHeight: 10,
    mpdfMode: 0,
    cbRowHeight: 10,
    cbColumns: CODABLOCK_DEFAULT_COLUMNS,
    cbSecurity: "Y",
    tlcModuleWidth: undefined,
    tlcWideRatio: 2,
    tlcHeight: 40,
    tlcMicroPdfModuleWidth: 2,
    tlcMicroPdfRowHeight: 4,
    pendingPrinterFontName: undefined,
    pendingFontId: undefined,
    snPending: false,
    snIncrement: 1,
    snMode: "SN",
    sf: null,
  };
}
