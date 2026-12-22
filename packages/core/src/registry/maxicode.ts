import { wireBounds, type PropSpecs } from '../types/propSpec';
import type { ObjectTypeCore } from "../types/ObjectType";
import type { FieldData, FieldSource } from "../types/ZplEmit";
import type { PreflightProducerResult } from "../types/preflight";
import { fieldPosZ, fdFieldFor } from "./zplHelpers";
import { clamp } from "./transformHelpers";
import { isBlankBarcodeContent } from "./contentSpec";
import { hasTemplateMarkers } from "../lib/fnTemplate";

// ISO/IEC 16023 fixed physical symbol; no magnification.
// 2=US SCM, 3=intl SCM, 4=standard, 5=full EEC, 6=reader programming.
// 2/3 require SCM payload; bwip surfaces errors. 6 produces a config symbol.
export const ALL_MODES = [2, 3, 4, 5, 6] as const;

/** Canvas footprint at 8 dpmm, visually calibrated against the preview (the
 *  ZD230 raster measured 209x199 ink). The dots are the source of truth, the
 *  mm derived so the footprint tracks dpmm. */
const INK_DOTS_8DPMM = { w: 202, h: 192 } as const;
export const MAXICODE_WIDTH_MM = INK_DOTS_8DPMM.w / 8;
export const MAXICODE_HEIGHT_MM = INK_DOTS_8DPMM.h / 8;

/** Mode 4 = the only mode without a UPS-domain SCM requirement, so new objects
 *  spawn codable. Not the ^BD parse default, which is 2 (spec p106). */
const MAXICODE_DEFAULT_MODE = 4 as const;

// No rotation prop: ^BD has no orientation slot (spec p106).
export interface MaxicodeProps {
  content: string;
  mode: 2 | 3 | 4 | 5 | 6;
  /** ^BD n/t structured append (spec p106, 1-8 each). Unexposed in the UI;
   *  carried so an imported multi-symbol set round-trips. */
  symbolNumber?: number;
  symbolTotal?: number;
}

export function clampMaxicodeAppend(v: number): number {
  const { min, max } = wireBounds(MAXICODE_PROP_SPECS.symbolNumber);
  return clamp(min, max, v);
}

// bwip's mode 2/3 SCM parser splits the postcode/country/service fields on GS
// (0x1D); content without any GS separator can never form a carrier message.
const SCM_FIELD_SEPARATOR = "\x1d";

const needsCarrierMessage = (props: MaxicodeProps): boolean => props.mode === 2 || props.mode === 3;

/** True when a mode 2/3 payload clearly lacks a structured carrier message.
 *  Loose on purpose: only the no-separator case is flagged, subtler SCM errors
 *  (wrong field widths) fall through to the encoder's own renderFailed. */
export function maxicodeMissingScm(props: MaxicodeProps): boolean {
  return needsCarrierMessage(props) && !props.content.includes(SCM_FIELD_SEPARATOR);
}

/** True when the missing-SCM report is owned by the preflight producer, so
 *  renderFailed/red-box surfaces must stand down. Only literal content: the
 *  producer never sees a bound value, so marker fields keep the alarm. */
export function maxicodeScmOwnedByPreflight(rawContent: string, resolved: MaxicodeProps): boolean {
  return !hasTemplateMarkers(rawContent) && maxicodeMissingScm(resolved);
}

export const MAXICODE_PROP_SPECS: PropSpecs<MaxicodeProps> = {
  content: { type: 'string' },
  mode: { type: 'number', integer: true, min: 2, max: 6, scale: 'never' },
  symbolNumber: { type: 'number', integer: true, min: 1, max: 8, scale: 'never' },
  symbolTotal: { type: 'number', integer: true, min: 1, max: 8, scale: 'never' },
};

const fieldData = (obj: FieldSource<MaxicodeProps>): FieldData => ({ content: obj.props.content, embedChar: obj.embedChar });

export const maxicode: ObjectTypeCore<MaxicodeProps> = {
  label: "Maxicode",
  icon: "⬡",
  zplCmd: "^BD",
  group: "code-2d",
  bindable: true,
  // The normal export writes a carrier message through ^FH, which a placeholder field cannot carry.
  hostPlaceholderRefusal: (obj) => (needsCarrierMessage(obj.props) ? 'carrierMessage' : null),
  fieldData,
  propSpecs: MAXICODE_PROP_SPECS,
  defaultProps: {
    content: '',
    mode: MAXICODE_DEFAULT_MODE,
  },
  placeholderContent: '1234567890',
  // mm so palette resolves at active dpmm; heightLocked disables resize.
  defaultSize: { widthMm: MAXICODE_WIDTH_MM, heightMm: MAXICODE_HEIGHT_MM },
  heightLocked: true,

  // Blank content -> emptyContent; marker content -> resolved-value check
  // (canvas/panel). Only a literal mode 2/3 payload missing its carrier
  // message flags here; the canvas suppresses its red box for this case.
  preflight: (obj): PreflightProducerResult[] =>
    !isBlankBarcodeContent(obj.props.content) &&
    !hasTemplateMarkers(obj.props.content) &&
    maxicodeMissingScm(obj.props)
      ? [{ kind: "maxicodeModeMissingScm" }]
      : [],

  toZPL: (obj, ctx) => {
    const p = obj.props;
    return [
      fieldPosZ(obj),
      `^BD${p.mode},${p.symbolNumber ?? 1},${p.symbolTotal ?? 1}`,
      fdFieldFor(fieldData(obj), ctx),
    ].join("");
  },
};
