import { z } from 'zod';
import { sourceEmbedChar } from './embedChar';

/** Common fields shared by every label object, without the typed `props`. */
export const labelObjectBaseSchema = z.object({
  id: z.string(),
  type: z.string(),
  x: z.number(),
  y: z.number(),
  // props.rotation drives orientation, so a file that omits or mangles this still opens.
  rotation: z.number().default(0).catch(0),
  /** 'FT' = field typeset (baseline), 'FO' = field origin (top-left). Defaults to 'FO'. */
  positionType: z.enum(['FO', 'FT']).optional(),
  /** ^FO/^FT z-justification (spec p.201/205): 'R' = right edge (z=1), absent
   *  = left; 'C' is an editor-only centre for 1D barcodes (no ZPL form).
   *  Graphics emit L/R via graphicAnchor; barcodes carry it un-emitted. */
  fieldJustify: z.enum(['L', 'C', 'R']).optional(),
  /** The ^FE character the source field armed its embeds with. */
  embedChar: z.string().refine(sourceEmbedChar).optional().catch(undefined),
  /** Emitted as ^FX before this field in ZPL output. Carries no print output. */
  comment: z.string().optional(),
  /** When true, blocks position/size/prop edits, drag, resize and deletion.
   *  Editor still allows selection and toggling of locked/visible/includeInExport
   *  themselves so the lock can be released. Persisted; not exported to ZPL. */
  locked: z.boolean().optional(),
  /** When false, the object is omitted from the canvas render. Distinct from
   *  includeInExport so a designer can hide reference geometry while still
   *  shipping it. Defaults to true. */
  visible: z.boolean().optional(),
  /** When false, the object is skipped during ZPL generation. Distinct from
   *  visible so a designer can preview placement without shipping. Defaults
   *  to true. */
  includeInExport: z.boolean().optional(),
  /** Optional user-supplied label. Used by groups so the layers panel and
   *  properties panel can show "Header" instead of the generic "Group".
   *  Leaves fall back to their registry label; the field is on the base
   *  so adding leaf naming would not need a schema change. */
  name: z.string().optional(),
  /** Lossless round-trip provenance: set once an imported object diverges from
   *  its source bytes, so the page overlay regenerates it instead of replaying
   *  the original segment verbatim. Absent for net-new and untouched objects.
   *  Stamped centrally by the dirtyTracking store middleware. Transient state,
   *  so a corrupt persisted value drops to undefined rather than failing the
   *  whole design-file load. */
  dirty: z.boolean().optional().catch(undefined),
  /** Prints on every label of the liner's row. Read for a top-level object only. */
  repeat: z.boolean().optional().catch(undefined),
});

export type LabelObjectBase = z.infer<typeof labelObjectBaseSchema>;

// `repeat` is left out: a patch reaches nested objects, which drop it on entry.
export type ObjectChanges = Partial<Omit<LabelObjectBase, 'id' | 'type' | 'repeat'>> & { props?: object };

/** Prop keys ZPL has no form for. No emitted byte depends on one. Neither does a footprint, which a justified field emits in its anchor. */
export const NON_EMITTING_PROP_KEYS: ReadonlySet<string> = new Set(['preSerialContent', 'itf14']);

/** Palette DISPLAY grouping only, not a barcode's dimension: `legacy` collects
 *  deprecated/rarely-supported symbologies (obsolete linear + deprecated postal
 *  like PLANET/POSTNET). The 1D/2D truth lives in BARCODE_1D_TYPES /
 *  STACKED_2D_TYPES, which emit/rotation read. */
export type ObjectGroup = 'text' | 'code-1d' | 'code-2d' | 'legacy' | 'shape';
