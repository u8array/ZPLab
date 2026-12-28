import { describe, expect, it } from "vitest";
import { text, wrappedBlockLines, type TextProps } from "./text";

const lines = (props: Partial<TextProps>): string[] => wrappedBlockLines({ ...text.defaultProps, ...props }, props.fontId);

describe("the wrapped lines of a block whose printer estimate shrinks", () => {
  it("break a word at its first beginning that does not fit, where font B closes a «…» span", () => {
    // Font B measures «ßß as five capitals and the closed «ßß» as the four characters it keeps.
    expect(lines({ content: "«ßß»B", fontId: "B", fontHeight: 10, blockWidth: 40 })).toEqual(["«ß", "ß»B"]);
  });
});
