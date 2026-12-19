import { asEmitted, emittedTemplatePayload, getEntry, gs1StaticUnparsed, isGs1Active, moduleWidthPropOf, usesPlainCode128Escape, type LeafObject } from "../registry";
import {
  barBoxDots,
  boundsAreApprox,
  inkRunsLeftOfAnchor,
  objectBoundsDots,
  offLabelPlacement,
  ownLabelRectDots,
  type ObjectBoundsCtx,
} from "./objectBounds";
import { quietZoneFindings } from "./quietZone";
import { objectRotation } from "../registry/rotation";
import { atEmittedOrigin, emittedAnchorDots } from "./emittedAnchor";
import { resolveDeviceFontId } from "./customFonts";
import { suspiciousCharDetail } from "./suspiciousChars";
import { escapeGs1FdValue, GS1_DATABAR_FNC1, GS1_GS, gs1SeparatorFollows, parseGs1ToSegments, typedGs1Parts, typedGs1Shape, typedSegmentValue, validateGs1Segment, validateGs1SegmentResolved } from "./gs1";
import { DATAMATRIX_FD_ESCAPE, typedGs1ToDataMatrixFd } from "./dataMatrixFd";
import { gs1CarrierFor, planGs1Fd } from "./gs1Plan";
import { extractTemplateRefs, hasTemplateMarkers, pickEmbedChar } from "./fnTemplate";
import { hasClockMarkers, pickClockChars } from "./fcTemplate";
import { planCode128Fd, planHasLoss } from "./code128Plan";
import { resolveControlMarkers } from "../types/controlKey";
import { classifyField } from "./variableField";
import { isLoneMarker, markerOf, recordsRead } from "../types/Variable";
import { parseContent, typedContentIncompleteRows, typedContentMarkerFindings } from "./typedContent";
import { boundColumnIndex, getObjectStringContent, recordsReadBy, resolveForRow, variableSubstitutions } from "./variableBinding";
import { fnConsumerBuckets, isModeDLeaf } from "./gs1ModeDFns";
import { pageSlotConflicts } from "./slotConflicts";
import { emptyEmbedRefs } from "./embedEmpty";
import { isPrintedBlank } from "./zebraTextLayout";
import { resolveTextMode } from "../registry/text";
import { fieldPayload, needsFieldHex } from "../registry/zplHelpers";
import { isBlankBarcodeContent } from "../registry/contentSpec";
import type { ColumnMapping, Variable } from "../types/Variable";
import type { PageLabel } from "../types/LabelConfig";
import type { PageJob } from "./zplGenerator";
import type { Unit } from "./units";
import { designIdOf, exportableCopies, isRepeatCopy } from "./repeatCopyId";
import type { PrintedRow } from "./repeatCopies";
import {
  PREFLIGHT_KINDS,
  PREFLIGHT_SEVERITIES,
  PREFLIGHT_SEVERITY,
  type PreflightFinding,
  type PreflightKind,
} from "../types/preflight";

export { PREFLIGHT_KINDS, PREFLIGHT_SEVERITIES, PREFLIGHT_SEVERITY };
export type { PreflightFinding, PreflightKind };

/** Untouched-field grace: drop emptyContent findings for just-created,
 *  still-selected objects (store `pristineEmptyIds`) so the panel does not
 *  nag while the user is configuring what they just dropped. Every other
 *  kind passes through; the grace ends on first deselect. */
export function suppressPristineEmpty(
  findings: PreflightFinding[],
  pristineIds: readonly string[],
): PreflightFinding[] {
  if (pristineIds.length === 0) return findings;
  const pristine = new Set(pristineIds);
  return findings.filter((f) => f.kind !== "emptyContent" || !pristine.has(f.objectId));
}

interface MarkerValueDeps {
  label: PageLabel;
  /** The job the findings are for, every job of the page where unset. */
  job?: PageJob;
  variables: readonly Variable[];
  dataset: { headers: readonly string[]; rows: readonly (readonly string[])[] } | null;
  columnMapping: ColumnMapping | null;
  slotless?: boolean;
}

// Per-leaf cache: the row-walk over a large CSV must not rerun every render.
// The key holds the variables the leaf reads and the records a print reads, so a typed value does not invalidate it.
const markerValueCache = new WeakMap<
  LeafObject,
  Omit<MarkerValueDeps, "variables" | "label" | "job"> & { refs: readonly (Variable | undefined)[]; perPrint: number; findings: PreflightFinding[] }
>();

/** A # in a value of a ^BR field. No escape exists, so the value ships as written and the finding names it. */
const databarFnc1InValue = (type: string, ai: string, value: string): string | null =>
  type === "gs1databar" && value.includes(GS1_DATABAR_FNC1)
    ? `(${ai}) "${GS1_DATABAR_FNC1}" prints as the FNC1 separator of ^BR`
    : null;

const sameVariable = (a: Variable | undefined, b: Variable | undefined): boolean =>
  a === b || (!!a && !!b && (Object.keys({ ...a, ...b }) as (keyof Variable)[]).every((key) => a[key] === b[key]));

const invocationMessage = (names: string) =>
  `">" before an invocation character in ${names} prints as a barcode invocation, not text`;

const HOST_ESCAPE_SHOWN = 5;

// A quotation mark or a non-printable character would be misread inside the quotes.
const quotedChar = (char: string): string =>
  char > " " && char <= "~" && char !== '"' ? `"${char}"` : `U+${(char.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")}`;

const shownChars = (chars: readonly string[]): string =>
  chars.slice(0, HOST_ESCAPE_SHOWN).map(quotedChar).join(", ") + (chars.length > HOST_ESCAPE_SHOWN ? ", …" : "");

const AI_OR_STRAY = /\(\d{2,4}\)|[() ]/g;

/** The default value without the parentheses and spaces that mode D strips, plus those characters. Parentheses around an AI stay. */
function gs1HostReading(value: string): { kept: string; stray: string[] } {
  const stray = new Set<string>();
  // Without parentheses around the first AI the parser reads every parenthesis as part of a value.
  const typed = /^ *\(\d{2,4}\)/.test(value);
  const kept = value.replace(typed ? AI_OR_STRAY : /[() ]/g, (match) => {
    if (match.length > 1) return match;
    stray.add(match);
    return "";
  });
  return { kept, stray: [...stray] };
}

// A host cannot read the catalog, so the sentence names the table by AI prefix.
const GS1_SEPARATOR_EXCEPTIONS = 'An AI whose first two digits are 00 to 04, 11 to 20, 31 to 36 or 41 needs no ">8" after its value';

/** Warnings for what a GS1-128 writes beyond the character escapes, as the host must write it. */
function gs1HostDuties(name: string, given: string): string[] {
  const value = gs1HostReading(given).kept;
  const segs = parseGs1ToSegments(value) ?? [];
  const duty = (text: string) => `${text}, and the host must write every value that way`;
  return [
    ...(segs.length > 0 && typedGs1Shape(value) === null ? [duty(`each AI in ${name} must stand in parentheses`)] : []),
    ...(segs.some((sg) => typedSegmentValue(sg.ai, sg.value) !== sg.value) ? [duty(`the GTIN in ${name} needs 14 digits with its check digit`)] : []),
    ...(segs.some((sg, i) => gs1SeparatorFollows(sg.ai, i === segs.length - 1))
      ? [`${duty(`">8" must stand between each AI value in ${name} and the next AI`)}. ${GS1_SEPARATOR_EXCEPTIONS}`]
      : []),
  ];
}

// The host's value is the whole data of such a field, so the field writes no fixed text around it.
const isGs1WholeField = (leaf: LeafObject, content: string): boolean =>
  isGs1Active(getEntry(leaf.type), leaf.props) && gs1CarrierFor(leaf.type) === "code128" && isLoneMarker(content);

// ^BR has no escape, so one of these in a host value changes what the symbol holds.
const DATABAR_NO_ESCAPE = `${GS1_DATABAR_FNC1}()`;

const isDatabarTemplate = (leaf: LeafObject, content: string): boolean =>
  isGs1Active(getEntry(leaf.type), leaf.props) && gs1CarrierFor(leaf.type) === "databar" && !isLoneMarker(content);

/** Warnings for the default value of a GS1-128 placeholder that a host must not write as it stands. */
export function gs1HostDefaultFindings(leaves: readonly LeafObject[], variables: readonly Variable[]): PreflightFinding[] {
  const byName = new Map(variables.map((v) => [v.name, v]));
  const out: PreflightFinding[] = [];
  for (const leaf of leaves) {
    const content = getObjectStringContent(leaf);
    if (content === undefined || !isGs1WholeField(leaf, content)) continue;
    const v = byName.get(extractTemplateRefs(content)[0] ?? "");
    if (!v) continue;
    if (v.defaultValue === "") continue;
    const { kept, stray } = gs1HostReading(v.defaultValue);
    const detail = !parseGs1ToSegments(kept)?.length
      ? `ZPLab cannot read the default value of ${v.name} as GS1 data, so it cannot name what the host must write`
      : stray.length > 0 ? `${shownChars(stray)} in ${v.name} must stay out of the data the host writes, apart from the parentheses around each AI` : null;
    if (detail) out.push({ objectId: leaf.id, kind: "markerValueUnsafe", severity: PREFLIGHT_SEVERITY.markerValueUnsafe, detail });
  }
  return out;
}

/** What the default values of a placeholder export ask of the host. */
function hostValueFindings(leaves: readonly LeafObject[], variables: readonly Variable[]): PreflightFinding[] {
  const byName = new Map(variables.map((v) => [v.name, v]));
  const out: PreflightFinding[] = [];
  for (const leaf of leaves) {
    const content = getObjectStringContent(leaf);
    if (content === undefined) continue;
    const read = [...new Set(extractTemplateRefs(content))].flatMap((name) => byName.get(name) ?? []);
    if (read.length === 0) continue;
    const warn = (detail: string) => out.push({ objectId: leaf.id, kind: "markerValueUnsafe", severity: PREFLIGHT_SEVERITY.markerValueUnsafe, detail });
    const names = (vars: readonly Variable[]) => vars.map((v) => v.name).join(", ");
    const entry = getEntry(leaf.type);
    const invoking = usesPlainCode128Escape(entry, leaf.props)
      ? read.filter((v) => planHasLoss(planCode128Fd(v.defaultValue, "templateValue"), "invocationRead"))
      : [];
    const gs1Whole = isGs1WholeField(leaf, content);
    const writtenBy = (v: Variable, text: string): string => {
      if (gs1Whole) return escapeGs1FdValue(text);
      const marker = markerOf(v.name);
      // Between two markers the text is fixed text of the field.
      const data = entry?.fieldData({ ...leaf, props: { ...leaf.props, content: marker + text + marker } } as never);
      const payload = data ? fieldPayload(data) : "";
      const start = payload.indexOf(marker);
      const end = payload.indexOf(marker, start + marker.length);
      return start < 0 || end < 0 ? text : payload.slice(start + marker.length, end);
    };
    const noEscape = isDatabarTemplate(leaf, content) ? DATABAR_NO_ESCAPE : "";
    const hostCannotWrite = (text: string): boolean => needsFieldHex(text) || [...noEscape].some((char) => text.includes(char));
    const keptOut: string[] = [];
    for (const v of read) {
      if (gs1Whole) gs1HostDuties(v.name, v.defaultValue).forEach((duty) => warn(duty));
      const written = writtenBy(v, v.defaultValue);
      const changed = written !== v.defaultValue;
      if (!changed && !hostCannotWrite(written)) continue;
      const rewritten: string[] = [];
      const barred: string[] = [];
      for (const char of new Set(v.defaultValue)) {
        // After the rewritten characters, only a character the host cannot write can still add to the answer.
        if ((!changed || rewritten.length > HOST_ESCAPE_SHOWN) && !hostCannotWrite(char)) continue;
        const one = writtenBy(v, char);
        if (hostCannotWrite(one)) barred.push(char);
        else if (one !== char) rewritten.push(char);
      }
      if (rewritten.length > 0) warn(`${shownChars(rewritten)} in ${v.name} must be written as this field requires, and the host must write every value the same way`);
      if (barred.length > 0) keptOut.push(`${shownChars(barred)} in ${v.name} must stay out of the values the host fills in`);
    }
    if (invoking.length > 0) warn(invocationMessage(names(invoking)));
    keptOut.forEach((detail) => warn(detail));
  }
  return out;
}

/** Export-side warning for typed-content, GS1 and block-mode marker values:
 *  the builder's Apply gate only covers authoring time, so a later CSV
 *  re-import, mapping change or edited default surfaces here, where the
 *  warnings track what prints. */
export function markerValueFindings(
  leaves: readonly LeafObject[],
  deps: MarkerValueDeps,
): PreflightFinding[] {
  const out: PreflightFinding[] = [];
  const finding = (leaf: LeafObject, kind: "markerValueUnsafe" | "gs1ValueInvalid" | "markerArmFailed" | "embedSlotEmpty", detail?: string): PreflightFinding => ({
    objectId: leaf.id,
    kind,
    severity: PREFLIGHT_SEVERITY[kind],
    detail,
  });
  const byName = new Map(deps.variables.map((v) => [v.name, v]));
  const perPrint = recordsRead(deps.variables);
  for (const leaf of leaves) {
    const content = getObjectStringContent(leaf);
    if (content === undefined || !hasTemplateMarkers(content)) continue;
    const leafEntry = getEntry(leaf.type);
    const gs1Data = isGs1Active(leafEntry, leaf.props);
    const typed = !gs1Data && !!leafEntry?.typedContent;
    const blockMode =
      !gs1Data && !typed && leaf.type === "text"
        ? resolveTextMode(leaf.props as Parameters<typeof resolveTextMode>[0])
        : null;
    const blockHazard = deps.slotless ? null : blockMode === "tb" ? "<" : blockMode === "fb" ? "\\" : null;
    if (!gs1Data && !typed && !blockHazard) continue;
    // A typed payload decodes its fields, so the refs must include the names inside them.
    const parsed = typed ? parseContent(content) : null;
    const refs = [content, ...Object.values(parsed?.fields ?? {})].flatMap(extractTemplateRefs).map((name) => byName.get(name));
    const hit = markerValueCache.get(leaf);
    if (
      hit &&
      hit.dataset === deps.dataset &&
      hit.columnMapping === deps.columnMapping &&
      hit.perPrint === perPrint &&
      hit.refs.length === refs.length &&
      hit.refs.every((v, i) => sameVariable(v, refs[i]))
    ) {
      out.push(...hit.findings);
      continue;
    }
    const findings: PreflightFinding[] = [];
    if (gs1Data) {
      if (isLoneMarker(content)) {
        // Single-bind: the runtime value IS the whole GS1 payload. The encode
        // badge already covers the ACTIVE substitution (defaults, or the
        // active row), so only the OTHER CSV rows need checking here; without
        // a dataset there is nothing the badge doesn't see.
        const rows = deps.dataset && deps.columnMapping ? recordsReadBy([content], deps.variables, deps.dataset) : [];
        const details: string[] = [];
        for (const rowIdx of rows) {
          const resolved = resolveForRow(content, rowIdx, deps.variables, deps.dataset, deps.columnMapping);
          const at = rowIdx < 0 ? "defaults" : `row ${rowIdx + 1}`;
          const segs = parseGs1ToSegments(resolved);
          if (segs === null || segs.length === 0) {
            details.push(`${at}: does not parse as GS1`);
          } else {
            for (const sg of segs) {
              const err = validateGs1Segment(sg.ai, sg.value);
              if (err) details.push(`${at}: (${sg.ai}) ${err}`);
              const fnc1 = databarFnc1InValue(leaf.type, sg.ai, sg.value);
              if (fnc1) details.push(`${at}: ${fnc1}`);
            }
          }
          if (details.length >= 4) break;
        }
        // The encode badge reads the default as GS1 data, where a # is legal in AI 8010.
        if (leaf.type === "gs1databar") {
          for (const sg of parseGs1ToSegments(resolveForRow(content, -1, deps.variables, deps.dataset, deps.columnMapping)) ?? []) {
            const fnc1 = databarFnc1InValue(leaf.type, sg.ai, sg.value);
            if (fnc1) details.push(`defaults: ${fnc1}`);
          }
        }
        if (details.length > 0) {
          findings.push(finding(leaf, "gs1ValueInvalid", details.slice(0, 3).join("; ") + (details.length > 3 ? "; …" : "")));
        }
      } else {
        const segments = parseGs1ToSegments(content, deps.variables);
        if (segments === null) {
          findings.push(finding(leaf, "gs1ValueInvalid", "variable widths no longer fit the AI structure"));
        } else {
          // Structure parses: validate every printing substitution per marker segment against the AI's
          // length/charset/date rules. The resolved value IS the runtime
          // value here, so an empty variable-AI value is a real error.
          // A 0-row dataset prints the defaults too, so validate them like the
          // no-dataset case rather than iterating an empty row set.
          const rows =
            deps.dataset && deps.columnMapping && deps.dataset.rows.length > 0
              ? recordsReadBy([content], deps.variables, deps.dataset)
              : [-1];
          const details = segments.flatMap((seg) => (hasTemplateMarkers(seg.value) ? [] : (databarFnc1InValue(leaf.type, seg.ai, seg.value) ?? [])));
          outer: for (const rowIdx of rows) {
            for (const seg of segments) {
              if (!hasTemplateMarkers(seg.value)) continue;
              const resolved = resolveForRow(seg.value, rowIdx, deps.variables, deps.dataset, deps.columnMapping);
              const at = rowIdx < 0 ? "defaults" : `row ${rowIdx + 1}`;
              const err = validateGs1SegmentResolved(seg.ai, seg.value, resolved, false);
              if (err) details.push(`${at}: (${seg.ai}) ${err}`);
              // GS1 DataMatrix: the ^BX escape char in a SUBSTITUTED value is
              // re-read as an escape sequence at print (FNC1 / de-doubling);
              // the literal-time doubling can't cover ^FN-inserted data. `_`
              // is a valid GS1 char, so the charset check won't catch it.
              if (leaf.type === "datamatrix" && resolved.includes(DATAMATRIX_FD_ESCAPE)) {
                details.push(`${at}: (${seg.ai}) "${DATAMATRIX_FD_ESCAPE}" collides with the ^BX escape character`);
              }
              const fnc1 = databarFnc1InValue(leaf.type, seg.ai, resolved);
              if (fnc1) details.push(`${at}: ${fnc1}`);
              if (details.length >= 4) break outer;
            }
          }
          if (details.length > 0) {
            findings.push(finding(leaf, "gs1ValueInvalid", details.slice(0, 3).join("; ") + (details.length > 3 ? "; …" : "")));
          }
        }
      }
    } else if (parsed) {
      const errors = typedContentMarkerFindings(
        parsed.type, parsed.fields, deps.variables, deps.dataset, deps.columnMapping,
      );
      for (const [field, chars] of Object.entries(errors)) {
        findings.push(finding(leaf, "markerValueUnsafe", `${field}: ${chars}`));
      }
      const rows = typedContentIncompleteRows(
        parsed.type, parsed.fields, deps.variables, deps.dataset, deps.columnMapping,
      );
      if (rows.length > 0) {
        const shown = rows.slice(0, 5).join(", ") + (rows.length > 5 ? ", …" : "");
        findings.push(finding(leaf, "markerValueUnsafe", rows[0] === 0 ? "incomplete with defaults" : `incomplete rows: ${shown}`));
      }
    } else if (blockHazard && !isLoneMarker(content)) {
      // ^TB/^FB run their block escaping over literals at emit and over
      // single-bind values via encodeDefault/fdForm, but a TEMPLATE slot
      // value is inserted raw at print, where a block-control char corrupts
      // the block. Shared ^FN slots make per-use escaping impossible, so warn.
      const dirty: string[] = [];
      for (const name of new Set(extractTemplateRefs(content))) {
        const v = byName.get(name);
        if (!v) continue;
        if (variableSubstitutions(v, deps.variables, deps.dataset, deps.columnMapping).some((val) => val.includes(blockHazard))) {
          dirty.push(v.name);
        }
      }
      if (dirty.length > 0) {
        findings.push(finding(
          leaf,
          "markerValueUnsafe",
          `"${blockHazard}" in ${dirty.join(", ")} breaks the ^${blockMode === "tb" ? "TB" : "FB"} block`,
        ));
      }
    }
    markerValueCache.set(leaf, { refs, perPrint, dataset: deps.dataset, columnMapping: deps.columnMapping, findings });
    out.push(...findings);
  }
  // ^FN slot-value checks (cross-leaf state, so outside the per-leaf cache):
  // shared slots emit raw; exclusive plain-^BC slots still leak `>` before an
  // invocation char, which the escape leaves verbatim by design.
  // One CSV row-walk per variable per run, not per warning channel. The dirty
  // predicates get chip-RESOLVED values (their plans see bytes); the encoding
  // comparison gets RAW values (the emit transforms unresolved defaults).
  const subsCache = new Map<string, { raw: string[]; resolved: string[] }>();
  const subsOf = (v: Variable) => {
    let subs = subsCache.get(v.id);
    if (!subs) {
      const raw = variableSubstitutions(v, deps.variables, deps.dataset, deps.columnMapping);
      subs = { raw, resolved: raw.map(resolveControlMarkers) };
      subsCache.set(v.id, subs);
    }
    return subs;
  };
  const substitutionsOf = (v: Variable): string[] => subsOf(v).resolved;
  const slotValueWarnings = (
    slots: Set<number>,
    leafPred: (leaf: LeafObject) => boolean,
    dirtyPred: (val: string) => boolean,
    message: (names: string) => string,
  ) => {
    if (slots.size === 0) return;
    for (const leaf of leaves) {
      if (!leafPred(leaf)) continue;
      const content = getObjectStringContent(leaf);
      if (content === undefined || !hasTemplateMarkers(content)) continue;
      const dirty: string[] = [];
      for (const name of new Set(extractTemplateRefs(content))) {
        const v = byName.get(name);
        if (!v || !slots.has(v.fnNumber)) continue;
        if (substitutionsOf(v).some(dirtyPred)) {
          dirty.push(v.name);
        }
      }
      if (dirty.length > 0) {
        out.push(finding(leaf, "markerValueUnsafe", message(dirty.join(", "))));
      }
    }
  };
  const plainLeaf = (leaf: LeafObject) => usesPlainCode128Escape(getEntry(leaf.type), leaf.props);
  const buckets = fnConsumerBuckets(leaves, deps.variables);
  // A placeholder export has no slot, so its values are judged per field.
  const slots = !deps.slotless;
  if (!slots) out.push(...hostValueFindings(leaves, deps.variables));
  if (slots) {
    slotValueWarnings(
      buckets.modeDShared,
      isModeDLeaf,
      (val) => val.includes(">"),
      (names) => `">" in ${names} prints as an invocation code (slot shared with a non-GS1 field)`,
    );
  }
  // Plain-^BC value channels: the LEAF shape picks the plan mode, the loss
  // kind picks the message. Known over-warn on mixed slots' template leaf
  // (the single-bind emit carries the invocation form there).
  const c0Message = (names: string) =>
    `control bytes in ${names} are dropped from the printed symbol (^FH path)`;
  if (slots) {
    slotValueWarnings(
      buckets.plainShared,
      plainLeaf,
      (val) => planHasLoss(planCode128Fd(val, "sharedRaw"), "rawUnescaped"),
      (names) => `">", "^" or "~" in ${names} corrupts the symbol (shared ^FN slot emits unescaped)`,
    );
    slotValueWarnings(
      buckets.plainShared,
      plainLeaf,
      (val) => planHasLoss(planCode128Fd(val, "sharedRaw"), "controlBytesDropped"),
      c0Message,
    );
    const conflicts = pageSlotConflicts(deps.label, leaves, deps.variables, (v) => subsOf(v).raw, deps.job, buckets);
    for (const leaf of leaves) {
      const conflicted = conflicts.get(leaf.id);
      if (!conflicted) continue;
      const names = [...new Set(extractTemplateRefs(getObjectStringContent(leaf) ?? ""))].filter((name) => conflicted.has(name));
      out.push(finding(leaf, "markerValueUnsafe", `${names.join(", ")} is bound by fields that encode it differently: every consumer prints the encoding of the field that emits the slot`));
    }
  }
  // Exclusive slots: a lone bind is a whole ^FD (invocation form covers
  // control bytes AND protects `>`+invocation sequences by encoding them);
  // a template value keeps ^FH and ships the sequences verbatim.
  const templateLeaf = (leaf: LeafObject) =>
    plainLeaf(leaf) && !isLoneMarker(getObjectStringContent(leaf) ?? "");
  const loneLeaf = (leaf: LeafObject) =>
    plainLeaf(leaf) && isLoneMarker(getObjectStringContent(leaf) ?? "");
  if (slots) {
    slotValueWarnings(
      buckets.plainExclusive,
      templateLeaf,
      (val) => planHasLoss(planCode128Fd(val, "templateValue"), "invocationRead"),
      invocationMessage,
    );
    slotValueWarnings(
      buckets.plainExclusive,
      loneLeaf,
      (val) => planHasLoss(planCode128Fd(val, "whole"), "invocationRead"),
      invocationMessage,
    );
    slotValueWarnings(
      buckets.plainExclusive,
      templateLeaf,
      (val) => planHasLoss(planCode128Fd(val, "templateValue"), "controlBytesDropped"),
      c0Message,
    );
    slotValueWarnings(
      buckets.plainExclusive,
      loneLeaf,
      (val) => planHasLoss(planCode128Fd(val, "whole"), "controlBytesDropped"),
      c0Message,
    );
  }
  // Exhausted ^FC/^FE candidate sets arm nothing at export: markers ship as
  // literal text. Mirror planTemplateHeader's scan exactly (skip only KNOWN
  // single-binds; include the chars the plain-^BC escape injects).
  const inScan = (c: string) => classifyField(c, deps.variables).kind !== "single";
  // Chips-only payloads arm no ^FE, so they neither constrain nor warn.
  const armsFe = (c: string) => hasTemplateMarkers(resolveControlMarkers(c));
  const clockPayloads: string[] = [];
  const templatePayloads: string[] = [];
  for (const leaf of leaves) {
    const c = getObjectStringContent(leaf);
    if (c === undefined || !inScan(c)) continue;
    const scan = emittedTemplatePayload(leaf, c, deps.variables);
    if (armsFe(c)) templatePayloads.push(scan);
    if (hasClockMarkers(c)) clockPayloads.push(scan);
  }
  const embedsDead = slots && templatePayloads.length > 0 && pickEmbedChar(templatePayloads) === null;
  const clocksDead = clockPayloads.length > 0 && pickClockChars(clockPayloads) === null;
  if (slots) {
    const cellsOf = (v: Variable) => (boundColumnIndex(v, deps.dataset, deps.columnMapping) === -1 ? undefined : subsOf(v).raw.slice(1));
    const records = deps.dataset?.rows.length ?? 0;
    const empty = emptyEmbedRefs(deps.label, leaves, deps.variables, { cellsOf, fullPrints: Math.floor(records / perPrint), shortLabels: records % perPrint }, deps.job);
    for (const leaf of leaves) {
      const names = empty.get(leaf.id);
      if (names) out.push(finding(leaf, "embedSlotEmpty", [...names].join(", ")));
    }
  }
  if (embedsDead || clocksDead) {
    for (const leaf of leaves) {
      const c = getObjectStringContent(leaf);
      if (c === undefined || !inScan(c)) continue;
      if ((embedsDead && armsFe(c)) || (clocksDead && hasClockMarkers(c))) {
        out.push(finding(leaf, "markerArmFailed"));
      }
    }
  }
  return out;
}

/** Current preflight findings for a page's leaves. Pass the EXPORTABLE leaves
 *  (includeInExport, not editor visibility) so the warnings track what actually
 *  prints. Pure projection of the document, recomputed as geometry and measured
 *  footprints settle. Runs the geometry producer, off-label and quiet zone, plus each type's
 *  own `preflight` producer (block-too-narrow, barcode module too small). */
export function computePreflight(
  leaves: readonly LeafObject[],
  ctx: ObjectBoundsCtx,
  unit: Unit,
): PreflightFinding[] {
  const findings: PreflightFinding[] = [];
  for (const leaf of leaves) {
    // An unregistered type has no emitter/bounds producer, so it prints
    // nothing; flag it and skip the checks that dereference the entry.
    const entry = getEntry(leaf.type);
    if (entry === undefined) {
      findings.push({ objectId: leaf.id, kind: "unknownType", severity: PREFLIGHT_SEVERITY.unknownType });
      continue;
    }
    const content = getObjectStringContent(leaf);
    const emitted = getObjectStringContent(asEmitted(leaf));
    const placed = atEmittedOrigin(leaf, ctx);
    const box = objectBoundsDots(placed, ctx);
    const textProps = leaf.type === "text"
      ? (leaf.props as { fontId?: string; printerFontName?: string })
      : undefined;
    const deviceFontId = textProps
      ? resolveDeviceFontId(textProps.fontId, textProps.printerFontName, ctx.label)
      : undefined;
    // A printed-blank text field draws a placeholder but emits nothing
    // visible: skip off-label here, the emptyContent check below owns the
    // blank-field signal.
    const blankText =
      leaf.type === "text" && emitted !== undefined && isPrintedBlank(emitted, deviceFontId);
    if (!blankText) {
      const placement = offLabelPlacement(
        emittedAnchorDots(leaf, ctx),
        box,
        ctx.label,
        inkRunsLeftOfAnchor(leaf),
      );
      const kind =
        placement === "outside" ? "offLabelOutside" : placement === "clipped" ? "offLabelClipped" : null;
      if (kind) {
        findings.push({ objectId: leaf.id, kind, severity: PREFLIGHT_SEVERITY[kind] });
      } else if (entry.quietZoneModules !== undefined && !boundsAreApprox(leaf, ctx.measured)) {
        const moduleDots = (leaf.props as object as Record<string, unknown>)[moduleWidthPropOf(leaf.type)];
        const bars = barBoxDots(placed, ctx);
        const rect = ownLabelRectDots(ctx.label, bars);
        const qz = quietZoneFindings(bars, rect, objectRotation(leaf.props), entry.quietZoneModules, Number(moduleDots));
        for (const r of qz) findings.push({ objectId: leaf.id, kind: r.kind, severity: PREFLIGHT_SEVERITY[r.kind], detail: r.detail });
      }
    }

    const produce = entry.preflight;
    if (produce) {
      for (const r of produce(leaf, { label: ctx.label, unit })) {
        findings.push({ objectId: leaf.id, kind: r.kind, severity: PREFLIGHT_SEVERITY[r.kind], detail: r.detail });
      }
    }

    // Cross-cutting: any content-bearing field (text, every barcode) can carry
    // invisible/ambiguous chars smuggled in via scan or foreign-tool import, so
    // check here once instead of duplicating the producer across every type.
    if (content !== undefined) {
      // GS1 fields carry a structural GS separator (0x1D) between chained AIs,
      // and a MaxiCode carrier message (modes 2/3 only; 5 is plain EEC data)
      // is GS-delimited by spec; intentional, not smuggled, so drop GS first.
      const gs1 = isGs1Active(entry, leaf.props);
      if (gs1StaticUnparsed(leaf.type, leaf.props, content)) {
        findings.push({
          objectId: leaf.id,
          kind: "gs1ContentUnparsed",
          severity: PREFLIGHT_SEVERITY.gs1ContentUnparsed,
          detail: "the printer receives the content unparsed",
        });
      }
      const gsStructural =
        gs1 ||
        (leaf.type === "maxicode" && [2, 3].includes((leaf.props as { mode?: number }).mode ?? 0));
      const scanned = gsStructural ? content.split(GS1_GS).join("") : content;
      let detail = suspiciousCharDetail(scanned);
      // Plain ^BC: read the emit plan's losses for this content. Serial is
      // excluded: the ^SN seed is filtered to alphanumerics anyway. Known
      // gap: an unencodable byte without any C0 (e.g. DEL plus Ä) drops
      // silently; C0_RE keys the drop loss, DEL alone is routing, not loss.
      const p = leaf.props as { serial?: unknown };
      if (usesPlainCode128Escape(entry, leaf.props) && !p.serial) {
        const templateFd = hasTemplateMarkers(resolveControlMarkers(content));
        const plan = planCode128Fd(content, templateFd ? "template" : "whole");
        for (const loss of plan.losses) {
          const msg = loss.kind === "invocationRead"
            ? `${loss.seqs.map((s) => `"${s}"`).join(", ")} read as barcode invocation codes, not text`
            : templateFd
              ? "control bytes in a template field are dropped from the printed symbol"
              : "control bytes are dropped from the printed symbol (payload has a character Code 128 cannot encode)";
          detail = detail ? `${detail}; ${msg}` : msg;
        }
      }
      if (detail) {
        // Hidden chars win over emptiness: NBSP/BOM-only content trims to empty
        // but carries invisible ink, so name it rather than call the field blank.
        findings.push({
          objectId: leaf.id,
          kind: "suspiciousChars",
          severity: PREFLIGHT_SEVERITY.suspiciousChars,
          detail,
        });
      } else if (
        leaf.type === "text" ? isPrintedBlank(emitted ?? "", deviceFontId) : isBlankBarcodeContent(emitted)
      ) {
        // Markers survive the check (case folding protects them), so bound and
        // template fields never fire here; a blank literal, serial seed or a
        // case-folded-empty device-font field is the state that prints a gap.
        findings.push({
          objectId: leaf.id,
          kind: "emptyContent",
          severity: PREFLIGHT_SEVERITY.emptyContent,
        });
      }
    }
  }
  return findings;
}

/** Data characters only: the AI catalog's canonical form differs from the
 *  caller's in punctuation, never in payload. */
const gs1DataChars = (s: string): string =>
  s.replaceAll("(", "").replaceAll(")", "").replaceAll(GS1_GS, "");

/** The catalog silently normalizes what it can parse: a 13-digit GTIN grows a
 *  computed check digit, stray characters vanish. Rewriting caller data without
 *  a word is worse than refusing it, so the difference is reported.
 *  A # in a ^BR value is reported too. */
export function gs1NormalizationFindings(leaves: readonly LeafObject[]): PreflightFinding[] {
  const out: PreflightFinding[] = [];
  for (const leaf of leaves) {
    const carrier = gs1CarrierFor(leaf.type);
    if (!carrier || !isGs1Active(getEntry(leaf.type), leaf.props)) continue;
    const content = getObjectStringContent(leaf) ?? "";
    if (content === "") continue;
    if (hasTemplateMarkers(content)) {
      // A whole-field binding is canonical: the row supplies the entire element
      // string, so there is no structure to derive. ^BR writes a template from
      // its segments, so it needs no (AI)value form. Raw content is judged by
      // its segments too, in markerValueFindings.
      if (!isLoneMarker(content) && carrier !== "databar" && content.startsWith("(")) {
        const shape = typedGs1Shape(content);
        // ^BX has to remove the parentheses itself and place every FNC1, so it
        // needs the catalog; ^BC mode D strips them in firmware and needs it
        // only to separate one AI from the next.
        const derivable =
          carrier === "datamatrix"
            ? typedGs1ToDataMatrixFd(content) !== null
            : shape !== null && (shape.length === 1 || typedGs1Parts(content) !== null);
        if (!derivable) {
          out.push({
            objectId: leaf.id,
            kind: "gs1ValueInvalid",
            severity: PREFLIGHT_SEVERITY.gs1ValueInvalid,
            detail:
              shape === null
                ? "GS1 content with a variable must be written as (AI)value"
                : "an AI here is not in the catalog, so the separator after it cannot be placed",
          });
        }
      }
      continue;
    }
    if (carrier === "databar") {
      for (const seg of parseGs1ToSegments(content) ?? []) {
        const fnc1 = databarFnc1InValue(leaf.type, seg.ai, seg.value);
        if (fnc1) out.push({ objectId: leaf.id, kind: "gs1ValueInvalid", severity: PREFLIGHT_SEVERITY.gs1ValueInvalid, detail: fnc1 });
      }
    }
    const canonical = planGs1Fd(content, carrier).bwipText;
    if (gs1DataChars(canonical) === gs1DataChars(content)) continue;
    out.push({
      objectId: leaf.id,
      kind: "gs1ValueInvalid",
      severity: PREFLIGHT_SEVERITY.gs1ValueInvalid,
      detail: `the payload was rewritten to ${canonical}`,
    });
  }
  return out;
}

/** The ZPL guide's ^FE list (p. 192) is a guarantee floor, not proof other
 *  firmware ignores it: hence "spec-guaranteed", never "only". */
const FE_PRINTERS = "ZD421C/D, ZD621D/T, ZT411/421, ZT510, ZT610/620";

/** Fields mixing literal text with variable slots have no wire form other
 *  than ^FE, which not every firmware resolves; a whole-field binding emits
 *  plain ^FN and is unaffected. */
export function templateFieldFindings(
  leaves: readonly LeafObject[],
  variables: readonly Variable[],
): PreflightFinding[] {
  const out: PreflightFinding[] = [];
  for (const leaf of leaves) {
    const content = getObjectStringContent(leaf);
    if (content === undefined) continue;
    const field = classifyField(content, variables);
    // refs empty means no marker names a variable (clock token, control chip,
    // orphan): markersToEmbeds arms no ^FE for any of those.
    if (field.kind !== "template" || field.refs.length === 0) continue;
    out.push({
      objectId: leaf.id,
      kind: "printerSupportLimited",
      severity: PREFLIGHT_SEVERITY.printerSupportLimited,
      detail: `mixed text and variables emit ^FE (spec-guaranteed on ${FE_PRINTERS})`,
    });
  }
  return out;
}

/** Copy findings under their source's id, once per kind, skipping what `own` already holds. */
export function copyFindingsBySource(copyFindings: readonly PreflightFinding[], own: readonly PreflightFinding[]): PreflightFinding[] {
  const seen = new Set(own.map((f) => `${f.kind}:${f.objectId}`));
  return copyFindings.flatMap((f) => {
    const objectId = designIdOf(f.objectId);
    const key = `${f.kind}:${objectId}`;
    if (seen.has(key)) return [];
    seen.add(key);
    return [{ ...f, objectId }];
  });
}

/** Findings of the design's objects and of the copies on other labels of the row. */
export function findingsByRaiser(findings: readonly PreflightFinding[]): { own: PreflightFinding[]; copies: PreflightFinding[] } {
  const ofCopy = (f: PreflightFinding) => isRepeatCopy({ id: f.objectId });
  return { own: findings.filter((f) => !ofCopy(f)), copies: findings.filter(ofCopy) };
}

/** Where the copies of repeating leaves print off their labels.
 *  A copy nobody drew is measured by its source, an estimate where its label reads another record. */
export function repeatCopyPlacementFindings(
  printed: PrintedRow,
  given: ObjectBoundsCtx,
  unit: Unit,
): PreflightFinding[] {
  const copyLeaves = exportableCopies(printed.objects);
  // A copy resolves with the variables of its row alone.
  const ctx = { ...given, variables: printed.variables };
  const known = ctx.measured;
  const measured = known && new Map(copyLeaves.flatMap((l) => {
    const footprint = known.get(l.id) ?? known.get(designIdOf(l.id));
    return footprint ? [[l.id, footprint] as const] : [];
  }));
  return computePreflight(copyLeaves, { ...ctx, measured }, unit).filter((f) => f.kind === "offLabelOutside" || f.kind === "offLabelClipped");
}
