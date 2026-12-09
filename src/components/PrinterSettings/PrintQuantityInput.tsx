import { useT } from "../../hooks/useT";
import { useLabelStore, selectEditorFrozen } from "../../store/labelStore";
import { ZplBoundedIntInput } from "./zplFieldPrimitives";

/** The labels each print asks for. */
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
      onChange={(v) => {
        const next = v ?? 1;
        // An imported design may carry ^PQ1, and leaving the field unedited must not strip it.
        if (next === printQuantity) return;
        // 1 is the printer's own default, so the design leaves ^PQ out for it.
        setLabelConfig({ printQuantity: next > 1 ? next : undefined });
      }}
      required
      disabled={frozen}
      hint={frozen ? t.printerSettings.frozenHint : undefined}
    />
  );
}
