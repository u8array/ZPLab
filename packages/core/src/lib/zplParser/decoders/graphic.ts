import type { CachedImage } from "../../imageCache";
import { BITS_PER_BYTE } from "./constants";
import { GF_MAX_DECODED_BYTES, gfPayloadToBytes } from "./gfa";
import { wrapGfB64 } from "./crc";
import { GF_MAX_ROWS } from "../../../registry/image";
import type { DecodedGraphic } from "../types";

import { newId } from "../../ids";
/** Decode a GF-shaped payload into a cache row, shared by inline `^GF` and the `~DG`/`~DY` uploads.
 *  Returns `null` when the payload cannot be decoded or is past the caps. */
export function decodeGraphicToImage(
  rawData: string,
  format: "A" | "B" | "C",
  bytesPerRow: number,
  totalBytesHeader: string,
  dataBytesHeader: string,
  nameHint?: string,
): DecodedGraphic | null {
  // Headless (Node/MCP): no canvas to paint the bitmap; degrade to the same
  // browserLimit path as an undecodable payload.
  if (typeof document === "undefined") return null;
  // b is the transmitted length, c the bitmap size (spec p.215); an omitted b falls back to c, as gfaDecode does.
  const decoded = gfPayloadToBytes(
    rawData,
    format,
    bytesPerRow,
    Number.parseInt(totalBytesHeader || dataBytesHeader, 10),
  );
  if (!decoded) return null;
  const widthDots = bytesPerRow * BITS_PER_BYTE;
  // Rows past c are not part of the image.
  const bitmapBytes = Number.parseInt(dataBytesHeader, 10);
  const budget = bitmapBytes > 0 ? Math.min(decoded.data.length, bitmapBytes) : decoded.data.length;
  const heightDots = Math.floor(budget / bytesPerRow);
  if (heightDots <= 0 || heightDots > GF_MAX_ROWS) return null;
  // :B64: and raw B skip the decoder's ceiling, and each dot costs four canvas bytes.
  if (heightDots * bytesPerRow > GF_MAX_DECODED_BYTES) return null;
  const canvas = document.createElement("canvas");
  canvas.width = widthDots;
  canvas.height = heightDots;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  const imgData = ctx.createImageData(widthDots, heightDots);
  const pixels = imgData.data;
  for (let row = 0; row < heightDots; row++) {
    for (let byteIdx = 0; byteIdx < bytesPerRow; byteIdx++) {
      const byte = decoded.data[row * bytesPerRow + byteIdx] ?? 0;
      for (let bit = 0; bit < BITS_PER_BYTE; bit++) {
        const px = byteIdx * BITS_PER_BYTE + bit;
        const idx = (row * widthDots + px) * 4;
        // ZPL ^GF: 1-bit = black (printed), 0-bit = transparent.
        // ImageData starts zero-filled (rgba(0,0,0,0)); only the
        // 1-bit case needs a write.
        if ((byte & (0x80 >> bit)) !== 0) {
          pixels[idx + 3] = 255;
        }
      }
    }
  }
  ctx.putImageData(imgData, 0, 0);
  const imageId = newId();
  const image: CachedImage = {
    id: imageId,
    name: nameHint ?? `imported_${imageId.slice(0, 8)}.png`,
    dataUrl: canvas.toDataURL("image/png"),
    width: widthDots,
    height: heightDots,
  };
  const truncated = bitmapBytes > 0 && decoded.data.length < bitmapBytes;
  // A short payload re-emits with the rows it really painted. Plain hex carries b equal to c.
  const dataBytes = truncated ? String(heightDots * bytesPerRow) : dataBytesHeader;
  const plainHex = format === "A" && !/^\s*:[ZB]64:/.test(rawData);
  const totalBytes = truncated && plainHex ? dataBytes : totalBytesHeader;
  return {
    imageId,
    image,
    widthDots,
    heightDots,
    // Raw binary re-encodes as A + :B64: of the raster (the ZDesigner-proven
    // spec form, p.1602); b then equals c per the uncompressed convention.
    gfaCache: decoded.raw
      ? `^GFA,${decoded.data.length},${decoded.data.length},${bytesPerRow},${wrapGfB64(decoded.data)}`
      : `^GF${format},${totalBytes},${dataBytes},${bytesPerRow},${rawData}`,
    raster: { bytes: decoded.data.subarray(0, heightDots * bytesPerRow), bytesPerRow, paddedWidth: widthDots, widthDots, heightDots },
    crcOk: decoded.crcOk,
    truncated,
  };
}
