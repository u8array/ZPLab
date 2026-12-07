import { describe, expect, it } from "vitest";
import { GF_MAX_DECODED_BYTES } from "./zplParser/decoders/gfa";
import { decodeZb64Lz77 } from "./zb64Lz77";

const tokens = (...t: [distance: number, length: number, literal: number][]) =>
  new Uint8Array(t.flatMap(([d, n, lit]) => [d & 0xff, (n << 2) | (d >> 8), lit]));

describe("decodeZb64Lz77", () => {
  it("copies from behind and appends the literal of each token", () => {
    const out = decodeZb64Lz77(tokens([0, 0, 0xaa], [0, 0, 0xbb], [2, 2, 0xcc]), 6);
    expect(Array.from(out!)).toEqual([0xaa, 0xbb, 0xaa, 0xbb, 0xcc, 0]);
  });

  it("repeats a byte through a copy longer than its distance", () => {
    const out = decodeZb64Lz77(tokens([0, 0, 0xff], [1, 5, 0x11]), 8);
    expect(Array.from(out!)).toEqual([0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x11, 0]);
  });

  it("reads the high bits of a distance from the length byte", () => {
    const head = Array.from({ length: 300 }, (_, i): [number, number, number] => [0, 0, i < 3 ? 0x10 + i : 0]);
    const out = decodeZb64Lz77(tokens(...head, [300, 3, 0x77]), 305);
    expect(Array.from(out!.subarray(300))).toEqual([0x10, 0x11, 0x12, 0x77, 0]);
  });

  it("blanks a closing literal that no copy precedes", () => {
    const out = decodeZb64Lz77(tokens([0, 0, 0xaa], [0, 0, 0xbb]), 3);
    expect(Array.from(out!)).toEqual([0xaa, 0, 0]);
  });

  it("keeps the closing literal of a stream that fills the size", () => {
    const out = decodeZb64Lz77(tokens([0, 0, 0xaa], [0, 0, 0xbb]), 2);
    expect(Array.from(out!)).toEqual([0xaa, 0xbb]);
  });

  it("rejects a stream more than one byte short of the size", () => {
    expect(decodeZb64Lz77(tokens([0, 0, 0xaa]), 3)).toBeNull();
  });

  it("rejects a stream longer than the size", () => {
    expect(decodeZb64Lz77(tokens([0, 0, 0xaa], [1, 3, 0xbb]), 4)).toBeNull();
  });

  it("rejects a copy from before the start", () => {
    expect(decodeZb64Lz77(tokens([0, 0, 0xaa], [2, 1, 0xbb]), 4)).toBeNull();
    expect(decodeZb64Lz77(tokens([0, 1, 0xaa]), 3)).toBeNull();
  });

  it("rejects a stream that ends inside a token", () => {
    expect(decodeZb64Lz77(new Uint8Array([0, 0, 0xaa, 0]), 2)).toBeNull();
  });

  it("rejects an empty stream and a size past the decode budget", () => {
    expect(decodeZb64Lz77(new Uint8Array(0), 1)).toBeNull();
    expect(decodeZb64Lz77(tokens([0, 0, 0xaa]), GF_MAX_DECODED_BYTES + 1)).toBeNull();
  });
});
