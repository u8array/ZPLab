import { describe, it, expect } from "vitest";
import { canDecoupleRepeats, decoupledRepeats, inPrintOrder, printedRow, repeatSwitch, repeatToggle, toggledRepeat, type RepeatCtx } from "./repeatCopies";
import { exportableCopies, isRepeatCopy, repeatCopyId, repeatCopySource } from "./repeatCopyId";
import { repeatCopyPlacementFindings, copyFindingsBySource } from "./preflight";
import { objectBoundsDots } from "./objectBounds";
import { markerOf } from "../types/Variable";
import type { SerialMode } from "../registry/serialField";
import { generateBatchZpl, generateMultiPageZPL, generateMultiPageZplWithMap, generateZPL } from "./zplGenerator";
import { importZplText } from "./zplImportService";
import { dropPageOverlays } from "./pageOverlay";
import { parseDesignFile, serializeDesign } from "./designFile";
import { designAsPageLabel, type LabelConfig } from "../types/LabelConfig";
import { getAllLeaves, grouped, reparentNodes, ungrouped, type GroupObject, type LabelObject, type LeafObject, type Page } from "../types/Group";

// Three labels of 240 dots, 16 dots apart.
const liner: LabelConfig = { widthMm: 94, heightMm: 30, dpmm: 8, labelsAcross: { count: 3, gapMm: 2 } };
const single: LabelConfig = { widthMm: 94, heightMm: 30, dpmm: 8 };

const SRC = "^XA\n^FO20,30^A0N,30,30^FDHello^FS\n^FO20,80^GB50,50,2^FS\n^XZ";

function imported(src = SRC): Page {
  const page = importZplText(src, 8).pages[0];
  if (!page) throw new Error("no page");
  return page;
}

const ctx: RepeatCtx = { label: designAsPageLabel(liner), variables: [] };

/** The copies of an object's leaves, each leaf's own in label order. */
const copiesOf = (obj: LabelObject, on: RepeatCtx): LeafObject[] => getAllLeaves(inPrintOrder([obj], on).objects).filter(isRepeatCopy);

const group = (children: LabelObject[], over: Partial<GroupObject> = {}): GroupObject => ({
  id: "g", type: "group", x: 0, y: 0, rotation: 0, children, repeat: true, ...over,
});

const fields = (zpl: string) => zpl.match(/\^FO\d+,\d+/g) ?? [];

/** Ids n1, n2 and so on, one counter per test. */
const numbered = () => {
  let n = 0;
  return () => `n${++n}`;
};

/** The origins a repeating field of the source prints on the row, in print order. */
function repeatedOrigins(src: string, on: LabelConfig): string[] {
  const [field] = imported(src).objects;
  if (!field) throw new Error("fixture");
  return generateZPL(on, [{ ...field, repeat: true }]).match(/\^F[OT]-?\d+/g) ?? [];
}

const shiftedBy = (objects: LabelObject[], dx: number): LabelObject[] =>
  objects.map((o) => ({ ...o, x: o.x + dx }));

describe("the copies of a repeating object", () => {
  it("puts one copy of every leaf on every other label, moved by the label step", () => {
    const { objects } = imported();
    const [text, box] = objects;
    if (!text || !box) throw new Error("fixture");
    const copies = copiesOf(group(objects), ctx);
    expect(copies.map((c) => c.id)).toEqual([repeatCopyId(text.id, 1), repeatCopyId(text.id, 2), repeatCopyId(box.id, 1), repeatCopyId(box.id, 2)]);
    expect(copies.map((l) => l.x)).toEqual([20 + 256, 20 + 512, 20 + 256, 20 + 512]);
  });

  it("counts a leaf from the label it begins on", () => {
    const { objects } = imported();
    const [text] = objects;
    if (!text) throw new Error("fixture");
    const copies = copiesOf(group(shiftedBy(objects, 256)), ctx);
    expect(copies.slice(0, 2).map((c) => c.id)).toEqual([repeatCopyId(text.id, 0), repeatCopyId(text.id, 2)]);
    expect(copies.map((l) => l.x)).toEqual([20, 20 + 512, 20, 20 + 512]);
  });

  it("counts a field that runs over the gap from the label it begins on", () => {
    // The text begins on the first label and reaches over the gap.
    const [text] = imported("^XA^FO200,30^A0N,30,30^FDHello world^FS^XZ").objects;
    if (!text) throw new Error("fixture");
    expect(copiesOf({ ...text, repeat: true }, ctx).map((c) => c.x)).toEqual([200 + 256, 200 + 512]);
  });

  it("counts a leaf that begins in a gap from the label it runs over", () => {
    // The gap spans 240 to 256.
    const [box] = imported("^XA^FO245,30^GB50,50,2^FS^XZ").objects;
    if (!box) throw new Error("fixture");
    expect(copiesOf({ ...box, repeat: true }, ctx).map((c) => c.x)).toEqual([245 - 256, 245 + 256]);
  });

  it("counts each leaf of a group from its own label", () => {
    const [near, far] = imported("^XA\n^FO20,30^GB50,50,2^FS\n^FO300,30^GB50,50,2^FS\n^XZ").objects;
    if (!near || !far) throw new Error("fixture");
    expect(copiesOf(group([near, far]), ctx).map((c) => c.x)).toEqual([276, 532, 44, 556]);
  });

  it("counts a leaf on a row without gaps that begins on a label's left edge to that label", () => {
    const gapless = designAsPageLabel({ ...liner, widthMm: 90, labelsAcross: { count: 3, gapMm: 0 } });
    const { objects } = imported("^XA^FO240,30^GB50,50,2^FS^XZ");
    expect(copiesOf(group(objects), { label: gapless, variables: [] }).map((l) => l.x)).toEqual([0, 480]);
  });

  it("copies a leaf that repeats without a group", () => {
    const [text] = imported().objects;
    if (!text) throw new Error("fixture");
    const copies = copiesOf({ ...text, repeat: true }, ctx);
    expect(copies.map((c) => [c.id, c.x])).toEqual([[repeatCopyId(text.id, 1), 20 + 256], [repeatCopyId(text.id, 2), 20 + 512]]);
    expect(copies.some((c) => "repeat" in c)).toBe(false);
  });

  it("counts a right-justified field to the label left of its origin, which is its right edge", () => {
    const gapless = designAsPageLabel({ ...liner, widthMm: 90, labelsAcross: { count: 3, gapMm: 0 } });
    const [text] = imported().objects;
    if (!text) throw new Error("fixture");
    const flushRight: LabelObject = { ...text, x: 240, fieldJustify: "R", repeat: true };
    expect(copiesOf(flushRight, { label: gapless, variables: [] }).map((c) => c.x)).toEqual([480, 720]);
  });

  it("counts a field from one label whatever it holds", () => {
    // With the longer value each of them reaches over the gap onto the first label.
    for (const value of ["1", "1234567890"]) {
      expect(repeatedOrigins(`^XA^FO300,30,1^A0N,30,30^FD${value}^FS^XZ`, liner), value).toEqual(["^FO300", "^FO44", "^FO556"]);
      expect(repeatedOrigins(`^XA^FT330,100^A0I,30,30^FD${value}^FS^XZ`, liner), value).toEqual(["^FT330", "^FT74", "^FT586"]);
      expect(repeatedOrigins(`^XA^FO300,100^A0I,30,30^FD${value}^FS^XZ`, liner), value).toEqual(["^FO300", "^FO44", "^FO556"]);
    }
  });

  it("counts a rotated text from the label it lies on, though its box ends a few dots past the edge", () => {
    const gapless = { ...liner, widthMm: 90, labelsAcross: { count: 3, gapMm: 0 } };
    expect(repeatedOrigins("^XA^FT239,80^A0B,30,30^FDHello^FS^XZ", gapless)).toEqual(["^FT239", "^FT479", "^FT719"]);
    expect(repeatedOrigins("^XA^FO236,80,1^A0R,30,30^FDHello^FS^XZ", gapless)).toEqual(["^FO236", "^FO476", "^FO716"]);
  });

  it("counts a right-justified box by its origin, which stays its left edge", () => {
    const gapless = designAsPageLabel({ ...liner, widthMm: 90, labelsAcross: { count: 3, gapMm: 0 } });
    const [, box] = imported().objects;
    if (!box) throw new Error("fixture");
    const onSecond: LabelObject = { ...box, x: 240, fieldJustify: "R", repeat: true };
    expect(copiesOf(onSecond, { label: gapless, variables: [] }).map((c) => c.x)).toEqual([0, 480]);
  });

  it("counts a rotated right-justified text to the label it prints on", () => {
    const [text] = imported("^XA^FO230,30,1^A0R,30,30^FDHello^FS^XZ").objects;
    if (!text) throw new Error("fixture");
    expect(text.x).toBeGreaterThan(256);
    expect(fields(generateZPL(liner, [{ ...text, repeat: true }]))).toEqual(["^FO230,30", "^FO486,30", "^FO742,30"]);
  });

  it("counts a rotated text to the label it prints on", () => {
    const gapless = designAsPageLabel({ ...liner, widthMm: 90, labelsAcross: { count: 3, gapMm: 0 } });
    for (const rotation of ["R", "I"]) {
      const [text] = imported(`^XA^FO180,30^A0${rotation},30,30^FDHi^FS^XZ`).objects;
      if (!text) throw new Error("fixture");
      expect(text.x, rotation).toBeGreaterThan(180);
      // Its right edge ends on the first label.
      const flush: LabelObject = { ...text, x: 240, repeat: true };
      expect(copiesOf(flush, { label: gapless, variables: [] }).map((c) => c.x), rotation).toEqual([480, 720]);
    }
  });

  it("counts a right-justified ^FT text rotated I or B by where it prints", () => {
    const gapless = { ...liner, widthMm: 90, labelsAcross: { count: 3, gapMm: 0 } };
    const origins = (src: string) => {
      const [field] = imported(src).objects;
      if (!field) throw new Error("fixture");
      return (generateZPL(gapless, [{ ...field, repeat: true }]).match(/\^FT-?\d+/g) ?? []).sort();
    };
    expect(origins("^XA^FT300,100,1^A0I,30,30^FDHello^FS^XZ")).toEqual(["^FT300", "^FT540", "^FT780"]);
    expect(origins("^XA^FT255,200,1^A0B,30,30^FDHello^FS^XZ")).toEqual(["^FT255", "^FT495", "^FT735"]);
  });

  it("counts a bound field by the value it prints", () => {
    const [literal] = getAllLeaves(imported("^XA^FO300,30,1^A0I,30,30^FDX^FS^XZ").objects);
    if (!literal) throw new Error("fixture");
    const variables = [{ id: "v", name: "aVeryLongVariableName", fnNumber: 1, defaultValue: "X" }];
    const bound = { ...literal, props: { ...literal.props, content: markerOf("aVeryLongVariableName") }, repeat: true } as LabelObject;
    const origins = (zpl: string) => (zpl.match(/\^FO-?\d+/g) ?? []).sort();
    expect(origins(generateZPL(liner, [bound], variables))).toEqual(origins(generateZPL(liner, [{ ...literal, repeat: true }])));
  });

  it("counts a rotated right-justified ^FT barcode by its measured width", () => {
    const gapless = { ...liner, widthMm: 90, labelsAcross: { count: 3, gapMm: 0 } };
    const [symbol] = imported("^XA^FT380,200,1^BXI,5,200^FDhello^FS^XZ").objects;
    if (!symbol) throw new Error("fixture");
    // Estimated, the barcode would lie on the first label.
    expect(objectBoundsDots(symbol, { label: designAsPageLabel(gapless), variables: [] })).toMatchObject({ x: 80, width: 150 });
    expect((generateZPL(gapless, [{ ...symbol, repeat: true }]).match(/\^FT-?\d+/g) ?? []).sort()).toEqual(["^FT140", "^FT380", "^FT620"]);
  });

  it("counts a line that points left by its left end", () => {
    const gapless = designAsPageLabel({ ...liner, widthMm: 90, labelsAcross: { count: 3, gapMm: 0 } });
    const line: LabelObject = { id: "l", type: "line", x: 240, y: 30, rotation: 0, props: { angle: 180, length: 100, thickness: 3, color: "B" }, repeat: true };
    expect(copiesOf(line, { label: gapless, variables: [] }).map((c) => c.x)).toEqual([480, 720]);
  });

  it("skips the copies of a leaf that stays out of the export", () => {
    const [note, box] = imported().objects;
    if (!note || !box) throw new Error("fixture");
    expect(fields(generateZPL(liner, [group([{ ...note, includeInExport: false }, box])]))).toEqual(["^FO20,80", "^FO276,80", "^FO532,80"]);
    const hidden = group(imported().objects, { includeInExport: false });
    expect(exportableCopies(inPrintOrder([hidden], ctx).objects)).toEqual([]);
  });

  it("has no copies of an empty group", () => {
    expect(copiesOf(group([]), ctx)).toEqual([]);
  });

  it("gives every leaf of a nested group an id of its own", () => {
    const { objects } = imported();
    const ids = copiesOf(group([group(objects, { id: "inner" })]), ctx).map((l) => l.id);
    expect(new Set(ids).size).toBe(4);
    expect(ids.every((id) => repeatCopySource(id) !== null)).toBe(true);
  });

  it("is empty on a liner with one label", () => {
    expect(copiesOf(group(imported().objects), { label: designAsPageLabel(single), variables: [] })).toEqual([]);
  });
});

describe("printedRow", () => {
  it("returns the objects themselves when nothing repeats", () => {
    const { objects } = imported();
    expect(printedRow(objects, ctx).objects).toBe(objects);
  });

  it("adds no copy on a single label and drops the mark", () => {
    const onOneLabel = [group(imported().objects)];
    const printed = printedRow(onOneLabel, { label: designAsPageLabel(single), variables: [] }).objects;
    expect(getAllLeaves(printed)).toEqual(getAllLeaves(onOneLabel));
    expect(printed.map((o) => o.repeat)).toEqual([undefined]);
  });

  it("adds nothing on a second pass", () => {
    const once = printedRow([group(imported().objects)], ctx).objects;
    expect(printedRow(once, ctx).objects).toBe(once);
  });

  it("puts each copy right behind the leaf it repeats, inside a group too", () => {
    const [text, box] = imported().objects;
    if (!text || !box) throw new Error("fixture");
    expect(printedRow([{ ...text, repeat: true }, box], ctx).objects.map((o) => o.type)).toEqual(["text", "text", "text", "box"]);
    const [printed] = printedRow([group([text, box])], ctx).objects;
    expect(getAllLeaves([printed!]).map((l) => l.type)).toEqual(["text", "text", "text", "box", "box", "box"]);
  });

  it("leaves a repeating group below the top level alone", () => {
    const nested = [group([group(imported().objects, { id: "inner" })], { repeat: undefined })];
    expect(printedRow(nested, ctx).objects).toBe(nested);
  });
});

describe("repeatToggle", () => {
  const plain = () => [group(imported().objects, { repeat: undefined })];

  it("turns a selected top-level group on where the liner has a row", () => {
    expect(repeatToggle(plain(), ["g"], designAsPageLabel(liner))).toEqual({ ids: ["g"], turnOn: true });
    expect(repeatToggle(plain(), ["g"], designAsPageLabel(single))).toBeNull();
  });

  it("turns a repeating group off, with or without a row", () => {
    const on = [group(imported().objects)];
    expect(repeatToggle(on, ["g"], designAsPageLabel(liner))).toEqual({ ids: ["g"], turnOn: false });
    expect(repeatToggle(on, ["g"], designAsPageLabel(single))).toEqual({ ids: ["g"], turnOn: false });
  });

  it("turns on every selected top-level object, a leaf as well as a group", () => {
    const { objects } = imported();
    const [text, box] = objects;
    if (!text || !box) throw new Error("fixture");
    const row = designAsPageLabel(liner);
    expect(repeatToggle(objects, [text.id], row)).toEqual({ ids: [text.id], turnOn: true });
    expect(repeatToggle([{ ...text, repeat: true }, box], [text.id, box.id], row)).toEqual({ ids: [text.id, box.id], turnOn: true });
  });

  it("turns off what repeats in a mixed selection once the liner has one label", () => {
    const [text, box] = imported().objects;
    if (!text || !box) throw new Error("fixture");
    expect(repeatToggle([{ ...text, repeat: true }, box], [text.id, box.id], designAsPageLabel(single))).toEqual({ ids: [text.id], turnOn: false });
  });

  it("has nothing to do for a locked object or one below the top level", () => {
    const { objects } = imported();
    const row = designAsPageLabel(liner);
    expect(repeatToggle([group(objects, { locked: true })], ["g"], row)).toBeNull();
    expect(repeatToggle([group(objects, { repeat: undefined })], [objects[0]!.id], row)).toBeNull();
    expect(repeatToggle([group([group(objects, { id: "inner" })])], ["inner"], row)).toBeNull();
  });
});

describe("repeatSwitch", () => {
  const row = designAsPageLabel(liner);

  it("shows a top-level object's state and whether a toggle acts", () => {
    const { objects } = imported();
    expect(repeatSwitch(objects, objects[0]!.id, row)).toEqual({ active: false, canToggle: true });
    expect(repeatSwitch([group(objects, { locked: true })], "g", row)).toEqual({ active: true, canToggle: false });
    expect(repeatSwitch([group(objects)], "g", designAsPageLabel(single))).toEqual({ active: true, canToggle: true });
  });

  it("shows none for a nested object or a plain one without a row", () => {
    const { objects } = imported();
    expect(repeatSwitch([group(objects)], objects[0]!.id, row)).toBeNull();
    expect(repeatSwitch(objects, objects[0]!.id, designAsPageLabel(single))).toBeNull();
  });
});

describe("toggledRepeat", () => {
  const row = designAsPageLabel(liner);

  it("sets the mark, drops it again and keeps the objects where it has nothing to do", () => {
    const off = [group(imported().objects, { repeat: undefined })];
    const on = toggledRepeat(off, ["g"], row);
    expect(on[0]?.repeat).toBe(true);
    expect("repeat" in toggledRepeat(on, ["g"], row)[0]!).toBe(false);
    expect(toggledRepeat(off, ["g"], designAsPageLabel(single))).toBe(off);
  });

  it("leaves a locked group alone", () => {
    const locked = [group(imported().objects, { repeat: undefined, locked: true })];
    expect(toggledRepeat(locked, ["g"], row)).toBe(locked);
  });
});

describe("grouped", () => {
  const [text, box] = imported().objects.map((o) => ({ ...o, repeat: true }));
  if (!text || !box) throw new Error("fixture");

  it("takes the mark where every member repeats and prints what they did", () => {
    const made = grouped("g", [text, box]);
    expect(made.repeat).toBe(true);
    expect(made.children.some((c) => "repeat" in c)).toBe(false);
    expect(fields(generateZPL(liner, [made]))).toEqual(fields(generateZPL(liner, [text, box])));
  });

  it("drops the mark where a member does not repeat, and no member keeps its mark", () => {
    const made = grouped("g", [text, { ...box, repeat: undefined }]);
    expect("repeat" in made).toBe(false);
    expect(made.children.some((c) => c.repeat)).toBe(false);
    expect("repeat" in grouped("g", [])).toBe(false);
  });
});

describe("a child that leaves a repeating group", () => {
  // The far box begins on the second label, the wide text runs over the gap from the first.
  const mixed = (): GroupObject => group(imported("^XA\n^FO20,30^GB50,50,2^FS\n^FO200,30^A0N,30,30^FDHello world^FS\n^FO300,80^GB50,50,2^FS\n^XZ").objects);
  const places = (objects: LabelObject[]) => getAllLeaves(objects).map((l) => [l.id, l.x]);

  it("takes the mark of its group on an ungroup", () => {
    const { objects } = imported();
    expect(ungrouped(group(objects))).toEqual(objects.map((o) => ({ ...o, repeat: true })));
    const off = group(objects, { repeat: undefined });
    expect(ungrouped(off)).toBe(off.children);
  });

  describe("stays where it is and prints where it did", () => {
    it("after an ungroup", () => {
      const on = mixed();
      const freed = ungrouped(on);
      expect(places(freed)).toEqual(places([on]));
      expect(generateZPL(liner, freed)).toBe(generateZPL(liner, [on]));
    });

    it("after a move to the top level", () => {
      const on = mixed();
      const far = on.children[2];
      if (!far) throw new Error("fixture");
      const after = reparentNodes([on], [far.id], { parentId: null, index: 1 });
      expect(after.map((o) => o.repeat)).toEqual([true, true]);
      expect(places(after)).toEqual(places([on]));
      expect(generateZPL(liner, after)).toBe(generateZPL(liner, [on]));
    });

    it("after a move into another repeating group", () => {
      const on = mixed();
      const far = on.children[2];
      if (!far) throw new Error("fixture");
      const before = [on, group([], { id: "h" })];
      const after = reparentNodes(before, [far.id], { parentId: "h", index: 0 });
      expect(places(after)).toEqual(places(before));
      expect(fields(generateZPL(liner, after))).toEqual(fields(generateZPL(liner, before)));
    });
  });
});

describe("decoupledRepeats", () => {
  it("turns the copies into groups of the design, one per label, and prints the same fields", () => {
    const [text, box, line] = imported("^XA\n^FO20,30^A0N,30,30^FDHello^FS\n^FO20,80^GB50,50,2^FS\n^FO20,140^GB90,3,3^FS\n^XZ").objects;
    if (!text || !box || !line) throw new Error("fixture");
    const before = [group([text, box]), line];
    const after = decoupledRepeats(before, ["g"], ctx, numbered());
    expect(after.map((o) => o.id)).toEqual(["g", "n3", "n6", line.id]);
    expect(getAllLeaves(after).map((l) => l.id)).toEqual([text.id, box.id, "n1", "n2", "n4", "n5", line.id]);
    expect(after.some((o) => o.repeat)).toBe(false);
    expect(fields(generateZPL(liner, after)).sort()).toEqual(fields(generateZPL(liner, before)).sort());
  });

  it("gives each label one group of what printed on it, in print order", () => {
    // The copy of the bar lies under the reverse text on the second label.
    const [bar, reverse] = imported("^XA\n^FO20,30^GB200,40,40^FS\n^FO280,35^FR^A0N,30,30^FDHi^FS\n^XZ").objects;
    if (!bar || !reverse) throw new Error("fixture");
    const before = [group([bar, reverse])];
    const after = decoupledRepeats(before, ["g"], ctx, numbered());
    expect(after.map((o) => getAllLeaves([o]).map((l) => l.x))).toEqual([[20, 24], [276, 280], [532, 536]]);
    expect(getAllLeaves(after).filter((l) => l.id === bar.id || l.id === reverse.id).map((l) => l.x)).toEqual([20, 280]);
    const onLabel = (zpl: string, k: number) => fields(zpl).filter((f) => Math.floor(Number(f.slice(3).split(",")[0]) / 256) === k);
    for (const k of [0, 1, 2]) expect(onLabel(generateZPL(liner, after), k), `label ${k}`).toEqual(onLabel(generateZPL(liner, before), k));
  });

  it("keeps the print order where a leaf reaches onto the label of another", () => {
    // The box begins on the first label and covers the text that begins in the gap.
    const { objects } = imported("^XA\n^FO250,30^FR^A0N,30,30^FDtext^FS\n^FO200,20^GB100,50,50^FS\n^XZ");
    const before = [group(objects)];
    const after = decoupledRepeats(before, ["g"], ctx, numbered());
    expect(after.some((o) => o.repeat)).toBe(false);
    expect(after.map((o) => o.id)).toEqual(["g"]);
    expect(new Set(getAllLeaves(after).map((l) => l.id)).size).toBe(6);
    expect(generateZPL(liner, after)).toBe(generateZPL(liner, before));
  });

  it("turns the copies of a leaf into leaves", () => {
    const [text, box] = imported().objects;
    if (!text || !box) throw new Error("fixture");
    const before = [{ ...text, repeat: true }, box];
    const after = decoupledRepeats(before, [text.id], ctx, numbered());
    expect(after.map((o) => o.id)).toEqual([text.id, "n1", "n2", box.id]);
    expect(after.some((o) => o.repeat)).toBe(false);
    expect(generateZPL(liner, after)).toBe(generateZPL(liner, before));
  });

  it("keeps a leaf of a later label ahead of its copies", () => {
    const [text] = shiftedBy(imported().objects, 256);
    if (!text) throw new Error("fixture");
    const before = [{ ...text, repeat: true }];
    const after = decoupledRepeats(before, [text.id], ctx, numbered());
    expect(after.map((o) => [o.id, o.x])).toEqual([[text.id, 276], ["n1", 20], ["n2", 532]]);
    expect(generateZPL(liner, after)).toBe(generateZPL(liner, before));
  });

  it("leaves the objects alone when no selected object repeats", () => {
    const off = [group(imported().objects, { repeat: undefined })];
    expect(canDecoupleRepeats(off, ["g"], designAsPageLabel(liner))).toBe(false);
    expect(decoupledRepeats(off, ["g"], ctx, numbered())).toBe(off);
    expect(canDecoupleRepeats([group(imported().objects)], ["g"], designAsPageLabel(liner))).toBe(true);
  });

  it("has no copies to decouple on a liner with one label", () => {
    const on = [group(imported().objects)];
    expect(canDecoupleRepeats(on, ["g"], designAsPageLabel(single))).toBe(false);
    expect(decoupledRepeats(on, ["g"], { label: designAsPageLabel(single), variables: [] }, numbered())).toBe(on);
  });
});

describe("a counter on a row of separate labels", () => {
  const separate: LabelConfig = { ...liner, labelsAcross: { count: 3, gapMm: 2, separate: true } };
  const separateCtx: RepeatCtx = { label: designAsPageLabel(separate), variables: [] };
  const counters = (zpl: string) => zpl.match(/\^SN[^^]*|\^FD[^^]*\^SF[^^]*/g) ?? [];

  /** A repeating text counting from `content` on the label `labelIndex`. */
  function counter(content: string, serial: SerialMode, labelIndex = 0): LabelObject {
    const [text] = getAllLeaves(imported().objects);
    if (!text) throw new Error("fixture");
    return { ...text, x: text.x + 256 * labelIndex, repeat: true, props: { ...text.props, content, serial } } as LabelObject;
  }

  it("counts on from label to label, stepping by the whole row", () => {
    const out = generateZPL(separate, [counter("007", { increment: 1, zplMode: "SN" })]);
    expect(counters(out)).toEqual(["^SN007,3,Y", "^SN008,3,Y", "^SN009,3,Y"]);
  });

  it("gives the first label the start value though the object lies on the second", () => {
    const out = generateZPL(separate, [counter("007", { increment: 2, zplMode: "SN" }, 1)]);
    expect(fields(out)).toEqual(["^FO276,30", "^FO20,30", "^FO532,30"]);
    expect(counters(out)).toEqual(["^SN009,6,Y", "^SN007,6,Y", "^SN011,6,Y"]);
  });

  it("prints one value on the whole row where the labels are not separate", () => {
    const out = generateZPL(liner, [counter("007", { increment: 1, zplMode: "SN" })]);
    expect(counters(out)).toEqual(["^SN007,1,Y", "^SN007,1,Y", "^SN007,1,Y"]);
  });

  it("counts on in a repeating group", () => {
    const child = { ...counter("007", { increment: 1, zplMode: "SN" }), repeat: undefined };
    expect(counters(generateZPL(separate, [group([child])]))).toEqual(["^SN007,3,Y", "^SN008,3,Y", "^SN009,3,Y"]);
  });

  it("counts by its own step without the repeat, and without a row", () => {
    const repeating = counter("007", { increment: 1, zplMode: "SN" });
    expect(counters(generateZPL(separate, [{ ...repeating, repeat: undefined }]))).toEqual(["^SN007,1,Y"]);
    expect(counters(generateZPL(single, [repeating]))).toEqual(["^SN007,1,Y"]);
  });

  it("prints the UPC-E counter on every label, though the type offers none", () => {
    const upce = { id: "u", type: "upce", x: 20, y: 30, rotation: 0, repeat: true, props: { content: "123", height: 40, moduleWidth: 2, printInterpretation: false, printInterpretationAbove: false, checkDigit: false, rotation: "N", serial: { increment: 1, zplMode: "SN" } } } as LabelObject;
    expect(counters(generateZPL(separate, [upce]))).toEqual(Array(3).fill("^SN0123000,1,Y"));
  });

  it("leaves the data of a GS1 or 2D field alone", () => {
    const serial: SerialMode = { increment: 1, zplMode: "SN" };
    const base = { x: 20, y: 30, rotation: 0, repeat: true };
    const gs1 = { ...base, id: "c", type: "code128", props: { content: "0109501101530003", gs1: true, serial, height: 40 } } as LabelObject;
    const qr = { ...base, id: "q", type: "qrcode", props: { content: "ABC123", serial, magnification: 4, errorCorrection: "M", model: 2, rotation: "N" } } as LabelObject;
    for (const field of [gs1, qr]) {
      const data = generateZPL(separate, [field]).match(/\^FD[^^]*/g) ?? [];
      expect(data, field.type).toHaveLength(3);
      expect(new Set(data).size, field.type).toBe(1);
    }
  });

  it("prints the same on every label once the copies are decoupled", () => {
    const before = [counter("007", { increment: 1, zplMode: "SN" }, 1)];
    const after = decoupledRepeats(before, before.map((o) => o.id), separateCtx, numbered());
    expect(after.some((o) => o.repeat)).toBe(false);
    const printed = (objects: LabelObject[]) => {
      const zpl = generateZPL(separate, objects);
      return fields(zpl).map((f, at) => `${f} ${counters(zpl)[at]}`).sort();
    };
    expect(printed(after)).toEqual(printed(before));
    expect(printed(after)).toEqual(["^FO20,30 ^SN007,3,Y", "^FO276,30 ^SN008,3,Y", "^FO532,30 ^SN009,3,Y"]);
  });

  it("stores a decoupled counter with the mark it had", () => {
    const fresh = counter("007", { increment: 1, zplMode: "SN" }, 1);
    for (const dirty of [undefined, true] as const) {
      const after = decoupledRepeats([{ ...fresh, dirty }], [fresh.id], separateCtx, numbered());
      expect(getAllLeaves(after).map((l) => l.dirty), String(dirty)).toEqual([dirty, undefined, undefined]);
    }
  });

  it("replays the bytes of an imported page where the labels are not separate", () => {
    const page = imported("^XA\n^FO20,30^A0N,30,30^SN007,1,N^FS\n^XZ");
    const [text] = page.objects;
    if (!text) throw new Error("fixture");
    const pages = [{ ...page, objects: [{ ...text, repeat: true }] }];
    expect(counters(generateMultiPageZPL(separate, pages))[0]).toBe("^SN007,3,Y");
    expect(counters(generateMultiPageZPL(liner, pages))[0]).toBe("^SN007,1,N");
  });

  it("counts on from the source of an imported page instead of replaying its bytes", () => {
    const page = imported("^XA\n^FO20,30^A0N,30,30^SN007,1,Y^FS\n^XZ");
    const [text] = page.objects;
    if (!text) throw new Error("fixture");
    const out = generateMultiPageZPL(separate, [{ ...page, objects: [{ ...text, repeat: true }] }]);
    expect(counters(out)).toEqual(["^SN007,3,Y", "^SN008,3,Y", "^SN009,3,Y"]);
  });
});

describe("a repeating object in the export", () => {
  it("prints each copy right after its source", () => {
    const { objects } = imported();
    const [text, box] = objects;
    if (!text || !box) throw new Error("fixture");
    const out = generateZPL(liner, [group([text]), box]);
    expect(fields(out)).toEqual(["^FO20,30", "^FO276,30", "^FO532,30", "^FO20,80"]);
  });

  it("prints the copy of a bar before a reverse text that lies over it on the next label", () => {
    const [bar, text] = imported("^XA\n^FO20,30^GB200,40,40^FS\n^FO280,35^FR^A0N,30,30^FDHi^FS\n^XZ").objects;
    if (!bar || !text) throw new Error("fixture");
    const designed: Page = { objects: [{ ...bar, repeat: true }, text] };
    const out = generateMultiPageZPL(liner, [designed]);
    expect(out.indexOf("^FO276,30")).toBeGreaterThan(-1);
    expect(out.indexOf("^FO276,30")).toBeLessThan(out.indexOf("^FO280,35"));
  });

  it("prints once on a liner with one label", () => {
    expect(fields(generateZPL(single, [group(imported().objects)]))).toEqual(["^FO20,30", "^FO20,80"]);
  });

  it("prints a locked group once per label on every export path", () => {
    const locked = [group(imported().objects, { locked: true })];
    expect(fields(generateZPL(liner, locked))).toHaveLength(6);
    expect(fields(generateMultiPageZPL(liner, [{ objects: locked }]))).toHaveLength(6);
    expect(fields(generateBatchZpl(designAsPageLabel(liner), locked, [], { headers: [], rows: [[]] }, { bindings: {} }))).toHaveLength(6);
  });

  it("skips the copies of a group that stays out of the export", () => {
    const out = generateZPL(liner, [group(imported().objects, { includeInExport: false })]);
    expect(fields(out)).toEqual([]);
  });

  it("maps every copy to a span of its own", () => {
    const { objects } = imported();
    const { text, spans } = generateMultiPageZplWithMap(liner, [{ objects: [group(objects)] }]);
    expect(new Set(spans.map((s) => s.objectId)).size).toBe(6);
    const copy = spans.find((s) => s.objectId === repeatCopyId(objects[0]!.id, 2));
    expect(text.slice(copy!.start, copy!.end)).toContain("^FO532,30");
  });

  /** The lines of an output that no copy wrote. */
  const withoutCopyLines = (out: string) => out.split("\n").filter((line) => !/\^FO(276|532),/.test(line)).join("\n");

  it("keeps an imported page's bytes and puts each copy right behind its object", () => {
    const page = imported();
    const out = generateMultiPageZPL(liner, [{ ...page, objects: [group(page.objects)] }]);
    expect(withoutCopyLines(out)).toBe(SRC);
    expect(fields(out)).toEqual(["^FO20,30", "^FO276,30", "^FO532,30", "^FO20,80", "^FO276,80", "^FO532,80"]);
  });

  it("keeps the bytes of an imported leaf that repeats on its own", () => {
    const page = imported();
    const [text, box] = page.objects;
    if (!text || !box) throw new Error("fixture");
    const out = generateMultiPageZPL(liner, [{ ...page, objects: [{ ...text, repeat: true }, box] }]);
    expect(withoutCopyLines(out)).toBe(SRC);
    expect(fields(out)).toEqual(["^FO20,30", "^FO276,30", "^FO532,30", "^FO20,80"]);
  });

  it("prints an imported page in the same order after it stops replaying its bytes", () => {
    const page = imported("^XA\n^FO20,30^GB200,40,40^FS\n^FO280,35^FR^A0N,30,30^FDHi^FS\n^XZ");
    const [bar, reverse] = page.objects;
    if (!bar || !reverse) throw new Error("fixture");
    const replaying = { ...page, objects: [{ ...bar, repeat: true }, reverse] };
    const order = ["^FO20,30", "^FO276,30", "^FO532,30", "^FO280,35"];
    expect(fields(generateMultiPageZPL(liner, [replaying]))).toEqual(order);
    expect(fields(generateMultiPageZPL(liner, dropPageOverlays([replaying])))).toEqual(order);
  });

  it("closes an imported field before the copy behind it where only the end of its format closed it", () => {
    const page = imported("^XA\n^FO20,30^GB50,50,2^FS\n^FO100,30^A0N,30,30^FDHi\n^XZ");
    const [box, open] = page.objects;
    if (!box || !open) throw new Error("fixture");
    const out = generateMultiPageZPL(liner, [{ ...page, objects: [box, { ...open, repeat: true }] }]);
    expect(importZplText(out, 8).pages[0]?.objects.map((o) => o.x)).toEqual([20, 100, 356, 612]);
  });

  it("keeps the copies inside the format where an older design holds the format end in the last field's bytes", () => {
    const page = imported("^XA^FO20,30^GB50,50,2^FS^FO100,30^A0N,30,30^FDHi^XZ");
    const [box, last] = page.objects;
    const segs = page.overlay?.segments ?? [];
    const at = segs.findIndex((sg) => sg.kind === "object" && sg.objectId === last?.id);
    const head = segs[at];
    if (!box || !last || !page.overlay || !head) throw new Error("fixture");
    const torn = [...segs.slice(0, at), { ...head, text: segs.slice(at).map((sg) => sg.text).join("") }];
    const out = generateMultiPageZPL(liner, [{ ...page, overlay: { ...page.overlay, segments: torn, regenSafe: true }, objects: [box, { ...last, repeat: true }] }]);
    expect(out.trimEnd().endsWith("^XZ")).toBe(true);
    expect(importZplText(out, 8).pages[0]?.objects.map((o) => o.x)).toEqual([20, 100, 356, 612]);
  });

  it("maps the copy on an imported page to a span of its own", () => {
    const page = imported();
    const { text, spans } = generateMultiPageZplWithMap(liner, [{ ...page, objects: [group(page.objects)] }]);
    const copy = spans.find((sp) => sp.objectId === repeatCopyId(page.objects[0]!.id, 2));
    expect(text.slice(copy!.start, copy!.end)).toMatch(/^\^FO532,30.*\^FS$/);
  });

  it("counts each repeating object from the label it begins on", () => {
    const [text, box] = imported().objects;
    if (!text || !box) throw new Error("fixture");
    const out = generateZPL(liner, [{ ...text, repeat: true }, { ...box, x: box.x + 512, repeat: true }]);
    expect(fields(out)).toEqual(["^FO20,30", "^FO276,30", "^FO532,30", "^FO532,80", "^FO20,80", "^FO276,80"]);
  });

  it("replays an imported page verbatim while the liner has one label", () => {
    const page = imported();
    expect(generateMultiPageZPL(single, [{ ...page, objects: [group(page.objects)] }])).toBe(SRC);
  });
});

describe("repeatCopyPlacementFindings", () => {
  const row = designAsPageLabel(liner);
  const copyLeaves = (objects: LabelObject[]) => inPrintOrder(objects, { label: row, variables: [] });

  it("flags a copy that prints off its label", () => {
    expect(repeatCopyPlacementFindings(copyLeaves([group(imported().objects)]), { label: row, variables: [] }, "mm")).toEqual([]);
    // 300 dots wide on labels of 240 dots.
    const wide = [group(imported("^XA^FO10,30^GB300,50,2^FS^XZ").objects)];
    const found = repeatCopyPlacementFindings(copyLeaves(wide), { label: row, variables: [] }, "mm");
    expect(found.map((f) => f.kind)).toEqual(["offLabelClipped", "offLabelClipped"]);
    expect(found.every((f) => repeatCopySource(f.objectId) !== null)).toBe(true);
  });

  it("lists the copies of one object once, skipping the kind the object has itself", () => {
    // 300 dots wide on labels of 240 dots.
    const wide = [group(imported("^XA^FO10,30^GB300,50,2^FS^XZ").objects)];
    const sourceId = wide[0]!.children[0]!.id;
    const found = repeatCopyPlacementFindings(copyLeaves(wide), { label: row, variables: [] }, "mm");
    expect(copyFindingsBySource(found, []).map((f) => [f.kind, f.objectId])).toEqual([["offLabelClipped", sourceId]]);
    expect(copyFindingsBySource(found, [{ ...found[0]!, objectId: sourceId }])).toEqual([]);
  });

  it("measures a copy by the footprint of its source", () => {
    const { objects } = imported("^XA^FO150,30^BQN,2,4^FDQA,hello^FS^XZ");
    const leaves = copyLeaves([group(objects)]);
    // Estimated, the QR reaches over its label.
    expect(repeatCopyPlacementFindings(leaves, { label: row, variables: [] }, "mm")).not.toEqual([]);
    const measured = new Map([[objects[0]!.id, { width: 60, height: 60 }]]);
    expect(repeatCopyPlacementFindings(leaves, { label: row, measured, variables: [] }, "mm")).toEqual([]);
  });
});

describe("the repeat mark in a design file", () => {
  it("survives a save and a load", () => {
    const loaded = parseDesignFile(serializeDesign(liner, [{ objects: [group(imported().objects)] }]));
    if (!loaded.ok) throw new Error("load failed");
    expect(loaded.value.pages[0]?.objects[0]?.repeat).toBe(true);
  });

  it("loads a leaf inside a group without the mark", () => {
    const [text] = imported().objects;
    if (!text) throw new Error("fixture");
    const loaded = parseDesignFile(serializeDesign(liner, [{ objects: [group([{ ...text, repeat: true }], { repeat: undefined }), { ...text, id: "top", repeat: true }] }]));
    if (!loaded.ok) throw new Error("load failed");
    const [outer, top] = loaded.value.pages[0]?.objects ?? [];
    expect("repeat" in ((outer as GroupObject).children[0] ?? {})).toBe(false);
    expect(top?.repeat).toBe(true);
  });

  it("loads a group inside a group without the mark", () => {
    const nested = group([group(imported().objects, { id: "inner" })], { repeat: undefined });
    const loaded = parseDesignFile(serializeDesign(liner, [{ objects: [nested] }]));
    if (!loaded.ok) throw new Error("load failed");
    const outer = loaded.value.pages[0]?.objects[0] as GroupObject;
    expect(outer.children[0]).toMatchObject({ id: "inner" });
    expect("repeat" in (outer.children[0] as GroupObject)).toBe(false);
  });

  it("refuses a file in which an object's id reads as a copy's", () => {
    const [text] = imported().objects;
    if (!text) throw new Error("fixture");
    const posing = (objects: LabelObject[]) => parseDesignFile(serializeDesign(liner, [{ objects }]));
    expect(posing([{ ...text, id: repeatCopyId("a", 1) }]).ok).toBe(false);
    expect(posing([group([text], { id: repeatCopyId("g", 0), repeat: undefined })]).ok).toBe(false);
    expect(posing([group([{ ...text, id: repeatCopyId("b", 2) }], { repeat: undefined })]).ok).toBe(false);
    expect(posing([{ ...text, id: "price~labelled" }]).ok).toBe(true);
  });
});
