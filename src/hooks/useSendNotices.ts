import { deliveryNotices, exportPrinterImpact, printerImpactNotices } from "../lib/exportImpact";
import type { OutputRoute } from "../lib/outputChoice";
import { writesCurrentPageOnly } from "../lib/outputPages";
import { useLabelStore } from "../store/labelStore";
import { useT } from "./useT";

/** What the bytes about to go out do to the printer, synchronously, because the banner must exist the
 *  moment the send button goes live. */
export function useSendNotices(zpl: string, route: OutputRoute): readonly string[] {
  const t = useT();
  const pages = useLabelStore((s) => s.pages);
  const currentPageIndex = useLabelStore((s) => s.currentPageIndex);
  const currentPageOnly = useLabelStore((s) => writesCurrentPageOnly(s, route));

  // A batch recalls one page, so only that page's delivery is at stake.
  const printed = currentPageOnly ? pages.slice(currentPageIndex, currentPageIndex + 1) : pages;
  return [...printerImpactNotices(exportPrinterImpact(zpl), t), ...deliveryNotices(printed, t)];
}
