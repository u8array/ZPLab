import { expandSelection } from "@zplab/core/types/Group";
import { blockPageSpans, generateMultiPageZplWithMap } from "@zplab/core/lib/zplGenerator";
import { sourceEditGate } from "@zplab/core/lib/zplSourceEdit";
import { useLabelStore, useCurrentObjects, selectDocumentEmits, selectRenderPageIndex } from "../store/labelStore";
import { spanCoveredLines, spanLineRange } from "../lib/emitSpanHighlight";
import { isPureCrlf } from "../lib/sourceOffsets";
import { deliveryNotices, printerImpactNotices } from "../lib/exportImpact";
import { usePrinterImpact } from "./usePrinterImpact";
import { useT } from "./useT";

const NO_LINES: ReadonlySet<number> = new Set();
const NO_NOTICES: readonly string[] = [];

/** Everything the output pane derives from the document: the editor text always (header
 *  copy works collapsed), highlight and notices only while the pane is visible. */
export function useZplOutputView(collapsed: boolean) {
  const t = useT();
  const label = useLabelStore((s) => s.label);
  const pages = useLabelStore((s) => s.pages);
  const variables = useLabelStore((s) => s.variables);
  const documentEmits = useLabelStore(selectDocumentEmits);
  const sourceEdit = useLabelStore((s) => s.sourceEdit);
  const selectedIds = useLabelStore((s) => s.selectedIds);
  const currentPageIndex = useLabelStore((s) => s.currentPageIndex);
  const objects = useCurrentObjects();
  const drawnPage = useLabelStore(selectRenderPageIndex);
  const shadowDoc = useLabelStore((s) => s.sourceShadow?.doc ?? null);

  const session = sourceEdit.status === "editing" ? sourceEdit : null;
  const emitted = documentEmits
    ? generateMultiPageZplWithMap(label, pages, variables)
    : { text: "", spans: [], blocks: [] };
  const zpl = emitted.text;
  const gate = zpl === "" ? null : sourceEditGate(zpl, pages);
  const refusal = gate !== null && !gate.ok ? gate.reason : null;

  const viewVisible = !collapsed && session === null;
  const highlightedLines = viewVisible
    ? spanCoveredLines(
        zpl,
        // The selection lives on the current page; its ids resolve there only.
        emitted.spans.filter((s) => s.pageIndex === currentPageIndex),
        new Set(expandSelection(objects, selectedIds)),
      )
    : NO_LINES;

  // The parser cuts pages at each ^XA, so the page lines follow these spans.
  const exportSpans = blockPageSpans(emitted.blocks, zpl.length);
  const block = exportSpans[currentPageIndex];
  // A single block is the whole text.
  const pageLines = viewVisible && exportSpans.length > 1 && block ? spanLineRange(zpl, block) : null;

  const impact = usePrinterImpact(zpl, viewVisible);
  const notices = impact ? [...printerImpactNotices(impact, t), ...deliveryNotices(pages, t)] : NO_NOTICES;

  // What the pane shows (and copy copies): the live buffer during a session.
  const shownText = session ? session.draft : zpl;
  // The separator class pins the editor's CRLF facet at mount; keyed on the
  // baseline so the class cannot flip mid-session.
  const crlfKey = isPureCrlf(session ? session.baseline : zpl);
  // Spans cover only the text they were cut from, so a lagging shadow gives none.
  const pageSpans = shownText === zpl ? exportSpans : shadowDoc?.text === shownText ? shadowDoc.pageSpans : null;

  return { session, zpl, refusal, highlightedLines, pageLines, pageSpans, notices, shownText, crlfKey, drawnPage };
}
