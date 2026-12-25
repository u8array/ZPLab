import { useRef } from "react";
import type { OutputRoute } from "../lib/outputChoice";
import { writesCurrentPageOnly } from "../lib/outputPages";
import { printEncodeIssue } from "../lib/printEncode";
import { enterVerdict, NO_ENTER_MEMORY, withoutStop, type EnterMemory } from "../lib/printEnter";
import { printFields, type PrintField } from "../lib/printFields";
import { selectEffectivePreviewProvider, selectRenderPrintVariables, useLabelStore } from "../store/labelStore";

export function usePrintFields(route: OutputRoute): readonly PrintField[] {
  const label = useLabelStore((s) => s.label);
  const pages = useLabelStore((s) => s.pages);
  const currentPageIndex = useLabelStore((s) => s.currentPageIndex);
  const variables = useLabelStore((s) => s.variables);
  const dataset = useLabelStore((s) => s.dataset);
  const columnMapping = useLabelStore((s) => s.columnMapping);
  const printed = useLabelStore(selectRenderPrintVariables);
  const renderer = useLabelStore(selectEffectivePreviewProvider);
  const currentPageOnly = useLabelStore((s) => writesCurrentPageOnly(s, route));
  return printFields({ label, pages, currentPageIndex, variables, dataset, columnMapping }, printed, route, renderer, currentPageOnly, printEncodeIssue);
}

interface PrintWrites {
  write: (id: string, value: string) => void;
  /** Writes the value Enter confirms and says whether Enter has to stop. */
  enter: (id: string, value: string) => boolean;
}

export function usePrintWrites(route: OutputRoute): PrintWrites {
  const memories = useRef(new Map<string, EnterMemory>());
  const memoryOf = (id: string) => memories.current.get(id) ?? NO_ENTER_MEMORY;
  const write = (id: string, value: string) => {
    const before = useLabelStore.getState().typedValues[id];
    useLabelStore.getState().setTypedValue(id, value);
    if (useLabelStore.getState().typedValues[id] !== before) memories.current.set(id, withoutStop(memoryOf(id)));
  };
  const enter = (id: string, value: string) => {
    useLabelStore.getState().setTypedValue(id, value);
    const s = useLabelStore.getState();
    const fields = printFields(s, selectRenderPrintVariables(s), route, selectEffectivePreviewProvider(s), writesCurrentPageOnly(s, route), printEncodeIssue);
    const field = fields.find((f) => f.variable.id === id);
    // The stop is kept under the value that prints, which the field shows from then on.
    const verdict = enterVerdict(memoryOf(id), field?.variable.defaultValue ?? value, field?.findings ?? []);
    memories.current.set(id, verdict.memory);
    return verdict.stop;
  };
  return { write, enter };
}
