import type { LabelObjectBase, ObjectChanges, ObjectGroup } from './LabelObject';
import type { ContentSpec } from './contentSpec';
import type { FieldData, HriBehavior, TransformContext, ZplEmitContext } from './ZplEmit';
import type { PreflightCtx, PreflightProducerResult } from './preflight';
import type { DeviceFontLabel } from './LabelConfig';
import type { PropSpecs } from './propSpec';
import type { HostPlaceholderRefusal } from '../lib/hostPlaceholder';


/** Same label slice preflight gets; lets normalizeChanges resolve the
 *  effective device font (^CF default) where it needs one. */
export interface NormalizeChangesCtx {
  label?: DeviceFontLabel;
}

export interface FdForm {
  /** Equal keys write equal bytes. */
  key: string;
  write: (payload: string) => string;
  /** The payload `write` made the data from, where the form has an inverse. */
  read?: (data: string) => string;
}

/** Domain half of a registry entry: emits ZPL, no React deps. */
export interface ObjectTypeCore<P extends object = object> {
  label: string;
  icon: string;
  /** Primary ZPL command this type emits (e.g. `^BC`, `^GB`, `^A`). Single
   *  source for the palette's power-user command icon. */
  zplCmd?: string;
  /** Per-object override of `zplCmd` for types whose command depends on props
   *  (e.g. a line emits `^GB` axis-aligned but `^GD` diagonal). Falls back to
   *  `zplCmd` when absent. */
  zplCmdFor?: (obj: LabelObjectBase & { props: P }) => string;
  group: ObjectGroup;
  defaultProps: P;
  /** Per-prop contract: the single source for type, bounds, enum and rescale. */
  propSpecs: PropSpecs<P>;
  /** Sample the canvas and the preview overlay render while the field is
   *  blank, so an unconfigured barcode keeps its true symbology footprint.
   *  Never reaches emit or print; the blank field's ^FD stays empty. */
  placeholderContent?: string;
  /** Prop overrides for sample rendering, so the sample stays encodable where
   *  the object's own props wouldn't (a forced ^BX size reverts to auto). The
   *  sample is the fallback for uncodable content, so it must never fail
   *  itself. Canvas/overlay only; never emitted. */
  sampleProps?: Partial<P>;
  /** Drop footprint: dots (editor default) or mm (spec-fixed types
   *  like Maxicode). Palette resolves against current label dpmm. */
  defaultSize:
    | { width: number; height: number }
    | { widthMm: number; heightMm: number };
  /** Dimensional truth for emit/rotation/bounds consumers: '1d' = linear bars
   *  (HRI overlay, width-from-modules transformer), 'stacked2d' = row-stacked
   *  matrix (PDF417 family). Distinct from the palette-only `group` (code49 is
   *  displayed under 2D but IS dimensionally 1d). The registry derives its
   *  BARCODE_1D_TYPES / STACKED_2D_TYPES sets from this field, so a new
   *  symbology cannot silently miss them. */
  barcodeClass?: '1d' | 'stacked2d';
  /** Height fixed by symbology spec; disables transformer height anchors. */
  heightLocked?: boolean;
  /** Symbology has no HRI in ZPL output; hides checkbox + suppresses overlay. */
  interpretationLocked?: boolean;
  /** Emits ^FD via fdFieldFor; enables bind-to-variable control. */
  bindable?: boolean;
  /** Why a host system could not fill this object's data by text, or null. */
  hostPlaceholderRefusal: (obj: LabelObjectBase & { props: P }) => HostPlaceholderRefusal | null;
  /** What toZPL hands to fdFieldFor, so a placeholder export can judge the field before it is written. Undefined where the object writes no such field. */
  fieldData: (obj: LabelObjectBase & { props: P }, ctx?: ZplEmitContext) => FieldData | undefined;
  /** Carrier offers the typed-content builder (URL/WiFi/vCard/...). Single
   *  source for cross-cutting consumers (marker-value preflight); the panels
   *  keep their own builder buttons. DataMatrix in GS1 mode carries GS1 data
   *  instead, which consumers exclude via the registry's isGs1Active. */
  typedContent?: boolean;
  /** GS1 approves the carrier for a Digital Link URI. Excluded while the carrier is in GS1 mode, as typedContent is. */
  digitalLinkCarrier?: boolean;
  /** The editor offers serial mode and the parser reads ^SN/^SF into it. Text and the free-data 1D family only. EAN and UPC opt out. */
  serialisable?: boolean;
  /** The seed the emitter writes as a serial command, undefined when it writes none. */
  serialSeedOf?: (props: P) => string | undefined;
  /** Per-symbology content charset/length rule; a function when it depends on
   *  props (GS1 mode). Drives editor input filtering and symbology-switch fit. */
  contentSpec?: ContentSpec | ((props: object) => ContentSpec | undefined);
  /** Symbology offers a GS1 mode. Lets a symbology switch carry GS1 content
   *  only to targets that can honour it. */
  gs1Capable?: boolean;
  /** Whether this object currently carries GS1 content. Default:
   *  `gs1Capable && props.gs1`; types that model GS1 differently (GS1 DataBar's
   *  expanded symbologies) override. */
  gs1Active?: (props: object) => boolean;
  /** Props patch that puts THIS type into its GS1 mode when a symbology switch
   *  carries GS1 content in. Default for `gs1Capable`: `{ gs1: true }`. */
  gs1EnterProps?: Partial<P>;
  /** Symbology can encode raw control bytes (TAB/CR/...): gates the content
   *  editor's control-key chips and the import's byte-to-chip tokenising.
   *  False/absent for fixed-charset symbologies (EAN/UPC, Code 39) and text.
   *  Each registry feeds the same constant to its emitter and clears it under GS1, so flag and chips never desync. */
  controlChars?: boolean;
  /** At ^BC m=N, control bytes reach this symbology's symbol only through its
   *  own escape form, since the firmware drops ^FH hex there. Set by the
   *  emitters that carry such an encoder. */
  ctrlNeedsOwnEscape?: boolean;
  /** 1:1 aspect-locked free resize (ellipse with lockAspect). For
   *  integer-module 2D symbologies use uniformScaleProp instead. */
  uniformScale?: boolean | ((props: P) => boolean);
  /** Integer-module 2D symbology (QR/Aztec/DataMatrix): the prop a resize
   *  snaps and commits. Implies uniformScale. */
  uniformScaleProp?: keyof P & string;
  /** Linear symbology whose module axis is not `moduleWidth`: the prop the width drag snaps and commits.
   *  With `heightLocked` it also says the bar height is module-proportional, see heightFollowsModule. */
  moduleWidthProp?: keyof P & string;
  /** Row-stacked 1D (^B4): the height prop holds ONE row, so the reflow
   *  converts through stackExtentDots. Absent = the prop IS the extent. */
  barStack?: (
    start: { rowHeight: number; nodeHeight: number },
    props: P,
  ) => { rows: number; gapDots: number };
  toZPL: (obj: LabelObjectBase & { props: P }, ctx?: ZplEmitContext) => string;
  /** How the type writes this object's field data where it reshapes it. Undefined where the data goes out as it is. */
  fdForm?: (obj: LabelObjectBase & { props: P }) => FdForm | undefined;
  /** The form the printer applies to data a ^FE embed merges into this object's field. */
  embedForm?: (obj: LabelObjectBase & { props: P }) => FdForm | undefined;
  /** Props that constrain each other (^B4 ties the height to the module
   *  grid), independent of which edit arrived: batch paths call it directly. */
  constrainProps?: (props: P) => Partial<P>;
  /** Pure hook for type-specific clamp/invariant on incoming changes. */
  normalizeChanges?: (
    obj: LabelObjectBase & { props: P },
    changes: ObjectChanges,
    ctx?: NormalizeChangesCtx,
  ) => ObjectChanges;
  /** Pure hook: maps Konva Transformer scale to prop changes on transform end. */
  commitTransform?: (
    obj: LabelObjectBase & { props: P },
    ctx: TransformContext,
  ) => Partial<P>;
  /** Only for 1D barcodes with an HRI overlay; see {@link HriBehavior}. */
  hri?: HriBehavior;
  /** The data the firmware encodes from the field content. */
  firmwareData?: (content: string) => string;
  /** Pure per-type preflight checks the geometry pass can't see (e.g. block
   *  text too narrow to print, barcode module too small to scan). Returns
   *  findings without objectId/severity; computePreflight stamps both. */
  preflight?: (
    obj: LabelObjectBase & { props: P },
    ctx: PreflightCtx,
  ) => PreflightProducerResult[];
  /** Checks the object as it prints, its content resolved to the value that prints. */
  valuePreflight?: (
    printed: LabelObjectBase & { props: P },
    ctx: Pick<PreflightCtx, "label">,
  ) => PreflightProducerResult[];
  /** Only for barcodes. The modules the symbology needs clear between its bars and the label edge.
   *  A function when only a mode of the type has the rule. */
  quietZoneModules?: number | ((props: P) => number | undefined);
  /** Only for graphics. The footprint the ^FO/^FT anchors. */
  anchorBox?: (obj: LabelObjectBase & { props: P }) => { x: number; y: number; width: number; height: number };
}

// The UI half (ObjectTypeUi, ObjectPanelsMap) lives in registry/panelTypes.ts:
// this file anchors the React-free domain type graph (registry-isolation.test
// tripwires the boundary).
