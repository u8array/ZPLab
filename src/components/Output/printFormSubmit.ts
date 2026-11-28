export const PRINT_FORM_ID = "print-form";

/** Lets Enter in the last field submit through a button outside the form. */
export const submitsPrintForm = { type: "submit", form: PRINT_FORM_ID } as const;

/** Focuses and selects the first field, so the next label overwrites it. */
export function focusPrintForm(): void {
  const first = document.getElementById(PRINT_FORM_ID)?.querySelector("input");
  first?.focus();
  first?.select();
}
