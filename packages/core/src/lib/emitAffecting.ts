import { emitsFieldJustify } from "../registry";
import type { LabelObject } from "../types/Group";
import { NON_EMITTING_PROP_KEYS } from "../types/LabelObject";

/** Object keys whose change alters emitted ZPL bytes, invalidating the
 *  overlay's verbatim replay for that object. `comment` is included because it
 *  emits as a leading `^FX`. Pure metadata (lock/visible/name/includeInExport)
 *  keeps the replay valid. */
export const EMIT_AFFECTING_KEYS = new Set(["x", "y", "rotation", "positionType", "fieldJustify", "embedChar", "props", "comment", "type"]);

/** True when any emit-affecting field differs. Scalars compare by value;
 *  props diffs shallowly (editor-aid keys skipped) and relies on mutators
 *  replacing, never mutating, nested prop values. */
export function emitAffectingChanged(a: LabelObject, b: LabelObject, emit1dZ: boolean): boolean {
  for (const k of EMIT_AFFECTING_KEYS) {
    const av = (a as Record<string, unknown>)[k];
    const bv = (b as Record<string, unknown>)[k];
    if (av === bv) continue;
    if (k === "fieldJustify" && !emitsFieldJustify(b.type, emit1dZ)) continue;
    if (k === "props" && !propsEmitChanged(av as object, bv as object)) continue;
    return true;
  }
  return false;
}

function propsEmitChanged(a: object = {}, b: object = {}): boolean {
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (NON_EMITTING_PROP_KEYS.has(k)) continue;
    if ((a as Record<string, unknown>)[k] !== (b as Record<string, unknown>)[k]) return true;
  }
  return false;
}
