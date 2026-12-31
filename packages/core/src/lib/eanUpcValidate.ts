/**
 * Inline EAN/UPC field validation: length progress + check digit. Pure, no UI.
 *
 * Typing is capped at N data digits, but imported/parsed content can carry the
 * full code (N+1, the check digit included). N data digits get a computed check, an N+1 full code is verified, longer content is rejected.
 */

import type { PreflightProducerResult } from "../types/preflight";
import { eanCheckDigit, upceCheckDigit } from "./barcodeCheckDigits";

export type EanUpcType = "ean13" | "ean8" | "upca" | "upce";
export type EanUpcStatus = "empty" | "short" | "complete" | "badCheck" | "tooLong";

export interface EanUpcValidation {
  status: EanUpcStatus;
  /** Digits the field takes, the check digit included where the field holds it. */
  fieldLen: number;
  /** Digits entered so far, capped at fieldLen. */
  digits: string;
  remaining: number;
  /** Valid check digit, present when status is "complete". */
  checkDigit?: string;
  /** Full code incl. check digit, present when status is "complete". */
  fullCode?: string;
  /** badCheck only: the check digit that was expected / the one that was given. */
  expected?: string;
  got?: string;
}

const SPECS: Record<EanUpcType, { dataLen: number; check: (digits: string) => string }> = {
  ean13: { dataLen: 12, check: (d) => eanCheckDigit(d, 1, 3) },
  ean8: { dataLen: 7, check: (d) => eanCheckDigit(d, 3, 1) },
  upca: { dataLen: 11, check: (d) => eanCheckDigit(d, 3, 1) },
  upce: { dataLen: 6, check: (d) => upceCheckDigit(d) },
};

/** Who supplies the check digit: the printer appends it, the field holds it, or either as with EAN and UPC. */
export type CheckDigitFrom = "printer" | "field" | "either";

/** `all` is the digits of the field, `dataLen` their count without the check digit. */
export function validateCheckedDigits(
  all: string,
  dataLen: number,
  check: (data: string) => string,
  from: CheckDigitFrom,
): EanUpcValidation {
  const fieldLen = from === "field" ? dataLen + 1 : dataLen;
  const longest = from === "printer" ? dataLen : dataLen + 1;
  const entered = { fieldLen, digits: all.slice(0, fieldLen) };
  if (all.length === 0) return { status: "empty", ...entered, remaining: fieldLen };
  if (all.length < fieldLen) return { status: "short", ...entered, remaining: fieldLen - all.length };
  if (all.length > longest) return { status: "tooLong", ...entered, remaining: 0 };
  const data = all.slice(0, dataLen);
  const checkDigit = check(data);
  const got = all.slice(dataLen);
  return got === "" || got === checkDigit
    ? { status: "complete", ...entered, remaining: 0, checkDigit, fullCode: data + checkDigit }
    : { status: "badCheck", ...entered, remaining: 0, expected: checkDigit, got };
}

export function validateEanUpc(type: EanUpcType, raw: string): EanUpcValidation {
  const { dataLen, check } = SPECS[type];
  return validateCheckedDigits(raw.replace(/\D/g, ""), dataLen, check, "either");
}

export const ALL_DIGITS = /^[0-9]+$/;

export const checkDigitMismatch = (got?: string, expected?: string): PreflightProducerResult => ({
  kind: "checkDigitMismatch",
  detail: `${got} ≠ ${expected}`,
});

/** Registry `valuePreflight` for a check digit the printer computes. Non-digit content yields no findings. */
export function checkDigitPreflight(type: EanUpcType): (printed: { props: { content: string } }) => PreflightProducerResult[] {
  return ({ props: { content } }) => {
    if (!ALL_DIGITS.test(content)) return [];
    const v = validateEanUpc(type, content);
    return v.status === "badCheck" ? [checkDigitMismatch(v.got, v.expected)] : [];
  };
}
