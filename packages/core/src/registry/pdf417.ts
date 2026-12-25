import type { PropSpecs } from '../types/propSpec';
import type { ObjectTypeCore } from "../types/ObjectType";
import type { FieldData, FieldSource } from "../types/ZplEmit";
import { fieldPosZ, fdFieldFor } from "./zplHelpers";
import { commitStacked2DTransform, moduleWidthSpec } from "./transformHelpers";
import { moduleTooSmallPreflight } from "../lib/barcodeScannability";
import { type ZplRotation, ROTATION_SPEC } from "./rotation";

/** ^BY module width with ^B7 is 2 to 10 (spec p.82), unlike the general 1. */
const PDF417_MODULE_WIDTH_MIN = 2;

export interface Pdf417Props {
  content: string;
  rowHeight: number;
  securityLevel: number; // 0–8
  columns: number; // 1–30, 0 = auto
  moduleWidth: number;
  rotation: ZplRotation;
}

const CONTROL_CHARS = true;

export const PDF417_PROP_SPECS: PropSpecs<Pdf417Props> = {
  content: { type: 'string' },
  rowHeight: { type: 'number', scale: 'dots' },
  securityLevel: { type: 'number', integer: true, min: 0, max: 8, scale: 'never' },
  columns: { type: 'number', integer: true, min: 0, max: 30, scale: 'never' },
  moduleWidth: moduleWidthSpec(PDF417_MODULE_WIDTH_MIN),
  rotation: ROTATION_SPEC,
};

const fieldData = (obj: FieldSource<Pdf417Props>): FieldData => ({ content: obj.props.content, resolveCtrl: CONTROL_CHARS, embedChar: obj.embedChar });

export const pdf417: ObjectTypeCore<Pdf417Props> = {
  label: "PDF417",
  icon: "▥",
  zplCmd: "^B7",
  group: "code-2d",
  barcodeClass: 'stacked2d',
  bindable: true,
  hostPlaceholderRefusal: () => null,
  fieldData,
  controlChars: CONTROL_CHARS,
  propSpecs: PDF417_PROP_SPECS,
  defaultProps: {
    content: '',
    rowHeight: 2,
    securityLevel: 0,
    columns: 0,
    moduleWidth: 2,
    rotation: 'N',
  },
  placeholderContent: '1234567890',
  defaultSize: { width: 300, height: 150 },

  preflight: moduleTooSmallPreflight<Pdf417Props>('moduleWidth'),
  commitTransform: (obj, ctx) => commitStacked2DTransform(obj, ctx, PDF417_PROP_SPECS),

  toZPL: (obj, ctx) => {
    const p = obj.props;
    return [
      fieldPosZ(obj),
      `^BY${p.moduleWidth}`,
      `^B7${p.rotation},${p.rowHeight},${p.securityLevel},${p.columns},,,`,
      fdFieldFor(fieldData(obj), ctx),
    ]
      .filter(Boolean)
      .join("");
  },
};
