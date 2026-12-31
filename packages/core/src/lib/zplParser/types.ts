import type { LabelConfig } from "../../types/LabelConfig";
import type { LabelObject } from "../../types/Group";
import type { Variable } from "../../types/Variable";
import type { PrinterProfile, SetupFont, SetupGraphic } from "../../types/PrinterProfile";
import type { BlockOverlay, OverlayFrame } from "../zplOverlay/overlay";
import type { ImportLossCause } from "../../catalog/schema";
import type { CachedImage } from "../imageCache";
import type { MonoRaster } from "../imageToZpl";

export type ImportFindingKind =
  | "partial"
  | "browserLimit"
  | "unknown"
  | "replayRisk"
  | "deviceAction"
  | "hostQuery"
  | "lossyEdit"
  | "fnRenumbered"
  | "fnDefaultDropped"
  | "rowSlotRenumbered"
  | "rowDefaultDropped"
  | "composedSlot"
  | "mixedPageGeometry"
  | "unterminatedField"
  | "hexControl";

/** Absolute offsets into a ZPL text, parsed or generated. Readonly: one span object
 *  may back several findings of the same token, so no consumer may rebase it. */
export interface SourceSpan {
  readonly start: number;
  readonly end: number;
}

/**
 * One import finding. Created per-occurrence so each entry can be navigated
 * to its source page in the UI; cross-page dedup happens (if at all) in the
 * import service's report buckets.
 */
export interface ImportFinding {
  kind: ImportFindingKind;
  /** Command token. For 'partial' the bare code (e.g. "^A@"). For
   *  'browserLimit' / 'unknown' / 'hostQuery' the full token including parameters
   *  (e.g. "^GFA,8,8,0,…"). For 'lossyEdit' a human-readable reason.
   *  For 'unterminatedField' the ^FO/^FT token that opened the dropped field. For
   *  'hexControl' the hex escape as written. */
  command: string;
  /** Page index (^XA block) this finding originated from, stamped by the
   *  single-pass parser. */
  pageIndex: number;
  /** Which divergence a 'mixedPageGeometry' finding reports, so consumers
   *  pick their message without sniffing `command`. */
  cause?: 'size' | 'jm';
  /** Why a 'partial' lost something when it is not the catalog row's usual loss. */
  loss?: ImportLossCause;
  /** Why the model holds nothing for a 'browserLimit' command. */
  reason?: BrowserLimitReason;
  /** Source anchor, always stamped: a partial points at the command it
   *  names (even when raised later, at field flush); every other bucketed
   *  kind at the token being processed. Absent for post-parse kinds. */
  span?: SourceSpan;
}

export type BrowserLimitReason = "printerOnly" | "undecodable" | "malformed";

/** What a font download took away from the design. */
export type FontLossReason = "versionReplaced" | "faceDropped";

/** Anchored at the download command that caused the loss. */
export interface FontLoss {
  reason: FontLossReason;
  /** The source token, so the finding names ~DT or ~DS and not only ~DY. */
  command: string;
  span?: SourceSpan;
}

export interface ImportReport {
  findings: ImportFinding[];
  // The buckets below are dedup views for these eight kinds only.
  // Every other kind lives solely in `findings`.
  /** Commands imported with known loss. Deduplicated by command code. */
  partial: string[];
  /** Commands the model holds nothing for. */
  browserLimit: string[];
  /** Commands not recognised at all. */
  unknown: string[];
  /** Setup-Script commands in source spelling: profile-backed, routable on import. */
  replayRisk: string[];
  /** Device actions in source spelling: run on re-emit, no profile field, not routable. */
  deviceAction: string[];
  /** Host commands in source spelling: the printer answers them over the host port. */
  hostQuery: string[];
  /** Openers of fields the printer discards: no ^FS before the next ^FO/^FT.
   *  Deduplicated by opener token, so two dropped fields at the same coordinates collapse. */
  unterminatedField: string[];
  /** ^FH escapes the printer ends a text field at, as written. Deduplicated by escape. */
  hexControl: string[];
}

/** One ^XA…^XZ format from a single-pass parse. Slices reference the same
 *  object/variable instances as the flat ParsedZPL arrays. */
export interface ParsedPage {
  objects: LabelObject[];
  /** This page's ^FN slots (per-format scope; cross-page merge is the
   *  import service's job). */
  variables: Variable[];
  findings: ImportFinding[];
  /** Host commands in canonical spelling. */
  hostCommands: string[];
  /** Source-patch overlay for byte-verbatim replay, present only when
   *  `captureOverlay` is set and every parsed object linked to a source span;
   *  `undefined` means the block regenerates from the model. */
  overlay?: BlockOverlay;
  /** ^PW/^LL-derived size in effect at this page's close (pre-sidecar), so the
   *  import can keep the first block's geometry as the label size. */
  labelSize: { widthMm?: number; heightMm?: number };
  /** labelConfig accumulated through this page's close (pre-sidecar, never
   *  reset): page 0 equals block 0's config, which the single-label import
   *  reads so block-scoped fields like ^PQ can't leak from later blocks. */
  labelConfig: Partial<LabelConfig>;
  /** The name the source gives a slot of the page, by the number of the slot. */
  slotNames: ReadonlyMap<number, string>;
  /** The block's ^DF path, canonical; absent when it stores nothing. */
  storedFormatPath?: string;
  /** The block's first ^XF path as written. Absent when it recalls nothing. */
  recallFormatPath?: string;
  recallFormatSpan?: SourceSpan;
  /** The parser's recall record, its ranges made page-relative.
   *  `slotsOnly`: the block held nothing but the recall and slot data, so it prints only that format. */
  recall?: { pageIndex: number; slotsOnly: boolean; objects: [number, number]; variables: [number, number]; declarations: Variable[] };
  /** Page 0 only: the stream had no ^XA wrapper, a bare field paste. */
  bare?: boolean;
  /** This page's bytes in the source (page 0 owns any preamble). */
  span: SourceSpan;
  /** Absolute source span per cleanly linked object; unlinked objects absent.
   *  Requires `captureOverlay` (reuses the overlay's link pass) but survives
   *  pages whose overlay the all-linked gate refuses. */
  objectSpans?: ReadonlyMap<string, SourceSpan>;
  /** The ^LH/^LT in force where a linked object was parsed, folded into its coordinates; absent when zero. */
  objectFrames?: ReadonlyMap<string, OverlayFrame>;
}

/** The carry reads a page's positions only, never its parse. */
export type PageSource = Pick<ParsedPage, "span" | "objectSpans" | "objectFrames">;

/** First ^XA/^XZ imbalance. `at` is the command's offset in the source
 *  string; `cmd` its text (the remapped prefix under ^CC), so diagnostics
 *  never re-lex the buffer. */
export interface UnbalancedFormat {
  kind: 'strayXz' | 'unclosedXa';
  at: number;
  cmd: string;
  /** Where the missing ^XZ belongs: the ^XA that interrupts the open format.
   *  Absent when the format simply runs to the end of the stream. */
  related?: { at: number; cmd: string };
}

export interface ParsedZPL {
  /** One entry per ^XA block (single-pass; stream-persistent state like
   *  ^MU/^CC/^CW carries across pages). At least one page, possibly empty. */
  pages: ParsedPage[];
  /** ^XA blocks set different explicit ^PW/^LL: a single-label design keeps
   *  only one size, so callers reject or warn. Diverging ^JM densities are
   *  folded into the import service's flag of the same name, not this one. */
  mixedPageGeometry: boolean;
  /** First ^XA/^XZ imbalance, or null when balanced: such a stream never
   *  prints and an overlay would replay the broken bytes; callers refuse. */
  unbalanced: UnbalancedFormat | null;
  labelConfig: Partial<LabelConfig>;
  /** EEPROM-persistent printer-state extracted from any Setup-Script
   *  commands in the stream (^JZ, ^JT, ~TA, ^ST, ^KD, ^SL, ^KL, ^SE,
   *  ^SZ, ^KN). Caller decides whether to merge into the active profile. */
  printerProfile: Partial<PrinterProfile>;
  /** Rows the decode produced. The caller commits them, so a parse stays a query. */
  decodedImages: readonly CachedImage[];
  /** The graphic the source held for each QR code rebuilt from it, in the spelling the writer gives its dots, by the id of the object. */
  codeGraphics: ReadonlyMap<string, string>;
  /** Every upload the setup script can carry. */
  uploadedFonts: (SetupFont & { via: string })[];
  /** The subset a design font embeds; the rest is provisioning. */
  embeddedFontPaths: ReadonlySet<string>;
  fontLosses: FontLoss[];
  /** Uploaded graphics with their ^GF bytes. A ^ID in the stream drops its targets. */
  uploadedGraphics: (SetupGraphic & { via: "~DG" | "~DY" })[];
  /** Every in-range ^FN slot the tokenizer saw, including on passthrough-only
   *  fields; import renumbering must avoid these (overlays replay the bytes). */
  sourceFnNumbers: ReadonlySet<number>;
}

export type Handler = (p: string[], rest: string, cmd: string) => void;

/** Pattern-matched handler entry: used when a command's key is
 *  variable (e.g. `^A{font}` with `{font}` ∈ 0..Z) so an exact-key
 *  table cannot express the dispatch. Each handler module owns its
 *  own wildcards and exports them alongside the exact-match table. */
export interface Wildcard {
  matches: (cmd: string) => boolean;
  handle: Handler;
}

/** Result of decoding any GF-shaped graphic into a cache row. */
export interface DecodedGraphic {
  imageId: string;
  image: CachedImage;
  widthDots: number;
  heightDots: number;
  /** Verbatim `^GF{format},total,data,bpr,DATA` reconstruction kept on
   *  the image so round-trip emit can splice the same byte stream back
   *  into either `^GF` (inline) or `~DY` (preamble) without re-encoding. */
  gfaCache: string;
  /** The rows the decoder painted, fewer where the graphic is short. */
  raster: MonoRaster;
  crcOk: boolean;
  /** Fewer bytes than the header declared. */
  truncated: boolean;
}

/** Entry in the upload → recall lookup map. The partials map and `decodedImages` own the omitted verdicts and row. */
export type UploadedGraphic = Omit<DecodedGraphic, "crcOk" | "truncated" | "image" | "raster"> & { via: "~DG" | "~DY" };
