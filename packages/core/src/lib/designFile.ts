import { z } from "zod";
import { isHostCommandLine } from "./hostCommands";
import { DEFAULT_FONT_DEVICE, storedFormatPathSchema } from "./storagePath";
import { JM_DENSITY_VALUES, STORED_FORMAT_DELIVERIES, STORED_FORMAT_SLOT_LAYOUTS, labelConfigSchema, sanitizeRfidEpc, type JmDensity, type LabelConfig, type StoredFormatDelivery, type StoredFormatSlots } from "../types/LabelConfig";
import { labelObjectBaseSchema } from "../types/LabelObject";
import { designIdSchema } from "./repeatCopyId";
import { LABEL_MARK, unmarkedString } from "../types/LabelMark";
import {
  variableSchema,
  columnMappingSchema,
  markerRe,
  type Variable,
  type ColumnMapping,
} from "../types/Variable";
import { dbSourceRefSchema, type DbSourceRef } from "../types/DataSource";
import type { LabelObject } from "../types/Group";
import { getAllLeaves, pageHostCommands, withoutRepeat } from "../types/Group";
import { blockOverlaySchema, overlayText, type BlockOverlay, type FieldSlots, type OverlaySegment } from "./zplOverlay/overlay";
import { parseZPL } from "./zplParser";
import { reconstructLegacyBlockHeads, storedFormatPathOf } from "./zplHeadScan";
import { visitLeavesInPages, foldSerialLeaf, fixTlc39SlotsLeaf, bindSingleMarkerLeaf, migrateGs1DatabarLeaf, safeUniqueNameById } from "./objectTree";
import { sanitiseLoadedVariables } from "./loadedVariables";
import { getObjectStringContent } from "./variableBinding";
import { insertReverseBackingBoxes, pageNeedsReverseBacking } from "./reverseBacking";
import { ok, err } from "./result";
import { schemaIssues } from "./schemaIssues";
import { getEntry } from "../registry";
import { propDomainIssue, truncateIntegerProps, type PropSpec } from "../types/propSpec";

/** Bump when an older app could not read the persisted shape, with a hop in the migration chain
 *  of `parseDesignFile`. The persist middleware in `labelStore` versions localStorage on its own. */
export const CURRENT_DESIGN_SCHEMA_VERSION = 6;

export type DesignFileError = "parse_error" | "invalid_schema" | "fn_slots_exhausted";

export interface DesignFileFailure {
  ok: false;
  error: DesignFileError;
  /** From schemaIssues. Only a schema failure carries them. */
  issues?: string[];
}

export type DesignFileResult = { ok: true; value: DesignFile } | DesignFileFailure;

export interface DesignFilePage { objects: LabelObject[]; overlay?: BlockOverlay; jmDensity?: JmDensity; storedFormatPath?: string; storedFormatDelivery?: StoredFormatDelivery; storedFormatSlots?: StoredFormatSlots; hostCommands?: readonly string[] }
export interface DesignFile {
  label: LabelConfig;
  pages: DesignFilePage[];
  variables: Variable[];
  /** Optional: present only when the user has loaded a dataset and set
   *  up a mapping for the current design. Round-trips with the design;
   *  rows themselves are session-only and not part of the save. On disk
   *  the key stays `csvMapping` (pre-rename files keep loading). */
  columnMapping: ColumnMapping | null;
  /** Optional pointer to the database the rows came from, so a reopened
   *  design can offer a one-click re-fetch. */
  dataSource: DbSourceRef | null;
}

// A copy is told from a design object by its id, so a file whose object reads as a copy is refused.
const designObjectSchema = labelObjectBaseSchema.extend({ id: designIdSchema });

// A variable id of another label of a row is refused, its name is repaired on load.
const designVariableSchema = variableSchema.extend({
  id: unmarkedString(`A variable id must not end in ${LABEL_MARK} and a number, which names the variable of another label on a row.`),
});

// Two distinct shapes share the base fields:
//   * leaves carry `props` and have no `children`,
//   * groups carry `children` and have no `props` (their `type` is 'group').
// Split into separate schemas so a leaf missing its `props` or a group
// missing its `children` fails validation. `groupSchema` is wrapped in
// z.lazy so the recursion through `labelObjectSchema` resolves.
const leafSchema = designObjectSchema.extend({
  type: z.string().refine((t) => t !== 'group', {
    message: "Leaf objects cannot have type 'group'",
  }),
  props: z.record(z.string(), z.unknown()),
});

const groupSchema: z.ZodType<unknown> = z.lazy(() =>
  designObjectSchema.extend({
    type: z.literal('group'),
    children: z.array(labelObjectSchema).transform((children) => children.map((c) => withoutRepeat(c as LabelObject))),
  }),
);

const labelObjectSchema: z.ZodType<unknown> = z.union([groupSchema, leafSchema]);

// A persisted overlay that fails its invariant drops to undefined (the page
// regenerates) rather than failing the whole design load.
const pageSchema = z.object({
  objects: z.array(labelObjectSchema),
  overlay: blockOverlaySchema.optional().catch(undefined),
  jmDensity: z.enum(JM_DENSITY_VALUES).optional(),
  storedFormatPath: storedFormatPathSchema().optional(),
  storedFormatDelivery: z.enum(STORED_FORMAT_DELIVERIES).optional(),
  storedFormatSlots: z.enum(STORED_FORMAT_SLOT_LAYOUTS).optional(),
  hostCommands: z.array(z.string()).optional().transform((lines) => pageHostCommands({ hostCommands: lines?.filter(isHostCommandLine) })),
});

/** The page keys the file persists, for the tripwire that keeps every page field accounted for. */
export const DESIGN_FILE_PAGE_KEYS = Object.keys(pageSchema.shape) as readonly (keyof typeof pageSchema.shape)[];

const designFileSchema = z.object({
  // v3 predates ^JM: it loads through the legacy JM reconstruction. v4 carries
  // the persisted density fields; both are read, anything else is rejected.
  // v5: tlc39 props remapped to the real ^BT slots (microPdfModuleWidth /
  // microPdfRowHeight semantics, wideRatio; microPdfRows gone).
  schemaVersion: z.literal([3, 4, 5, 6]),
  label: labelConfigSchema,
  pages: z.array(pageSchema),
  variables: z.array(designVariableSchema).optional(),
  csvMapping: columnMappingSchema.optional(),
  // Comfort metadata only: a malformed pointer drops instead of rejecting
  // the whole design (same policy as a broken overlay).
  dataSource: dbSourceRefSchema.optional().catch(undefined),
});

// A string outside its set would reach a parameter slot as written (^A090). One without a default is dropped.
function conformProps(leaf: { type?: unknown; props?: unknown }): void {
  const entry = typeof leaf.type === "string" ? getEntry(leaf.type) : undefined;
  const props = leaf.props;
  if (!entry || !props || typeof props !== "object" || Array.isArray(props)) return;
  const specs = entry.propSpecs as Record<string, PropSpec>;
  const defaults = entry.defaultProps as Record<string, unknown>;
  const conformed = Object.fromEntries(
    Object.entries(props as Record<string, unknown>)
      .map(([key, value]) => {
        const spec = Object.hasOwn(specs, key) ? specs[key] : undefined;
        const off = spec?.type === "string" && typeof value === "string" && propDomainIssue(spec, value) !== null;
        return [key, off ? defaults[key] : value];
      })
      .filter(([, value]) => value !== undefined),
  );
  leaf.props = truncateIntegerProps(specs, conformed);
}

export function parseDesignFile(text: string): DesignFileResult {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return err("parse_error");
  }
  // Valid JSON that is not an object (null, true, "x") must reject, not throw.
  if (!json || typeof json !== "object") return err("invalid_schema");

  visitLeavesInPages((json as { pages?: unknown }).pages, migrateGs1DatabarLeaf);
  visitLeavesInPages((json as { pages?: unknown }).pages, fixTlc39SlotsLeaf);
  migrateReverseTextBackground(json);
  migrateSerialToTextMode(json);
  migrateSingleBindToMarker(json);
  migrateBareFontDrive(json);
  visitLeavesInPages((json as { pages?: unknown }).pages, conformProps);

  const parsed = designFileSchema.safeParse(json);
  if (parsed.success) {
    const pages = parsed.data.pages as unknown as DesignFilePage[];
    reconstructLegacyHeads(pages, parsed.data.label);
    recordLegacyReads(pages, parsed.data.label.dpmm);
    sanitizeRfidEpc(parsed.data.label);
    const variables = parsed.data.variables ?? [];
    const repaired = sanitiseLoadedVariables(variables, pages);
    if (repaired.unplaced.length > 0) return err("fn_slots_exhausted");
    return ok({
      label: parsed.data.label,
      pages: repaired.pages,
      variables,
      columnMapping: parsed.data.csvMapping ?? null,
      dataSource: parsed.data.dataSource ?? null,
    });
  }

  return { ok: false, error: "invalid_schema", issues: schemaIssues(parsed.error, "design") };
}

/** v1→v2: reverse text dropped its synthesized self-background ^GB for a
 *  spec-true ^FR knockout, so give every legacy reverse text a real black box
 *  behind it. Gated on the file version so a v2 file (box already present)
 *  isn't double-boxed. Stamps schemaVersion to 2. */
function migrateReverseTextBackground(json: unknown): void {
  if (!json || typeof json !== "object") return;
  const j = json as Record<string, unknown>;
  // Only an explicit v1 file is migrated; a missing/other version stays as-is so
  // the schema below still rejects malformed input.
  if (j.schemaVersion !== 1) return;
  const label = j.label as Pick<LabelConfig, "customFonts" | "defaultFontId"> | undefined;
  if (Array.isArray(j.pages)) {
    j.pages = j.pages.map((pg) => {
      const p = pg && typeof pg === "object" ? (pg as Record<string, unknown>) : {};
      if (!Array.isArray(p.objects)) return p;
      const objects = p.objects as LabelObject[];
      const next: Record<string, unknown> = {
        ...p,
        objects: insertReverseBackingBoxes(objects, label),
      };
      if (pageNeedsReverseBacking(objects, label)) delete next.overlay;
      return next;
    });
  }
  j.schemaVersion = 2;
}

/** Convert the legacy standalone `serial` object type into a `text` field with
 *  a `serial` prop (the dissolved field-mode model). Keeps content/font/rotation
 *  and folds increment/zplMode into `props.serial`. Idempotent. */
function migrateSerialToTextMode(json: unknown): void {
  if (!json || typeof json !== "object") return;
  visitLeavesInPages((json as { pages?: unknown }).pages, foldSerialLeaf);
}

/** v2→v3: single-bind `variableId` dissolved into the content model. A field
 *  bound to a variable becomes content === «name» (classifies as single-bind on
 *  emit, byte-identical); the variableId field is dropped. Gated on v2 so a v3
 *  file isn't reprocessed; stamps schemaVersion to 3. Overlays are kept: the
 *  captured bytes don't change and the overlay doesn't key on variableId. */
function migrateSingleBindToMarker(json: unknown): void {
  if (!json || typeof json !== "object") return;
  const j = json as Record<string, unknown>;
  if (j.schemaVersion !== 2) return;
  const vars = Array.isArray(j.variables)
    ? (j.variables as { id?: unknown; name?: unknown; fnNumber?: unknown }[])
    : [];
  // Resolve the unique, marker-safe name PER ID first (renames the variables),
  // so duplicate legacy names don't collapse two ids onto one marker.
  const nameById = safeUniqueNameById(vars);
  visitLeavesInPages(j.pages, (leaf) => bindSingleMarkerLeaf(leaf, nameById));
  j.schemaVersion = 3;
}

/** The parser used to strip the drive from a ^A@ operand and the emitter put `E:` back, so a bare
 *  `printerFontName` from before schema v6 printed as E:. A bare operand now means R: (spec p.62). */
export function pinBareFontDriveLeaf(leaf: { props?: unknown }): void {
  if (!leaf.props || typeof leaf.props !== "object") return;
  const props = leaf.props as { printerFontName?: unknown };
  if (typeof props.printerFontName === "string" && props.printerFontName !== "" && !props.printerFontName.includes(":")) {
    props.printerFontName = `${DEFAULT_FONT_DEVICE}:${props.printerFontName}`;
  }
}

function migrateBareFontDrive(json: unknown): void {
  if (!json || typeof json !== "object") return;
  const j = json as Record<string, unknown>;
  // v1 and v2 files arrive here already lifted to 3; any other number is no version this file format had.
  if (j.schemaVersion !== 3 && j.schemaVersion !== 4 && j.schemaVersion !== 5) return;
  visitLeavesInPages(j.pages, pinBareFontDriveLeaf);
  j.schemaVersion = 6;
}

/** Files saved before ^JM or ^DF modeling carried them only in the raw overlay bytes, which a
 *  full regen would drop. One scan folds both back the way an import does. Each facet is a
 *  no-op once any page or head records it, so a cleared path stays cleared on reload. */
export function reconstructLegacyHeads(pages: DesignFilePage[], label?: { jmDensity?: JmDensity }): void {
  const foldDensity = !!label && label.jmDensity === undefined && pages.every((p) => p.jmDensity === undefined && !p.overlay?.head);
  // The ^DF is a page fact, so each page folds on its own: a cleared path keeps its spans as the era mark.
  // Decided before the density fold writes heads that carry the spans.
  const foldStored = pages.map((p) => p.storedFormatPath === undefined && !p.overlay?.head?.dfSpans);
  if (!foldDensity && !foldStored.some(Boolean)) return;
  const heads = reconstructLegacyBlockHeads(
    pages.map((page) => (page.overlay ? overlayText(page.overlay) : undefined)),
  );
  if (foldDensity) {
    const anchorIndex = pages.findIndex((p) => p.objects.length > 0);
    if (anchorIndex >= 0) label.jmDensity = heads[anchorIndex]?.density;
    const designJm: JmDensity = label.jmDensity ?? "A";
    pages.forEach((page, i) => {
      const { density, head } = heads[i] ?? {};
      const blockJm: JmDensity = density ?? "A";
      if (blockJm !== designJm) page.jmDensity = blockJm;
      if (head && page.overlay) page.overlay.head = head;
    });
  }
  pages.forEach((page, i) => {
    const spans = heads[i]?.storedFormat?.spans;
    if (!foldStored[i] || !spans) return;
    const path = storedFormatPathOf(spans);
    if (path !== undefined) page.storedFormatPath = path;
    if (page.overlay?.head) page.overlay.head = { ...page.overlay.head, dfSpans: spans };
  });
}

type LinkedField = Extract<OverlaySegment, { kind: "object" }>;

function linkedFields(overlay: BlockOverlay): { at: number; field: LinkedField }[] {
  let end = 0;
  return overlay.segments.flatMap((segment) => {
    const at = end;
    end += segment.text.length;
    return segment.kind === "object" ? [{ at, field: segment }] : [];
  });
}

interface RereadOverlay {
  overlay: BlockOverlay;
  objects: readonly LabelObject[];
  /** Each linked field of the saved overlay beside the one the parser reads. */
  fields: { kept: LinkedField; read: LinkedField }[];
}

type ParsedPage = ReturnType<typeof parseZPL>["pages"][number];

/** A page the parser read, with each linked field of the saved overlay beside its own. Undefined where the two link other fields. */
function besideSaved(overlay: BlockOverlay, page: ParsedPage | undefined): RereadOverlay | undefined {
  if (!page?.overlay) return undefined;
  const kept = linkedFields(overlay);
  const read = linkedFields(page.overlay);
  if (read.length !== kept.length || read.some((r, i) => r.at !== kept[i]?.at || r.field.text !== kept[i]?.field.text)) return undefined;
  const fields = kept.flatMap((k, i) => {
    const r = read[i];
    return r ? [{ kept: k.field, read: r.field }] : [];
  });
  return { overlay: page.overlay, objects: page.objects, fields };
}

function parsedOverlays(run: readonly BlockOverlay[], dpmm?: number): ParsedPage[] {
  // A block cut at its ^XA opens under the prefix chars its head recorded.
  const head = run[0]?.head;
  const prefix = head?.at === "^XA".length ? head : undefined;
  return parseZPL(run.map(overlayText).join(""), dpmm, { captureOverlay: true, prefix }).pages;
}

type Leaves = ReadonlyMap<string, LabelObject>;

/** The content of a leaf without the names in its markers, which the import and the user rename. */
const contentShape = (leaf: LabelObject | undefined): string | undefined => (leaf ? getObjectStringContent(leaf)?.replace(markerRe(), "«»") : undefined);

/** The content a read gives each linked leaf of a page, by the id of the saved leaf. */
function shapesBySavedLeaf(page: RereadOverlay | undefined): Map<string, string | undefined> {
  const read = new Map((page?.objects ?? []).map((o) => [o.id, o]));
  return new Map((page?.fields ?? []).map(({ kept, read: field }) => [kept.objectId, contentShape(read.get(field.objectId))]));
}

/** Whether the saved leaves show that the import read the page in the stream. One leaf holds the content only that read gives, and none the content only the read alone gives. */
function savedAsInStream(inStream: RereadOverlay | undefined, alone: RereadOverlay | undefined, leaves: Leaves): boolean {
  if (!inStream || !alone) return inStream !== undefined;
  const lone = shapesBySavedLeaf(alone);
  let shown = false;
  for (const [id, streamed] of shapesBySavedLeaf(inStream)) {
    const saved = contentShape(leaves.get(id));
    if (saved === undefined || (saved === streamed) === (saved === lone.get(id))) continue;
    if (saved !== streamed) return false;
    shown = true;
  }
  return shown;
}

/** The page the parser reads off the bytes of each overlay. */
function rereadOverlays(pages: readonly { overlay?: BlockOverlay; leaves: Leaves; legacy: boolean }[], dpmm?: number): (RereadOverlay | undefined)[] {
  const reread: (RereadOverlay | undefined)[] = [];
  let run: { overlay: BlockOverlay; leaves: Leaves; legacy: boolean }[] = [];
  const close = (): void => {
    // A format opens in the state the one before it left, so overlays in a row are read as one stream.
    const stream = run.length > 1 && run.some(({ legacy }) => legacy) ? parsedOverlays(run.map(({ overlay }) => overlay), dpmm) : [];
    const together = stream.length === run.length ? stream : [];
    reread.push(
      ...run.map(({ overlay, leaves, legacy }, i) => {
        if (!legacy) return undefined;
        const alone = besideSaved(overlay, parsedOverlays([overlay], dpmm)[0]);
        const inStream = besideSaved(overlay, together[i]);
        // The saved leaves are the record of the import. A page the user put behind another import was read alone.
        return savedAsInStream(inStream, alone, leaves) ? inStream : alone;
      }),
    );
    run = [];
  };
  for (const { overlay, leaves, legacy } of pages) {
    if (overlay) {
      run.push({ overlay, leaves, legacy });
      continue;
    }
    close();
    reread.push(undefined);
  }
  close();
  return reread;
}

/** A page saved before the parser recorded slots or the import kept ^FE characters gets what the parser reads off the bytes of its overlay. */
export function recordLegacyReads(pages: Pick<DesignFilePage, "overlay" | "objects">[], dpmm?: number): void {
  const leavesOf: Leaves[] = pages.map((page) => new Map(getAllLeaves(page.objects).map((leaf) => [leaf.id, leaf])));
  const charless = (i: number, field: LinkedField): boolean => {
    const leaf = leavesOf[i]?.get(field.objectId);
    return leaf !== undefined && leaf.embedChar === undefined && (field.slots?.embeds?.length ?? 0) > 0;
  };
  const legacy = (overlay: BlockOverlay | undefined, i: number): boolean =>
    overlay !== undefined && (overlay.bareSlots === undefined || linkedFields(overlay).some(({ field }) => charless(i, field)));
  const reread = rereadOverlays(pages.map((page, i) => ({ overlay: page.overlay, leaves: leavesOf[i] ?? new Map(), legacy: legacy(page.overlay, i) })), dpmm);
  pages.forEach((page, i) => {
    const overlay = page.overlay;
    const parsed = reread[i];
    if (!overlay || !parsed) return;
    const slotless = overlay.bareSlots === undefined;
    if (slotless) {
      const slots = new Map<OverlaySegment, FieldSlots | undefined>(parsed.fields.map(({ kept, read }) => [kept, read.slots]));
      const segments = overlay.segments.map((segment) => {
        const named = slots.get(segment);
        return named ? { ...segment, slots: named } : segment;
      });
      page.overlay = { ...overlay, segments, bareSlots: parsed.overlay.bareSlots ?? [], ...(parsed.overlay.filledSlots ? { filledSlots: parsed.overlay.filledSlots } : {}) };
    }
    const charOf = new Map(parsed.objects.map((o) => [o.id, o.embedChar]));
    for (const { kept, read } of parsed.fields) {
      // The slots a saved overlay holds are the record of its import.
      const recorded = slotless ? read.slots : kept.slots;
      const leaf = leavesOf[i]?.get(kept.objectId);
      const c = charOf.get(read.objectId);
      if (leaf && leaf.embedChar === undefined && c !== undefined && (recorded?.embeds?.length ?? 0) > 0) leaf.embedChar = c;
    }
  });
}

interface SerializedDesign {
  schemaVersion: number;
  label: LabelConfig;
  pages: DesignFilePage[];
  variables?: Variable[];
  csvMapping?: ColumnMapping;
  dataSource?: DbSourceRef;
}

export function serializeDesign(
  label: LabelConfig,
  pages: DesignFilePage[],
  variables: Variable[] = [],
  columnMapping: ColumnMapping | null = null,
  dataSource: DbSourceRef | null = null,
): string {
  const payload: SerializedDesign = {
    schemaVersion: CURRENT_DESIGN_SCHEMA_VERSION,
    label,
    pages,
  };
  if (variables.length > 0) payload.variables = variables;
  if (columnMapping) payload.csvMapping = columnMapping;
  if (dataSource) payload.dataSource = dataSource;
  return JSON.stringify(payload, null, 2);
}

export const designFileErrors: Record<DesignFileError, string> = {
  parse_error: "Could not read the file. Make sure it is a valid JSON design file.",
  invalid_schema: "The file does not contain a valid label design.",
  fn_slots_exhausted: "Two variables share a ^FN slot and no free slot is left to move one to.",
};
