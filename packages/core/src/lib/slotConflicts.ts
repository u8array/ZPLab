import { exportableLeaves, type LabelObject } from "../types/Group";
import { classifyField } from "./variableField";
import { planCode128Fd } from "./code128Plan";
import { ctrlParityFor, getEntry, loneBindForm, RAW_FORM, takesSlot, usesPlainCode128Escape, type LeafObject } from "../registry";
import { resolveControlMarkers } from "../types/controlKey";
import { extractTemplateRefs } from "./fnTemplate";
import { getObjectStringContent } from "./variableBinding";
import { fnConsumerBuckets, type FnConsumerBuckets } from "./gs1ModeDFns";
import { writtenRows, type PageJob } from "./zplGenerator";
import type { PageLabel } from "../types/LabelConfig";
import { formSlotOf, type PrintedVariable, type Variable } from "../types/Variable";

/** The slot forms a consumer accepts, derived from the raw value. */
type SlotAccepts = (raw: string) => readonly string[];

const RAW: SlotAccepts = (raw) => [raw];
const RAW_OR_BYTES: SlotAccepts = (raw) => [raw, resolveControlMarkers(raw)];

export interface SlotConflicts {
  fns: Set<number>;
  /** Leaves that consume a conflicted slot; findings must not blame others. */
  consumerIds: Set<string>;
}

/** Slots with no form every consumer accepts: the emitting field wins and every
 *  other consumer prints that encoding. Values must be RAW with chips unresolved,
 *  since the consumers resolve them. With `ownData` only a slot a mixed field reads counts. */
export function slotEncodingConflicts(
  objects: readonly LabelObject[],
  variables: readonly Variable[],
  substitutionsOf: (v: Variable) => readonly string[] = (v) => [v.defaultValue],
  ownData = false,
  buckets: FnConsumerBuckets = fnConsumerBuckets(objects, variables),
): SlotConflicts {
  const byName = new Map(variables.map((v) => [v.name, v]));
  const perSlot = new Map<
    number,
    { consumers: SlotAccepts[]; vars: Set<Variable>; leafIds: string[]; embedded: boolean }
  >();
  const note = (v: Variable, accepts: SlotAccepts, leafId: string, embedded: boolean) => {
    const slot =
      perSlot.get(v.fnNumber) ??
      { consumers: [], vars: new Set<Variable>(), leafIds: [], embedded: false };
    slot.consumers.push(accepts);
    slot.vars.add(v);
    slot.leafIds.push(leafId);
    slot.embedded ||= embedded;
    perSlot.set(v.fnNumber, slot);
  };
  for (const leaf of exportableLeaves(objects)) {
    const c = getObjectStringContent(leaf);
    if (c === undefined) continue;
    const entry = getEntry(leaf.type);
    // An unregistered type emits nothing, so it consumes no slot.
    if (!entry) continue;
    if (!takesSlot(leaf, variables)) continue;
    const cls = classifyField(c, variables);
    if (cls.kind === "single") {
      // fdFieldFor encodes the single-bind value; a plain-^BC lone bind on a
      // shared slot is degraded to sharedRaw by the emit (barcode1d, rawFdFns).
      const form = loneBindForm(leaf);
      const encode =
        usesPlainCode128Escape(entry, leaf.props) && buckets.plainShared.has(cls.variable.fnNumber)
          ? (s: string) => planCode128Fd(s, "sharedRaw").fd
          : form.key === RAW_FORM ? undefined : form.write;
      note(cls.variable, encode ? (raw) => [encode(raw)] : RAW, leaf.id, false);
      continue;
    }
    // A type whose template keeps the byte also accepts it, since a lone bind of its kind writes bytes into the slot.
    const accepts = ctrlParityFor(leaf) === "byte" ? RAW_OR_BYTES : RAW;
    for (const name of extractTemplateRefs(c)) {
      const v = byName.get(name);
      if (v) note(v, accepts, leaf.id, true);
    }
  }
  const fns = new Set<number>();
  const consumerIds = new Set<string>();
  for (const [fn, { consumers, vars, leafIds, embedded }] of perSlot) {
    if (consumers.length < 2) continue;
    if (ownData && !embedded) continue;
    // Exclusive code128-family slots are emit-coordinated: all consumers
    // share the ^BC grammar, so byte differences (>0) decode identically.
    if (buckets.modeDExclusive.has(fn) || buckets.plainExclusive.has(fn)) continue;
    // All-raw readers cannot diverge, so skip the row walk. RAW is the one shared constant.
    if (consumers.every((accepts) => accepts === RAW)) continue;
    const diverges = [...vars].some((v) =>
      substitutionsOf(v).some((val) => {
        const forms = consumers.map((accepts) => accepts(val));
        return !forms.flat().some((form) => forms.every((f) => f.includes(form)));
      }),
    );
    if (diverges) {
      fns.add(fn);
      for (const id of leafIds) consumerIds.add(id);
    }
  }
  return { fns, consumerIds };
}

/** The variables each leaf reads on a slot whose readers encode it differently, in `job` or in any job of the page. */
export function pageSlotConflicts(
  label: PageLabel,
  leaves: readonly LeafObject[],
  variables: readonly PrintedVariable[],
  substitutionsOf: (v: Variable) => readonly string[],
  job: PageJob | undefined,
  buckets: FnConsumerBuckets,
): Map<string, Set<string>> {
  const nameOnRow = new Map(variables.map((v) => [v.fnNumber, v.name]));
  const read = new Map<string, Set<string>>();
  const objects = [...leaves];
  // A job only splits the readers of a slot, so a row whose slots agree as typed has no conflict in any job.
  if (slotEncodingConflicts(objects, variables, substitutionsOf, false, buckets).fns.size === 0) return read;
  for (const { row, block } of writtenRows(label, { objects, variables }, job)) {
    const { fns, consumerIds } = slotEncodingConflicts(row.objects, row.variables, substitutionsOf, block !== "format", row.objects === objects ? buckets : undefined);
    if (fns.size === 0) continue;
    const slotOf = new Map(row.variables.map((v) => [v.name, v.fnNumber]));
    for (const leaf of exportableLeaves(row.objects)) {
      if (!consumerIds.has(leaf.id)) continue;
      for (const ref of extractTemplateRefs(getObjectStringContent(leaf) ?? "")) {
        const slot = slotOf.get(ref);
        if (slot === undefined || !fns.has(slot)) continue;
        const name = nameOnRow.get(formSlotOf(slot)?.rowSlot ?? slot);
        if (name !== undefined) read.set(leaf.id, (read.get(leaf.id) ?? new Set<string>()).add(name));
      }
    }
  }
  return read;
}
