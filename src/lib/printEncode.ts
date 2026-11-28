import bwipjs from "bwip-js/browser";
import { barcodeEncodeIssueWith, type BwipEngine } from "@zplab/core/lib/barcodeDims";
import type { PrintEncoder } from "./printFields";

/** Why a resolved barcode does not encode for print, as the headless report checks it. */
export const printEncodeIssue: PrintEncoder = (resolved, dpmm) => barcodeEncodeIssueWith(bwipjs as unknown as BwipEngine, resolved, dpmm);
