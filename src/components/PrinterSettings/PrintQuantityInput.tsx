import { useT } from "../../hooks/useT";
import { useLabelStore, selectEditorFrozen } from "../../store/labelStore";
import { ZplBoundedIntInput } from "./zplFieldPrimitives";

/** The labels each print of the design asks the printer for (^PQ q). The printer settings and the
 *  output dialog share this one control, so both show and write the same value the same way. */
export function PrintQuantityInput() {
  const t = useT();
  const printQuantity = useLabelStore((s) => s.label.printQuantity ?? 1);
  const setLabelConfig = useLabelStore((s) => s.setLabelConfig);
  // The store drops the write while the editor is locked, and a field that snaps back reads as broken.
  const frozen = useLabelStore(selectEditorFrozen);
  return (
    <ZplBoundedIntInput
      label={t.label.printQuantity}
      command="^PQ"
      min={1}
      max={99999999}
      value={printQuantity}
      // 1 is the printer's own default, so the design leaves ^PQ out for it.
      onChange={(v) => setLabelConfig({ printQuantity: v !== undefined && v > 1 ? v : undefined })}
      disabled={frozen}
      hint={frozen ? t.printerSettings.frozenHint : undefined}
    />
  );
}
