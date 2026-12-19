import { cloneTree, getAllLeaves, isGroup, isRepeating, selectedTopObjects, pageLabelConfig, withRepeatMark, withoutRepeat, type LabelObject, type LeafObject, type Page } from "../types/Group";
import type { LabelConfig, PageLabel } from "../types/LabelConfig";
import { baseVariableOf, labelIndexOf, type DesignVariable, type PrintedVariable } from "../types/Variable";
import { extractTemplateRefs } from "./fnTemplate";
import { recordsPerPrint, variablesOnRow } from "./labelsAcross";
import { renameLeafMarkers } from "./templateObjects";
import { emittedAnchorDots } from "./emittedAnchor";
import { boxIntersection, labelRectsDots, objectBoundsDots, type BoundingBoxDots, type ObjectBoundsCtx } from "./objectBounds";
import { measuredBoundsDots } from "./printerAnchor";
import { resolveForMeasure } from "./barcodeDims";
import { clockCtxFromLabel, getObjectStringContent } from "./variableBinding";
import { isRepeatCopy, repeatCopyId, repeatCopyLabel } from "./repeatCopyId";
import { propsOnRow } from "../registry";

/** The page and the variables of its design, with any value typed for the print. */
export type RepeatCtx = Required<Pick<ObjectBoundsCtx, "label">> & { variables: readonly DesignVariable[] };

/** The page and the variables its fields measure with. */
type MeasureCtx = Required<Pick<ObjectBoundsCtx, "label" | "variables">>;

const hasRow = (label: PageLabel): boolean => labelRectsDots(label).length > 1;

const isSeparate = (label: PageLabel): boolean => recordsPerPrint(label) > 1;

/** The name each variable of the first label takes on the label at `labelIndex`. */
function namesOnLabel(printed: readonly PrintedVariable[], labelIndex: number): ReadonlyMap<string, string> {
  return new Map(printed.flatMap((v): [string, string][] => (labelIndex > 0 && labelIndexOf(v) === labelIndex ? [[baseVariableOf(v).name, v.name]] : [])));
}

/** The box a leaf prints in, with its markers resolved and a barcode measured. */
function printedBox(leaf: LeafObject, { label, variables }: MeasureCtx): BoundingBoxDots {
  const bounds = measuredBoundsDots(leaf, label, variables);
  const measured = bounds ? new Map([[leaf.id, bounds]]) : undefined;
  return objectBoundsDots(resolveForMeasure(leaf, variables, clockCtxFromLabel(label)), { label, measured });
}

/** The index of the label a leaf counts from, the one its emitted origin lies on.
 *  An origin outside the printed box counts as the nearest edge of that box.
 *  On a label's edge or in a gap the label is the one the box lies towards. */
function homeIndex(leaf: LeafObject, labels: readonly BoundingBoxDots[], ctx: MeasureCtx): number {
  const box = printedBox(leaf, ctx);
  const pin = Math.min(Math.max(emittedAnchorDots(leaf, ctx).x, box.x), box.x + box.width);
  const liesLeft = box.x + box.width / 2 < pin;
  if (liesLeft) {
    const reached = labels.findLastIndex((r) => r.x < pin);
    return reached === -1 ? 0 : reached;
  }
  const reached = labels.findIndex((r) => pin < r.x + r.width);
  return reached === -1 ? labels.length - 1 : reached;
}

/** The index of the label a leaf prints on. */
export const homeLabelIndex = (leaf: LeafObject, ctx: MeasureCtx): number => homeIndex(leaf, labelRectsDots(ctx.label), ctx);

/** Turns a leaf into the leaf the label at `labelIndex` of the row holds. */
type ForLabel = (leaf: LeafObject, labelIndex: number, labelCount: number, ctx: MeasureCtx) => LeafObject;

/** The leaf with its counter at the value of the label at `labelIndex`, where every label of the row is its own. */
const withRowCounter: ForLabel = (leaf, labelIndex, labelCount, ctx) => {
  if (!isSeparate(ctx.label)) return leaf;
  const props = propsOnRow(leaf, labelIndex, labelCount);
  return props === leaf.props ? leaf : ({ ...leaf, props } as LeafObject);
};

/** Turns a leaf into the one reading the record of its label. */
const withRowRecord = (names: readonly ReadonlyMap<string, string>[]): ForLabel => (leaf, labelIndex) => {
  const onLabel = names[labelIndex];
  return onLabel ? renameLeafMarkers(leaf, onLabel) : leaf;
};

/** Dirty where the label changed the field, so an imported page emits it instead of replaying its bytes. */
const dirtiedWhereChanged = (forLabel: ForLabel): ForLabel => (leaf, ...at) => {
  const printed = forLabel(leaf, ...at);
  return printed === leaf ? leaf : { ...printed, dirty: true };
};

/** Whether a print reaches the label at an index. */
type Reaches = (labelIndex: number) => boolean;

const everyLabel: Reaches = () => true;

/** A counter steps by the labels a print reaches. */
const labelsPrinted = (labels: readonly unknown[], reaches: Reaches): number => labels.filter((_, k) => reaches(k)).length;

/** A leaf on every label of the row a print reaches, itself first, then its copies in label order. */
function leafOnRow(leaf: LeafObject, ctx: MeasureCtx, forLabel: ForLabel, reaches: Reaches): LeafObject[] {
  const labels = labelRectsDots(ctx.label);
  const home = homeIndex(leaf, labels, ctx);
  const own = labels[home];
  if (!own) return [leaf];
  const printed = labelsPrinted(labels, reaches);
  const copies = labels.flatMap((r, k) => {
    if (k === home || !reaches(k)) return [];
    return [withoutRepeat(cloneTree(forLabel(leaf, k, printed, ctx), r.x - own.x, 0, (o) => repeatCopyId(o.id, k)))];
  });
  return reaches(home) ? [forLabel(leaf, home, printed, ctx), ...copies] : copies;
}

/** The object with every leaf on the labels a print reaches. */
function withLeafCopies(obj: LabelObject, ctx: MeasureCtx, forLabel: ForLabel, reaches: Reaches): LabelObject[] {
  if (!isGroup(obj)) return leafOnRow(obj, ctx, forLabel, reaches);
  return [{ ...obj, children: obj.children.flatMap((c) => withLeafCopies(c, ctx, forLabel, reaches)) }];
}

/** The functions that turn a leaf into the one its own label prints. */
interface OwnLabel {
  forLabel: ForLabel;
  reaches: Reaches;
  /** False for a leaf that prints the same on whichever label of a full row it sits. */
  needsHome: (leaf: LeafObject) => boolean;
}

/** The object with every leaf as its own label prints it. */
function onOwnLabels(obj: LabelObject, ctx: MeasureCtx, own: OwnLabel): LabelObject[] {
  if (isGroup(obj)) {
    const children = obj.children.flatMap((c) => onOwnLabels(c, ctx, own));
    return children.length === obj.children.length && children.every((c, i) => c === obj.children[i]) ? [obj] : [{ ...obj, children }];
  }
  if (!own.needsHome(obj)) return [obj];
  const labels = labelRectsDots(ctx.label);
  const home = homeIndex(obj, labels, ctx);
  return own.reaches(home) ? [own.forLabel(obj, home, labelsPrinted(labels, own.reaches), ctx)] : [];
}

/** A page as the liner prints it. The objects resolve with these variables alone. */
export interface PrintedRow {
  objects: LabelObject[];
  variables: readonly PrintedVariable[];
}

/** The row as the canvas draws it: the copies of every repeating object, each field reading the record of its label.
 *  A repeating object keeps its mark. `reach` is how many labels the print reaches, all of them where unset. */
export function inPrintOrder(objects: LabelObject[], given: RepeatCtx, reach?: number): PrintedRow {
  const variables = variablesOnRow(given.label, given.variables);
  if (!hasRow(given.label)) return { objects, variables };
  const separate = isSeparate(given.label);
  if (!separate && !objects.some(isRepeating)) return { objects, variables };
  // A field of another label measures with the variable of that label.
  const ctx = { ...given, variables };
  const names = labelRectsDots(ctx.label).map((_, k) => namesOnLabel(variables, k));
  const readsOwnRecord = withRowRecord(names);
  const repeated = dirtiedWhereChanged((leaf, ...at) => readsOwnRecord(withRowCounter(leaf, ...at), ...at));
  const read = new Set(names.flatMap((onLabel) => [...onLabel.keys()]));
  const reaches: Reaches = reach === undefined ? everyLabel : (labelIndex) => labelIndex < reach;
  const own: OwnLabel = {
    forLabel: dirtiedWhereChanged(readsOwnRecord),
    reaches,
    needsHome: (leaf) => reach !== undefined || extractTemplateRefs(getObjectStringContent(leaf) ?? "").some((name) => read.has(name)),
  };
  const printed = objects.flatMap((o) => {
    if (isRepeating(o)) return withLeafCopies(o, ctx, repeated, reaches);
    return separate ? onOwnLabels(o, ctx, own) : [o];
  });
  const unchanged = printed.length === objects.length && printed.every((p, i) => p === objects[i]);
  return { objects: unchanged ? objects : printed, variables };
}

/** The page with its objects as the liner prints them, and the row it prints. */
export function printedPage<P extends Page>(page: P, label: LabelConfig, variables: readonly DesignVariable[]): { page: P; row: PrintedRow } {
  const row = printedRow(page.objects, { label: pageLabelConfig(label, page), variables });
  return { page: row.objects === page.objects ? page : { ...page, objects: row.objects }, row };
}

/** The objects as the liner prints them, and the variables they resolve with. */
export function printedRow(objects: LabelObject[], ctx: RepeatCtx, reach?: number): PrintedRow {
  const row = inPrintOrder(objects, ctx, reach);
  return row.objects.some(isRepeating) ? { ...row, objects: row.objects.map(withoutRepeat) } : row;
}

/** The printed row with the leaves of its first `reach` labels alone. */
export function reachedRow(row: PrintedRow, label: PageLabel, reach: number): PrintedRow {
  const ctx = { label, variables: row.variables };
  // A field lies on the label it has in the design, before the label renames what it reads.
  const designNames = new Map(row.variables.flatMap((v): [string, string][] => (v.source ? [[v.name, baseVariableOf(v).name]] : [])));
  const reaches = (leaf: LeafObject): boolean => (repeatCopyLabel(leaf) ?? homeLabelIndex(renameLeafMarkers(leaf, designNames), ctx)) < reach;
  const reached = (objects: LabelObject[]): LabelObject[] =>
    objects.flatMap((o): LabelObject[] => (isGroup(o) ? [{ ...o, children: reached(o.children) }] : reaches(o) ? [o] : []));
  return { ...row, objects: reached(row.objects) };
}

/** What a repeat toggle does to the selected top-level objects, null where it has nothing to do.
 *  Turning it off needs no row, so a liner back at one label can still drop the mark. */
export function repeatToggle(
  objects: readonly LabelObject[],
  ids: readonly string[],
  label: PageLabel,
): { ids: string[]; turnOn: boolean } | null {
  const selected = selectedTopObjects(objects, ids);
  const turnOn = hasRow(label) && !selected.every(isRepeating);
  const targets = turnOn ? selected : selected.filter(isRepeating);
  return targets.length > 0 ? { ids: targets.map((o) => o.id), turnOn } : null;
}

/** The repeat switch of one object: whether it repeats and whether a toggle acts. Null where it shows none. */
export function repeatSwitch(objects: readonly LabelObject[], id: string, label: PageLabel): { active: boolean; canToggle: boolean } | null {
  const canToggle = repeatToggle(objects, [id], label) !== null;
  // A locked object has no toggle and still shows that it repeats.
  const active = objects.some((o) => o.id === id && isRepeating(o));
  return canToggle || active ? { active, canToggle } : null;
}

function withRepeat(objects: LabelObject[], ids: readonly string[], repeat: boolean): LabelObject[] {
  return objects.map((o): LabelObject => {
    if (!ids.includes(o.id) || isRepeating(o) === repeat) return o;
    return repeat ? withRepeatMark(o) : withoutRepeat(o);
  });
}

/** The objects after a repeat toggle on the selection. */
export function toggledRepeat(objects: LabelObject[], ids: readonly string[], label: PageLabel): LabelObject[] {
  const toggle = repeatToggle(objects, ids, label);
  return toggle ? withRepeat(objects, toggle.ids, toggle.turnOn) : objects;
}

const decoupleTargets = (objects: readonly LabelObject[], ids: readonly string[], label: PageLabel): LabelObject[] =>
  hasRow(label) ? selectedTopObjects(objects, ids).filter(isRepeating) : [];

export const canDecoupleRepeats = (objects: readonly LabelObject[], ids: readonly string[], label: PageLabel): boolean =>
  decoupleTargets(objects, ids, label).length > 0;

/** The index of the label every printed leaf lies on, by its id. */
type LabelOfLeaf = ReadonlyMap<string, number>;

/** What of a printed object lies on the label at `labelIndex`. A copy gets a new id, and so does a group away from the label of its first leaf. */
function onLabel(printed: LabelObject, labelIndex: number, labelOf: LabelOfLeaf, newId: () => string): LabelObject[] {
  if (!isGroup(printed)) return labelOf.get(printed.id) === labelIndex ? [withCopyIds(printed, newId)] : [];
  const children = printed.children.flatMap((c) => onLabel(c, labelIndex, labelOf, newId));
  if (children.length === 0) return [];
  const [first] = getAllLeaves([printed]);
  const atHome = first !== undefined && labelOf.get(first.id) === labelIndex;
  return [{ ...printed, id: atHome ? printed.id : newId(), children }];
}

/** Whether the leaves print the same once sorted by label: any two that change places share no dot. */
function splitKeepsPrint(leaves: readonly LeafObject[], labelOf: LabelOfLeaf, ctx: RepeatCtx): boolean {
  const placed = leaves.map((leaf) => ({ label: labelOf.get(leaf.id) ?? 0, box: printedBox(leaf, ctx) }));
  return placed.every((behind, i) => placed.slice(i + 1).every((front) => behind.label <= front.label || boxIntersection(behind.box, front.box) === null));
}

/** The printed object with a new id for every copy in it. */
function withCopyIds(printed: LabelObject, newId: () => string): LabelObject {
  if (isGroup(printed)) return { ...printed, children: printed.children.map((c) => withCopyIds(c, newId)) };
  return isRepeatCopy(printed) ? { ...printed, id: newId() } : printed;
}

/** The selected repeating objects as plain ones, their copies as objects of the design.
 *  A group splits into one group per label, unless that would reorder two leaves that share a dot. */
export function decoupledRepeats(objects: LabelObject[], ids: readonly string[], ctx: RepeatCtx, newId: () => string): LabelObject[] {
  const targets = decoupleTargets(objects, ids, ctx.label).map((o) => o.id);
  if (targets.length === 0) return objects;
  const labels = labelRectsDots(ctx.label);
  return objects.flatMap((o) => {
    if (!targets.includes(o.id)) return [o];
    const plain = withoutRepeat(o);
    // The store marks the leaves the decouple changes, so the objects carry no mark of the print.
    // A leaf keeps its markers, as it reads the record of the label it lies on.
    const printed = withLeafCopies(plain, ctx, withRowCounter, everyLabel);
    const leaves = getAllLeaves(printed);
    // A leaf of the design is measured as stored, as the value it prints on the row may change its box.
    const labelOf = new Map(getAllLeaves([plain]).flatMap((l) => {
      const home = homeIndex(l, labels, ctx);
      return labels.map((_, k): [string, number] => [k === home ? l.id : repeatCopyId(l.id, k), k]);
    }));
    if (!isGroup(plain) || !splitKeepsPrint(leaves, labelOf, ctx)) return printed.map((p) => withCopyIds(p, newId));
    const perLabel = labels.flatMap((_, k) => printed.flatMap((p) => onLabel(p, k, labelOf, newId)));
    // A group without a leaf prints nowhere, so only its mark goes.
    return perLabel.length > 0 ? perLabel : [plain];
  });
}
