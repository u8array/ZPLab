import type { PropSpecs } from '../types/propSpec';
import type { LabelObjectBase, ObjectGroup } from '../types/LabelObject';
import type { FdForm, ObjectTypeCore } from '../types/ObjectType';
import type { FieldData, HriBehavior, ZplEmitContext } from '../types/ZplEmit';
import { fieldPos1d, fdFieldFor, fillsOneSlot } from './zplHelpers';
import { serialFieldData, serialSeed, type SerialMode } from './serialField';
import { commitBarcodeWidthHeightTransform, moduleWidthSpec } from './transformHelpers';
import { hasTemplateMarkers } from '../lib/fnTemplate';
import { moduleTooSmallPreflight } from '../lib/barcodeScannability';
import { classifyField } from '../lib/variableField';
import { isLoneMarker } from '../types/Variable';
import { code128Mode, planCode128Fd } from '../lib/code128Plan';
import { resolveControlMarkers } from '../types/controlKey';
import { parseGs1ToSegments, segmentsToZplFd } from '../lib/gs1';
import { planGs1Fd } from '../lib/gs1Plan';
import { GS1_CONTENT_SPEC } from './gs1FieldSpec';
import type { ContentSpec } from '../types/contentSpec';
import { ROTATION_SPEC, type ZplRotation } from './rotation';
import { isGs1Active } from './gs1Active';

export interface Barcode1DProps {
  content: string;
  height: number;
  moduleWidth: number;
  printInterpretation: boolean;
  /** HRI above the bars (ZPL g-param) instead of below; default false. */
  printInterpretationAbove?: boolean;
  checkDigit: boolean;
  rotation: ZplRotation;
  serial?: SerialMode;
  /** Template snapshot from before serial mode replaced `content` with the
   *  seed; consumed by the serial-off restore. Never emitted. */
  preSerialContent?: string;
}

export interface Barcode1DCoreConfig<P extends Barcode1DProps = Barcode1DProps> {
  label: string;
  icon: string;
  /** See {@link ObjectTypeCore.placeholderContent}. New objects start blank. */
  placeholderContent: string;
  /** Build the ZPL barcode command (e.g. `^BUN,100,Y,N,N`). */
  zplCommand: (p: P) => string;
  /** {@link BARCODE_1D_PROP_SPECS}, extended by a symbology with props of its own. */
  propSpecs: PropSpecs<P>;
  group: ObjectGroup;
  /**
   * Explicit wide-to-narrow ratio for the ^BY command.
   * ZPL defaults to 3.0, but some barcode standards (MSI, Plessey) define a
   * fixed 2:1 ratio, which bwip-js also hardcodes internally. Setting byRatio
   * here ensures Labelary uses the same ratio as the canvas rendering.
   */
  byRatio?: number;
  /** See {@link ObjectTypeCore.heightLocked}. */
  heightLocked?: boolean;
  /** See {@link ObjectTypeCore.interpretationLocked}. */
  interpretationLocked?: boolean;
  /** See {@link HriBehavior}. */
  hri?: HriBehavior;
  /** See {@link ObjectTypeCore.firmwareData}. */
  firmwareData?: (content: string) => string;
  /** See {@link ObjectTypeCore.valuePreflight}. */
  valuePreflight?: ObjectTypeCore<P>['valuePreflight'];
  /** See {@link ObjectTypeCore.quietZoneModules}. */
  quietZoneModules?: ObjectTypeCore<P>['quietZoneModules'];
  /** Transform stored content into the ^FD payload (e.g. UPC-E prepends
   *  the number-system digit the spec requires). Default: identity. */
  fdContent?: (content: string) => string;
  /** Default true. EAN/UPC set false: their fixed-length check digit (which our
   *  content may already include) would be corrupted by ^SN/^SF incrementing. */
  serialisable?: boolean;
  /** Symbology offers a GS1 mode (Code 128 → GS1-128); `zplCommand` must emit
   *  the mode flag when `props.gs1` is set. */
  gs1Capable?: boolean;
  /** See {@link ObjectTypeCore.contentSpec}; static half, GS1 mode is derived. */
  contentSpec?: ContentSpec;
  /** See {@link ObjectTypeCore.controlChars}. */
  controlChars?: boolean;
  /** Encode a resolved literal payload that carries control bytes into the
   *  symbology's own escape form, see code128Subset. Null falls back to the
   *  ^FH emit. */
  ctrlFdEncode?: (payload: string) => string | null;
  /** Escape the characters the symbology's own ^FD grammar would swallow
   *  (Code 128 reads `>` as an invocation code). Applied to every non-GS1
   *  payload, including a template's literal text. */
  fdPlainEscape?: (payload: string) => string;
}

const gs1ModeDFd = (s: string): string => planGs1Fd(s, 'code128').fd;

export const BARCODE_1D_PROP_SPECS: PropSpecs<Barcode1DProps> = {
  content: { type: 'string' },
  height: { type: 'number', scale: 'dots' },
  moduleWidth: moduleWidthSpec(),
  printInterpretation: { type: 'boolean' },
  printInterpretationAbove: { type: 'boolean' },
  checkDigit: { type: 'boolean' },
  rotation: ROTATION_SPEC,
  serial: { type: 'object' },
  preSerialContent: { type: 'string' },
};

export function createBarcode1DCore<P extends Barcode1DProps = Barcode1DProps>(
  config: Barcode1DCoreConfig<P>,
): ObjectTypeCore<P> {
  const gs1On = (p: object) => isGs1Active(config, p);
  const defaultProps = {
    content: '',
    height: 100,
    moduleWidth: 2,
    printInterpretation: !config.interpretationLocked,
    printInterpretationAbove: false,
    checkDigit: false,
    rotation: 'N',
  } satisfies Barcode1DProps as P;
  // The `^Bx` prefix comes from the zplCommand the generator uses, so the palette icon and the form key share it.
  const zplCmd = config.zplCommand(defaultProps).match(/^\^[A-Z0-9]{2}/)?.[0];
  // Obj-aware ^FD form for literal/single-bind payloads, shared by toZPL
  // and the batch override. Templates skip the content transform (it would
  // mangle #n# references); GS1 templates pre-map at segment level in toZPL.
  const fdFormFor =
    config.fdContent || config.gs1Capable || config.fdPlainEscape
      ? (obj: LabelObjectBase & { props: P }, ctx?: ZplEmitContext): FdForm | undefined => {
          const gs1 = gs1On(obj.props);
          // GS1 mode brings its own escaping, and m=A reads the payload literally.
          const escape = code128Mode(obj.props) === 'N' ? config.fdPlainEscape : undefined;
          // A lone marker (single-bind) still transforms its default/CSV value;
          // only a real template is skipped. Ctrl-capable types resolve chips
          // first: chips-only is non-template there.
          const isTemplate =
            hasTemplateMarkers(
              config.controlChars === true
                ? resolveControlMarkers(obj.props.content)
                : obj.props.content,
            ) && !fillsOneSlot(obj.props.content, ctx);
          const base: FdForm | undefined = isTemplate
            ? undefined
            : gs1 ? { key: 'gs1', write: gs1ModeDFd } : config.fdContent && { key: 'content', write: config.fdContent };
          // The plain grammar encodes a control byte in its invocation form. Any other m leaves it to ^FH,
          // and so does a template, as ^FE tokens cannot survive inside the invocation form.
          const wire: FdForm | undefined = !isTemplate && config.controlChars === true && !gs1 && escape && config.ctrlFdEncode
            ? { key: 'whole', write: (s) => planCode128Fd(s, 'whole').fd }
            : escape && { key: 'escape', write: escape };
          const steps = [base, wire].filter((step) => step !== undefined);
          if (steps.length === 0) return undefined;
          return {
            key: `${zplCmd}:${steps.map((step) => step.key).join('+')}`,
            write: (s) => steps.reduce((fd, step) => step.write(fd), s),
          };
        }
      : undefined;

  // GS1 excluded (legacy models may carry both flags): the alnum seed
  // filter would eat the >8 FNC1 and merge AI values. Serial seeds skip
  // fdPlainEscape (an injected `>0` would leave a stray 0 in the ^SF
  // mask) and a template seed skips the base transform too.
  const serialSeedOf = (p: P): string | undefined => {
    if (!p.serial || gs1On(p)) return undefined;
    const base = hasTemplateMarkers(p.content) && !isLoneMarker(p.content) ? undefined : config.fdContent;
    return serialSeed(base?.(p.content) ?? p.content);
  };

  // The ^FD of a field that is no counter. A counter writes its seed through ^SN/^SF instead.
  const fieldData = (obj: LabelObjectBase & { props: P }, ctx?: ZplEmitContext): FieldData => {
    const p = obj.props;
    const gs1 = gs1On(p);
    // GS1 TEMPLATE payload: pre-map to the mode-D ^FD form at SEGMENT level
    // BEFORE ^FE embed expansion (the post-embed transform would mangle the
    // #n# references). Unparseable content falls back to raw emit; marker
    // VALUES are escaped at their ^FN declaration (gs1ModeDExclusiveFns).
    let content = p.content;
    let fdTransformOnce = fdFormFor?.(obj, ctx)?.write;
    // Shared-slot single-bind: one ^FN value serves several field types, so
    // the Code 128 escape would corrupt the co-consumers; emit raw like
    // mode-D does (preflight warns on the value instead).
    const plainEscape = code128Mode(p) === 'N' ? config.fdPlainEscape : undefined;
    if (plainEscape && ctx?.rawFdFns && ctx.variables
        && fillsOneSlot(content, ctx)) {
      const cls = classifyField(content, ctx.variables);
      if (cls.kind === 'single' && ctx.rawFdFns.has(cls.variable.fnNumber)) {
        fdTransformOnce = (s: string) => planCode128Fd(s, 'sharedRaw').fd;
      }
    }
    // Template payload: escape literal spans BEFORE ^FE/^FC tokenization. A
    // clock char may be '=' or '<', so a post-token escape would read a
    // literal `>` next to a token as an invocation and skip the `>0`.
    // Chips-only payloads stay raw for fdFormFor's invocation plan;
    // marker BODIES stay raw too (names may carry >/^/~).
    if (plainEscape && !fillsOneSlot(content, ctx)
        && hasTemplateMarkers(resolveControlMarkers(content))) {
      content = planCode128Fd(content, 'template').fd;
      fdTransformOnce = undefined;
    }
    if (gs1 && hasTemplateMarkers(content) && !fillsOneSlot(content, ctx)) {
      const segs = ctx?.variables ? parseGs1ToSegments(content, ctx.variables) : null;
      // Already the ^FD form; a second transform would double the >0 escapes.
      if (segs && segs.length > 0) {
        content = segmentsToZplFd(segs);
        fdTransformOnce = undefined;
      }
    }
    // Chips resolve only outside GS1 mode (a raw byte would corrupt
    // the element-string payload).
    return { content, transform: fdTransformOnce, resolveCtrl: config.controlChars === true && !gs1, embedChar: obj.embedChar };
  };

  return {
    label: config.label,
    icon: config.icon,
    zplCmd,
    group: config.group,
    barcodeClass: '1d',
    bindable: true,
    // Around a variable, ZPLab writes the >8, the >0 escape and the GTIN completion of GS1 data.
    hostPlaceholderRefusal: (obj) =>
      serialSeedOf(obj.props) !== undefined ? 'serial'
        : gs1On(obj.props) ? (isLoneMarker(obj.props.content) ? null : 'gs1Partial')
        : config.fdContent ? 'reshapedData' : null,
    fieldData: (obj, ctx) => (serialSeedOf(obj.props) !== undefined ? undefined : fieldData(obj, ctx)),
    // EAN/UPC opt out (fixed-length check digit); every other 1D serializes cleanly.
    serialisable: config.serialisable ?? true,
    serialSeedOf,
    propSpecs: config.propSpecs,
    defaultProps,
    placeholderContent: config.placeholderContent,
    defaultSize: { width: 300, height: 120 },
    heightLocked: config.heightLocked,
    interpretationLocked: config.interpretationLocked,
    hri: config.hri,
    firmwareData: config.firmwareData,
    // GS1 mode swaps in the shared GS1 element-string spec; the static half
    // stays the symbology's own rule.
    contentSpec: config.gs1Capable
      ? (props) => (gs1On(props) ? GS1_CONTENT_SPEC : config.contentSpec)
      : config.contentSpec,
    gs1Capable: config.gs1Capable,
    controlChars: config.controlChars,
    ctrlNeedsOwnEscape: config.ctrlFdEncode !== undefined,

    preflight: moduleTooSmallPreflight<P>('moduleWidth'),
    valuePreflight: config.valuePreflight,
    quietZoneModules: config.quietZoneModules,

    // heightLocked symbologies disable the transformer entirely; others scale
    // bar height with sy and module width with sx (clamped in the helper).
    commitTransform: config.heightLocked
      ? undefined
      : (obj, ctx) => commitBarcodeWidthHeightTransform(obj, ctx, config.propSpecs),

    // e.g. UPC-E compaction; shared with the CSV batch override so a per-row
    // value is compacted the same way as the single-format default. A template
    // field keeps only the plain escape (see fdFormFor; GS1 templates are
    // handled by toZPL's segment-level ^FD pre-map instead).
    fdForm: fdFormFor,

    toZPL: (obj, ctx) => {
      // g (HRI above) is only valid when f (interpretation) is on, and
      // interpretationLocked symbologies (e.g. ^BR) have no HRI in ZPL at all.
      // Normalize both so a stale/legacy prop never emits an out-of-spec flag.
      const printInterpretation =
        !config.interpretationLocked && obj.props.printInterpretation;
      const p = {
        ...obj.props,
        printInterpretation,
        printInterpretationAbove:
          printInterpretation && obj.props.printInterpretationAbove,
      };
      const byCmd = config.byRatio !== undefined
        ? `^BY${p.moduleWidth},${config.byRatio}`
        : `^BY${p.moduleWidth}`;
      // Serial mode: the seed is wrapped by ^SN/^SF. It still runs through the
      // symbology's fdContent transform (e.g. UPC-E's number-system prefix) so a
      // serialized barcode emits the same payload shape as a non-serial one.
      const seed = serialSeedOf(p);
      return [
        fieldPos1d(obj, ctx),
        // In-span after the field opener, see qrcode.
        byCmd,
        config.zplCommand(p),
        seed !== undefined && p.serial ? serialFieldData(seed, p.serial) : fdFieldFor(fieldData(obj, ctx), ctx),
      ].filter(Boolean).join('');
    },
  };
}
