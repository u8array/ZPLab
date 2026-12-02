import { z } from "zod";

// No id of a design ends in this mark and a number. A design file and a patch refuse one that does.
const COPY_MARK = "~label";
const COPY_ID = new RegExp(`^(.*)${COPY_MARK}\\d+$`, "s");

export const repeatCopyId = (sourceId: string, labelIndex: number): string => `${sourceId}${COPY_MARK}${labelIndex}`;

/** The id of the leaf a copy repeats, null for an object of the design. */
export const repeatCopySource = (id: string): string | null => COPY_ID.exec(id)?.[1] ?? null;

export const isRepeatCopy = (obj: { id: string }): boolean => repeatCopySource(obj.id) !== null;

/** The design object behind a drawn or printed id: the source of a copy, else the id itself. */
export const designIdOf = (id: string): string => repeatCopySource(id) ?? id;

/** The id of an object as a design may hold it, none that reads as a copy's. */
export const designIdSchema = z.string().refine((id) => repeatCopySource(id) === null, `An object id must not end in ${COPY_MARK} and a number, which names a copy on a row of labels.`);
