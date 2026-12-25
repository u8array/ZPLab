import { HOST_PLACEHOLDER_PATTERN_MAX, parseHostPlaceholderPattern, type HostPlaceholderPatternIssue } from "@zplab/core/lib/hostPlaceholder";
import { generatePlaceholderZpl, pagesLosingImportedBytes, type PlaceholderExportRefusalKind } from "@zplab/core/lib/zplGenerator";
import { findObjectById, type Page } from "@zplab/core/types/Group";
import type { LabelConfig } from "@zplab/core/types/LabelConfig";
import type { DesignVariable } from "@zplab/core/types/Variable";
import type { Translations } from "../locales";
import { formatTemplate } from "./formatTemplate";

export interface PlaceholderRefusalRow {
  kind: PlaceholderExportRefusalKind;
  /** One-based, set only when the design has several pages. */
  page?: number;
  object?: { name?: string; type: string };
  variable?: string;
}

/** How the save of a placeholder export ended. */
export type PlaceholderSaveOutcome = "saved" | "cancelled" | "failed";

export type PlaceholderExportDraft =
  | { status: "patternIssue"; issue: HostPlaceholderPatternIssue }
  | { status: "refused"; rows: PlaceholderRefusalRow[] }
  | { status: "ready"; zpl: string; /** Zero-based, the pages whose imported ZPL the export leaves behind. */ importedPages: number[] };

/** What a placeholder export of the design yields for the pattern as typed. */
export function draftPlaceholderExport(
  label: LabelConfig,
  pages: Page[],
  variables: readonly DesignVariable[],
  pattern: string,
  keepMetadata: boolean,
): PlaceholderExportDraft {
  const parsed = parseHostPlaceholderPattern(pattern);
  if (!parsed.ok) return { status: "patternIssue", issue: parsed.error };
  const filled = generatePlaceholderZpl(label, pages, variables, parsed.value, keepMetadata);
  if (filled.ok) return { status: "ready", zpl: filled.value, importedPages: pagesLosingImportedBytes(pages) };
  return {
    status: "refused",
    rows: filled.error.map((refusal) => {
      const page = refusal.pageIndex === undefined ? undefined : pages[refusal.pageIndex];
      const object = page && refusal.objectId !== undefined ? findObjectById(page.objects, refusal.objectId) : undefined;
      return {
        kind: refusal.kind,
        ...(pages.length > 1 && refusal.pageIndex !== undefined ? { page: refusal.pageIndex + 1 } : {}),
        ...(object ? { object: { name: object.name, type: object.type } } : {}),
        ...(refusal.variable === undefined ? {} : { variable: refusal.variable }),
      };
    }),
  };
}

export function placeholderPatternIssueText(issue: HostPlaceholderPatternIssue, t: Translations): string {
  return formatTemplate(t.placeholderPattern[issue], { max: String(HOST_PLACEHOLDER_PATTERN_MAX) });
}
