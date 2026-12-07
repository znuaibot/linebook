import { describe, expect, it } from "vitest";
import {
  canonicalizeSignedUrls,
  extractImageRefs,
  fileMarkdown,
  imageMarkdown,
  isLegacyHtml,
  parseImageRef,
  toImageRef,
  toMarkdown,
} from "./noteFormat";
import {
  buildObjectPath,
  displayNameOf,
  formatSize,
  kindOf,
  MAX_FILE_BYTES,
  pageRange,
  sanitizeFileName,
  STANDARD_UPLOAD_LIMIT,
  tusEndpoint,
  needsResumable,
  validateSize,
} from "./files";

describe("noteFormat", () => {
  it("detects legacy HTML but not plain Markdown", () => {
    expect(isLegacyHtml("<div>hi<br></div>")).toBe(true);
    expect(isLegacyHtml("# 标题\n\n1 < 2 且 3 > 2")).toBe(false);
    expect(isLegacyHtml("")).toBe(false);
  });

  it("converts legacy HTML to Markdown on read, leaves Markdown alone", () => {
    expect(toMarkdown("<div>第一行</div><div>第二行</div>")).toBe("第一行\n第二行\n");
    expect(toMarkdown("**粗体**\n")).toBe("**粗体**\n");
    expect(toMarkdown("")).toBe("");
  });

  it("round-trips image refs and rejects traversal / foreign schemes", () => {
    const ref = toImageRef("u1/abc-a b.png");
    expect(parseImageRef(ref)).toBe("u1/abc-a b.png");
    expect(parseImageRef("https://x.com/a.png")).toBeNull();
    expect(parseImageRef("linebook-image://../other/a.png")).toBeNull();
    expect(parseImageRef("linebook-image://u1/../u2/a.png")).toBeNull();
    expect(parseImageRef("linebook-image:///abs.png")).toBeNull();
    expect(parseImageRef("linebook-image://%E0%A4%A")).toBeNull();
  });

  it("canonicalizes this bucket's signed URLs, ignores external ones", () => {
    const signed = "https://abc.supabase.co/storage/v1/object/sign/note-images/u1/x.png?token=T";
    const external = "https://example.com/storage/v1/object/sign/other/u1/x.png?token=T";
    expect(canonicalizeSignedUrls(`![](${signed})`)).toBe("![](linebook-image://u1/x.png)");
    expect(canonicalizeSignedUrls(`![](${external})`)).toBe(`![](${external})`);
  });

  it("extracts unique refs from Markdown", () => {
    const md = `${imageMarkdown("u1/a.png", "a")}\n${fileMarkdown("u1/b.pdf", "b[1].pdf")}\n${imageMarkdown("u1/a.png")}`;
    expect(extractImageRefs(md).sort()).toEqual(["u1/a.png", "u1/b.pdf"]);
    expect(fileMarkdown("u1/b.pdf", "b[1].pdf")).toBe("[b1.pdf](linebook-image://u1/b.pdf)");
  });
});

describe("files", () => {
  it("sanitizes names but keeps them readable", () => {
    expect(sanitizeFileName("C:\\tmp\\报告 最终#1?.pdf")).toBe("报告_最终_1_.pdf");
    expect(sanitizeFileName("../../etc/passwd")).toBe("passwd");
    expect(sanitizeFileName("")).toBe("file");
    expect(sanitizeFileName("a".repeat(300) + ".txt").length).toBeLessThanOrEqual(120);
  });

  it("builds <user>/<uuid>-<name> and recovers the display name", () => {
    const uuid = "123e4567-e89b-12d3-a456-426614174000";
    const p = buildObjectPath("u1", "a b.png", uuid);
    expect(p).toBe(`u1/${uuid}-a_b.png`);
    expect(displayNameOf(`${uuid}-a_b.png`)).toBe("a_b.png");
    expect(displayNameOf("legacy.png")).toBe("legacy.png");
  });

  it("formats sizes", () => {
    expect(formatSize(512)).toBe("512 B");
    expect(formatSize(1536)).toBe("1.5 KB");
    expect(formatSize(5 * 1024 * 1024)).toBe("5.0 MB");
  });

  it("routes uploads by size and rejects oversize/empty", () => {
    expect(needsResumable(STANDARD_UPLOAD_LIMIT)).toBe(false);
    expect(needsResumable(STANDARD_UPLOAD_LIMIT + 1)).toBe(true);
    expect(validateSize(MAX_FILE_BYTES)).toBeNull();
    expect(validateSize(MAX_FILE_BYTES + 1)).toMatch(/上限/);
    expect(validateSize(0)).toBe("文件为空");
  });

  it("derives the direct storage host for hosted projects only", () => {
    expect(tusEndpoint("https://abcdefghijklmnopqrst.supabase.co")).toBe(
      "https://abcdefghijklmnopqrst.storage.supabase.co/storage/v1/upload/resumable",
    );
    expect(tusEndpoint("http://localhost:54321/")).toBe("http://localhost:54321/storage/v1/upload/resumable");
  });

  it("classifies SVG as a file, rasters as images", () => {
    expect(kindOf("image/png")).toBe("image");
    expect(kindOf("image/svg+xml")).toBe("file");
    expect(kindOf("application/pdf")).toBe("file");
  });

  it("computes page ranges", () => {
    expect(pageRange(0, 24)).toEqual({ offset: 0, limit: 24 });
    expect(pageRange(2, 30)).toEqual({ offset: 60, limit: 30 });
    expect(pageRange(-1, 24)).toEqual({ offset: 0, limit: 24 });
  });
});
