import { cloneTree, exportableLeaves, getAllLeaves, isGroup, isRepeating, isSelfOrDescendant, mapObjectById, reparentNodes, selectedTopObjects, selectionRoots, pageLabelConfig, withRepeatMark, withoutRepeat, type GroupObject, type LabelObject, type LeafObject, type Page } from "../types/Group";
import type { LabelConfig, PageLabel } from "../types/LabelConfig";
import type { Variable } from "../types/Variable";
import { labelRectsDots, objectBoundsDots, ownLabelRectDots, unionOf, type BoundingBoxDots, type ObjectBoundsCtx } from "./objectBounds";
import { measuredBoundsDots } from "./printerAnchor";
import { resolveForMeasure } from "./barcodeDims";
import { clockCtxFromLabel } from "./variableBinding";

/** The page and the variables its fields resolve with. */
export type RepeatCtx = Required<Pick<ObjectBoundsCtx, "label" | "variables">>;

// Generated ids hold no tilde, so a copy id splits back into its source.
const COPY_MARK = "~label";
const COPY_ID = new RegExp(`^(.*)${COPY_MARK}\\d+$`, "s");

export const repeatCopyId = (sourceId: string, labelIndex: number): string => `${sourceId}${COPY_MARK}${labelIndex}`;

/** The id of the object a copy repeats, null for an object of the design. */
export function repeatCopySource(id: string): string | null {
  return COPY_ID.exec(id)?.[1] ?? null;
}

export const isRepeatCopy = (obj: LabelObject): boolean => repeatCopySource(obj.id) !== null;

/** The design object behind a drawn or printed id: the source of a copy, else the id itself. */
export const designIdOf = (id: string): string => repeatCopySource(id) ?? id;

const hasRow = (label: PageLabel): boolean => labelRectsDots(label).length > 1;

/** The box a leaf prints in, with its markers resolved and a barcode measured. */
function printedBox(leaf: LeafObject, { label, variables }: RepeatCtx): BoundingBoxDots {
  const bounds = measuredBoundsDots(leaf, label, variables);
  const measured = bounds ? new Map([[leaf.id, bounds]]) : undefined;
  return objectBoundsDots(resolveForMeasure(leaf, variables, clockCtxFromLabel(label)), { label, measured });
}

/** The label an object counts from, the one its printed box lies on. Null for a group without leaves. */
function ownLabel(obj: LabelObject, ctx: RepeatCtx): BoundingBoxDots | null {
  const printed = exportableLeaves([obj]);
  // Only what prints settles the label, unless nothing does.
  const leaves = printed.length > 0 ? printed : getAllLeaves([obj]);
  const box = unionOf(leaves.map((l) => printedBox(l, ctx)));
  return box && ownLabelRectDots(ctx.label, box);
}

/** One copy of a repeating object for every other label of the row, empty without a row. */
export function repeatCopies(obj: LabelObject, ctx: RepeatCtx): LabelObject[] {
  const own = hasRow(ctx.label) ? ownLabel(obj, ctx) : null;
  if (!own) return [];
  return labelRectsDots(ctx.label).flatMap((r, k) => {
    if (r.x === own.x) return [];
    return [withoutRepeat(cloneTree(obj, r.x - own.x, 0, (o) => repeatCopyId(o.id, k)))];
  });
}

/** The copies of every repeating top-level object. */
export const allRepeatCopies = (objects: readonly LabelObject[], ctx: RepeatCtx): LabelObject[] =>
  objects.filter(isRepeating).flatMap((o) => repeatCopies(o, ctx));

/** Each copy right behind its object, or behind every object of a page that replays imported bytes. */
function placed(objects: readonly LabelObject[], copies: readonly LabelObject[][], label: PageLabel): LabelObject[] {
  if (label.replaysImport) return [...objects, ...copies.flat()];
  return objects.flatMap((o, i) => [o, ...(copies[i] ?? [])]);
}

/** The objects and the copies of every repeating one. */
export function inPrintOrder(objects: LabelObject[], ctx: RepeatCtx): LabelObject[] {
  const copies = objects.map((o) => (isRepeating(o) ? repeatCopies(o, ctx) : []));
  return copies.some((c) => c.length > 0) ? placed(objects, copies, ctx.label) : objects;
}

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

/** Whether a group of these members repeats, which holds where they all repeat from one label. */
export function groupRepeats(members: readonly LabelObject[], ctx: RepeatCtx): boolean {
  if (members.length === 0 || !members.every(isRepeating)) return false;
  const starts = members.flatMap((m) => ownLabel(m, ctx)?.x ?? []);
  return new Set(starts).size <= 1;
}

/** The object moved sideways, its ids and edit state kept. */
function shifted(obj: LabelObject, dx: number): LabelObject {
  if (dx === 0) return obj;
  if (isGroup(obj)) return { ...obj, x: obj.x + dx, children: obj.children.map((c) => shifted(c, dx)) };
  return { ...obj, x: obj.x + dx };
}

/** A repeating object shifted by whole labels until it counts from the label it lies on, its prints unmoved. */
function anchored(obj: LabelObject, printedFrom: BoundingBoxDots | null, ctx: RepeatCtx): LabelObject {
  if (!printedFrom) return obj;
  const others = labelRectsDots(ctx.label).filter((r) => r.x !== printedFrom.x);
  for (const r of [printedFrom, ...others]) {
    const print = shifted(obj, r.x - printedFrom.x);
    if (ownLabel(print, ctx)?.x === r.x) return print;
  }
  return obj;
}

/** A child of the repeating group `from` as an object of its own. */
export const freedMember = (member: LabelObject, from: GroupObject, ctx: RepeatCtx): LabelObject =>
  anchored(withRepeatMark(member), ownLabel(from, ctx), ctx);

const repeatingTopOf = (objects: LabelObject[], id: string): LabelObject | undefined =>
  objects.find((o) => isRepeating(o) && isSelfOrDescendant(objects, o.id, id));

/** The label a node prints from, null where it has none. */
function printedFromLabel(objects: LabelObject[], id: string, ctx: RepeatCtx): BoundingBoxDots | null {
  const top = repeatingTopOf(objects, id);
  return top ? ownLabel(top, ctx) : null;
}

interface PrintingNode {
  id: string;
  from: BoundingBoxDots;
}

/** A node in a repeating group prints from the group's label, so one from another label moves there first. */
const alignedTo = (objects: LabelObject[], nodes: readonly PrintingNode[], label: BoundingBoxDots): LabelObject[] =>
  nodes.reduce((acc, { id, from }) => mapObjectById(acc, id, (n) => shifted(n, label.x - from.x)), objects);

/** The objects after a move between groups, what repeats printing where it did. */
export function reparented(
  objects: LabelObject[],
  ids: readonly string[],
  target: { parentId: string | null; index: number },
  ctx: RepeatCtx,
): LabelObject[] {
  const printing = selectionRoots(objects, new Set(ids)).flatMap((node): PrintingNode[] => {
    const from = printedFromLabel(objects, node.id, ctx);
    return from ? [{ id: node.id, from }] : [];
  });
  const joined = target.parentId === null ? undefined : repeatingTopOf(objects, target.parentId);
  const joinedLabel = joined ? (ownLabel(joined, ctx) ?? printing[0]?.from ?? null) : null;
  const aligned = joinedLabel ? alignedTo(objects, printing, joinedLabel) : objects;
  const moved = reparentNodes(aligned, ids, target, (member, from) => freedMember(member, from, ctx));
  if (moved === aligned) return objects;
  const before = new Map(objects.filter(isRepeating).map((o) => [o.id, o]));
  return moved.map((o) => {
    const was = before.get(o.id);
    if (!was || was === o) return o;
    return anchored(o, o.id === joined?.id ? joinedLabel : ownLabel(was, ctx), ctx);
  });
}

export const ungrouped = (group: GroupObject, ctx: RepeatCtx): LabelObject[] =>
  isRepeating(group) ? group.children.map((c) => freedMember(c, group, ctx)) : group.children;

const decoupleTargets = (objects: readonly LabelObject[], ids: readonly string[], label: PageLabel): LabelObject[] =>
  hasRow(label) ? selectedTopObjects(objects, ids).filter(isRepeating) : [];

export const canDecoupleRepeats = (objects: readonly LabelObject[], ids: readonly string[], label: PageLabel): boolean =>
  decoupleTargets(objects, ids, label).length > 0;

/** The selected repeating objects as plain ones, their copies as objects of the design.
 *  `fresh` gives a copy its ids. */
export function decoupledRepeats(
  objects: LabelObject[],
  ids: readonly string[],
  ctx: RepeatCtx,
  fresh: (copy: LabelObject) => LabelObject,
): LabelObject[] {
  const targets = decoupleTargets(objects, ids, ctx.label).map((o) => o.id);
  if (targets.length === 0) return objects;
  const copies = objects.map((o) => (targets.includes(o.id) ? repeatCopies(o, ctx).map(fresh) : []));
  return placed(withRepeat(objects, targets, false), copies, ctx.label);
}
