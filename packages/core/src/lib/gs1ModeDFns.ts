import { exportableLeaves, type LabelObject } from "../types/Group";
import { getEntry, takesSlot, usesPlainCode128Escape } from "../registry";
import { extractTemplateRefs } from "./fnTemplate";
import { getObjectStringContent } from "./variableBinding";
import { code128Mode } from "./code128Plan";
import { GS1_DATABAR_EXPANDED_SYMBOLOGIES } from "./gs1";
import type { Variable } from "../types/Variable";

/** ^BR and GS1 DataMatrix encode FNC1 differently and must not match. */
export function isModeDLeaf(leaf: LabelObject): boolean {
  return leaf.type === "code128" && code128Mode(leaf.props) === "D";
}

function isExpandedDatabarLeaf(leaf: LabelObject): boolean {
  return leaf.type === "gs1databar" && GS1_DATABAR_EXPANDED_SYMBOLOGIES.has((leaf.props as { symbology: number }).symbology);
}

function sweepFnConsumers(
  objects: readonly LabelObject[],
  variables: readonly Variable[],
): { modeD: Set<number>; plain128: Set<number>; databar: Set<number>; other: Set<number> } {
  const fnByName = new Map(variables.map((v) => [v.name, v.fnNumber]));
  const modeD = new Set<number>();
  const plain128 = new Set<number>();
  const databar = new Set<number>();
  const other = new Set<number>();
  // A non-exported consumer never prints, so it must not influence the sets.
  for (const leaf of exportableLeaves(objects)) {
    const c = getObjectStringContent(leaf);
    if (c === undefined || !takesSlot(leaf, variables)) continue;
    const target = isModeDLeaf(leaf)
      ? modeD
      : isExpandedDatabarLeaf(leaf)
        ? databar
        : usesPlainCode128Escape(getEntry(leaf.type), (leaf as { props?: object }).props) ? plain128 : other;
    for (const name of extractTemplateRefs(c)) {
      const fn = fnByName.get(name);
      if (fn !== undefined) target.add(fn);
    }
  }
  return { modeD, plain128, databar, other };
}

export interface FnConsumerBuckets {
  modeDExclusive: Set<number>;
  modeDShared: Set<number>;
  plainExclusive: Set<number>;
  plainShared: Set<number>;
  databarExclusive: Set<number>;
}

/** One sweep, all slot classes. Firmware substitutes one ^FN value into
 *  every consumer, so a slot encoding is only correct when no other field
 *  type shares the slot; shared slots emit raw and preflight warns. */
export function fnConsumerBuckets(
  objects: readonly LabelObject[],
  variables: readonly Variable[],
): FnConsumerBuckets {
  const { modeD, plain128, databar, other } = sweepFnConsumers(objects, variables);
  const foreign = new Set([...other, ...databar]);
  const split = (own: Set<number>, f1: Set<number>, f2: Set<number>) => ({
    exclusive: new Set([...own].filter((fn) => !f1.has(fn) && !f2.has(fn))),
    shared: new Set([...own].filter((fn) => f1.has(fn) || f2.has(fn))),
  });
  const d = split(modeD, foreign, plain128);
  const p = split(plain128, foreign, modeD);
  return {
    modeDExclusive: d.exclusive,
    modeDShared: d.shared,
    plainExclusive: p.exclusive,
    plainShared: p.shared,
    databarExclusive: new Set([...databar].filter((fn) => !other.has(fn) && !modeD.has(fn) && !plain128.has(fn))),
  };
}

/** ^FN numbers consumed exclusively by GS1 mode-D Code 128 fields. */
export function gs1ModeDExclusiveFns(
  objects: readonly LabelObject[],
  variables: readonly Variable[],
): Set<number> {
  return fnConsumerBuckets(objects, variables).modeDExclusive;
}

/** ^FN numbers consumed exclusively by GS1 DataBar Expanded fields. */
export function gs1DatabarExclusiveFns(
  objects: readonly LabelObject[],
  variables: readonly Variable[],
): Set<number> {
  return fnConsumerBuckets(objects, variables).databarExclusive;
}

/** ^FN numbers consumed exclusively by plain (non-GS1) Code 128 fields. */
export function code128PlainExclusiveFns(
  objects: readonly LabelObject[],
  variables: readonly Variable[],
): Set<number> {
  return fnConsumerBuckets(objects, variables).plainExclusive;
}
