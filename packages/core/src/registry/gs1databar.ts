import { editBounds, type PropSpecs } from '../types/propSpec';
import { clamp, effectiveScale, moduleWidthSpec } from './transformHelpers';
import type { LabelObjectBase } from '../types/LabelObject';
import type { FdForm, ObjectTypeCore } from '../types/ObjectType';
import type { FieldData, FieldSource, ZplEmitContext } from '../types/ZplEmit';
import { fieldPos1d, fdFieldFor } from './zplHelpers';
import { moduleTooSmallPreflight } from '../lib/barcodeScannability';
import { type ZplRotation, ROTATION_SPEC } from './rotation';
import {
  GS1_DATABAR_DEFAULT_SEGMENTS,
  GS1_DATABAR_EXPANDED_SYMBOLOGIES,
  GS1_EXPANDED_CHARSET,
  elementStringToContent,
  gs1ContentToDatabarFd,
  parseGs1ToSegments,
  segmentsToContent,
} from '../lib/gs1';
import { planGs1Fd } from '../lib/gs1Plan';
import { hasTemplateMarkers } from '../lib/fnTemplate';
import { isLoneMarker, type Variable } from '../types/Variable';
import type { ContentSpec } from './contentSpec';

export interface Gs1DatabarProps {
  content: string;
  /** ^BR p[2] magnification multiplier (1-10). Generator emits the
   *  same value to ^BY moduleWidth by Zebra convention. */
  magnification: number;
  symbology: 1 | 2 | 3 | 4 | 5 | 6 | 7;
  segments?: number;
  rotation: ZplRotation;
}

// ZPL ^BR height parameter. Zebra firmware overrides this with each variant's
// intrinsic bar height for sym 1–5; only Expanded Stacked (sym 7) uses it as
// per-row height. Hardcoded because the type models no height prop.
const ZPL_HEIGHT_PLACEHOLDER = 100;

// Stable specs so the sanitiser/regex WeakMap caches hit across keystrokes.
// Expanded carries multi-AI GS1 data: restrict to the GS1 charset and keep the
// "(01)…(10)…" element-string paste shortcut. Non-expanded (sym 1-5) is a bare
// numeric GTIN.
const EXPANDED_SPEC: ContentSpec = { charset: GS1_EXPANDED_CHARSET, normalize: elementStringToContent };
const GTIN_SPEC: ContentSpec = { charset: '0-9' };

// GS1 standard variant names. Kept in source rather than i18n because the spec
// defines them as proper nouns (matches the convention used for barcode-type
// labels like "GS1 Databar", "PDF417" in src/locales).
export const SYMBOLOGY_LABELS: Record<Gs1DatabarProps['symbology'], string> = {
  1: 'Omnidirectional',
  2: 'Truncated',
  3: 'Stacked',
  4: 'Stacked Omni',
  5: 'Limited',
  6: 'Expanded',
  7: 'Expanded Stacked',
};

export const GS1DATABAR_PROP_SPECS: PropSpecs<Gs1DatabarProps> = {
  content: { type: 'string' },
  magnification: moduleWidthSpec(),
  symbology: { type: 'number', integer: true, min: 1, max: 7, scale: 'never' },
  segments: { type: 'number', integer: true, min: 2, max: 22, scale: 'never' },
  rotation: ROTATION_SPEC,
};

const isExpanded = (p: Gs1DatabarProps): boolean => GS1_DATABAR_EXPANDED_SYMBOLOGIES.has(p.symbology);

const expandedFd = (s: string): string => planGs1Fd(s, 'databar').fd;

const isTemplate = (content: string): boolean => hasTemplateMarkers(content) && !isLoneMarker(content);

const expandedForm = (p: Gs1DatabarProps): FdForm | undefined =>
  isExpanded(p) && !isTemplate(p.content) ? { key: '^BR:gs1', write: expandedFd } : undefined;

/** The field data of a template as ^BR takes it, the markers still in place. The embed and clock picks read it,
 *  because the separator it adds is one of their candidates. */
export function databarTemplateFd(p: Gs1DatabarProps, variables: readonly Variable[] | undefined): string {
  if (!isExpanded(p) || !isTemplate(p.content)) return p.content;
  const segs = variables ? parseGs1ToSegments(p.content, variables) : null;
  return gs1ContentToDatabarFd(segs ? segmentsToContent(segs) : p.content);
}

const fieldData = ({ props: p, embedChar }: FieldSource<Gs1DatabarProps>, ctx?: ZplEmitContext): FieldData => ({
  content: databarTemplateFd(p, ctx?.variables),
  transform: expandedForm(p)?.write,
  embedChar,
});

export const gs1databar: ObjectTypeCore<Gs1DatabarProps> = {
  label: 'GS1 Databar',
  icon: 'GS1',
  zplCmd: '^BR',
  group: 'code-1d',
  barcodeClass: '1d',
  bindable: true,
  // From a lone value ZPLab writes the separators, drops the parentheses and completes the GTIN.
  hostPlaceholderRefusal: (obj) => (isExpanded(obj.props) && isLoneMarker(obj.props.content) ? 'gs1' : null),
  fieldData,
  preflight: moduleTooSmallPreflight<Gs1DatabarProps>('magnification'),
  propSpecs: GS1DATABAR_PROP_SPECS,
  defaultProps: {
    content: '',
    magnification: 2,
    symbology: 1,
    rotation: 'N',
  },
  placeholderContent: '0112345678901',
  defaultSize: { width: 300, height: 120 },
  heightLocked: true,
  moduleWidthProp: 'magnification',

  commitTransform: (obj, ctx) => {
    const { min, max } = editBounds(GS1DATABAR_PROP_SPECS.magnification);
    const { esx } = effectiveScale(obj.props.rotation, ctx);
    return {
      magnification: clamp(min, max, Math.round(obj.props.magnification * esx)),
    };
  },

  contentSpec: (props) => (isExpanded(props as Gs1DatabarProps) ? EXPANDED_SPEC : GTIN_SPEC),

  // GS1-ness is the symbology variant, not a props.gs1 flag: expanded (6/7)
  // carries multi-AI GS1 content, sym 1-5 a bare GTIN. Carrying GS1 in lands
  // on Expanded.
  gs1Capable: true,
  gs1Active: (props) => isExpanded(props as Gs1DatabarProps),
  gs1EnterProps: { symbology: 6 },

  fdForm: (obj) => expandedForm(obj.props),

  toZPL: (obj: LabelObjectBase & { props: Gs1DatabarProps }, ctx) => {
    const p = obj.props;
    // ^BRo,s,m,sep,h[,sg]: segments must only be present for Expanded Stacked (7).
    // Including segments on sym 1–6 makes Labelary stack the symbol (wrong rendering).
    const segs = p.symbology === 7 ? `,${p.segments ?? GS1_DATABAR_DEFAULT_SEGMENTS}` : '';
    return `${fieldPos1d(obj, ctx)}^BY${p.magnification}^BR${p.rotation},${p.symbology},${p.magnification},2,${ZPL_HEIGHT_PLACEHOLDER}${segs}${fdFieldFor(fieldData(obj, ctx), ctx)}`;
  },
};
