import { code128Mode, planCode128Fd } from '../lib/code128Plan';
import type { FdForm, ObjectTypeCore } from '../types/ObjectType';
import { hasTemplateMarkers } from '../lib/fnTemplate';
import { hasClockMarkers } from '../lib/fcTemplate';
import type { HostPlaceholderPattern } from '../lib/hostPlaceholder';
import { gs1CarrierFor, planGs1Fd } from '../lib/gs1Plan';
import type { LeafObject, LeafType, ObjectRegistryMap } from './leafObject';
import { resolveContentSpec, type ContentSpec } from './contentSpec';
import type { ClockResolveCtx, CtrlParity } from '../lib/markerResolve';
import { lacksClockChars, lacksEmbedChar, withChipPass } from './zplHelpers';
import type { LabelConfig } from '../types/LabelConfig';
import type { Variable } from '../types/Variable';
import { rotatedQrGraphic } from '../lib/qrGraphic';

export type { LeafObject, LeafType } from './leafObject';

import { text } from './text';
import { isGs1Active } from './gs1Active';
import { code128 } from './code128';
import { code39 } from './code39';
import { ean13 } from './ean13';
import { qrcode } from './qrcode';
import { datamatrix } from './datamatrix';
import { box } from './box';
import { ellipse } from './ellipse';
import { line } from './line';
import { image } from './image';
import { upca } from './upca';
import { ean8 } from './ean8';
import { upce } from './upce';
import { interleaved2of5 } from './interleaved2of5';
import { code93 } from './code93';
import { pdf417 } from './pdf417';
import { code11 } from './code11';
import { industrial2of5 } from './industrial2of5';
import { standard2of5 } from './standard2of5';
import { codabar } from './codabar';
import { logmars } from './logmars';
import { msi } from './msi';
import { plessey } from './plessey';
import { databarTemplateFd, gs1databar, type Gs1DatabarProps } from './gs1databar';
import { planet } from './planet';
import { postal } from './postal';
import { aztec } from './aztec';
import { micropdf417 } from './micropdf417';
import { codablock } from './codablock';
import { upcEanExtension } from './upcEanExtension';
import { code49 } from './code49';
import { maxicode } from './maxicode';
import { tlc39 } from './tlc39';
import { symbol } from './symbol';
import { rowSerialProps } from './serialField';

// Graphic shape primitives (no `props.rotation`): box/ellipse/line. They
// quarter-turn via geometry (w/h swap, or a line's angle), unlike image which
// shares `group: 'shape'` but cannot turn. Shared by single-object rotation,
// tidy classification and multi-resize scaling (content types move only).
// `satisfies` catches a typo/rename; the Set stays string-keyed so
// `.has(obj.type)` (a string) type-checks.
export const SHAPE_PRIMITIVE_TYPES: ReadonlySet<string> = new Set(
  ['box', 'ellipse', 'line'] as const satisfies readonly LeafType[],
);

// satisfies = exhaustiveness check; export type stays permissive.
const _ObjectRegistry = {
  // text
  text,
  symbol,
  // code-1d (modern, frequency order)
  code128,
  ean13,
  upca,
  code39,
  interleaved2of5,
  gs1databar,
  ean8,
  upce,
  upcEanExtension,
  code93,
  // code-2d (frequency order)
  qrcode,
  datamatrix,
  pdf417,
  aztec,
  maxicode,
  micropdf417,
  codablock,
  // legacy (palette bottom): still-used first, oldest/rarest last
  codabar,
  logmars,
  code49,
  tlc39,
  postal,
  planet,
  code11,
  msi,
  standard2of5,
  industrial2of5,
  plessey,
  // shape
  box,
  ellipse,
  line,
  image,
} satisfies ObjectRegistryMap;

/** Per-type Core entries. Literal-key access catches typos; use
 *  {@link getEntry} for dynamic `LabelObject['type']` lookups. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const ObjectRegistry: Record<LeafType, ObjectTypeCore<any>> = _ObjectRegistry;

/** Dimensional truth for emit/rotation/bounds consumers, derived from each
 *  entry's `barcodeClass`: a symbology missing here would silently lose
 *  HRI/transformer/bounds behaviour, so membership is never hand-maintained
 *  and is pinned by registry-isolation.test. */
export const BARCODE_1D_TYPES: ReadonlySet<string> = new Set(
  (Object.keys(ObjectRegistry) as LeafType[]).filter((t) => ObjectRegistry[t].barcodeClass === '1d'),
);

/** Graphic types whose ^FO/^FT origin comes from their `anchorBox`. */
export const GRAPHIC_ANCHOR_TYPES: ReadonlySet<string> = new Set(
  (Object.keys(ObjectRegistry) as LeafType[]).filter((t) => ObjectRegistry[t].anchorBox !== undefined),
);

/** True when the symbology ties its locked height to the module, so a width drag moves the height as well. */
export const heightFollowsModule = (entry: (typeof ObjectRegistry)[LeafType] | undefined): boolean =>
  !!entry?.heightLocked && entry.moduleWidthProp !== undefined;

export const STACKED_2D_TYPES: ReadonlySet<string> = new Set(
  (Object.keys(ObjectRegistry) as LeafType[]).filter((t) => ObjectRegistry[t].barcodeClass === 'stacked2d'),
);

/** True when this type's emitter serializes fieldJustify (graphicAnchor for
 *  graphics, the z echo for the rest, the gated printerAnchoredX for 1D).
 *  Over-broad for gated 1D by design: precisely judging the R+N transition
 *  here would duplicate emit logic, and over-stamping only regenerates bytes. */
export function emitsFieldJustify(type: string, emit1dZJustify = false): boolean {
  return emit1dZJustify || !BARCODE_1D_TYPES.has(type);
}

/** The ^BY name is the default, and the registry invariant pins it for every 1D type. */
export function moduleWidthPropOf(type: string): string {
  return getEntry(type)?.moduleWidthProp ?? "moduleWidth";
}

/** Dynamic LabelObject['type'] lookup, hasOwn-gated so "constructor"/"toString" cannot masquerade as a type. */
export function getEntry(type: string): (typeof ObjectRegistry)[LeafType] | undefined {
  if (!Object.hasOwn(ObjectRegistry, type)) return undefined;
  return (ObjectRegistry as Record<string, (typeof ObjectRegistry)[LeafType] | undefined>)[type];
}

export { isGs1Active };

/** The leaf's ^FD grammar is the plain Code 128 escape: a ctrl-capable type at ^BC m=N. */
export function usesPlainCode128Escape(
  entry: (typeof ObjectRegistry)[LeafType] | undefined,
  props: object | undefined,
): boolean {
  return entry?.ctrlNeedsOwnEscape === true && code128Mode(props) === "N";
}

/** A template's payload as its field emits it, for the embed pick of a page. The pick must see every character the wire grammar adds. */
export function emittedTemplatePayload(leaf: { type: string; props?: object }, content: string, variables: readonly Variable[]): string {
  if (usesPlainCode128Escape(getEntry(leaf.type), leaf.props)) return planCode128Fd(content, 'template').fd;
  return leaf.type === 'gs1databar' ? databarTemplateFd({ ...(leaf.props as Gs1DatabarProps), content }, variables) : content;
}

/** Static GS1 content that ships unparsed: owns the gs1ContentUnparsed
 *  warning, and the canvas suppresses renderFailed on the same predicate.
 *  Template content is owned by markerValueFindings. */
export function gs1StaticUnparsed(type: string, props: object, content: string): boolean {
  const carrier = gs1CarrierFor(type);
  return carrier !== null
    && isGs1Active(getEntry(type), props)
    && !hasTemplateMarkers(content)
    && planGs1Fd(content, carrier).losses.length > 0;
}

/** Emitter parity for control-key chips: they resolve to bytes only on a
 *  `controlChars` type outside GS1 mode. Callers pass this into the binding
 *  resolvers (variableBinding sits in the registry's init chain and must not
 *  resolve GS1 activity itself). */
export function objectResolvesCtrl(obj: { type: string; props?: object }): boolean {
  const entry = getEntry(obj.type);
  return entry?.controlChars === true && !isGs1Active(entry, obj.props);
}

/** The start value of a counter whose type offers one, as the emitter writes it.
 *  Written back as content it comes out the same, as only a type that offers no counter reshapes its seed. */
function rowSeedOf(leaf: LeafObject): string | undefined {
  const entry = getEntry(leaf.type);
  return entry?.serialisable === true ? entry.serialSeedOf?.(leaf.props) : undefined;
}

/** The props of a leaf on one label of a row, a counter counting on from the first label. */
export function propsOnRow(leaf: LeafObject, labelIndex: number, labelCount: number): LeafObject["props"] {
  return rowSerialProps(leaf.props, rowSeedOf(leaf), labelIndex, labelCount);
}

/** Whether the data of a mixed field leaves it no character to arm ^FE with, so its markers print as typed. */
export function embedsUnarmed(leaf: LeafObject, variables: readonly Variable[]): boolean {
  const content = (leaf.props as { content?: unknown }).content;
  if (typeof content !== "string" || !hasTemplateMarkers(content)) return false;
  const judged = unarmedOf.get(leaf);
  if (judged?.variables === variables) return judged.unarmed;
  // Field data reads the label for the clock of a rotated QR code alone.
  const data = getEntry(leaf.type)?.fieldData(leaf as never, { label: {} as LabelConfig, variables });
  const unarmed = data !== undefined && lacksEmbedChar(data, variables);
  unarmedOf.set(leaf, { variables, unarmed });
  return unarmed;
}

/** The value findings ask every leaf several times, and each answer recomputes the field data of the leaf. */
const unarmedOf = new WeakMap<LeafObject, { variables: readonly Variable[]; unarmed: boolean }>();

/** Whether the data of a field leaves a clock no ^FC character, so its clock markers print as typed. */
export function clocksUnarmed(leaf: LeafObject, variables: readonly Variable[], pattern?: HostPlaceholderPattern): boolean {
  const content = (leaf.props as { content?: unknown }).content;
  if (typeof content !== "string" || !hasClockMarkers(content)) return false;
  const data = getEntry(leaf.type)?.fieldData(leaf as never, { label: {} as LabelConfig, variables });
  return data !== undefined && lacksClockChars(data, pattern);
}

/** Whether the leaf writes its content as field data. A counter sends its seed with ^SN or ^SF, and a rotated QR code is drawn as a graphic. */
export function writesField(leaf: LeafObject, variables: readonly Variable[], clock?: ClockResolveCtx): boolean {
  return getEntry(leaf.type)?.serialSeedOf?.(leaf.props) === undefined && !rotatedQrGraphic(leaf, variables, clock);
}

/** Whether the leaf takes a slot for a variable it names. A mixed field that finds no ^FE character takes one only through the bytes of its source. */
export function takesSlot(leaf: LeafObject, variables: readonly Variable[], clock?: ClockResolveCtx): boolean {
  return writesField(leaf, variables, clock) && (leaf.embedChar !== undefined || !embedsUnarmed(leaf, variables));
}

export const RAW_FORM = "raw";

const withChips = (key: string): string => `ctrl+${key}`;

export const BYTES_FORM = withChips(RAW_FORM);

export const RAW_FD_FORM: FdForm = { key: RAW_FORM, write: (payload) => payload };
const BYTES: FdForm = { key: BYTES_FORM, write: withChipPass() };

/** The form a lone bind of this leaf writes into its slot, the one fdFieldFor writes. */
export function loneBindForm(obj: LeafObject): FdForm {
  const own = getEntry(obj.type)?.fdForm?.(obj);
  if (objectResolvesCtrl(obj)) return { key: withChips(own?.key ?? RAW_FORM), write: withChipPass(own?.write) };
  return own ?? RAW_FD_FORM;
}

/** The form a ^FE embed of this leaf reads its slot in, the one its field applies to merged data.
 *  A type that keeps control bytes reads the bytes form where `loneKeys` holds it, and the raw form otherwise. */
export function embedForm(obj: LeafObject, loneKeys: ReadonlySet<string>): FdForm {
  const own = getEntry(obj.type)?.embedForm?.(obj);
  if (own) return own;
  return ctrlParityFor(obj) === "byte" && loneKeys.has(BYTES_FORM) ? BYTES : RAW_FD_FORM;
}

/** {@link objectResolvesCtrl} refined by how the byte survives to the symbol,
 *  so a preview renders what the firmware prints (see {@link CtrlParity}). */
export function ctrlParityFor(obj: { type: string; props?: object }): CtrlParity {
  if (!objectResolvesCtrl(obj)) return "literal";
  return usesPlainCode128Escape(getEntry(obj.type), obj.props) ? "byteOutsideTemplate" : "byte";
}

/** The leaf with the content its emitter sends. */
export function asEmitted<T extends { type: string; props?: object }>(obj: T): T {
  const props = obj.props as { content?: unknown } | undefined;
  if (typeof props?.content !== "string") return obj;
  const seed = getEntry(obj.type)?.serialSeedOf?.(props);
  return seed === undefined || seed === props.content ? obj : { ...obj, props: { ...props, content: seed } };
}

/** The object's effective content spec: its entry's rule resolved against props. */
export function specForObject(obj: { type: string; props?: object }): ContentSpec | undefined {
  return resolveContentSpec(getEntry(obj.type)?.contentSpec, obj.props ?? {});
}
