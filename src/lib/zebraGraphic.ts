import { decodeZb64Lz77 } from "@zplab/core/lib/zb64Lz77";
import { crc16Xmodem } from "@zplab/core/lib/zplParser/decoders/crc";
import { tryInflateZlib } from "@zplab/core/lib/zplParser/decoders/gfa";

/** A monochrome bitmap uploaded from a Zebra printer: raw GRF rows (1 bit per
 *  pixel, MSB-first, 1 = black) plus the pixel dimensions. */
export interface PrinterBitmap {
  width: number;
  height: number;
  /** GRF bytes: `height` rows of `width / 8` bytes each. */
  mono: Uint8Array;
}

/** Wrap a design so the printer renders it into a scratch graphic (^IS with print suppressed),
 *  uploads it (^HY) and drops it (^ID). The `^IS` goes before the label's final `^XZ` so it
 *  captures the rendered format. The reply is a ~DY for {@link decodeDyGraphic}. */
export function buildPrinterPreviewZpl(designZpl: string): string {
  // A fixed name would overwrite a graphic the user keeps on R:.
  const scratch = `R:ZL${Math.floor(Math.random() * 0x1000000).toString(16).toUpperCase().padStart(6, "0")}.GRF`;
  const store = /\^XZ\s*$/.test(designZpl) ? designZpl.replace(/\^XZ\s*$/, `^IS${scratch},N^XZ`) : `${designZpl}^IS${scratch},N^XZ`;
  // The ^ID rides in the same transmission, so the scratch goes without a second query.
  return `${store}\n^XA^HY${scratch}^XZ^XA^ID${scratch}^FS^XZ`;
}

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function decodeZb64Upload(b64: string, crc: string, total: number): Uint8Array | null {
  // The CRC rides outside the stream, so the payload alone cannot verify itself.
  if (!/^[0-9A-Fa-f]{4}$/.test(crc) || crc16Xmodem(b64) !== Number.parseInt(crc, 16)) return null;
  return decodeZb64Lz77(base64ToBytes(b64), total);
}

/** Decode a ~DY graphic-upload response (from ^HY/^HG) into a bitmap. The data
 *  field is `~DY<name>,<fmt>,<type>,<total>,<bytesPerRow>,<payload>`. The payload is
 *  `:Z64:<base64 of zlib>:crc`, `:B64:<base64>:crc` or `:ZB64:<base64 of LZ77>:crc`.
 *  Returns null if the response carries no decodable graphic. */
export function decodeDyGraphic(raw: string): PrinterBitmap | null {
  const dy = raw.indexOf("~DY");
  if (dy < 0) return null;
  const marker = /:(Z64|B64|ZB64):/.exec(raw.slice(dy));
  if (!marker) return null;
  const markerAbs = dy + marker.index;
  const parts = raw.slice(dy + 3, markerAbs).split(",");
  const total = Number.parseInt(parts[3] ?? "", 10);
  const bytesPerRow = Number.parseInt(parts[4] ?? "", 10);
  if (!Number.isFinite(total) || !Number.isFinite(bytesPerRow) || bytesPerRow <= 0) return null;

  // base64 has no ':', so the FIRST colon ends the payload and begins the CRC.
  // (lastIndexOf would over-capture a trailing status line the printer may
  // append after the ~DY, breaking the base64 decode of a valid graphic.)
  const [payload = "", afterPayload = ""] = raw.slice(markerAbs + marker[0].length).split(":", 2);
  const b64 = payload.replace(/\s/g, "");

  const encoding = marker[1];
  let grf: Uint8Array | null;
  try {
    if (encoding === "ZB64") grf = decodeZb64Upload(b64, afterPayload.slice(0, 4), total);
    else grf = encoding === "Z64" ? tryInflateZlib(base64ToBytes(b64)) : base64ToBytes(b64);
  } catch {
    return null;
  }
  if (!grf) return null;
  // Size from the header's declared byte count `total`, not the decoded length:
  // a short (truncated) upload is rejected instead of rendered a row short, and
  // any overshoot is trimmed to the declared bitmap.
  const height = Math.floor(total / bytesPerRow);
  if (height <= 0 || grf.length < bytesPerRow * height) return null;
  return { width: bytesPerRow * 8, height, mono: grf.subarray(0, bytesPerRow * height) };
}

export interface ContentBounds {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

/** Crop to the bounds, widened to whole bytes so the rows copy without re-packing bits. */
export function cropBitmap(bmp: PrinterBitmap, bounds: ContentBounds): PrinterBitmap {
  const firstByte = Math.floor(bounds.left / 8);
  const lastByte = Math.ceil(bounds.right / 8);
  const width = (lastByte - firstByte) * 8;
  const height = bounds.bottom - bounds.top;
  const source = bmp.width / 8;
  const mono = new Uint8Array((width / 8) * height);
  for (let y = 0; y < height; y++) {
    mono.set(bmp.mono.subarray((bounds.top + y) * source + firstByte, (bounds.top + y) * source + lastByte), y * (width / 8));
  }
  return { width, height, mono };
}

/** Black-pixel bounding box (right/bottom exclusive). The print is padded
 *  inside the full head raster, so the bitmap frame isn't the content. */
export function contentBounds(bmp: PrinterBitmap): ContentBounds {
  const bytesPerRow = bmp.width / 8;
  let left = bmp.width;
  let right = 0;
  let top = bmp.height;
  let bottom = 0;
  for (let y = 0; y < bmp.height; y++) {
    const row = y * bytesPerRow;
    for (let b = bytesPerRow - 1; b >= 0; b--) {
      const v = bmp.mono[row + b] ?? 0;
      if (v === 0) continue;
      // MSB is the leftmost pixel, so the lowest set bit is the rightmost.
      let low = 0;
      while ((v & (1 << low)) === 0) low++;
      right = Math.max(right, b * 8 + (8 - low));
      top = Math.min(top, y);
      bottom = y + 1;
      break;
    }
    for (let b = 0; b * 8 < left && b < bytesPerRow; b++) {
      const v = bmp.mono[row + b] ?? 0;
      if (v === 0) continue;
      let high = 7;
      while ((v & (1 << high)) === 0) high--;
      left = Math.min(left, b * 8 + (7 - high));
      break;
    }
  }
  return bottom === 0 ? { left: 0, right: 0, top: 0, bottom: 0 } : { left, right, top, bottom };
}

/** Expand a 1bpp GRF bitmap to RGBA (1 = black) for a canvas ImageData. Pure so
 *  the render layer just wraps the result; keeps DOM out of the decoder. */
export function monoToRgba(bmp: PrinterBitmap): Uint8ClampedArray<ArrayBuffer> {
  const { width, height, mono } = bmp;
  const bytesPerRow = width / 8;
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const bit = ((mono[y * bytesPerRow + (x >> 3)] ?? 0) >> (7 - (x & 7))) & 1;
      const v = bit ? 0 : 255;
      const o = (y * width + x) * 4;
      rgba[o] = v;
      rgba[o + 1] = v;
      rgba[o + 2] = v;
      rgba[o + 3] = 255;
    }
  }
  return rgba;
}
