import { describe, expect, it } from "vitest";
import type { Page } from "../types/Group";
import { contestedFormatKeys, formatDelivery, formsTakeOwnSlots, recallOnlyPath, recallWayIssue, withOwnFormSlots, withStoredFormatPath } from "./storedFormat";

describe("storedFormat", () => {
  it("recalls only a chosen way on a name ^XF can read", () => {
    expect(recallOnlyPath({ storedFormatPath: "E:JOB.ZPL", storedFormatDelivery: "setup" })).toBe("E:JOB.ZPL");
    expect(recallOnlyPath({ storedFormatPath: "E:VERYLONGNAME12.ZPL", storedFormatDelivery: "setup" })).toBeUndefined();
    expect(recallOnlyPath({ storedFormatPath: "E:JOB.ZPL" })).toBeUndefined();
  });

  it("takes the chosen way, or stores when the name is one no recall reads, even on a contested name", () => {
    expect(formatDelivery({ storedFormatPath: "E:JOB.ZPL", storedFormatDelivery: "printer" })).toBe("printer");
    expect(formatDelivery({ storedFormatPath: "E:VERYLONGNAME12.ZPL", storedFormatDelivery: "setup" })).toBe("job");
    expect(formatDelivery({ storedFormatPath: "E:JOB.ZPL" })).toBe("job");
    expect(formatDelivery({})).toBe("job");
    const contested = { storedFormatPath: "E:JOB.ZPL", storedFormatDelivery: "setup" as const };
    expect(recallWayIssue(contested, [contested, { storedFormatPath: "e:job.zpl" }])).toBe("contested");
    expect(formatDelivery(contested)).toBe("setup");
  });

  it("gives a page the layout of forms with its first path, keeps it through a rename and drops it with the path", () => {
    const named = withStoredFormatPath({ objects: [] }, "E:JOB.ZPL");
    expect(named).toEqual({ objects: [], storedFormatPath: "E:JOB.ZPL", storedFormatSlots: "forms" });
    expect(withStoredFormatPath(named, "E:NEW.ZPL")).toEqual({ objects: [], storedFormatPath: "E:NEW.ZPL", storedFormatSlots: "forms" });
    const older: Page = { objects: [], storedFormatPath: "E:JOB.ZPL", storedFormatDelivery: "setup" };
    expect(withStoredFormatPath(older, "E:NEW.ZPL")).toEqual({ objects: [], storedFormatPath: "E:NEW.ZPL", storedFormatDelivery: "setup" });
    expect(withStoredFormatPath(older, "E:JOB.ZPL")).toBe(older);
    expect(withStoredFormatPath({ ...named, storedFormatDelivery: "printer" }, undefined)).toEqual({ objects: [] });
  });

  it("moves a page that stores a format to the layout of forms and keeps its delivery", () => {
    const older: Page = { objects: [], storedFormatPath: "E:JOB.ZPL", storedFormatDelivery: "setup" };
    const formed = withOwnFormSlots(older);
    expect(formed).toEqual({ ...older, storedFormatSlots: "forms" });
    expect(withOwnFormSlots(formed)).toBe(formed);
    const plain: Page = { objects: [] };
    expect(withOwnFormSlots(plain)).toBe(plain);
  });

  it("gives each form its slot where the page says so or where ^XF cannot read the name", () => {
    expect(formsTakeOwnSlots({ storedFormatPath: "E:JOB.ZPL" })).toBe(false);
    expect(formsTakeOwnSlots({ storedFormatPath: "E:JOB.ZPL", storedFormatSlots: "forms" })).toBe(true);
    expect(formsTakeOwnSlots({})).toBe(true);
    expect(formsTakeOwnSlots({ storedFormatPath: "E:VERYLONGNAME12.ZPL" })).toBe(true);
  });

  it("names the printer files more than one page stores under, however each page spells them", () => {
    const pages = [{ storedFormatPath: "E:JOB.ZPL" }, {}, { storedFormatPath: "e:job.zpl" }, { storedFormatPath: "E:VERYLONGNAME12.ZPL" }, { storedFormatPath: "E:FREE.ZPL" }];
    expect([...contestedFormatKeys(pages)]).toEqual(["E:JOB.ZPL"]);
    expect(pages.map((p) => recallWayIssue(p, pages))).toEqual(["contested", undefined, "contested", "longName", undefined]);
  });
});
