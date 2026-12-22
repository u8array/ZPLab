import {
  defaultVariableName,
  isValidVariableName,
  isWritableSlot,
  markerOf,
  type Variable,
} from "../../types/Variable";
import { isGroup, type LabelObject } from "../../types/Group";
import { isModeDLeaf } from "../gs1ModeDFns";
import { getObjectStringContent } from "../variableBinding";
import { embedPattern, embedsToMarkers, hasTemplateMarkers } from "../fnTemplate";
import { tokensToMarkers } from "../fcTemplate";
import { controlBytesToMarkers } from "../../types/controlKey";
import { code128DecodeLiterals, code128FdToBytes } from "../code128Subset";
import { planCode128Fd } from "../code128Plan";
import { decodeFbContent } from "../fbContent";
import { decodeTbContent } from "../tbContent";
import { GS1_DATABAR_EXPANDED_SYMBOLOGIES, databarFdToModelContent, zplFdToModelContent } from "../gs1";
import { dataMatrixFdToGs1Content } from "../dataMatrixFd";
import { zplAnchorToModel } from "../labelGeometry/textPositionTransforms";
import { blockAnchorExtentDots } from "../zebraTextLayout";
import { resolveDeviceFontId } from "../customFonts";
import { anchorInkWidthDots } from "../labelGeometry/textRenderMetrics";
import type { TextProps } from "../../registry/text";
import type { Code128Props } from "../../registry/code128";
import type { Code39Props } from "../../registry/code39";
import type { Ean13Props } from "../../registry/ean13";
import type { QrCodeProps } from "../../registry/qrcode";
import { qrFdToModel } from "../qrFd";
import type { DataMatrixProps } from "../../registry/datamatrix";
import type { Barcode1DProps } from "../../registry/barcode1d";
import type { Gs1DatabarProps } from "../../registry/gs1databar";
import type { Pdf417Props } from "../../registry/pdf417";
import { code49Module, code49SnapHeight, type Code49Props } from "../../registry/code49";
import {
  symbolCodeFromPayload,
  type SymbolProps,
} from "../../registry/symbol";
import { applySerialToLeaf, sfIncrementValue } from "../../registry/serialField";
import { getEntry, isGs1Active } from "../../registry";
import type { AztecProps } from "../../registry/aztec";
import type { MaxicodeProps } from "../../registry/maxicode";
import type { MicroPdf417Props } from "../../registry/micropdf417";
import type { CodablockProps } from "../../registry/codablock";
import type { Tlc39Props } from "../../registry/tlc39";
import { upceData6FromFd } from "../../registry/firmwareRules";
import { decodeFH, makeObj, variableNameFromComment } from "./helpers";
import { notePartial,
  getPosType,
  REGEN_LOSSY_REASONS,
  resetFieldBlockDefaults,
  resetSymbologyModeFlags,
  slotAdoptsEmptyFd,
  openDefaultText,
  claimVariableName,
  type FnDefaultCandidate,
  type ParserState,
  bcIsGs1,
  isTbField,
  truncatesAtHexControl,
} from "./context";

import { newId } from "../ids";
import { PARKED_FIELD_MIN_DOTS } from "../../types/LabelConfig";

/** Resolved at ^FS, where the ^BY module is final. The h-less form sizes the
 *  WHOLE symbol, so its row count is a content-dependent approximation. */
function code49HeightDots(s: ParserState): number {
  const mw = code49Module(s.defaults.byModuleWidth);
  const mult = s.field.bcCode49Mult;
  const raw = mult === null ? ((s.defaults.byHeight || 20) - 3 * mw) / 2 : mult * mw;
  const height = code49SnapHeight(raw, mw);
  if (mult === null || height !== raw) notePartial(s.result, "^B4");
  return height;
}
/** Cross-family deps flushField borrows from graphics (^GB+^FR) and parseZPL (^FX). */
export interface FlushFieldDeps {
  commitPendingReverseBg: () => void;
  getReverseFlag: () => boolean | undefined;
  takeComment: () => string | undefined;
}

/** Adopt a plain-^BC ^FD into model bytes only when the emit plan re-encodes
 *  it byte-identically (an uncatalogued C0 stays a raw byte; a compacted
 *  Subset-C or FNC stream stays verbatim and re-exports unchanged). Payloads
 *  a regen would rewrite flag `fdRegenLossy` instead. */
function adoptCode128Fd(content: string, s: ParserState): string {
  if (hasTemplateMarkers(content)) {
    const unescaped = code128DecodeLiterals(content);
    if (planCode128Fd(unescaped, "template").fd === content) return unescaped;
  } else {
    const bytes = code128FdToBytes(content);
    if (bytes !== null && planCode128Fd(bytes, "whole").fd === content) return bytes;
  }
  if (planCode128Fd(content, "whole").fd !== content) {
    // Regen rewrites this field (bare `>` re-escaped, ^FH-imported control
    // bytes become invocations; unencodable bytes keep the identical ^FH
    // path), so byte exactness only holds through the page's overlay.
    s.fdRegenLossy ??= REGEN_LOSSY_REASONS.code128;
  }
  return content;
}

/** The decoded value is what the printer encodes, so it is what the slot must
 *  hold; a plain co-consumer that prints the wire form instead disagrees on
 *  the value and recordFnDefaultCandidate nulls the slot. Mode-D/plain ^BC
 *  defer to their page-close normalizers. */
function fnDefaultCandidate(
  leaf: LabelObject,
  varDefault: string,
): NonNullable<FnDefaultCandidate> {
  // No m=A branch: the ctrlNeedsOwnEscape gate below already excludes every ^BC slot.
  if (!isGroup(leaf) && !isModeDLeaf(leaf) && !getEntry(leaf.type)?.ctrlNeedsOwnEscape) {
    const leafContent = getObjectStringContent(leaf);
    // Resolve the hook against THIS leaf: an optional encoder (plain ^BX) has
    // none, and its wire form is the slot value.
    if (leafContent !== undefined && leafContent !== varDefault
        && getEntry(leaf.type)?.fdForm?.(leaf)) {
      return { value: leafContent, decoded: true };
    }
  }
  return { value: varDefault, decoded: false };
}

function recordFnDefaultCandidate(
  map: Map<number, FnDefaultCandidate>,
  fn: number,
  cand: NonNullable<FnDefaultCandidate>,
): void {
  const rec = map.get(fn);
  if (rec === undefined) map.set(fn, cand);
  else if (rec === null || rec.value !== cand.value) map.set(fn, null);
  else if (cand.decoded) rec.decoded = true;
}

/** Field-close closure: turns cached s.field into a pushed LabelObject when ^FS or ^XZ closes it. */
export function createCloseField(
  s: ParserState,
  deps: FlushFieldDeps,
): () => void {
  const { commitPendingReverseBg, getReverseFlag, takeComment } = deps;
  const { objects, variables } = s.result;

  /** Find-or-create Variable for FN slot; silently backfills empty defaultValue.
   *  Lookup starts at varScopeStart: ^FN is per-^XA-format scoped, so a later
   *  page's slot must become a new Variable, never reuse an earlier page's. */
  const upsertVariable = (
    fnNumber: number,
    defaultValue: string,
    commentHint?: string,
  ): Variable => {
    const existing = variables
      .slice(s.varScopeStart)
      .find((v) => v.fnNumber === fnNumber);
    if (existing) {
      if (!existing.defaultValue && defaultValue) {
        existing.defaultValue = defaultValue;
      }
      return existing;
    }
    // The ^FX hint is untrusted: reject marker-unsafe / reserved names (e.g.
    // `clock:Y`, `sku»oops`) so the content-marker model stays consistent.
    const hinted = variableNameFromComment(commentHint);
    const named = hinted !== null && isValidVariableName(hinted) ? hinted : undefined;
    if (named !== undefined) s.fnNames.set(fnNumber, named);
    const base = named ?? defaultVariableName(fnNumber);
    const v: Variable = {
      id: newId(),
      name: claimVariableName(s, base),
      fnNumber,
      defaultValue,
    };
    variables.push(v);
    return v;
  };

  const embedded = new Set<number>();
  // Bootstrap Variables for FNs referenced by embeds before marker substitution.
  const applyFnEmbeds = (payload: string): string => {
    // Closed `<e><n><e>` only; a naked `<e><digits>` would dangle phantom Variables.
    const embedRe = embedPattern(s.format.embedChar);
    let m: RegExpExecArray | null;
    const seen = new Set<number>();
    while ((m = embedRe.exec(payload)) !== null) {
      if (!m[1]) continue;
      const n = parseInt(m[1], 10);
      if (!isWritableSlot(n)) continue;
      // A range insert takes PART of the slot; the model has no range
      // vocabulary, so the collapse loses information. Bytes compare against
      // the canonical emit form, so any variance counts (#02# included).
      if (m[2]) notePartial(s.result, "^FE");
      if (m[0] !== `${s.format.embedChar}${n}${s.format.embedChar}`) {
        s.fdRegenLossy ??= REGEN_LOSSY_REASONS.fnEmbed;
      }
      seen.add(n);
    }
    if (seen.size === 0) return payload;
    for (const n of seen) {
      embedded.add(n);
      upsertVariable(n, "");
    }
    // Same per-format scope as the lookup: embeds reference this page's slots.
    const fnToName = new Map(
      variables.slice(s.varScopeStart).map((v) => [v.fnNumber, v.name]),
    );
    return embedsToMarkers(payload, s.format.embedChar, fnToName);
  };

  const resetFB = () => resetFieldBlockDefaults(s.defaults);

  // ^FO/^FT z rides onto the leaf like the graphics handlers do; L is implicit.
  const pushLeaf = (o: LabelObject) => {
    if (s.field.justify === "R") o.fieldJustify = "R";
    // The writer picks its own ^FE character, so a field keeps the one its embeds were read with.
    if (embedded.size > 0) o.embedChar = s.format.embedChar;
    s.anchorById.set(o.id, [s.field.x, s.field.y]);
    objects.push(o);
  };

  const flushField = () => {
    embedded.clear();
    s.fieldSlots = undefined;
    // ZD230-measured: a positioned ^FN without a font command prints in the ^CF default font. Only a
    // field parked off-label is the declaration the generator hides there.
    if (!s.field.fieldType && s.comment.fnNumber !== null && s.field.openedAt !== null
        && s.field.x < PARKED_FIELD_MIN_DOTS && s.field.y < PARKED_FIELD_MIN_DOTS) openDefaultText(s.field, s.defaults);
    const filled = s.field.pendingFD !== null && s.field.pendingFD !== "";
    if (slotAdoptsEmptyFd(s)) {
      s.field.pendingFD = "";
    }
    // Decoded once under the recall block's own ^FH, so it replaces the decoded bytes, not the raw ^FD.
    const recallValue = s.comment.fnNumber === null ? undefined : s.recall?.get(s.comment.fnNumber);
    if (s.field.encodesTag) s.field.fieldType = null;
    if (!s.field.fieldType || s.field.pendingFD === null) {
      // Otherwise the next object inherits this ^FX and re-emits bytes the overlay already holds.
      if (s.field.inkWithoutObject || s.field.encodesTag) takeComment();
      // ^FN with no field type declares the slot; a ^FD is its default.
      if (s.comment.fnNumber !== null) {
        const own = s.field.pendingFD === null
          ? undefined
          : s.format.fhActive
            ? decodeFH(s.field.pendingFD, s.format.fhDelimiter, s.format.ciDecoder)
            : s.field.pendingFD;
        // The block's value fills a slot the format only declares, as it fills a typed field.
        const decl = recallValue ?? own;
        if (decl !== undefined) {
          upsertVariable(s.comment.fnNumber, decl, s.comment.fnComment);
          if (recallValue === undefined && s.field.pendingHexControl) s.declaredHexControl.set(s.comment.fnNumber, s.field.pendingHexControl);
        }
        s.declaredFns.add(s.comment.fnNumber);
        if (s.recall === null) {
          s.bareFns.add(s.comment.fnNumber);
          if (own) s.filledFns.add(s.comment.fnNumber);
        }
        s.comment.fnNumber = null;
        s.comment.fnComment = undefined;
      }
      s.field.pendingFD = null;
      // Reset half-formed field (e.g. `^GS…^FS` without `^FD`) so kind doesn't leak.
      s.field.fieldType = null;
      resetSymbologyModeFlags(s.field);
      return;
    }
    const rawDecoded = recallValue ?? (s.format.fhActive
      ? decodeFH(s.field.pendingFD, s.format.fhDelimiter, s.format.ciDecoder)
      : s.field.pendingFD);
    const hexControl = recallValue === undefined ? s.field.pendingHexControl : (s.declaredHexControl.get(s.comment.fnNumber ?? -1) ?? null);
    if (hexControl && truncatesAtHexControl(s, rawDecoded)) s.result.hexControl.push(hexControl);
    // FN embeds → markers, then ^FC clock tokens (order matters: `%FN#1#%Y`).
    // Taken as a function because ^BQ replays it on a different string.
    const expandTokens = (raw: string): string => {
      const withFn = s.field.feArmed ? applyFnEmbeds(raw) : raw;
      return s.field.fcArmed ? tokensToMarkers(withFn, s.format.clockChars) : withFn;
    };
    let content = expandTokens(rawDecoded);
    // Control bytes chip-tokenise only where the symbology can encode them,
    // and never in GS1 mode: there a raw GS is the AI separator the GS1
    // normalisation in the type cases below must still see. Text keeps raw
    // newlines (^FB); other types keep the bytes for the suspicious preflight.
    const gs1Field = bcIsGs1(s.field) || (s.field.dmQuality === 200 && !!s.field.dmEscape);
    // ^FN defaults are excluded: their escape depends on slot exclusivity,
    // which only the page-close pass knows (normalizeCode128PlainDefaults).
    // ^BC m=A reads its payload literally (ZD230), so only m=N has an escape form to adopt.
    if (!gs1Field && s.field.bcMode !== "A" && s.field.fieldType === "code128" && s.comment.fnNumber === null) {
      content = adoptCode128Fd(content, s);
    }
    if (!gs1Field && s.field.fieldType && getEntry(s.field.fieldType)?.controlChars) {
      content = controlBytesToMarkers(content);
    }
    const posType = getPosType(s.field);
    const comment = takeComment();

    // Decode block payloads symmetric with the generator: ^TB unescapes
    // `<<>`, ^FB unescapes `\&`/`\-`/`\\`, plain text passes through.
    // Captured before resetFB so the ^FN bind below can pick the tb default.
    // Gated on the field actually being text: a malformed field that mixes ^TB
    // with a later barcode command leaves tbHeight set but flips fieldType, and
    // the bind block must then use raw content, not the tb-decoded value.
    const decoded = isTbField(s)
      ? decodeTbContent(content)
      : s.defaults.fbWidth > 0
        ? decodeFbContent(content)
        : content;

    // Only text can pair with a stashed reverse-bg; non-text flushes first.
    if (s.field.fieldType !== "text") commitPendingReverseBg();
    switch (s.field.fieldType) {
      case "text": {
        // FT pins the last baseline, so the EM-top sits one block-extent above,
        // FO R/I stack the same way. Must match the generator's blockExtentFor
        // for byte-exact round-trips and matching WYSIWYG.
        // Same resolution as the generator so anchors round-trip.
        const anchorFontId = resolveDeviceFontId(
          s.field.pendingFontId,
          s.field.pendingPrinterFontName,
          {
            customFonts: s.result.labelConfig.customFonts,
            defaultFontId: s.defaults.cfFontId,
          },
        );
        const blockExtentDots = blockAnchorExtentDots({
          tbHeightDots: s.defaults.tbHeight,
          blockWidthDots: s.defaults.fbWidth,
          blockLines: s.defaults.fbLines,
          blockLineSpacing: s.defaults.fbSpacing,
          fontHeight: s.field.textH,
          deviceFontId: anchorFontId,
        });
        // ZPL anchors ^FO at cap-top and ^FT at baseline; our internal
        // model stores the Konva render position (EM-top-left) so editor
        // interactions stay shift-free.
        const inkWidthDots = anchorInkWidthDots({
          fontId: anchorFontId,
          content: decoded,
          fontHeight: s.field.textH,
          fontWidth: s.field.textW,
          printerFontName: s.field.pendingPrinterFontName,
        });
        const modelPos = zplAnchorToModel(
          s.field.x,
          s.field.y,
          {
            fontHeight: s.field.textH,
            rotation: s.field.textRot,
            fontId: anchorFontId,
          },
          posType,
          inkWidthDots,
          blockExtentDots,
          s.defaults.fbWidth,
        );
        // A stashed filled-black ^GB commits as its own box just before the
        // text, so it sits behind it; ^FR then knocks the glyph ink out of that
        // box at render time. We never merge the box into the text, so a hand
        // authored reverse label round-trips with its box and position type
        // intact.
        commitPendingReverseBg();
        const textProps: TextProps = {
          content: decoded,
          fontHeight: s.field.textH,
          fontWidth: s.field.textW,
          rotation: s.field.textRot,
          reverse: getReverseFlag(),
          printerFontName: s.field.pendingPrinterFontName,
          fontId: s.field.pendingFontId,
        };
        s.field.pendingPrinterFontName = undefined;
        s.field.pendingFontId = undefined;
        if (s.defaults.tbHeight > 0) {
          textProps.textMode = "tb";
          textProps.blockWidth = s.defaults.fbWidth;
          textProps.blockHeight = s.defaults.tbHeight;
        } else if (s.defaults.fbWidth > 0) {
          textProps.blockWidth = s.defaults.fbWidth;
          textProps.blockLines = s.defaults.fbLines;
          textProps.blockLineSpacing = s.defaults.fbSpacing;
          textProps.blockJustify = s.defaults.fbJustify;
          if (s.defaults.fbHangingIndent > 0) {
            textProps.blockHangingIndent = s.defaults.fbHangingIndent;
          }
        }
        if (s.field.fpDirection !== "H") {
          textProps.fpDirection = s.field.fpDirection;
        }
        if (s.field.fpCharGap > 0) {
          textProps.fpCharGap = s.field.fpCharGap;
        }
        pushLeaf(
          makeObj("text", modelPos.x, modelPos.y, textProps, posType, comment),
        );
        resetFB();
        break;
      }
      case "code128": {
        // GS1-128 (^BC…,D): store the canonical compact form, not the parens.
        const gs1 = bcIsGs1(s.field);
        pushLeaf(
          makeObj(
            "code128",
            s.field.x,
            s.field.y,
            {
              content: gs1 ? (zplFdToModelContent(content) ?? content) : content,
              height: s.field.bcHeight,
              moduleWidth: s.defaults.byModuleWidth,
              printInterpretation: s.field.bcInterp,
              printInterpretationAbove: s.field.bcInterpAbove,
              checkDigit: s.field.bcCheck,
              rotation: s.field.bcRotation,
              ...(gs1 ? { gs1: true } : {}),
              ...(s.field.bcMode === "A" ? { mode: "A" as const } : {}),
            } satisfies Code128Props,
            posType,
            comment,
          ),
        );
        break;
      }
      case "code39":
        pushLeaf(
          makeObj(
            "code39",
            s.field.x,
            s.field.y,
            {
              content,
              height: s.field.bcHeight,
              moduleWidth: s.defaults.byModuleWidth,
              printInterpretation: s.field.bcInterp,
              printInterpretationAbove: s.field.bcInterpAbove,
              checkDigit: s.field.bcCheck,
              rotation: s.field.bcRotation,
            } satisfies Code39Props,
            posType,
            comment,
          ),
        );
        break;
      case "ean13":
        pushLeaf(
          makeObj(
            "ean13",
            s.field.x,
            s.field.y,
            {
              content,
              height: s.field.bcHeight,
              moduleWidth: s.defaults.byModuleWidth,
              printInterpretation: s.field.bcInterp,
              printInterpretationAbove: s.field.bcInterpAbove,
              checkDigit: false, // EAN-13 has no user-controlled check digit (^BE auto-appends).
              rotation: s.field.bcRotation,
            } satisfies Ean13Props,
            posType,
            comment,
          ),
        );
        break;
      case "qrcode": {
        // `Bdddd` counts wire bytes, so the switches come off the raw field data
        // before any expansion turns one byte into a whole marker token. Only
        // the leaf is stripped: `content` stays the wire form the ^FN slot holds.
        const fd = qrFdToModel(rawDecoded, s.format.ciDecoder.encoding);
        // Byte exactness then holds only through the overlay, like ^BC's. An
        // empty ^FD has no value to lose, so it moves the regen axis alone.
        if (fd.lossy || s.field.qrHeaderLossy) {
          s.fdRegenLossy ??= REGEN_LOSSY_REASONS.qr;
        }
        if (s.field.qrHeaderPartial || (fd.lossy && rawDecoded !== "")) {
          notePartial(s.result, "^BQ");
        }
        pushLeaf(
          makeObj(
            "qrcode",
            s.field.x,
            s.field.y,
            {
              content: controlBytesToMarkers(expandTokens(fd.content)),
              magnification: s.field.qrMag,
              errorCorrection: fd.errorCorrection,
              model: s.field.qrModel,
              // ^BQ orientation slot is a no-op; rotated QRs arrive as ^GFA + sidecar.
              rotation: "N",
              // Position, not size: the print sinks by this (see QrCodeProps).
              ...(s.defaults.byHeight >= 1 ? { byHeight: s.defaults.byHeight } : {}),
            } satisfies QrCodeProps,
            posType,
            comment,
          ),
        );
        break;
      }
      case "datamatrix": {
        // The ^BX escape param is honored only at quality 200, so GS1 mode is
        // valid only there; otherwise the field data is plain, kept verbatim.
        const esc = s.field.dmQuality === 200 ? s.field.dmEscape : undefined;
        const gs1Content = esc ? dataMatrixFdToGs1Content(content, esc) : null;
        pushLeaf(
          makeObj(
            "datamatrix",
            s.field.x,
            s.field.y,
            {
              content: gs1Content ?? content,
              dimension: s.field.dmDim,
              quality: s.field.dmQuality,
              rotation: s.field.bcRotation,
              gs1: gs1Content !== null,
              ...(s.field.dmAspect === 2 ? { aspectRatio: 2 as const } : {}),
              ...(s.field.dmCols ? { columns: s.field.dmCols } : {}),
              ...(s.field.dmRows ? { rows: s.field.dmRows } : {}),
            } satisfies DataMatrixProps,
            posType,
            comment,
          ),
        );
        break;
      }
      case "upce":
        pushLeaf(
          makeObj(
            "upce",
            s.field.x,
            s.field.y,
            {
              // ^B9 ^FD carries the number-system digit; store the 6 data
              // digits so re-emit re-adds it without double-prefixing.
              content: upceData6FromFd(content),
              height: s.field.bcHeight,
              moduleWidth: s.defaults.byModuleWidth,
              printInterpretation: s.field.bcInterp,
              printInterpretationAbove: s.field.bcInterpAbove,
              checkDigit: s.field.bcCheck,
              rotation: s.field.bcRotation,
            } satisfies Barcode1DProps,
            posType,
            comment,
          ),
        );
        break;
      case "upca":
      case "ean8":
      case "interleaved2of5":
      case "code93":
      case "code11":
      case "industrial2of5":
      case "standard2of5":
      case "codabar":
      case "logmars":
      case "msi":
      case "plessey":
      case "planet":
      case "postal":
      case "upcEanExtension":
        pushLeaf(
          makeObj(
            s.field.fieldType,
            s.field.x,
            s.field.y,
            {
              content,
              height: s.field.bcHeight,
              moduleWidth: s.defaults.byModuleWidth,
              printInterpretation: s.field.bcInterp,
              printInterpretationAbove: s.field.bcInterpAbove,
              checkDigit: s.field.bcCheck,
              // Only msi models carry the ^BM extras (a malformed ^BM
              // before another ^B* must not leak them).
              ...(s.field.fieldType === "msi" && {
                ...(s.field.bcMsiCheckMode && { msiCheckMode: s.field.bcMsiCheckMode }),
                ...(s.field.bcMsiHriCheck && { msiHriCheck: true }),
              }),
              rotation: s.field.bcRotation,
            } satisfies Barcode1DProps,
            posType,
            comment,
          ),
        );
        break;
      case "gs1databar":
        pushLeaf(
          makeObj(
            "gs1databar",
            s.field.x,
            s.field.y,
            {
              content: GS1_DATABAR_EXPANDED_SYMBOLOGIES.has(s.field.gsSymbology)
                ? databarFdToModelContent(content, variables.slice(s.varScopeStart))
                : content,
              // ^BR p[2] is the authoritative magnification source;
              // fall back to ^BY moduleWidth when ^BR omitted p[2]
              // (Zebra convention: ^BY and ^BR magnification match).
              magnification: s.field.gsMagnification ?? s.defaults.byModuleWidth,
              symbology: s.field.gsSymbology,
              segments: s.field.gsSegments,
              rotation: s.field.bcRotation,
            } satisfies Gs1DatabarProps,
            posType,
            comment,
          ),
        );
        break;
      case "pdf417":
        pushLeaf(
          makeObj(
            "pdf417",
            s.field.x,
            s.field.y,
            {
              content,
              rowHeight: s.field.pdfRowHeight,
              securityLevel: s.field.pdfSecurity,
              columns: s.field.pdfColumns,
              moduleWidth: s.defaults.byModuleWidth,
              rotation: s.field.bcRotation,
            } satisfies Pdf417Props,
            posType,
            comment,
          ),
        );
        break;
      case "code49":
        pushLeaf(
          makeObj(
            "code49",
            s.field.x,
            s.field.y,
            {
              content,
              height: code49HeightDots(s),
              moduleWidth: s.defaults.byModuleWidth,
              printInterpretation: s.field.bcInterp,
              printInterpretationAbove: s.field.bcInterpAbove,
              mode: s.field.bcCode49Mode,
              rotation: s.field.bcRotation,
            } satisfies Code49Props,
            posType,
            comment,
          ),
        );
        break;
      case "aztec":
        pushLeaf(
          makeObj(
            "aztec",
            s.field.x,
            s.field.y,
            {
              content,
              magnification: s.field.aztecMag,
              ecLevel: 0,
              rotation: s.field.bcRotation,
            } satisfies AztecProps,
            posType,
            comment,
          ),
        );
        break;
      case "maxicode":
        pushLeaf(
          makeObj(
            "maxicode",
            s.field.x,
            s.field.y,
            {
              content,
              mode: s.field.maxicodeMode,
              symbolNumber: s.field.maxicodeNumber,
              symbolTotal: s.field.maxicodeTotal,
            } satisfies MaxicodeProps,
            posType,
            comment,
          ),
        );
        break;
      case "micropdf417":
        pushLeaf(
          makeObj(
            "micropdf417",
            s.field.x,
            s.field.y,
            {
              content,
              moduleWidth: s.defaults.byModuleWidth,
              rowHeight: s.field.mpdfRowHeight,
              mode: s.field.mpdfMode,
              rotation: s.field.bcRotation,
            } satisfies MicroPdf417Props,
            posType,
            comment,
          ),
        );
        break;
      case "codablock":
        pushLeaf(
          makeObj(
            "codablock",
            s.field.x,
            s.field.y,
            {
              content,
              moduleWidth: s.defaults.byModuleWidth,
              rowHeight: s.field.cbRowHeight,
              columns: s.field.cbColumns,
              securityLevel: s.field.cbSecurity,
              rotation: s.field.bcRotation,
            } satisfies CodablockProps,
            posType,
            comment,
          ),
        );
        break;
      case "tlc39":
        pushLeaf(
          makeObj(
            "tlc39",
            s.field.x,
            s.field.y,
            {
              content,
              moduleWidth: s.field.tlcModuleWidth ?? s.defaults.byModuleWidth,
              wideRatio: s.field.tlcWideRatio,
              height: s.field.tlcHeight,
              microPdfModuleWidth: s.field.tlcMicroPdfModuleWidth,
              microPdfRowHeight: s.field.tlcMicroPdfRowHeight,
              rotation: s.field.bcRotation,
            } satisfies Tlc39Props,
            posType,
            comment,
          ),
        );
        break;
      case "symbol": {
        const code = symbolCodeFromPayload(content);
        pushLeaf(
          makeObj(
            "symbol",
            s.field.x,
            s.field.y,
            {
              symbol: code,
              height: s.field.symH,
              width: s.field.symW,
              rotation: s.field.symRot,
            } satisfies SymbolProps,
            posType,
            comment,
          ),
        );
        break;
      }
    }

    // The just-pushed leaf and whether its emitter honours ^SN/^SF: derived once,
    // consumed by both the ^FN-bind and the ^SN/^SF blocks below.
    const justPushed = objects[objects.length - 1];
    // GS1 excluded: a serial counter inside GS1-structured data is
    // meaningless, and the emit-side alnum filter would corrupt the payload
    // (the UI blocks the combination; imports must not smuggle it in).
    const lastGs1 = !!justPushed && !isGroup(justPushed)
      && isGs1Active(getEntry(justPushed.type), justPushed.props);
    const lastSerialisable = !!justPushed && !lastGs1
      && !!getEntry(justPushed.type)?.serialisable;
    if (s.field.snPending && lastGs1) notePartial(s.result, `^${s.field.snMode}`);

    const fn = s.comment.fnNumber;
    if (fn !== null || embedded.size > 0) s.fieldSlots = { ...(fn !== null ? { fn, ...(filled ? { filled: true as const } : {}) } : {}), ...(embedded.size > 0 ? { embeds: [...embedded] } : {}) };

    // Bind pending ^FN slot; existing Variable for same fnNumber is reused.
    if (s.comment.fnNumber !== null) {
      if (justPushed) {
        // ^TB decodes here: its wire form (`<<>`) is not stable under a
        // second encode, so the generic candidate path cannot recover it.
        const varDefault = isTbField(s) ? decoded : content;
        const variable = upsertVariable(s.comment.fnNumber, varDefault, s.comment.fnComment);
        // Serial wins over the binding, but only when actually applied
        // (serialisable type); else a 2D field's ^FN binding would be silently
        // dropped. The upsert still runs so a later reference sees this
        // default.
        const serialApplied = s.field.snPending && lastSerialisable;
        if (serialApplied) {
          s.serialStrippedFns.add(s.comment.fnNumber);
        } else {
          // An empty ^FD carries no wire form; abstaining keeps the slot's
          // agreement intact.
          if (content !== "") {
            recordFnDefaultCandidate(
              s.fnDefaultCandidates,
              s.comment.fnNumber,
              fnDefaultCandidate(justPushed, varDefault),
            );
          }
          // Field links to its variable via a single «name» marker (single-bind
          // on emit), not a stored variableId.
          const leaf = justPushed as { props?: { content?: string } };
          if (leaf.props) leaf.props.content = markerOf(variable.name);
        }
      }
      s.comment.fnNumber = null;
      s.comment.fnComment = undefined;
    }

    // ^SN/^SF: flag the just-pushed field as a serial counter, but only for
    // types whose emitter actually emits ^SN/^SF (text + 1D). Attaching it to a
    // 2D/stacked field would import a state the emitter drops on export. The
    // in-field ^SN/^SF set snPending, consumed once here. Runs after the
    // ^FN-bind block so applySerialToLeaf can clear a binding the same field
    // also declared.
    if (s.field.snPending) {
      if (justPushed && lastSerialisable) {
        const seed = getObjectStringContent(justPushed) ?? "";
        applySerialToLeaf(justPushed, {
          increment: s.field.sf ? sfIncrementValue(seed, s.field.sf.mask, s.field.sf.increment) : s.field.snIncrement,
          zplMode: s.field.snMode,
        });
      }
      s.field.snPending = false;
      s.field.snIncrement = 1;
      s.field.snMode = "SN";
      s.field.sf = null;
    }

    s.field.fieldType = null;
    s.field.pendingFD = null;
    s.field.frActive = false;
    resetSymbologyModeFlags(s.field);
  };

  return () => {
    flushField();
    s.field.encodesTag = false;
    s.field.openedAt = null;
    s.field.bgAtOpen = null;
  };
}
