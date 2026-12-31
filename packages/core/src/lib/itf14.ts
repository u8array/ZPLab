import type { PreflightProducerResult } from "../types/preflight";
import { ALL_DIGITS, checkDigitMismatch, validateCheckedDigits, type EanUpcValidation } from "./eanUpcValidate";
import { mod10CheckDigit } from "./gs1";

const DATA_DIGITS = 13;

/** With `printerAddsCheck` the field holds the 13 data digits, without it all 14. Null for content ^B2 cannot encode. */
export function validateItf14(content: string, printerAddsCheck: boolean): EanUpcValidation | null {
  if (content !== "" && !ALL_DIGITS.test(content)) return null;
  return validateCheckedDigits(content, DATA_DIGITS, mod10CheckDigit, printerAddsCheck ? "printer" : "field");
}

/** ^B2 prints a typed check digit as it is, so a wrong one reaches the symbol. */
export function itf14CheckFindings(content: string, printerAddsCheck: boolean): PreflightProducerResult[] {
  const v = validateItf14(content, printerAddsCheck);
  return v?.status === "badCheck" ? [checkDigitMismatch(v.got, v.expected)] : [];
}
