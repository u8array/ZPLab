import { LABEL_MARK, markedForLabel, markedLabel, unmarked, unmarkedString } from "../types/LabelMark";
import { exportableLeaves, type LabelObject, type LeafObject } from "../types/Group";

export const repeatCopyId = markedForLabel;

/** The id of the leaf a copy repeats, null for an object of the design. */
export const repeatCopySource = unmarked;

/** The index of the label a copy was made for. */
export const repeatCopyLabel = (obj: { id: string }): number | null => markedLabel(obj.id);

export const isRepeatCopy = (obj: { id: string }): boolean => repeatCopySource(obj.id) !== null;

/** The copies among printed objects that export, none of a hidden or excluded object. */
export const exportableCopies = (printed: readonly LabelObject[]): LeafObject[] => exportableLeaves(printed).filter(isRepeatCopy);

/** The design object behind a drawn or printed id: the source of a copy, else the id itself. */
export const designIdOf = (id: string): string => repeatCopySource(id) ?? id;

/** The id of an object as a design may hold it, none that reads as a copy's. */
export const designIdSchema = unmarkedString(`An object id must not end in ${LABEL_MARK} and a number, which names a copy on a row of labels.`);
