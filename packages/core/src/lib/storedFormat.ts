import type { Page } from '../types/Group';
import type { PageLabel } from '../types/LabelConfig';
import type { ResourceDelivery } from './resourceDelivery';
import { isRecallableFormatPath, storageKey } from './storagePath';

type StoredFormatPage = Pick<PageLabel, 'storedFormatPath' | 'storedFormatDelivery'>;

export function namedFormatPath(page: Pick<PageLabel, 'storedFormatPath'>): string | undefined {
  const path = page.storedFormatPath;
  return path !== undefined && isRecallableFormatPath(path) ? path : undefined;
}

/** The path a job recalls instead of storing, once the page says so and ^XF can read the name. */
export function recallOnlyPath(page: StoredFormatPage): string | undefined {
  return page.storedFormatDelivery === undefined ? undefined : namedFormatPath(page);
}

/** Whether the recall of a batch supplies the slot of a variable. */
export const recallSupplies = (page: StoredFormatPage, bound: boolean): boolean => bound || recallOnlyPath(page) !== undefined;

/** Whether the format of the page lies under its own name, where ^XF can recall the name. */
export const keepsNamedFormat = (page: Pick<PageLabel, 'storedFormatPath'>): boolean => namedFormatPath(page) !== undefined;

/** Whether a format the page stores gives each write form of a variable a slot of its own. */
export const formsTakeOwnSlots = (page: Pick<PageLabel, 'storedFormatPath' | 'storedFormatSlots'>): boolean =>
  !keepsNamedFormat(page) || page.storedFormatSlots === 'forms';

/** The page under `path`. A first path brings the layout of separate forms, and clearing the path drops delivery and layout. */
export function withStoredFormatPath(page: Page, path: string | undefined): Page {
  if (page.storedFormatPath === path) return page;
  if (path !== undefined) return { ...page, storedFormatPath: path, ...(page.storedFormatPath === undefined ? { storedFormatSlots: 'forms' as const } : {}) };
  const { storedFormatPath: _path, storedFormatDelivery: _way, storedFormatSlots: _slots, ...rest } = page;
  return rest;
}

/** The page with a slot of its own for each write form of a variable. */
export const withOwnFormSlots = (page: Page): Page =>
  page.storedFormatPath === undefined || page.storedFormatSlots === 'forms' ? page : { ...page, storedFormatSlots: 'forms' };

/** Whether a batch of the page sends a mixed field as its finished data. A later recall fills a format under a named path slot by slot. */
export const batchComposes = (page: Pick<PageLabel, 'storedFormatPath'>): boolean => !keepsNamedFormat(page);

/** Whether a block of the page that no recall fills writes a slot in the form its readers share.
 *  The import reads no value from a row of separate labels, so such a row keeps the shared layout. */
export const ownDataFollowsReaders = (page: Pick<PageLabel, 'storedFormatPath'>, separateLabels: boolean): boolean => !keepsNamedFormat(page) && !separateLabels;

/** The way a job takes for the page's format, which is storing whenever ^XF could not recall the name. */
export function formatDelivery(page: StoredFormatPage): ResourceDelivery {
  return recallOnlyPath(page) === undefined || page.storedFormatDelivery === undefined ? 'job' : page.storedFormatDelivery;
}

/** Storage keys more than one page stores its format under, since the printer keeps one format per name. */
export function contestedFormatKeys(pages: readonly Pick<PageLabel, 'storedFormatPath'>[]): Set<string> {
  const seen = new Set<string>();
  const contested = new Set<string>();
  for (const p of pages) {
    if (p.storedFormatPath === undefined) continue;
    const key = storageKey(p.storedFormatPath);
    if (seen.has(key)) contested.add(key);
    seen.add(key);
  }
  return contested;
}

export type RecallWayIssue = 'longName' | 'contested';

/** Why a page may not recall its format: ^XF cannot read the name, or another page stores under it. */
export function recallWayIssue(page: Pick<PageLabel, 'storedFormatPath'>, pages: readonly Pick<PageLabel, 'storedFormatPath'>[]): RecallWayIssue | undefined {
  const path = page.storedFormatPath;
  if (path === undefined) return undefined;
  if (!isRecallableFormatPath(path)) return 'longName';
  return contestedFormatKeys(pages).has(storageKey(path)) ? 'contested' : undefined;
}
