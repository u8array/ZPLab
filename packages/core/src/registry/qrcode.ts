import type { PropSpecs } from '../types/propSpec';
import type { FdForm, ObjectTypeCore } from '../types/ObjectType';
import type { LabelObjectBase } from '../types/LabelObject';
import type { FieldData, ZplEmitContext } from '../types/ZplEmit';
import { fieldPosZ, fdFieldFor } from './zplHelpers';
import { moduleTooSmallPreflight } from '../lib/barcodeScannability';
import { hasTemplateMarkers } from '../lib/fnTemplate';
import { formatQrSidecarComment, rotatedQrGraphic } from '../lib/qrGraphic';
import { clockCtxFromLabel } from '../lib/markerResolve';
import { type ZplRotation, ROTATION_SPEC } from './rotation';
import { qrByHeight } from '../lib/qrBy';
import { isQrEcLevel, qrFdWire, QR_EC_DEFAULT, QR_EC_LEVELS, type QrEcLevel } from '../lib/qrFd';

function qrForm(obj: LabelObjectBase & { props: QrCodeProps }): FdForm {
  const ec = isQrEcLevel(obj.props.errorCorrection) ? obj.props.errorCorrection : QR_EC_DEFAULT;
  return { key: `qr:${ec}`, write: (s) => qrFdWire(ec, s) };
}

// Re-exported from lib/qrBy (the cycle-free spot) because this is the prop's home.
export { QR_BY_DEFAULT_HEIGHT, qrByHeight } from '../lib/qrBy';
const DEFAULT_MAGNIFICATION = 4;

/** ^BQ b per spec p.128: only 1 and 2 exist, anything else is the default. */
export function qrModelFromZpl(b: number): 1 | 2 {
  return b === 1 ? 1 : 2;
}

/** The one emitted header form; the parser compares the source against it, so
 *  canonicalisation is detected by construction instead of per-slot rules. */
export function qrBqHeader(model: 1 | 2, magnification: number): string {
  return `^BQN,${model},${magnification}`;
}

/** ^BQ c is 1-100 (spec p.128). Its printer-dependent default needs a dpmm
 *  this pass lacks, so an out-of-range value takes the designer default instead. */
export function qrMagnificationFromZpl(c: number): number {
  return c >= 1 && c <= 100 ? c : DEFAULT_MAGNIFICATION;
}

export interface QrCodeProps {
  content: string;
  magnification: number;       // dot size per module
  errorCorrection: QrEcLevel;
  /** ^BQ b: 1 = original, 2 = enhanced (recommended, default). */
  model: 1 | 2;
  /** ^BQ can't rotate (firmware no-op), so a non-N rotation emits a pre-rotated
   *  ^GFA graphic + sidecar. */
  rotation: ZplRotation;
  /** ^BY height in effect at the source field. The firmware sinks an ^FO QR by
   *  the session's ^BY height (ZD230: h-1, Labelary: h), so an unpinned field
   *  prints wherever the printer's last ^BY put it; absent = power-up default. */
  byHeight?: number;
}

const CONTROL_CHARS = true;

export const QRCODE_PROP_SPECS: PropSpecs<QrCodeProps> = {
  content: { type: 'string' },
  magnification: { type: 'number', integer: true, min: 1, max: 100, scale: 'uniform' },
  errorCorrection: { type: 'string', values: QR_EC_LEVELS },
  model: { type: 'number', integer: true, min: 1, max: 2, scale: 'never' },
  rotation: ROTATION_SPEC,
  byHeight: { type: 'number', integer: true, min: 1, scale: 'dots' },
};

type QrObject = LabelObjectBase & { props: QrCodeProps };

// ^BQ can't rotate: a rotated code goes out as a pre-rotated ^GFA of the exact matrix. Empty or
// unencodable content has no matrix and falls through to plain ^BQ.
const rotatedGraphic = (obj: QrObject, ctx?: ZplEmitContext) =>
  obj.props.rotation === 'N' ? null : rotatedQrGraphic(obj, ctx?.variables ?? [], ctx ? clockCtxFromLabel(ctx.label) : undefined);

// Prefix passed as the fdFieldFor transform, not baked into content, so it composes with the binding.
const fieldData = (obj: QrObject): FieldData => ({ content: obj.props.content, transform: qrForm(obj).write, resolveCtrl: CONTROL_CHARS, embedChar: obj.embedChar });

export const qrcode: ObjectTypeCore<QrCodeProps> = {
  label: 'QR Code',
  icon: '⬚',
  zplCmd: '^BQ',
  group: 'code-2d',
  bindable: true,
  // ^BQ cannot rotate. A rotated code prints as a graphic of its default value.
  hostPlaceholderRefusal: (obj) => (obj.props.rotation === 'N' ? null : 'staticGraphic'),
  fieldData: (obj, ctx) => (rotatedGraphic(obj, ctx) ? undefined : fieldData(obj)),
  controlChars: CONTROL_CHARS,
  typedContent: true,
  digitalLinkCarrier: true,
  propSpecs: QRCODE_PROP_SPECS,
  defaultProps: {
    content: '',
    magnification: DEFAULT_MAGNIFICATION,
    errorCorrection: 'Q',
    model: 2,
    rotation: 'N',
  },
  placeholderContent: 'https://example.com',
  defaultSize: { width: 200, height: 200 },

  uniformScaleProp: 'magnification',

  preflight: (obj, ctx) => [
    ...moduleTooSmallPreflight<QrCodeProps>('magnification')(obj, ctx),
    // A ^GFA has no ^FN, so a rotated QR freezes dynamic content (markers or
    // serial) at its export-time value.
    ...(obj.props.rotation !== 'N' &&
    (hasTemplateMarkers(obj.props.content) || 'serial' in obj.props)
      ? [{ kind: 'qrRotatedStatic' as const }]
      : []),
    // The graphic encoder only produces Model 2 symbols.
    ...(obj.props.rotation !== 'N' && obj.props.model === 1
      ? [{ kind: 'qrRotatedModel2' as const }]
      : []),
  ],

  fdForm: qrForm,

  toZPL: (obj, ctx) => {
    const p = obj.props;
    // The graphic bakes the preview value, so it is static and qrRotatedStatic applies.
    // The sidecar keeps the raw content for reimport. fieldPos keeps the barcode anchor.
    const g = rotatedGraphic(obj, ctx);
    if (g) return [formatQrSidecarComment(p), fieldPosZ(obj), g.gfa, '^FS'].join('');
    // ^BY pins the height the ^FO sink depends on (w/r left empty: 1D fields
    // carry their own ^BY). In-span, i.e. AFTER ^FO, so the overlay's bare-^BY
    // check sees it and a regen replays it byte-exactly. ^FT anchors are immune.
    return [
      fieldPosZ(obj),
      obj.positionType !== 'FT' ? `^BY,,${qrByHeight(p)}` : '',
      qrBqHeader(p.model, p.magnification),
      fdFieldFor(fieldData(obj), ctx),
    ].join('');
  },
};
