// Round-trip overlay: one ^XA…^XZ block sliced into ordered segments whose
// texts concatenate back to the original source. On export, segments re-emit
// verbatim unless their linked model entity was edited/removed, so everything
// untouched (fields, config, comments, unmodeled commands, whitespace, order)
// stays byte-identical. The source is not stored: it equals the segment texts
// joined (see overlayText), so keeping it would duplicate every byte (including
// large ^GF/~DY graphic payloads) in persistence and every undo snapshot.
// An upload segment's entity is its storage key: it replays only while the model
// still ships exactly those bytes, else it drops and the model re-emits them.

import { z } from "zod";

/** The labelConfig or printerProfile field a config command sets. */
export type ConfigFieldKey = string;

export type OverlaySegment =
  | { kind: "raw"; text: string }
  | { kind: "object"; objectId: string; text: string; slots?: FieldSlots }
  | { kind: "config"; field: ConfigFieldKey; text: string }
  | UploadSegment;

/** The slots the bytes of a field name as the parser read them. */
export interface FieldSlots {
  fn?: number;
  /** The field holds data for the slot it names. */
  filled?: true;
  embeds?: readonly number[];
}

/** A ~DG/~DY graphic upload; `short` when its payload is shorter than declared, so replaying it would
 *  make the printer read the following commands as graphic data. */
export interface UploadSegment {
  kind: "upload";
  key: string;
  short?: true;
  text: string;
}

/** Folded label-home/top (^LH/^LT) of the block. Regenerated objects must be
 *  emitted relative to this, because the raw ^LH/^LT commands still execute on
 *  replay and would otherwise double-shift a model-absolute coordinate. */
export interface OverlayFrame {
  homeX: number;
  homeY: number;
  top: number;
}

/** The block's format head, block-relative: where a `^JM` belongs and which
 *  bytes already declare one. A ^CC/^CT/^CD remap makes both unrecoverable from
 *  the bytes alone, so export reads them from here. */
export interface FormatHead {
  /** Command prefix char in effect at the opener. */
  caret: string;
  /** Control prefix char in effect at the opener, absent in design files written before it was recorded. */
  tilde?: string;
  /** Offset just past the `^XA`; 0 when the block has no wrapper. */
  at: number;
  /** Spans of the head's own `^JM` commands, in source order. Invalid values
   *  are included: export must place its declaration behind them, since the
   *  printer may still read the trailing one. */
  jmSpans: readonly JmSpan[];
  /** Spans of the head's `^DF` commands, in source order: export rewrites the first and cuts the rest. */
  dfSpans?: readonly DfSpan[];
}

/** `caret` is the prefix live at this `^DF`, as for a JmSpan. */
export interface DfSpan {
  start: number;
  end: number;
  caret: string;
  /** The canonical path this ^DF names, absent when the bytes name none the model takes. */
  path?: string;
}

/** `delim`/`caret` are the chars live at this `^JM`: a ^CD/^CC retarget
 *  mid-head makes them differ from the opener's, and match/rewrite must use
 *  the span's own chars or splice unreadable bytes. */
export interface JmSpan {
  start: number;
  end: number;
  delim: string;
  caret: string;
}

/** Byte length of the shortest `^JM` (prefix + name, value optional). */
export const MIN_JM_SPAN = 3;
/** Byte length of a `^DF` prefix plus name. */
export const MIN_DF_SPAN = 3;

export interface BlockOverlay {
  /** Ordered segments covering the whole block; their texts joined reproduce
   *  the original source byte-for-byte (incl. ^XA/^XZ and whitespace). */
  segments: OverlaySegment[];
  v: number;
  /** When false, a dirty/new object in this block cannot be regenerated in
   *  place because a surviving raw command would re-interpret its bytes
   *  (^MU unit scale, non-default ^CC/^CT/^CD prefix, any non-UTF-8 ^CI,
   *  non-default ^FE embed). Export then falls back to full regeneration the
   *  moment any edit exists; a zero-edit verbatim replay stays safe regardless. */
  regenSafe: boolean;
  /** The block's last field has no ^FS before ^XZ (the printer still prints it).
   *  Export adds one before appending behind it. Absent on older overlays, which
   *  never linked such a field, so no version bump. */
  openTail?: true;
  /** The block holds a field the printer discards for a missing ^FS (the parser
   *  reports it as unterminated; this names the model effect). Its raw bytes
   *  print again once the field behind them is removed, so export regenerates
   *  the block when any object is gone. */
  droppedField?: true;
  /** Present only when ^LH/^LT moved the origin; absent means no shift. */
  frame?: OverlayFrame;
  /** Absent on overlays predating the ^JM pass; export then regenerates the
   *  block rather than guessing where a declaration goes, but only once a
   *  declaration is actually due. */
  head?: FormatHead;
  /** The slots the import moved, from the slot the bytes name to the slot of the design. */
  movedSlots?: readonly (readonly [number, number])[];
  /** The slots an ^FN outside every field with an object declares, as the parser read them. */
  bareSlots?: readonly number[];
  /** A recall fills the slots of `bareSlots` that hold no data. */
  filledSlots?: readonly number[];
  /** The block wrote its slots in the layout of forms when the import read it. */
  slotsInForms?: true;
}

/** Overlay schema version; bump when the shape of existing segments changes so a stale persisted
 *  overlay is rebuilt instead of mis-replayed. A new kind leaves older overlays valid: their bytes stay raw. */
export const OVERLAY_VERSION = 3;

/** A model-linked source span `[start, end)` within a block. */
export interface LinkedSpan {
  start: number;
  end: number;
  link:
    | { kind: "object"; objectId: string; slots?: FieldSlots }
    | { kind: "config"; field: ConfigFieldKey }
    | { kind: "upload"; key: string; short?: true };
}

/** Slice `source` into segments: each linked span becomes an object/config
 *  segment and the gaps between them raw segments. Spans are sorted here; they
 *  must be in-bounds and non-overlapping. `regenSafe`/`frame` describe the
 *  block's running state for the export-time regeneration path. */
export function buildBlockOverlay(
  source: string,
  spans: readonly LinkedSpan[],
  opts: { regenSafe: boolean; frame?: OverlayFrame; head?: FormatHead; openTail?: boolean; droppedField?: boolean; bareSlots?: readonly number[]; filledSlots?: readonly number[] },
): BlockOverlay {
  const sorted = [...spans].sort((a, b) => a.start - b.start);
  const segments: OverlaySegment[] = [];
  let cursor = 0;
  for (const span of sorted) {
    if (span.start < 0 || span.end > source.length || span.end < span.start)
      throw new Error(`overlay span out of bounds [${span.start},${span.end})`);
    if (span.start < cursor) throw new Error(`overlapping overlay span at ${span.start}`);
    if (span.start > cursor) segments.push({ kind: "raw", text: source.slice(cursor, span.start) });
    const text = source.slice(span.start, span.end);
    const link = span.link;
    segments.push(
      link.kind === "object"
        ? { kind: "object", objectId: link.objectId, text, ...(link.slots ? { slots: link.slots } : {}) }
        : link.kind === "config"
          ? { kind: "config", field: link.field, text }
          : { kind: "upload", key: link.key, ...(link.short ? { short: true as const } : {}), text },
    );
    cursor = span.end;
  }
  if (cursor < source.length) segments.push({ kind: "raw", text: source.slice(cursor) });
  const overlay: BlockOverlay = { segments, v: OVERLAY_VERSION, regenSafe: opts.regenSafe };
  if (opts.frame) overlay.frame = opts.frame;
  if (opts.head) overlay.head = opts.head;
  if (opts.openTail) overlay.openTail = true;
  if (opts.droppedField) overlay.droppedField = true;
  if (opts.bareSlots) overlay.bareSlots = opts.bareSlots;
  if (opts.filledSlots?.length) overlay.filledSlots = opts.filledSlots;
  return overlay;
}

/** The block source, reconstructed by concatenating segment texts. */
export function overlayText(overlay: BlockOverlay): string {
  return overlay.segments.map((s) => s.text).join("");
}

/** True when the overlay's segmentation matches the current schema. A persisted
 *  overlay from an older version is rejected (consumers fall back to model
 *  regeneration) since its segment shape may no longer replay correctly. */
export function isOverlayConsistent(overlay: BlockOverlay): boolean {
  return overlay.v === OVERLAY_VERSION;
}

const overlaySegmentSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("raw"), text: z.string() }),
  z.object({
    kind: z.literal("object"),
    objectId: z.string(),
    text: z.string(),
    slots: z.object({ fn: z.number().int().optional(), filled: z.literal(true).optional(), embeds: z.array(z.number().int()).optional() }).optional(),
  }),
  z.object({ kind: z.literal("config"), field: z.string(), text: z.string() }),
  z.object({ kind: z.literal("upload"), key: z.string(), short: z.literal(true).optional(), text: z.string() }),
]);

/** Validates a persisted overlay. A stale-version or malformed value is rejected
 *  so it drops to regeneration instead of replaying mis-segmented bytes. */
export const blockOverlaySchema = z
  .object({
    segments: z.array(overlaySegmentSchema),
    v: z.number(),
    regenSafe: z.boolean(),
    openTail: z.literal(true).optional(),
    droppedField: z.literal(true).optional(),
    frame: z
      .object({ homeX: z.number(), homeY: z.number(), top: z.number() })
      .optional(),
    head: z
      .object({
        caret: z.string().length(1),
        tilde: z.string().length(1).optional(),
        at: z.number().int().min(0),
        jmSpans: z.array(z.object({ start: z.number().int().min(0), end: z.number().int().min(0), delim: z.string().length(1), caret: z.string().length(1) })),
        dfSpans: z.array(z.object({ start: z.number().int().min(0), end: z.number().int().min(0), caret: z.string().length(1), path: z.string().optional() })).optional(),
      })
      .superRefine((head, ctx) => {
        // Export patches these offsets into the block, so a span that is
        // reversed, too short for its command, or out of order would splice bytes
        // the head never owned. In-bounds is checked at emit against the block.
        let cursor = 0;
        for (const s of head.jmSpans) {
          if (s.start < cursor || s.end < s.start + MIN_JM_SPAN) {
            ctx.addIssue({ code: "custom", message: "invalid ^JM span in head" });
            return;
          }
          cursor = s.end;
        }
        cursor = 0;
        for (const s of head.dfSpans ?? []) {
          if (s.start < cursor || s.end < s.start + MIN_DF_SPAN) {
            ctx.addIssue({ code: "custom", message: "invalid ^DF span in head" });
            return;
          }
          cursor = s.end;
        }
      })
      .optional(),
    movedSlots: z.array(z.tuple([z.number().int(), z.number().int()])).optional(),
    bareSlots: z.array(z.number().int()).optional(),
    filledSlots: z.array(z.number().int()).optional(),
    slotsInForms: z.literal(true).optional(),
  })
  .refine(isOverlayConsistent);
