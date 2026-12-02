import { describe, it, expect } from "vitest";
import { copyLabelIndex, designIdOf, designIdSchema, isRepeatCopy, repeatCopyId, repeatCopySource } from "./repeatCopyId";

describe("a copy id", () => {
  it("leads back to its source and leaves a design id alone", () => {
    expect(repeatCopySource(repeatCopyId("a-1", 2))).toBe("a-1");
    expect(repeatCopySource("a-1")).toBeNull();
  });

  it("takes an id for a copy only when a label number ends it", () => {
    expect(repeatCopySource("price~labelled")).toBeNull();
    expect(repeatCopySource("price~label2-old")).toBeNull();
  });

  it("names the label its copy lies on", () => {
    expect(copyLabelIndex(repeatCopyId("a-1", 2))).toBe(2);
    expect(copyLabelIndex("a-1")).toBeNull();
  });

  it("tells a copy from an object of the design and names the object behind either", () => {
    expect(isRepeatCopy({ id: repeatCopyId("a-1", 0) })).toBe(true);
    expect(isRepeatCopy({ id: "a-1" })).toBe(false);
    expect(designIdOf(repeatCopyId("a-1", 0))).toBe("a-1");
    expect(designIdOf("a-1")).toBe("a-1");
  });
});

describe("designIdSchema", () => {
  it("takes an id of the design and refuses one that reads as a copy's", () => {
    expect(designIdSchema.safeParse("price~labelled").success).toBe(true);
    expect(designIdSchema.safeParse(repeatCopyId("a-1", 1)).success).toBe(false);
  });
});
