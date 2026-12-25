import type { PropSpecs } from '../types/propSpec';
import type { ObjectTypeCore } from "../types/ObjectType";
import type { FieldData, FieldSource } from "../types/ZplEmit";
import type { PreflightProducerResult } from "../types/preflight";
import { fieldPosZ, fdFieldFor } from "./zplHelpers";
import { moduleTooSmallPreflight } from "../lib/barcodeScannability";
import { type ZplRotation, ROTATION_SPEC } from "./rotation";

const EC_LEVEL_MIN = 0;
// NumberInput can't express the discontinuous AztecProps domain; use the
// highest valid value (Rune = 300) as the upper bound.
const EC_LEVEL_MAX = 300;
// Encoder-accepted error-correction percent band; values in the percent range
// but outside this (1-4, 96-99) reject at encode.
export const EC_PERCENT_MIN = 5;
export const EC_PERCENT_MAX = 95;

/** Flags an ecLevel outside every defined domain (0, 5-95 percent, 101-104
 *  compact, 201-232 full, 300 rune): the preview falls back to auto sizing
 *  and the printer behavior is undefined, so the value deserves a warning. */
function ecLevelFindings(ecLevel: number): PreflightProducerResult[] {
  const ec = Math.round(ecLevel);
  const defined =
    ec === 0 ||
    (ec >= EC_PERCENT_MIN && ec <= EC_PERCENT_MAX) ||
    (ec >= 101 && ec <= 104) ||
    (ec >= 201 && ec <= 232) ||
    ec === 300;
  if (!defined) {
    return [{ kind: "aztecEcLevelOutOfRange", detail: `${ec} (valid 0, ${EC_PERCENT_MIN}-${EC_PERCENT_MAX}, 101-104, 201-232, 300)` }];
  }
  return [];
}

export interface AztecProps {
  content: string;
  magnification: number; // module size in dots
  ecLevel: number; // 0=default, 1-99=error correction %, 101-104=compact, 201-232=full, 300=rune
  rotation: ZplRotation;
}

const CONTROL_CHARS = true;

const magnificationTooSmall = moduleTooSmallPreflight<AztecProps>('magnification');

export const AZTEC_PROP_SPECS: PropSpecs<AztecProps> = {
  content: { type: 'string' },
  magnification: { type: 'number', integer: true, min: 1, max: 10, scale: 'uniform' },
  ecLevel: { type: 'number', integer: true, min: EC_LEVEL_MIN, max: EC_LEVEL_MAX, scale: 'never' },
  rotation: ROTATION_SPEC,
};

const fieldData = (obj: FieldSource<AztecProps>): FieldData => ({ content: obj.props.content, resolveCtrl: CONTROL_CHARS, embedChar: obj.embedChar });

export const aztec: ObjectTypeCore<AztecProps> = {
  label: "Aztec",
  icon: "◇",
  zplCmd: "^B0",
  group: "code-2d",
  bindable: true,
  hostPlaceholderRefusal: () => null,
  fieldData,
  controlChars: CONTROL_CHARS,
  typedContent: true,
  propSpecs: AZTEC_PROP_SPECS,
  defaultProps: {
    content: '',
    magnification: 4,
    ecLevel: 0,
    rotation: 'N',
  },
  placeholderContent: '1234567890',
  defaultSize: { width: 200, height: 200 },

  uniformScaleProp: 'magnification',

  preflight: (obj, ctx) => [
    ...magnificationTooSmall(obj, ctx),
    ...ecLevelFindings(obj.props.ecLevel),
  ],

  toZPL: (obj, ctx) => {
    const p = obj.props;
    // ^B0 a,b,c,d,e,f,g = orientation, magnification, ecic, errorControl,
    // menuSymbol, numberOfSymbols, structuredID. ecLevel=0 is Zebra's
    // documented default for errorControl, so emitting it as-is is valid.
    return [
      fieldPosZ(obj),
      `^B0${p.rotation},${p.magnification},N,${p.ecLevel}`,
      fdFieldFor(fieldData(obj), ctx),
    ].join("");
  },
};
