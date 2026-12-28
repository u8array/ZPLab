import { BLOCK_JUSTIFY_VALUES, type BlockJustify } from '../lib/zebraTextLayout';
import type { PropSpecs } from '../types/propSpec';
import { ROTATION_SPEC } from './rotation';
import { TEXT_MODES } from './textMode';
import type { FdForm, ObjectTypeCore } from "../types/ObjectType";
import type { FieldData, FieldSource } from "../types/ZplEmit";
import { textFieldPos, fdFieldFor, resolveFontCmd } from "./zplHelpers";
import { effectiveScale } from "./transformHelpers";
import { decodeFbContent, encodeFbContent } from "../lib/fbContent";
import { decodeTbContent, encodeTbContent } from "../lib/tbContent";
import { serialFieldData, serialSeed, type SerialMode } from "./serialField";
import { deriveBlockTextPatch } from "../lib/textBlock";
import {
  blockLineWidthDots,
  eachBlockLine,
  isBlockTooNarrow,
  isPrintedBlank,
  tbStackHeightDots,
  type ZplRotation,
} from "../lib/zebraTextLayout";

import { resolveTextMode, type TextMode } from "./textMode";
import { resolveDeviceFontId } from "../lib/customFonts";
import { applyDeviceFontCase, deviceFontCapitalizes } from "../lib/labelGeometry/deviceFonts";

export { resolveTextMode, type TextMode };

/** Whether the field's content may contain line breaks. Only text in a block
 *  mode (^FB/^TB) wraps to multiple lines; plain text (^A) and every barcode
 *  field is single-line, so the content editor must reject Enter there. */
export function fieldIsMultiline(obj: { type: string; props?: unknown }): boolean {
  if (obj.type !== "text") return false;
  return resolveTextMode(obj.props as Pick<TextProps, "textMode" | "blockWidth" | "serial">) !== "normal";
}

/** Primary command the text emits in its current mode: plain `^A`, field-block
 *  `^FB`, or text-block `^TB`. Drives the properties header command badge. */
export function textZplCmd(p: Pick<TextProps, "textMode" | "blockWidth" | "serial">): "^A" | "^FB" | "^TB" {
  const mode = resolveTextMode(p);
  return mode === "fb" ? "^FB" : mode === "tb" ? "^TB" : "^A";
}

export const FP_DIRECTIONS = ['H', 'V', 'R'] as const;

type GapProps = Pick<TextProps, "fpCharGap" | "fpDirection" | "textMode" | "blockWidth" | "serial">;

/** The direction ^FP turns the text in. ^TB prints its text as written under ^FPV and ^FPR, so the block keeps none. */
export function fieldDirection(p: GapProps): TextProps["fpDirection"] {
  return resolveTextMode(p) === "tb" ? undefined : p.fpDirection;
}

/** The ^FP gap a text draws between its characters. ^FP V draws none outside a ^TB block. */
export function charGapDots(p: GapProps): number {
  // ^FP takes no gap below zero (spec p.202).
  return fieldDirection(p) === "V" ? 0 : Math.max(0, p.fpCharGap ?? 0);
}

/** The dots the ^FP gap adds to a line of a ^TB block, which counts one gap behind every character (ZD230-measured). A ^FB line counts none yet. */
export function lineGapDots(p: GapProps, line: string, deviceFontId?: string): number {
  const gap = resolveTextMode(p) === "tb" ? charGapDots(p) : 0;
  return gap === 0 ? 0 : gap * Array.from(applyDeviceFontCase(deviceFontId, line)).length;
}

/** The lines of {@link wrappedBlockLines} one at a time. */
function eachWrappedBlockLine(p: TextProps, deviceFontId?: string): Generator<string> {
  const content = p.content ?? "";
  // The printer estimate can shrink where a font that capitalizes closes a «…» span.
  // A font height below zero shrinks it too, and the wrap keeps the promise there because a line can hold a whole paragraph and the wrap would otherwise measure the whole growing line for every word.
  const neverShrinks = !(deviceFontCapitalizes(deviceFontId) && content.includes("«"));
  return eachBlockLine(content, p.blockWidth ?? 0, (line) =>
    blockLineWidthDots(line, p.fontHeight, p.fontWidth ?? 0, deviceFontId) + lineGapDots(p, line, deviceFontId), { neverShrinks });
}

export function wrappedBlockLines(p: TextProps, deviceFontId?: string): string[] {
  return [...eachWrappedBlockLine(p, deviceFontId)];
}

export interface TextProps {
  content: string;
  fontHeight: number;
  fontWidth: number;
  rotation: ZplRotation;
  reverse?: boolean;
  /** Stored only for 'tb' (the one mode blockWidth can't disambiguate from
   *  ^FB). See `resolveTextMode`. */
  textMode?: TextMode;
  /** The `DEVICE:NAME.EXT` operand of a direct `^A@` reference, device included where the
   *  stream named one. `fontId` wins at emit. */
  printerFontName?: string;
  /** Single-character font identifier ([0-9A-Z]) referencing a built-in
   *  Zebra font (0, A-H) or a ^CW alias registered on the label. Emits
   *  the short `^A{id}{rot},{h},{w}` form. Mutually exclusive with
   *  `printerFontName`. */
  fontId?: string;
  /** ^FB field block properties */
  blockWidth?: number;
  blockLines?: number;
  blockLineSpacing?: number;
  blockJustify?: BlockJustify;
  /** ^FB hanging indent (dots) applied to lines 2+. Spec range 0..9999,
   *  negatives are clamped to 0 to match Labelary's observed behavior. */
  blockHangingIndent?: number;
  /** ^TB block height in dots; the rendered text is clipped at this height
   *  (Labelary truncates mid-glyph). tb-mode only. */
  blockHeight?: number;
  /** ^FP field-direction modifier. 'H' = horizontal advance (default,
   *  omitted on emit), 'V' = stack glyphs along the field's
   *  perpendicular axis, 'R' = reverse glyph order (RTL languages). */
  fpDirection?: (typeof FP_DIRECTIONS)[number];
  /** ^FP inter-character gap in dots, added on top of the font's
   *  natural advance. Omitted on emit when 0. */
  fpCharGap?: number;
  /** Per-field firmware counter (^SN/^SF). When set, the field is a serial
   *  counter: `content` is the seed value, emitted via the serial command
   *  instead of a plain/variable ^FD. While active it suppresses block/reverse/^FP
   *  at emit and render (`resolveTextMode` returns 'normal'); those props lie
   *  dormant and return when serial is turned off, so the switch is reversible. */
  serial?: SerialMode;
  /** Template snapshot from before serial mode replaced `content` with the
   *  seed; consumed by the serial-off restore. Never emitted. */
  preSerialContent?: string;
}

export const TEXT_PROP_SPECS: PropSpecs<TextProps> = {
  content: { type: 'string' },
  fontHeight: { type: 'number', scale: 'dots' },
  fontWidth: { type: 'number', scale: 'dotsMin0' },
  rotation: ROTATION_SPEC,
  reverse: { type: 'boolean' },
  textMode: { type: 'string', values: TEXT_MODES },
  printerFontName: { type: 'string' },
  fontId: { type: 'string' },
  blockWidth: { type: 'number', scale: 'dots' },
  blockLines: { type: 'number', scale: 'never' },
  blockLineSpacing: { type: 'number', scale: 'dotsSigned' },
  blockJustify: { type: 'string', values: BLOCK_JUSTIFY_VALUES },
  blockHangingIndent: { type: 'number', scale: 'dotsMin0' },
  blockHeight: { type: 'number', scale: 'dots' },
  fpDirection: { type: 'string', values: FP_DIRECTIONS },
  fpCharGap: { type: 'number', scale: 'dotsMin0' },
  serial: { type: 'object' },
  preSerialContent: { type: 'string' },
};

const serialSeedOf = (p: TextProps): string | undefined => (p.serial ? serialSeed(p.content) : undefined);

// ^FB and ^TB escape their payloads differently, as measured with Labelary.
function blockForm(p: TextProps): FdForm | undefined {
  const mode = resolveTextMode(p);
  if (mode === "fb") return { key: "fb", write: encodeFbContent, read: decodeFbContent };
  return mode === "tb" ? { key: "tb", write: encodeTbContent, read: decodeTbContent } : undefined;
}

const fieldData = ({ props: p, embedChar }: FieldSource<TextProps>): FieldData => ({ content: p.content, encode: blockForm(p)?.write, embedChar });

export const text: ObjectTypeCore<TextProps> = {
  label: "Text",
  icon: "T",
  zplCmd: "^A",
  zplCmdFor: (obj) => textZplCmd(obj.props),
  group: "text" as const,
  bindable: true,
  hostPlaceholderRefusal: (obj) => (serialSeedOf(obj.props) !== undefined ? "serial" : null),
  fieldData: (obj) => (serialSeedOf(obj.props) !== undefined ? undefined : fieldData(obj)),
  serialisable: true,
  serialSeedOf,
  // Per-row seam the CSV batch override reads: a single-bound block field's
  // row values need the block escaping re-applied (^TB `<`, ^FB `\`), exactly
  // like a barcode's fdContent. toZPL does NOT route this through fdFieldFor's
  // transform param: the template payload is encoded ahead of the markers and would be encoded twice.
  fdForm: (obj) => blockForm(obj.props),
  // The firmware reads the block escapes in data a ^FE embed merges too.
  embedForm: (obj) => blockForm(obj.props),
  propSpecs: TEXT_PROP_SPECS,
  defaultProps: {
    content: '',
    fontHeight: 30,
    fontWidth: 0,
    rotation: "N",
  },
  defaultSize: { width: 200, height: 40 },
  // A block narrower than one glyph cell prints nothing, whatever it holds.
  preflight: (obj, ctx) => {
    const p = obj.props;
    if (resolveTextMode(p) === "normal") return [];
    const deviceFontId = resolveDeviceFontId(p.fontId, p.printerFontName, ctx.label);
    return isBlockTooNarrow(p.blockWidth ?? 0, p.fontHeight, p.fontWidth ?? 0, deviceFontId) ? [{ kind: "blockTooNarrow" }] : [];
  },
  // A block clips what wraps past its line cap in ^FB or its height in ^TB.
  valuePreflight: (obj, ctx) => {
    const p = obj.props;
    const mode = resolveTextMode(p);
    if (mode === "normal") return [];
    const deviceFontId = resolveDeviceFontId(p.fontId, p.printerFontName, ctx.label);
    if (isBlockTooNarrow(p.blockWidth ?? 0, p.fontHeight, p.fontWidth ?? 0, deviceFontId)) return [];
    const height = p.blockHeight ?? 0;
    if (mode === "tb" && height <= 0) return [];
    const cut = (lines: number): boolean =>
      mode === "fb" ? lines > (p.blockLines ?? 1) : tbStackHeightDots(lines, p.fontHeight, deviceFontId) > height;
    let lines = 0;
    let printed = 0;
    for (const line of eachWrappedBlockLine(p, deviceFontId)) {
      lines += 1;
      // An empty line at the end of a ^TB text prints nothing, so the block clips nothing of it.
      if (mode === "tb" && isPrintedBlank(line, deviceFontId)) continue;
      printed = lines;
      if (cut(printed)) break;
    }
    return cut(printed) ? [{ kind: "textOverset" }] : [];
  },
  // Rectangle resize: corner drag updates fontHeight from sy and
  // fontWidth from sx independently. fontWidth=0 in storage is the
  // Zebra default meaning "match height"; in that case the effective
  // pre-resize width equals fontHeight, so we scale that derived value
  // by sx and persist the result. `effectiveScale` flips sx/sy for R/B
  // rotations so the user's screen-vertical drag stays attached to
  // fontHeight regardless of how Konva orients the glyphs.
  // Canonical un-emit shape so round-trips stay diff-free.
  normalizeChanges: (_obj, changes, ctx) => {
    const nextProps = changes.props as Partial<TextProps> | undefined;
    if (!nextProps) return changes;
    let patched = nextProps;
    if (patched.fpDirection === "H") patched = { ...patched, fpDirection: undefined };
    if (patched.fpCharGap === 0) patched = { ...patched, fpCharGap: undefined };
    // Hard line breaks added to a ^FB block must grow its maxLines cap, else the
    // extra lines clip. Central here so every content edit path (inline field,
    // Variable-Builder modal) gets it, not just the old panel handler.
    if (typeof patched.content === "string" && !patched.serial && !_obj.props.serial) {
      const merged = { ..._obj.props, ...patched };
      if (resolveTextMode(merged) === "fb") {
        const grown = deriveBlockTextPatch(
          patched.content,
          { blockWidth: merged.blockWidth, blockLines: merged.blockLines },
          merged.fontHeight,
          merged.fontWidth,
          resolveDeviceFontId(merged.fontId, merged.printerFontName, ctx?.label ?? {}),
        );
        // Take every field the patch changes (the import-shape activation
        // backfills width/spacing/justify too, not just the line cap).
        const { content: _grownContent, ...grownRest } = grown;
        const changedEntries = Object.entries(grownRest).filter(
          ([k, v]) => (merged as Record<string, unknown>)[k] !== v,
        );
        if (changedEntries.length > 0) {
          patched = { ...patched, ...Object.fromEntries(changedEntries) };
        }
      }
    }
    return patched === nextProps ? changes : { ...changes, props: patched };
  },

  commitTransform: (obj, ctx) => {
    const oldH = obj.props.fontHeight;
    const oldW = obj.props.fontWidth > 0 ? obj.props.fontWidth : oldH;
    const mode = resolveTextMode(obj.props);
    const { esx, esy } = effectiveScale(obj.props.rotation, ctx);
    // Frame mode (^FB/^TB blocks, default): the box is the wrap frame, so X
    // grows blockWidth (reflow); Y grows the line cap (^FB) or the clip height
    // (^TB). Glyph mode (and plain text): X/Y stretch the font. The canvas
    // picks the mode from the toggle, with Alt as a per-drag override.
    const frameMode = mode !== "normal" && ctx.resizeMode !== "glyph";
    if (frameMode) {
      const oldBW = obj.props.blockWidth ?? 1;
      const blockWidth = Math.max(1, ctx.snap(Math.round(oldBW * esx)));
      if (mode === "tb") {
        const oldBH = obj.props.blockHeight ?? oldH;
        return { blockWidth, blockHeight: Math.max(1, ctx.snap(Math.round(oldBH * esy))) };
      }
      const oldLines = obj.props.blockLines ?? 1;
      return { blockWidth, blockLines: Math.max(1, Math.round(oldLines * esy)) };
    }
    return {
      fontHeight: Math.max(1, ctx.snap(Math.round(oldH * esy))),
      fontWidth: Math.max(1, ctx.snap(Math.round(oldW * esx))),
    };
  },

  toZPL: (obj, ctx) => {
    const p = obj.props;
    // Serial mode: plain ^A field whose ^FD is wrapped by ^SN/^SF. No block,
    // reverse, ^FP or variable binding (those are cleared on switch).
    const seed = serialSeedOf(p);
    if (seed !== undefined && p.serial) {
      return `${textFieldPos(obj, ctx?.label, ctx?.variables)}${resolveFontCmd(p, ctx)}${serialFieldData(seed, p.serial)}`;
    }
    const mode = resolveTextMode(p);
    const fontCmd = resolveFontCmd(p, ctx);
    let blockCmd = "";
    if (mode === "fb") {
      blockCmd = `^FB${p.blockWidth ?? 0},${p.blockLines ?? 1},${p.blockLineSpacing ?? 0},${p.blockJustify ?? "L"},${p.blockHangingIndent ?? 0}`;
    } else if (mode === "tb") {
      blockCmd = `^TB${p.rotation},${p.blockWidth ?? 0},${p.blockHeight ?? 0}`;
    }
    // Always emit the gap so the round-trip is unambiguous.
    const fpDir = p.fpDirection ?? "H";
    const fpGap = p.fpCharGap ?? 0;
    const fpCmd = fpDir !== "H" || fpGap > 0 ? `^FP${fpDir},${fpGap}` : "";
    const anchor = textFieldPos(obj, ctx?.label, ctx?.variables);
    const fd = fdFieldFor(fieldData(obj), ctx);
    // ^FR is the spec-true reverse: it knocks the glyph ink out of whatever is
    // already drawn (e.g. a black ^GB placed behind the text), so we emit it as
    // a bare field flag and never synthesize a background box. The field's
    // position type and any separately-authored box round-trip unchanged.
    const frCmd = p.reverse ? "^FR" : "";
    return [anchor, fpCmd, fontCmd, blockCmd, frCmd, fd].filter(Boolean).join("");
  },
};
