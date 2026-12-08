import { describe, expect, it } from "vitest";
import { isHeicBytes } from "@/lib/files";

// jsdom's Blob lacks arrayBuffer(); real browsers and WebViews have it.
if (!Blob.prototype.arrayBuffer) {
  Blob.prototype.arrayBuffer = function (this: Blob) {
    return new Promise<ArrayBuffer>((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(r.result as ArrayBuffer);
      r.onerror = () => reject(r.error);
      r.readAsArrayBuffer(this);
    });
  };
}

const blob = (bytes: number[]) => new Blob([new Uint8Array(bytes)]);

describe("isHeicBytes", () => {
  it("detects HEIC by its ftyp header, whatever the file is named or labelled", async () => {
    // header of the broken object found in note-images: 00 00 00 18 'ftypheic'
    expect(await isHeicBytes(blob([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x68, 0x65, 0x69, 0x63]))).toBe(true);
    expect(await isHeicBytes(blob([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x69, 0x66, 0x31]))).toBe(true); // mif1
  });

  it("leaves real JPEG, PNG and short files alone", async () => {
    expect(await isHeicBytes(blob([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1]))).toBe(false);
    expect(await isHeicBytes(blob([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]))).toBe(false);
    expect(await isHeicBytes(blob([0, 0, 0, 0x18]))).toBe(false);
  });
});
