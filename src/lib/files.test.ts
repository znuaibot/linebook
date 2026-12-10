import { describe, expect, it } from "vitest";
import { imagesFromTransfer } from "@/lib/files";

const transfer = (files: File[]) =>
  ({ items: files.map((f) => ({ kind: "file", getAsFile: () => f })), files }) as unknown as DataTransfer;

const file = (name: string, type: string) => new File(["x"], name, { type });

describe("imagesFromTransfer", () => {
  it("keeps every image and drops non-images", () => {
    const images = imagesFromTransfer(
      transfer([file("a.png", "image/png"), file("notes.txt", "text/plain"), file("b.jpg", "image/jpeg")]),
    );
    expect(images.map((f) => f.name)).toEqual(["a.png", "b.jpg"]);
  });

  it("accepts image extensions when the platform omits the MIME type", () => {
    expect(imagesFromTransfer(transfer([file("IMG_1.HEIC", "")])).map((f) => f.name)).toEqual(["IMG_1.HEIC"]);
    expect(imagesFromTransfer(transfer([file("archive.zip", "")]))).toHaveLength(0);
  });
});
