import { GF_MAX_DECODED_BYTES } from "./zplParser/decoders/gfa";

const TOKEN_BYTES = 3;
const DISTANCE_HIGH_BITS = 2;

/**
 * Decodes the `:ZB64:` LZ77 payload a BIXOLON XD5-40d with firmware V01.00 uploads, three-byte tokens
 * of distance low byte, length over the two high distance bits, literal. Returns `size` bytes, or null
 * when the stream is more than one byte short of them.
 */
export function decodeZb64Lz77(input: Uint8Array, size: number): Uint8Array | null {
  if (input.length === 0 || input.length % TOKEN_BYTES !== 0) return null;
  if (!Number.isInteger(size) || size <= 0 || size > GF_MAX_DECODED_BYTES) return null;
  const out = new Uint8Array(size);
  let written = 0;
  for (let i = 0; i < input.length; i += TOKEN_BYTES) {
    const packed = input[i + 1] ?? 0;
    const distance = (input[i] ?? 0) | ((packed & ((1 << DISTANCE_HIGH_BITS) - 1)) << 8);
    const length = packed >> DISTANCE_HIGH_BITS;
    if (length > 0 && (distance === 0 || distance > written)) return null;
    if (written + length + 1 > size) return null;
    // Byte by byte, so a copy that reaches into its own output repeats it.
    for (let n = 0; n < length; n++, written++) out[written] = out[written - distance] ?? 0;
    out[written++] = input[i + 2] ?? 0;
  }
  if (written === size) return out;
  if (written !== size - 1) return null;
  // The firmware leaves the last byte out. A literal it closes on without a copy repeats the one before.
  const closesOnLiteral = (input[input.length - 2] ?? 0) >> DISTANCE_HIGH_BITS === 0;
  if (closesOnLiteral) out[written - 1] = 0;
  return out;
}
