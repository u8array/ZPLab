import type { StateCreator } from 'zustand';
import {
  emitsSameBytes,
  nextFreeFnNumber,
  validateVariablesUnique,
  isValidVariableName,
  isRefusedPrompt,
  stripMarkerDelimiters,
  isUsableSlot,
  withPrompt,
  type Variable,
  type VariableInput,
} from '@zplab/core/types/Variable';
import { rewriteTemplateMarkers } from '../labelStore.internals';
import { dropPageOverlays } from '@zplab/core/lib/pageOverlay';
import { removeVariables } from '@zplab/core/lib/variableRemoval';
import { selectEditorFrozen } from '../labelStore.selectors';
import type { LabelState } from '../labelStore';

import { newId } from "@zplab/core/lib/ids";
export interface VariablesSlice {
  /** Document-level template variables. Fields reference them via `«name»`
   *  content markers; export emits `^FN{fnNumber}^FD{defaultValue}^FS`.
   *  Order is user-controlled and surfaces in the Variables panel. */
  variables: Variable[];

  /** Create a new variable. Returns the id, or null where the name, slot or prompt is refused or no slot is free. */
  addVariable: (input: VariableInput) => string | null;
  /** Patch fields on an existing variable. Rejects silently on a name or slot conflict or an invalid prompt. A name change ripples through every `«oldName»` marker, and an fnNumber, default or prompt change drops the page overlays. */
  updateVariable: (id: string, changes: Partial<Omit<Variable, 'id'>>) => void;
  /** Delete a variable and unbind every field that referenced it
   *  across every page. */
  removeVariable: (id: string) => void;
  /** Bulk-replace the variables list. Used by the mapping-modal Apply
   *  path so add-variable-inline commits atomically with the new
   *  mapping. Cleanup of bindings still goes through `removeVariable`. */
  setVariables: (variables: Variable[]) => void;
}

export const createVariablesSlice: StateCreator<LabelState, [], [], VariablesSlice> = (set, get) => ({
  variables: [],

  addVariable: (input) => {
    const state = get();
    if (selectEditorFrozen(state)) return null;
    const trimmedName = input.name.trim();
    if (!isValidVariableName(trimmedName)) return null;
    if (state.variables.some((v) => v.name === trimmedName)) return null;
    if (isRefusedPrompt(input.prompt)) return null;

    let fnNumber: number;
    if (input.fnNumber !== undefined) {
      if (!isUsableSlot(input.fnNumber)) return null;
      if (state.variables.some((v) => v.fnNumber === input.fnNumber)) return null;
      fnNumber = input.fnNumber;
    } else {
      const next = nextFreeFnNumber(state.variables.map((v) => v.fnNumber));
      if (next === null) return null;
      fnNumber = next;
    }

    const variable = withPrompt({
      id: newId(),
      name: trimmedName,
      fnNumber,
      // A default is a literal fallback; strip marker delimiters so it can't
      // smuggle a nested «marker» that preview resolves but single-bind export
      // emits verbatim (silent preview/export drift).
      defaultValue: stripMarkerDelimiters(input.defaultValue ?? ''),
      ...(input.comment !== undefined ? { comment: input.comment } : {}),
    }, input.prompt ?? '');
    set((s) => ({ variables: [...s.variables, variable] }));
    return variable.id;
  },

  updateVariable: (id, changes) =>
    set((state) => {
      if (selectEditorFrozen(state)) return {};
      const existing = state.variables.find((v) => v.id === id);
      if (!existing) return {};

      let patched = changes;
      if (changes.name !== undefined) {
        const trimmed = changes.name.trim();
        if (!isValidVariableName(trimmed)) return {};
        if (state.variables.some((v) => v.id !== id && v.name === trimmed)) return {};
        patched = { ...patched, name: trimmed };
      }
      if (changes.fnNumber !== undefined) {
        if (!isUsableSlot(changes.fnNumber)) return {};
        if (state.variables.some((v) => v.id !== id && v.fnNumber === changes.fnNumber)) return {};
      }
      if (isRefusedPrompt(changes.prompt)) return {};
      // A default is a literal fallback: strip marker delimiters so it can't
      // carry a nested «marker» (preview would resolve it, single-bind export
      // emits it verbatim).
      if (changes.defaultValue !== undefined) {
        patched = { ...patched, defaultValue: stripMarkerDelimiters(changes.defaultValue) };
      }

      const edited = { ...existing, ...patched };
      const replacement = changes.prompt !== undefined ? withPrompt(edited, changes.prompt) : edited;
      const next: Partial<LabelState> = {
        variables: state.variables.map((v) => (v.id === id ? replacement : v)),
      };
      let pages = state.pages;
      // Rename ripple: every `«oldName»` marker in any object's content
      // needs to point at the new name, otherwise the templates dangle.
      if (patched.name !== undefined && patched.name !== existing.name) {
        const oldName = existing.name;
        const newName = patched.name;
        pages = pages.map((page) => ({
          ...page,
          objects: rewriteTemplateMarkers(page.objects, oldName, newName),
        }));
      }
      // The declaration lives in raw overlay segments, so drop the overlays and let those pages regenerate it.
      if (!emitsSameBytes(existing, replacement)) pages = dropPageOverlays(pages);
      if (pages !== state.pages) next.pages = pages;
      return next;
    }),

  setVariables: (variables) =>
    set((state) => {
      if (selectEditorFrozen(state)) return {};
      if (!validateVariablesUnique(variables)) return {};
      return { variables };
    }),

  removeVariable: (id) =>
    set((state) => {
      if (selectEditorFrozen(state)) return {};
      const next = removeVariables(state, new Set([id]));
      if (next === state) return {};
      return {
        variables: next.variables,
        ...(next.pages !== state.pages ? { pages: next.pages } : {}),
        ...(next.columnMapping !== state.columnMapping ? { columnMapping: next.columnMapping } : {}),
      };
    }),
});
