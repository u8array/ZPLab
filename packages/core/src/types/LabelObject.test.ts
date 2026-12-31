import { describe, it, expect } from "vitest";
import { NON_EMITTING_PROP_KEYS } from "./LabelObject";
import type { LabelObject } from "./Group";
import type { PropSpec } from "./propSpec";
import { ObjectRegistry } from "../registry";
import { emitAffectingChanged } from "../lib/emitAffecting";
import { footprintDots } from "../lib/printerAnchor";
import { generateMultiPageZPL } from "../lib/zplGenerator";

describe("NON_EMITTING_PROP_KEYS", () => {
  it("membership lock: exactly the editor-only, never-emitted prop keys", () => {
    expect([...NON_EMITTING_PROP_KEYS].sort()).toEqual(["itf14", "preSerialContent"]);
  });

  it("shape neither the dirty state, the footprint nor the export of a blank field", () => {
    // A right-justified field behind this gate emits its x plus its width.
    const label = { widthMm: 100, heightMm: 60, dpmm: 8, emit1dZJustify: true };
    const cases = Object.entries(ObjectRegistry).flatMap(([type, entry]) =>
      [...NON_EMITTING_PROP_KEYS].flatMap((key) => {
        const spec = (entry.propSpecs as Readonly<Record<string, PropSpec>>)[key];
        return spec ? [{ type, key, value: spec.type === "boolean" ? true : "x", defaults: entry.defaultProps }] : [];
      }),
    );
    expect(cases.map((c) => `${c.type}.${c.key}`)).toContain("interleaved2of5.itf14");
    for (const { type, key, value, defaults } of cases) {
      const field = (props: object) => ({ id: "o", type, x: 100, y: 30, rotation: 0, fieldJustify: "R", props: { ...defaults, content: "", ...props } }) as LabelObject;
      const blank = field({});
      const set = field({ [key]: value });
      expect(emitAffectingChanged(blank, set, true), `${type}.${key}`).toBe(false);
      expect(footprintDots(set, label, []), `${type}.${key}`).toEqual(footprintDots(blank, label, []));
      expect(generateMultiPageZPL(label, [{ objects: [set] }], []), `${type}.${key}`).toBe(generateMultiPageZPL(label, [{ objects: [blank] }], []));
    }
  });
});
