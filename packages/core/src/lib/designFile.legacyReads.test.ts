import { describe, expect, it, vi } from "vitest";
import { parseDesignFile, serializeDesign } from "./designFile";
import { importZplText } from "./zplImportService";
import { parseZPL } from "./zplParser";
import type * as ZplParser from "./zplParser";

// Counted, so a load that reads a page it has nothing to give shows up.
vi.mock("./zplParser", async (original) => {
  const actual = await original<typeof ZplParser>();
  return { ...actual, parseZPL: vi.fn(actual.parseZPL) };
});

interface SavedFile {
  pages: { objects: { embedChar?: string }[]; overlay?: unknown }[];
}

const label = { widthMm: 100, heightMm: 150, dpmm: 8 };
const format = (n: number): string => `^XA^FO20,20^A0N,30,0^FE<^FDID ${n} <1<^FS^XZ`;

/** How often the load parses a file of four imported pages after `change` edited it. */
function parsesAtLoad(change: (file: SavedFile) => void): number {
  const imported = importZplText([0, 1, 2, 3].map(format).join("\n"), 8, label);
  const file = JSON.parse(serializeDesign({ ...label, ...imported.labelConfig }, imported.pages, imported.variables)) as SavedFile;
  change(file);
  vi.mocked(parseZPL).mockClear();
  if (!parseDesignFile(JSON.stringify(file)).ok) throw new Error("fixture");
  return vi.mocked(parseZPL).mock.calls.length;
}

const withoutCharacters = (page: SavedFile["pages"][number] | undefined): void => {
  for (const object of page?.objects ?? []) delete object.embedChar;
};

describe("the load of a design file that holds pages of an import", () => {
  it("parses no page of a file whose pages hold their slots and ^FE characters", () => {
    expect(parsesAtLoad(() => undefined)).toBe(0);
  });

  it("parses only the page saved without its character, behind a page without an overlay", () => {
    const parses = parsesAtLoad((file) => {
      delete file.pages[2]?.overlay;
      withoutCharacters(file.pages[3]);
    });
    expect(parses).toBe(1);
  });

  it("parses the row as one stream and the page saved without its character alone", () => {
    const parses = parsesAtLoad((file) => {
      delete file.pages[1]?.overlay;
      withoutCharacters(file.pages[3]);
    });
    expect(parses).toBe(2);
  });
});
