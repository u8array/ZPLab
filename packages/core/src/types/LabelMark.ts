import { z } from "zod";

// No object id and no variable id or name of a design ends in this mark and a number.
export const LABEL_MARK = "~label";
const MARKED = new RegExp(`^(.*)${LABEL_MARK}(\\d+)$`, "s");

export const markedForLabel = (base: string, labelIndex: number): string => `${base}${LABEL_MARK}${labelIndex}`;

/** What a marked id or name stands for, null where it carries no mark. */
export const unmarked = (marked: string): string | null => MARKED.exec(marked)?.[1] ?? null;

/** The index of the label a marked id or name is for. */
export const markedLabel = (marked: string): number | null => {
  const index = MARKED.exec(marked)?.[2];
  return index === undefined ? null : Number(index);
};

/** A string a design may hold, none that carries the mark. */
export const unmarkedString = (message: string) => z.string().refine((text) => unmarked(text) === null, message);
