import { cloneTree, exportableLeaves, getAllLeaves, isGroup, isRepeating, selectedTopObjects, pageLabelConfig, withRepeatMark, withoutRepeat, type LabelObject, type LeafObject, type Page } from "../types/Group";
import type { LabelConfig, PageLabel } from "../types/LabelConfig";
import type { Variable } from "../types/Variable";
import { emittedAnchorDots } from "./emittedAnchor";
import { boxIntersection, labelRectsDots, objectBoundsDots, type BoundingBoxDots, type ObjectBoundsCtx } from "./objectBounds";
import { measuredBoundsDots } from "./printerAnchor";
import { resolveForMeasure } from "./barcodeDims";
import { clockCtxFromLabel } from "./variableBinding";
import { copyLabelIndex, isRepeatCopy, repeatCopyId } from "./repeatCopyId";

/** The page and the variables its fields resolve with. */
export type RepeatCtx = Required<Pick<ObjectBoundsCtx, "label" | "variables">>;

const hasRow = (label: PageLabel): boolean => labelRectsDots(label).length > 1;

/** The box a leaf prints in, with its markers resolved and a barcode measured. */
function printedBox(leaf: LeafObject, { label, variables }: RepeatCtx): BoundingBoxDots {
  const bounds = measuredBoundsDots(leaf, label, variables);
  const measured = bounds ? new Map([[leaf.id, bounds]]) : undefined;
  return objectBoundsDots(resolveForMeasure(leaf, variables, clockCtxFromLabel(label)), { label, measured });
}

/** The index of the label a leaf counts from, the one its emitted origin lies on.
 *  An origin outside the printed box counts as the nearest edge of that box.
 *  On a label's edge or in a gap the label is the one the box lies towards. */
function homeIndex(leaf: LeafObject, labels: readonly BoundingBoxDots[], ctx: RepeatCtx): number {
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

/** The copies of a leaf on the other labels of the row, in label order. */
function leafCopies(leaf: LeafObject, ctx: RepeatCtx): LeafObject[] {
  const labels = labelRectsDots(ctx.label);
  const home = homeIndex(leaf, labels, ctx);
  const own = labels[home];
  if (!own) return [];
  return labels.flatMap((r, k) => (k === home ? [] : [withoutRepeat(cloneTree(leaf, r.x - own.x, 0, (o) => repeatCopyId(o.id, k)))]));
}

/** The object with every leaf followed by its copies, each copy right behind its leaf. */
function withLeafCopies(obj: LabelObject, ctx: RepeatCtx): LabelObject[] {
  if (!isGroup(obj)) return [obj, ...leafCopies(obj, ctx)];
  return [{ ...obj, children: obj.children.flatMap((c) => withLeafCopies(c, ctx)) }];
}

/** The objects with the copies of every repeating one. */
export function inPrintOrder(objects: LabelObject[], ctx: RepeatCtx): LabelObject[] {
  if (!hasRow(ctx.label) || !objects.some(isRepeating)) return objects;
  return objects.flatMap((o) => (isRepeating(o) ? withLeafCopies(o, ctx) : [o]));
}

/** The copies among printed objects that go out, none of a hidden or excluded object. */
export const exportableCopies = (printed: readonly LabelObject[]): LeafObject[] => exportableLeaves(printed).filter(isRepeatCopy);

/** The page with its objects as the liner prints them. */
export function pageWithRepeatCopies<P extends Page>(page: P, label: LabelConfig, variables: readonly Variable[]): P {
  const objects = withRepeatCopies(page.objects, { label: pageLabelConfig(label, page), variables });
  return objects === page.objects ? page : { ...page, objects };
}

/** The objects as the liner prints them. */
export function withRepeatCopies(objects: LabelObject[], ctx: RepeatCtx): LabelObject[] {
  const printed = inPrintOrder(objects, ctx);
  // A second pass adds nothing, as no source keeps the mark.
  return printed === objects ? objects : printed.map(withoutRepeat);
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
    const printed = withLeafCopies(plain, ctx);
    const leaves = getAllLeaves(printed);
    const labelOf = new Map(leaves.map((l) => [l.id, copyLabelIndex(l.id) ?? homeIndex(l, labels, ctx)]));
    if (!isGroup(plain) || !splitKeepsPrint(leaves, labelOf, ctx)) return printed.map((p) => withCopyIds(p, newId));
    const perLabel = labels.flatMap((_, k) => printed.flatMap((p) => onLabel(p, k, labelOf, newId)));
    // A group without a leaf prints nowhere, so only its mark goes.
    return perLabel.length > 0 ? perLabel : [plain];
  });
}
