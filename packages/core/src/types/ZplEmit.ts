import type { Variable } from './Variable';
import type { LabelConfig } from './LabelConfig';
import type { LabelObjectBase } from './LabelObject';
import type { FdForm } from './ObjectType';
import type { HostPlaceholderPattern } from '../lib/hostPlaceholder';

/** The form each slot writes its value in, by slot number. */
export type SlotWrites = ReadonlyMap<number, FdForm>;

export interface TransformContext {
  /** Konva scaleX from the transform end. */
  sx: number;
  /** Konva scaleY from the transform end. */
  sy: number;
  /** Snaps a value to the user's grid (identity when snap is disabled). */
  snap: (n: number) => number;
  /** Konva node's intrinsic height after scale was reset. Only meaningful for stacked 2D. */
  nodeHeight: number;
  /** ^FB block resize intent: "frame" edits blockWidth/line cap, "glyph"
   *  edits font width/height. Set by the canvas (toggle + Alt override);
   *  undefined for non-block commits, which keep their default behaviour. */
  resizeMode?: "frame" | "glyph";
  /** Captured at drag start; shape varies by anchor kind (row for
   *  stacked 2D, moduleWidth for 1D barcodes). Consumers narrow on
   *  `kind` before reading the type-specific fields. */
  anchor:
    | { kind: "row"; nodeHeight: number; rowHeight: number; nodeWidth: number; moduleWidth: number }
    | { kind: "moduleWidth"; nodeWidth: number; moduleWidth: number }
    | null;
}

export interface ZplEmitContext {
  label: LabelConfig;
  /** Bound field emits `^FN{n}^FD{default}^FS`. */
  variables?: readonly Variable[];
  /** The ^FE character the fields of the page share. Absent where their data leaves none free. */
  embedChar?: string;
  /** ^FC chars; defaults `% { #`. */
  clockChars?: { date: string; time: string; tertiary: string };
  /** ^FN slots a plain ^BC single-bind must emit RAW (chip-resolved only):
   *  the slot is shared, so the Code 128 escape would corrupt co-consumers. */
  rawFdFns?: ReadonlySet<number>;
  /** ^FN slots a ^XF recall supplies: the stored format must carry no ^FD
   *  for them or the template data wins, for placed fields and ^FE embeds
   *  alike (ZD230-measured, #407; Labelary cannot referee the embed case). */
  bareFnSlots?: ReadonlySet<number>;
  /** How a slot writes its value where a plan gives it one form. */
  slotWrites?: SlotWrites;
  /** The variables, by number, that hold finished field data for a block no recall fills. */
  plainFields?: ReadonlySet<number>;
  /** A placeholder export: every variable goes out as this pattern around its name in a plain ^FD. */
  placeholderExport?: { pattern: HostPlaceholderPattern };
  /** The generator supplies printerAnchoredX here because the measuring kernel imports the registry. */
  anchoredX?: (obj: LabelObjectBase & { type: string }) => number | null;
}

/** What an emitter hands to fdFieldFor. */
export interface FieldData {
  content: string;
  /** The grammar of a text block, such as the line break of ^FB. It runs before a marker is replaced and on a bound default. */
  encode?: (text: string) => string;
  /** Runs on the final payload, as the QR switches and the GS1 escape do, so it composes with a binding. */
  transform?: (payload: string) => string;
  /** Only a type with controlChars turns a control-key marker into its byte. Elsewhere the marker stays text. */
  resolveCtrl?: boolean;
  /** The ^FE character the leaf kept from its source. */
  embedChar: string | undefined;
}

/** What field data is made of: the props of a leaf and the ^FE character it kept. */
export type FieldSource<P> = Pick<LabelObjectBase, 'embedChar'> & { props: P };

/** The prop slice HRI formatters may read. */
export interface HriFormatProps {
  /** Code 128 ^BC m: under A every byte is literal. */
  mode?: 'A';
  checkDigit?: boolean;
  msiCheckMode?: "C" | "D";
  msiHriCheck?: boolean;
}

/** Per-type HRI overrides; defaults render text below bars in raw form. */
export interface HriBehavior {
  /** HRI sits above bars (logmars, ^BS). */
  textAbove?: boolean;
  /** Firmware-reserved band in dots when the generic module-scaled line does
   *  not match it (^B4 differs above vs below). */
  zoneDots?: (moduleWidth: number, above: boolean) => number;
  /** Bar-to-text gap in dots; function form for moduleWidth dependence (^BS). */
  aboveGapDots?: number | ((moduleWidth: number) => number);
  /** Formats the content for the line. Without it the line shows the data the firmware encodes. `props` is the leaf's props bag. */
  formatHri?: (content: string, props?: HriFormatProps) => string;
  /** Start/stop marker flanking the HRI text: Code 11 triangle and Code 93
   *  square are shapes (no font glyph); Code 39 asterisk is a real glyph but
   *  rendered as a flanking node so it can be lowered to sit centered. */
  startStopGlyph?: "triangle" | "square" | "asterisk";
  /** Override the generic per-module em sizing with explicit per-module
   *  em font dots (^BS reuses the EAN OCR-B step table). */
  fontDots?: (moduleWidth: number) => number;
  /** HRI font family; default is Labelary's Font A (Vera). Function form
   *  for moduleWidth dependence (^BS follows the EAN/UPC Vera-then-OCR-B
   *  switch). */
  fontFamily?: string | ((moduleWidth: number) => string);
}
