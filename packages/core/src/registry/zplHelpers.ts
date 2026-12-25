import type { LabelObjectBase } from "../types/LabelObject";
import type { FieldData, ZplEmitContext } from "../types/ZplEmit";
import { isLoneMarker, markerRe, type Variable } from "../types/Variable";
import { clocksThenChips, embedPattern, extractTemplateRefs, hasTemplateMarkers, leavesEmbedCharFree, markersToEmbeds, mayLackEmbedChar, ownEmbedChar } from "../lib/fnTemplate";
import { keepableEmbedChar } from "../types/embedChar";
import { hostPlaceholderFd, patternEdgeCount, type HostPlaceholderFieldRefusal, type HostPlaceholderPattern } from "../lib/hostPlaceholder";
import { err, ok, type Result } from "../lib/result";
import { hasClockMarkers, pickClockChars, type ClockChars } from "../lib/fcTemplate";
import { resolveControlMarkers } from "../types/controlKey";
import { classifyField } from "../lib/variableField";
import { modelToZplAnchor } from "../lib/labelGeometry/textPositionTransforms";
import { blockAnchorExtentDots } from "../lib/zebraTextLayout";
import { resolveDeviceFontId, type DeviceFontLabel } from "../lib/customFonts";
import { anchorInkWidthDots } from "../lib/labelGeometry/textRenderMetrics";
import { objectRotation } from "./rotation";
import { resolveTextMode, type TextMode } from "./textMode";
import { stripZplParamChars } from "../lib/zplParams";

/** ^FO/^FT take whole dots. A ZD230 prints a fractional origin at the dot rounded half up, so this keeps that dot. */
export function wholeDot(v: number): number {
  // Math.round gives -0 just below zero, and + 0 turns it into 0.
  return Math.round(v) + 0;
}

/** Emit `^FT` or `^FO` depending on how the object was originally positioned.
 *  1D emitters use this z-less form: their x is import-normalised top-left,
 *  and z-emit for 1D is the S3 stage. */
export function fieldPos(obj: LabelObjectBase): string {
  const cmd = obj.positionType === "FT" ? "FT" : "FO";
  return `^${cmd}${wholeDot(obj.x)},${wholeDot(obj.y)}`;
}

/** The firmware-verified justify combo (R + rotation N, ^FO or ^FT); shared
 *  with the import normaliser so gate and shift can never disagree on it. */
export function verifiedZJustifyCombo(obj: LabelObjectBase & { type: string }): boolean {
  if (obj.fieldJustify !== "R") return false;
  return objectRotation((obj as unknown as { props: object }).props) === "N";
}

/** {@link fieldPos} for 1D: behind the emit1dZJustify gate an R field emits
 *  `x+w,y,1` so the PRINTER anchors the right edge (^SN/variable data). */
export function fieldPos1d(obj: LabelObjectBase & { type: string }, ctx?: ZplEmitContext): string {
  const ax = ctx?.anchoredX?.(obj) ?? null;
  return ax === null ? fieldPos(obj) : `${fieldPos({ ...obj, x: ax })},1`;
}

/** {@link fieldPos} with the z echo: import never normalises these fields, so
 *  x is still the ZPL anchor and echoing z=1 reproduces the source placement. */
export function fieldPosZ(obj: LabelObjectBase): string {
  const z = obj.fieldJustify === "R" ? ",1" : "";
  return `${fieldPos(obj)}${z}`;
}

/** Emitted ^FO/^FT origin coords for a graphic of footprint w x h at top-left
 *  (x, y). `^FO` emits the top-left; `^FT` anchors a bottom corner
 *  (spec p.205): bottom-left, or bottom-right when right-justified. The numeric
 *  half of {@link graphicAnchor}, also reused by the preflight off-label check
 *  so what it tests can't drift from what the generator emits. */
export function graphicAnchorCoords(
  x: number,
  y: number,
  w: number,
  h: number,
  positionType: LabelObjectBase["positionType"],
  justify: LabelObjectBase["fieldJustify"],
): { x: number; y: number } {
  const a = graphicAnchorUnrounded(x, y, w, h, positionType, justify);
  return { x: wholeDot(a.x), y: wholeDot(a.y) };
}

/** {@link graphicAnchorCoords} before the origin rounds to a whole dot. */
export function graphicAnchorUnrounded(
  x: number,
  y: number,
  w: number,
  h: number,
  positionType: LabelObjectBase["positionType"],
  justify: LabelObjectBase["fieldJustify"],
): { x: number; y: number } {
  if (positionType !== "FT") return { x, y };
  return { x: justify === "R" ? x + w : x, y: y + h };
}

/** Anchor command for a graphic of footprint w x h at top-left (x, y). */
function graphicAnchor(
  x: number,
  y: number,
  w: number,
  h: number,
  positionType: LabelObjectBase["positionType"],
  justify: LabelObjectBase["fieldJustify"],
): string {
  const a = graphicAnchorCoords(x, y, w, h, positionType, justify);
  if (positionType !== "FT") return `^FO${a.x},${a.y}`;
  return justify === "R" ? `^FT${a.x},${a.y},1` : `^FT${a.x},${a.y}`;
}

/** The anchor box of a graphic whose x/y is its top-left and whose props carry its size. */
export function sizedAnchorBox(obj: LabelObjectBase & { props: { width: number; height: number } }) {
  return { x: obj.x, y: obj.y, width: obj.props.width, height: obj.props.height };
}

export function graphicBoxAnchor(
  obj: LabelObjectBase,
  box: { x: number; y: number; width: number; height: number },
): string {
  return graphicAnchor(box.x, box.y, box.width, box.height, obj.positionType, obj.fieldJustify);
}

/** Symmetric with parser's ^LR state flip at ^LRN. */
export function wrapReverse(reverse: boolean | undefined, body: string): string {
  return reverse ? `^LRY${body}^LRN` : body;
}

interface TextLikeObjForFieldPos extends LabelObjectBase {
  props: {
    fontHeight: number;
    fontWidth: number;
    content: string;
    rotation: "N" | "R" | "I" | "B";
    fontId?: string;
    printerFontName?: string;
    blockWidth?: number;
    blockLines?: number;
    blockLineSpacing?: number;
    textMode?: TextMode;
    blockHeight?: number;
    serial?: object;
  };
}

/** Vertical extent of a block beyond its first line, in dots. Shifts the
 *  FT baseline / FO-R/I anchor. */
function blockExtentFor(
  p: TextLikeObjForFieldPos["props"],
  mode: TextMode,
  deviceFontId?: string,
): number {
  if (mode === "normal") return 0;
  // blockHeight 0 falls back to the font height, mirroring the parser's
  // ^TB clamp.
  const tbHeightDots =
    mode === "tb" ? (p.blockHeight && p.blockHeight > 0 ? p.blockHeight : p.fontHeight) : 0;
  return blockAnchorExtentDots({
    tbHeightDots,
    blockWidthDots: p.blockWidth ?? 0,
    blockLines: p.blockLines ?? 1,
    blockLineSpacing: p.blockLineSpacing ?? 0,
    fontHeight: p.fontHeight,
    deviceFontId,
  });
}

/** Priority: fontId -> printerFontName -> ctx defaultFontId -> ^A0. Every value
 *  is stripped regardless of source trust: one rule per slot beats a separate
 *  provenance judgement for each of the three callers. */
export function resolveFontCmd(
  props: {
    rotation: "N" | "R" | "I" | "B";
    fontHeight: number;
    fontWidth: number;
    fontId?: string;
    printerFontName?: string;
  },
  ctx?: ZplEmitContext,
): string {
  const { rotation, fontHeight, fontWidth, fontId, printerFontName } = props;
  const safeFontId = fontId ? stripZplParamChars(fontId) : "";
  if (safeFontId) {
    return `^A${safeFontId}${rotation},${fontHeight},${fontWidth}`;
  }
  const safePrinterFontName = printerFontName ? stripZplParamChars(printerFontName) : "";
  if (safePrinterFontName) {
    // No invented drive: the printer resolves a bare name itself.
    return `^A@${rotation},${fontHeight},${fontWidth},${safePrinterFontName}`;
  }
  const defaultId = stripZplParamChars(ctx?.label.defaultFontId ?? "");
  if (defaultId) {
    return `^A${defaultId}${rotation},${fontHeight},${fontWidth}`;
  }
  return `^A0${rotation},${fontHeight},${fontWidth}`;
}

/** Numeric ZPL anchor (cap-top/baseline) for a text-like field. `label`
 *  resolves the effective device font (^CF/^CW) for the anchor snap;
 *  `variables` resolve a single-bind marker to the default the wire prints. */
export function textZplAnchorCoords(
  obj: TextLikeObjForFieldPos,
  label?: DeviceFontLabel,
  variables?: readonly Variable[],
): {
  cmd: "FO" | "FT";
  x: number;
  y: number;
} {
  const a = textAnchorUnrounded(obj, label, variables);
  return { cmd: a.cmd, x: wholeDot(a.x), y: wholeDot(a.y) };
}

/** {@link textZplAnchorCoords} before the origin rounds to a whole dot. */
export function textAnchorUnrounded(
  obj: TextLikeObjForFieldPos,
  label?: DeviceFontLabel,
  variables?: readonly Variable[],
): {
  cmd: "FO" | "FT";
  x: number;
  y: number;
} {
  const cmd = obj.positionType === "FT" ? "FT" : "FO";
  const p = obj.props;
  const anchorFontId = resolveDeviceFontId(p.fontId, p.printerFontName, label ?? {});
  // Serial suppresses the block on emit, so dormant block props must not
  // shift the anchor either (extent nor reading width).
  const mode = resolveTextMode(p);
  const blockExtentDots = blockExtentFor(p, mode, anchorFontId);
  const blockReadingWidthDots = mode === "normal" ? 0 : (p.blockWidth ?? 0);
  const cls = variables ? classifyField(p.content, variables) : undefined;
  const anchorContent = cls?.kind === "single" ? cls.variable.defaultValue : p.content;
  const inkWidthDots = anchorInkWidthDots({
    fontId: anchorFontId,
    content: anchorContent,
    fontHeight: p.fontHeight,
    fontWidth: p.fontWidth,
    printerFontName: p.printerFontName,
  });
  const a = modelToZplAnchor(
    obj.x,
    obj.y,
    { ...p, fontId: anchorFontId },
    obj.positionType,
    inkWidthDots,
    blockExtentDots,
    blockReadingWidthDots,
  );
  return { cmd, x: a.x, y: a.y };
}

/** Converts EM top-left model coord to ZPL anchor (cap-top/baseline). */
export function textFieldPos(
  obj: TextLikeObjForFieldPos,
  label?: DeviceFontLabel,
  variables?: readonly Variable[],
): string {
  const a = textZplAnchorCoords(obj, label, variables);
  // Same echo contract as fieldPosZ (text is never import-normalised).
  const z = obj.fieldJustify === "R" ? ",1" : "";
  return `^${a.cmd}${a.x},${a.y}${z}`;
}

/** ^FX has no ^FH escape; strip ^/~ to prevent surrounding-command termination. */
export function stripZplCommandChars(s: string): string {
  return s.replace(/[\^~]/g, "");
}

const FH_DELIM = "_";
// C0 control bytes re-escape too: an imported ^FH field (decoded to raw bytes
// in content) or a control-key chip would otherwise re-emit unescaped.
// eslint-disable-next-line no-control-regex
const NEEDS_FH = /[\^~\x00-\x1F]/;
// eslint-disable-next-line no-control-regex
const FH_ESCAPE = /[\^~_\x00-\x1F]/g;

function hex(ch: string): string {
  return (
    FH_DELIM + ch.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")
  );
}

/** Whether field data needs ^FH to reach the printer intact. */
export function needsFieldHex(payload: string): boolean {
  return NEEDS_FH.test(payload);
}

/** The payload as ^FH_ carries it, null where it needs no escape. */
function fhEscaped(payload: string): string | null {
  return needsFieldHex(payload) ? payload.replace(FH_ESCAPE, hex) : null;
}

/** Hex-escape ^/~ and control bytes via ^FH_ (and _ itself) so user content
 *  cannot be read as commands and nonprintables survive re-emit. `arm` carries
 *  per-field ^FC/^FE armings; it sits after a ^FH but flush against ^FD,
 *  because ^FE only applies when it immediately precedes its ^FD (spec p.191). */
export function fdField(payload: string, arm = ''): string {
  const escaped = fhEscaped(payload);
  return escaped === null ? `${arm}^FD${payload}^FS` : `^FH${FH_DELIM}${arm}^FD${escaped}^FS`;
}

/** The ^FN of a declaration, with the prompt where the variable has one. */
export function fnDeclaration(variable: Variable): string {
  return variable.prompt ? `^FN${variable.fnNumber}"${variable.prompt}"` : `^FN${variable.fnNumber}`;
}

/** The chip pass runs first so the wire form escapes the byte, not the marker text. */
export function withChipPass(wire?: (payload: string) => string): (payload: string) => string {
  return wire ? (s) => wire(resolveControlMarkers(s)) : resolveControlMarkers;
}

/** Whether the field takes its whole data from one variable, on its ^FN slot or as finished data in a plain ^FD. A placeholder export has no slots. */
export function fillsOneSlot(content: string, ctx?: ZplEmitContext): boolean {
  return isLoneMarker(content) && ctx?.placeholderExport === undefined;
}

const unchanged = (s: string): string => s;

/** The ^FC characters a field arms its clocks with, null where it reads no clock or its data holds every candidate of one of the three.
 *  In a placeholder export a character out of the pattern would read as a half of a placeholder. */
function fieldClockChars(data: FieldData, pattern?: HostPlaceholderPattern): ClockChars | null {
  if (!hasClockMarkers(data.content)) return null;
  return pickClockChars(pattern ? [fieldPayload(data), pattern.before, pattern.after] : [fieldPayload(data)]);
}

export function lacksClockChars(data: FieldData, pattern?: HostPlaceholderPattern): boolean {
  return hasClockMarkers(data.content) && fieldClockChars(data, pattern) === null;
}

/** The character a field arms ^FE with: the one its source used, else the one of its page, else the one the writer picks by itself for its data. */
function fieldEmbedChar(content: string, data: FieldData, variables: readonly Variable[], clocks: ClockChars | null, ofPage?: string): string | undefined {
  const known = knownNames(variables);
  // A clock token ahead of an embed pairs its character with the embed and breaks it, as measured on the ZD230, so the tokens count as data.
  if (keptCharHolds(content, data, variables, known, clocks)) return data.embedChar;
  // The page judged the data ahead of the block encoding, which can write the character.
  const ofPageFree = ofPage !== undefined && leavesEmbedCharFree(ofPage, content, known, data.resolveCtrl === true, clocks);
  return ofPageFree ? ofPage : ownEmbedChar(content, known, data.resolveCtrl === true, clocks);
}

/** Whether a field arms ^FE again with the character its source used. Its data has to leave the character free, and its transform may add none and break no embed. */
function keptCharHolds(content: string, data: FieldData, variables: readonly Variable[], known: (name: string) => boolean, clocks: ClockChars | null): boolean {
  const kept = data.embedChar;
  if (kept === undefined || !keepableEmbedChar(kept) || !leavesEmbedCharFree(kept, content, known, data.resolveCtrl === true, clocks)) return false;
  if (!data.transform) return true;
  const embeds = embedPattern(kept);
  const read = clocksThenChips(markersToEmbeds(content, variables, kept).payload, clocks, data.resolveCtrl === true);
  const written = data.transform(read);
  return written.match(embeds)?.length === read.match(embeds)?.length && !written.replace(embeds, '').includes(kept);
}

function knownNames(variables: readonly Variable[]): (name: string) => boolean {
  const names = new Set(variables.map((v) => v.name));
  return (name) => names.has(name);
}

type ArmingContext = Pick<ZplEmitContext, "variables" | "embedChar" | "placeholderExport">;

/** The arming and the payload of a field that fills no slot of its own. */
function armedPayload(content: string, data: FieldData, ctx?: ArmingContext): { arm: string; payload: string; embedChar?: string } {
  // Firmware scopes both armings to the ^FD they precede (spec p.189/191; ZD230-verified).
  let payload = content;
  let arm = '';
  const clocks = fieldClockChars(data, ctx?.placeholderExport?.pattern);
  const embedChar = ctx?.variables && !ctx.placeholderExport && hasTemplateMarkers(payload) ? fieldEmbedChar(payload, data, ctx.variables, clocks, ctx.embedChar) : undefined;
  if (ctx?.variables && embedChar !== undefined) {
    // Arm ^FE only when a marker actually became an embed: hasTemplateMarkers
    // also matches non-variable «...» spans (e.g. clock markers), which
    // markersToEmbeds leaves untouched.
    const { payload: next, referencedFnNumbers } = markersToEmbeds(payload, ctx.variables, embedChar);
    if (referencedFnNumbers.size > 0) arm = `^FE${embedChar}`;
    payload = next;
  }
  if (clocks !== null) arm = `^FC${clocks.date},${clocks.time},${clocks.tertiary}${arm}`;
  // Byte before transform, as at withChipPass.
  return { arm, payload: (data.transform ?? unchanged)(clocksThenChips(payload, clocks, data.resolveCtrl === true)), embedChar };
}

/** The data of a mixed field with its ^FE embeds in place and the character that marks them. */
export function embeddedFieldData(data: FieldData, variables: readonly Variable[], ofPage: string | undefined): { payload: string; embedChar: string } | undefined {
  const { payload, embedChar } = armedPayload((data.encode ?? unchanged)(data.content), data, { variables, embedChar: ofPage });
  return embedChar === undefined ? undefined : { payload, embedChar };
}

/** Whether the data of a field leaves no character free for ^FE. */
export function lacksEmbedChar(data: FieldData, variables: readonly Variable[]): boolean {
  const content = (data.encode ?? unchanged)(data.content);
  // A clock the field reads takes a character too, so the data of a clock field can leave one free.
  if (!hasClockMarkers(content) && !mayLackEmbedChar(content)) return false;
  return extractTemplateRefs(content).some(knownNames(variables)) && fieldEmbedChar(content, data, variables, fieldClockChars(data)) === undefined;
}

/** The payload of a field before a marker is replaced. */
export function fieldPayload(data: FieldData): string {
  const content = (data.encode ?? unchanged)(data.content);
  return (data.transform ?? unchanged)(data.resolveCtrl ? resolveControlMarkers(content) : content);
}

const markerBodies = (text: string): string[] => [...text.matchAll(markerRe())].map((m) => m[1] ?? "");

/** How often each of the names stands as a marker in the text. */
function markerCounts(text: string, names: ReadonlySet<string>): Map<string, number> {
  const counts = new Map<string, number>();
  for (const m of text.matchAll(markerRe())) {
    const name = m[1] ?? "";
    if (names.has(name)) counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return counts;
}

/** The field a placeholder export writes and the number of pattern edges its data holds. */
export function hostPlaceholderField(
  data: FieldData,
  ctx: ZplEmitContext,
  pattern: HostPlaceholderPattern,
  /** The content of the object before its entry wrote the field data. */
  source: string,
): Result<{ zpl: string; patternEdges: number }, HostPlaceholderFieldRefusal[]> {
  const variables = ctx.variables ?? [];
  const names = new Set(variables.map((v) => v.name));
  const content = (data.encode ?? unchanged)(data.content);
  // A writer or a block encoding that rewrites a marker can take a variable's marker away.
  const written = markerBodies(content);
  const rewritten = markerBodies(source).flatMap((body, i) => (body === written[i] ? [] : [body, written[i] ?? ""])).find((body) => names.has(body));
  if (rewritten !== undefined) return err([{ kind: "nameEncoded", variable: rewritten }]);
  // The transform runs ahead of the placeholders, so no escape of the field rewrites one.
  const payload = fieldPayload(data);
  // A control key or a transform that takes a marker away would leave the host nothing to fill.
  const kept = markerCounts(payload, names);
  for (const [name, count] of markerCounts(content, names)) {
    if ((kept.get(name) ?? 0) < count) return err([{ kind: "nameEncoded", variable: name }]);
  }
  const cls = classifyField(content, variables);
  if (cls.kind === "single" || (cls.kind === "template" && cls.refs.length > 0)) {
    // An armed ^FC would read characters of the host's value as clock fields.
    if (hasClockMarkers(content)) return err([{ kind: "clockWithVariable" }]);
    const fd = hostPlaceholderFd(payload, names, pattern);
    if (!fd.ok) return err([fd.error]);
    // ^FH would hex-escape the placeholder and read escapes in the host's value.
    if (needsFieldHex(fd.value)) return err([{ kind: "fieldHex" }]);
    return ok({ zpl: fdField(fd.value), patternEdges: patternEdgeCount(fd.value, pattern) });
  }
  const plain = armedPayload(content, data, ctx);
  const refusals: HostPlaceholderFieldRefusal[] = [];
  if (lacksClockChars(data, pattern)) refusals.push({ kind: "clockUnarmed" });
  // No placeholder stands in this field, so a half of the pattern in its data would read as one.
  if (patternEdgeCount(fhEscaped(plain.payload) ?? plain.payload, pattern) > 0) refusals.push({ kind: "textCollides" });
  return refusals.length > 0 ? err(refusals) : ok({ zpl: fdField(plain.payload, plain.arm), patternEdges: 0 });
}

/** The ^FD of a field. A lone variable marker fills its ^FN slot, or writes its data where the variable is plain. Other variable markers become ^FE embeds. */
export function fdFieldFor(data: FieldData, ctx?: ZplEmitContext): string {
  if (ctx?.placeholderExport) {
    // The generator asks the same question of the object's own content first.
    const field = hostPlaceholderField(data, ctx, ctx.placeholderExport.pattern, data.content);
    return field.ok ? field.value.zpl : "";
  }
  const encode = data.encode ?? unchanged;
  const content = encode(data.content);
  // Single-bind emits the variable's ^FN + default literally, so preview and export agree.
  // Derived from content: content is exactly one known marker.
  if (ctx?.variables) {
    const cls = classifyField(content, ctx.variables);
    if (cls.kind === "single") {
      const v = cls.variable;
      if (ctx.bareFnSlots?.has(v.fnNumber)) return `${fnDeclaration(v)}^FS`;
      if (ctx.plainFields?.has(v.fnNumber)) return fdField(v.defaultValue);
      const planned = ctx.slotWrites?.get(v.fnNumber);
      if (planned) return `${fnDeclaration(v)}${fdField(planned.write(v.defaultValue))}`;
      const whole = data.resolveCtrl ? withChipPass(data.transform ?? unchanged) : data.transform ?? unchanged;
      return `${fnDeclaration(v)}${fdField(whole(encode(v.defaultValue)))}`;
    }
  }
  const { arm, payload } = armedPayload(content, data, ctx);
  return fdField(payload, arm);
}

export const ZPL_COLORS = ['B', 'W'] as const;
export type ZplColor = (typeof ZPL_COLORS)[number];
