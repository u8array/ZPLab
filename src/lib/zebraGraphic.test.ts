import { describe, it, expect, vi } from "vitest";
import { zlibSync } from "fflate";
import { GF_MAX_DECODED_BYTES } from "@zplab/core/lib/zplParser/decoders/gfa";
import { buildPrinterPreviewZpl, contentBounds, cropBitmap, decodeDyGraphic, monoToRgba, type PrinterBitmap } from "./zebraGraphic";
import { XD5_FAR, XD5_RUN, XD5_WIDE, type MeasuredUpload } from "./zebraGraphic.fixture";

const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));

// A 16x2 GRF: row0 = 0x80,0x01 (leftmost + rightmost bit set), row1 = 0xFF,0x00.
const MONO = new Uint8Array([0x80, 0x01, 0xff, 0x00]);
const BPR = 2;

const dyResponse = (mono: Uint8Array, kind: "Z" | "B", wrap = false): string => {
  const payload = kind === "Z" ? zlibSync(mono) : mono;
  let body = b64(payload);
  if (wrap) body = body.replace(/(.{4})/g, "$1\r\n"); // mimic printer line wrapping
  return `~DYPRE,A,G,${mono.length},${BPR},:${kind}64:${body}:5A3C\r\n`;
};

describe("buildPrinterPreviewZpl", () => {
  it("stores under a fresh name per render, uploads it with ^HY and deletes it with ^ID", () => {
    const random = vi.spyOn(Math, "random").mockReturnValueOnce(0.5).mockReturnValueOnce(0.25);
    const out = buildPrinterPreviewZpl("^XA^FO10,10^A0N,30^FDHi^FS^XZ");
    expect(out).toContain("^ISR:ZL800000.GRF,N^XZ");
    expect(out).toContain("^HYR:ZL800000.GRF^XZ");
    expect(out.indexOf("^IS")).toBeLessThan(out.indexOf("^HY"));
    expect(out.indexOf("^HY")).toBeLessThan(out.indexOf("^IDR:ZL800000.GRF^FS^XZ"));
    expect(buildPrinterPreviewZpl("^XA^FDx^FS^XZ")).toContain("^ISR:ZL400000.GRF,N^XZ");
    random.mockRestore();
  });

  it("appends ^IS even when the design has no trailing ^XZ", () => {
    expect(buildPrinterPreviewZpl("^XA^FDx^FS")).toMatch(/\^ISR:ZL[0-9A-F]{6}\.GRF,N\^XZ/);
  });

  it("sends the label length as the design writes it and leaves a parameterised ^LL alone", () => {
    expect(buildPrinterPreviewZpl("^XA^PW400^LL600^FDx^FS^XZ")).toMatch(/^\^XA\^PW400\^LL600\^FDx\^FS\^IS/);
    expect(buildPrinterPreviewZpl("^XA^LL600,N^FDx^FS^XZ")).toContain("^LL600,N^FDx");
  });
});

describe("contentBounds", () => {
  const bitmap = (width: number, height: number): PrinterBitmap => ({
    width,
    height,
    mono: new Uint8Array((width / 8) * height),
  });

  it("returns zeros for an all-blank bitmap", () => {
    expect(contentBounds(bitmap(16, 4))).toEqual({ left: 0, right: 0, top: 0, bottom: 0 });
  });

  it("measures the full bounding box of the black pixels", () => {
    const bmp = bitmap(24, 5);
    bmp.mono[3] = 0b00100000; // row 1, byte 0, bit 5 -> col 2
    bmp.mono[2 * 3 + 1] = 0b00000100; // row 2, byte 1, bit 2 -> col 13
    expect(contentBounds(bmp)).toEqual({ left: 2, right: 14, top: 1, bottom: 3 });
  });

  it("locates centered content inside head-width padding", () => {
    const bmp = bitmap(32, 2);
    bmp.mono[1] = 0b11111111; // row 0: cols 8-15 black, bytes 0/2/3 blank
    expect(contentBounds(bmp)).toEqual({ left: 8, right: 16, top: 0, bottom: 1 });
  });

  it("finds both edges when they share a byte", () => {
    const bmp = bitmap(8, 1);
    bmp.mono[0] = 0b01000010; // cols 1 and 6
    expect(contentBounds(bmp)).toEqual({ left: 1, right: 7, top: 0, bottom: 1 });
  });

  it("measures top from the first non-blank row", () => {
    const bmp = bitmap(8, 4);
    bmp.mono[2] = 0b10000000; // row 2 only
    expect(contentBounds(bmp)).toEqual({ left: 0, right: 1, top: 2, bottom: 3 });
  });
});

describe("decodeDyGraphic", () => {
  it("decodes a Z64 (zlib) graphic upload round-trip", () => {
    const bmp = decodeDyGraphic(dyResponse(MONO, "Z"));
    expect(bmp).not.toBeNull();
    expect(bmp!.width).toBe(16);
    expect(bmp!.height).toBe(2);
    expect(Array.from(bmp!.mono)).toEqual(Array.from(MONO));
  });

  it("decodes a B64 (uncompressed) graphic upload", () => {
    const bmp = decodeDyGraphic(dyResponse(MONO, "B"));
    expect(Array.from(bmp!.mono)).toEqual(Array.from(MONO));
  });

  it("tolerates the printer's CRLF line-wrapping inside the base64 payload", () => {
    const bmp = decodeDyGraphic(dyResponse(MONO, "Z", true));
    expect(bmp).not.toBeNull();
    expect(Array.from(bmp!.mono)).toEqual(Array.from(MONO));
  });

  it("ignores trailing content after the ~DY (no CRC over-capture)", () => {
    // A status line the printer appends must not have its colon mistaken for
    // the CRC separator (regression: lastIndexOf would over-capture the payload).
    const bmp = decodeDyGraphic(dyResponse(MONO, "Z") + "\r\nHEAD TEMPERATURE: 25");
    expect(bmp).not.toBeNull();
    expect(Array.from(bmp!.mono)).toEqual(Array.from(MONO));
  });

  it("rejects a payload shorter than the declared byte count (truncated read)", () => {
    // Header claims 8 bytes (4 rows) but the payload only carries MONO (4).
    const resp = `~DYPRE,A,G,8,${BPR},:Z64:${b64(zlibSync(MONO))}:5A3C`;
    expect(decodeDyGraphic(resp)).toBeNull();
  });

  it("refuses a zip bomb even when its header declares a tiny bitmap", () => {
    const bomb = b64(zlibSync(new Uint8Array(GF_MAX_DECODED_BYTES + 1)));
    expect(decodeDyGraphic(`~DYR:X.GRF,A,G,1,1,:Z64:${bomb}:0000`)).toBeNull();
  });

  describe("a ZB64 upload of a BIXOLON", () => {
    const hex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
    const decoded = (upload: MeasuredUpload) => hex(decodeDyGraphic(upload.reply)!.mono);

    it("decodes a run and a copy from rows above, with the last byte the printer leaves out zeroed", () => {
      expect(decoded(XD5_RUN)).toBe(XD5_RUN.stored.slice(0, -2) + "00");
      expect(decoded(XD5_FAR)).toBe(XD5_FAR.stored.slice(0, -2) + "00");
    });

    it("follows a copy from more than 255 bytes back and blanks the closing literal", () => {
      expect(decoded(XD5_WIDE)).toBe(XD5_WIDE.stored.slice(0, -4) + "0000");
    });

    it("reads the size from the header", () => {
      expect(decodeDyGraphic(XD5_FAR.reply)).toMatchObject({ width: 320, height: 8 });
    });

    it("rejects a payload whose CRC does not match", () => {
      const swapped = XD5_FAR.reply.replace(":ZB64:AACl", ":ZB64:AACm");
      expect(swapped).not.toBe(XD5_FAR.reply);
      expect(decodeDyGraphic(swapped)).toBeNull();
      expect(decodeDyGraphic(XD5_FAR.reply.replace(/:[0-9A-F]{4}$/, ""))).toBeNull();
    });

    it("tolerates line-wrapping inside the payload", () => {
      const wrapped = XD5_FAR.reply.replace(/(:ZB64:)([^:]+)/, (_, marker: string, payload: string) => marker + payload.replace(/(.{64})/g, "$1\r\n"));
      expect(decoded({ ...XD5_FAR, reply: wrapped })).toBe(decoded(XD5_FAR));
    });
  });

  it("returns null when there is no ~DY graphic in the response", () => {
    expect(decodeDyGraphic("^XA^XZ")).toBeNull();
    expect(decodeDyGraphic("")).toBeNull();
  });
});

describe("monoToRgba", () => {
  it("maps set bits to black and clear bits to white", () => {
    const bmp: PrinterBitmap = { width: 16, height: 2, mono: MONO };
    const rgba = monoToRgba(bmp);
    // row0 pixel 0 (bit set) = black
    expect([rgba[0], rgba[1], rgba[2], rgba[3]]).toEqual([0, 0, 0, 255]);
    // row0 pixel 1 (bit clear) = white
    expect([rgba[4], rgba[5], rgba[6], rgba[7]]).toEqual([255, 255, 255, 255]);
    // row0 pixel 15 (rightmost bit set) = black
    const p15 = 15 * 4;
    expect([rgba[p15], rgba[p15 + 1], rgba[p15 + 2]]).toEqual([0, 0, 0]);
  });
});

describe("cropBitmap", () => {
  it("widens the bounds to whole bytes and copies the rows between top and bottom", () => {
    const mono = Uint8Array.from([0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x01, 0x80, 0x00, 0x00, 0x00, 0x00]);
    const bmp = { width: 24, height: 4, mono };
    expect(cropBitmap(bmp, { left: 7, right: 9, top: 2, bottom: 3 })).toEqual({ width: 16, height: 1, mono: Uint8Array.from([0x01, 0x80]) });
    expect(cropBitmap(bmp, contentBounds(bmp))).toEqual({ width: 16, height: 1, mono: Uint8Array.from([0x01, 0x80]) });
  });
});
