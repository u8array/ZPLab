import { generateZPL } from "@zplab/core/lib/zplGenerator";
import { stripSidecarComments } from "@zplab/core/lib/zplLabelMeta";
import type { PageLabel } from "@zplab/core/types/LabelConfig";
import { isGroup, withoutStoredFormat, type LabelObject } from "@zplab/core/types/Group";
import type { DesignVariable } from "@zplab/core/types/Variable";
import { applyBindingToTree, clockCtxFromLabel, getObjectStringContent, type ActiveRow } from "@zplab/core/lib/variableBinding";
import { asEmitted, ctrlParityFor } from "@zplab/core/registry";
import { printedRow } from "@zplab/core/lib/repeatCopies";
import { labelsReached } from "@zplab/core/lib/labelsAcross";
import { isBlankBarcodeContent } from "@zplab/core/registry/contentSpec";
import { placeholderContentFor, samplePropsFor } from "@zplab/core/registry/placeholderContent";

/** Blank fields rendered with their symbology sample, so the preview overlay
 *  matches the canvas (which shows the same sample behind the warning frame).
 *  Overlay-only: print and export keep the empty ^FD. */
function withBlankSamples(objects: LabelObject[]): LabelObject[] {
  return objects.map((o): LabelObject => {
    if (isGroup(o)) return { ...o, children: withBlankSamples(o.children) };
    const content = getObjectStringContent(asEmitted(o));
    if (content === undefined || !isBlankBarcodeContent(content)) return o;
    const sample = placeholderContentFor(o.type, o.props);
    if (!sample) return o;
    return { ...o, props: { ...samplePropsFor(o.type, o.props), content: sample } } as LabelObject;
  });
}

/** The ZPL Labelary and the printer render: row-substituted and flat without ^FN, so the render matches
 *  the print. Only the preview overlay opts into blank-field samples, a print never puts sample data on
 *  paper. `label` carries the page's ^JM override, because the emitted dots live in that density. */
export function buildPreviewZpl(
  label: PageLabel,
  objects: LabelObject[],
  variables: readonly DesignVariable[],
  active: ActiveRow | null,
  opts: { blankSamples?: boolean } = {},
): string {
  // The row comes first, as a field takes the record of the label it lies on.
  const row = printedRow(objects, { label, variables }, labelsReached(label, active));
  const substituted = applyBindingToTree(row.objects, row.variables, active, "preview", clockCtxFromLabel(label), ctrlParityFor);
  const previewed = opts.blankSamples ? withBlankSamples(substituted) : substituted;
  // A preview is never re-imported, so nothing but printer bytes goes to the renderer,
  // and a render must print, so the format is not stored (^DF prints nothing, p.1704) and nothing is asked.
  return stripSidecarComments(generateZPL(withoutStoredFormat(label), previewed, []));
}
