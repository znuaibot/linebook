import { htmlToMarkdown } from "@/lib/htmlToMarkdown";

/** Bucket that holds both pasted images and uploaded files. */
export const NOTE_BUCKET = "note-images";

const IMAGE_SCHEME = "linebook-image://";
const HTML_TAG = /<\/?(div|p|br|img|a|b|i|u|strong|em|span|ul|ol|li|h[1-6]|pre|code|blockquote)(\s[^>]*)?\/?>/i;
/** Matches Supabase signed URLs for this bucket, e.g. https://x.supabase.co/storage/v1/object/sign/note-images/<path>?token=... */
const SIGNED_URL = /https?:\/\/[^\s)"'<>]+?\/storage\/v1\/object\/sign\/note-images\/([^\s)"'<>?]+)\?[^\s)"'<>]*/g;

/** Notes written by the old rich-text editor (or by MCP) are HTML; new notes are Markdown. */
export function isLegacyHtml(content: string): boolean {
  return HTML_TAG.test(content);
}

export function toImageRef(objectPath: string): string {
  return `${IMAGE_SCHEME}${objectPath}`;
}

/** Returns the storage object path, or null if `src` is not a linebook image reference. Rejects traversal. */
export function parseImageRef(src: string): string | null {
  if (!src.startsWith(IMAGE_SCHEME)) return null;
  let path: string;
  try {
    path = decodeURIComponent(src.slice(IMAGE_SCHEME.length));
  } catch {
    return null;
  }
  if (!path || path.startsWith("/") || path.split("/").some((p) => p === ".." || p === ".")) return null;
  return path;
}

/** Replace expiring signed URLs for our bucket with stable references. External URLs are untouched. */
export function canonicalizeSignedUrls(text: string): string {
  return text.replace(SIGNED_URL, (_m, path: string) => {
    try {
      return toImageRef(decodeURIComponent(path));
    } catch {
      return _m;
    }
  });
}

/** Every image reference found in Markdown/HTML text. */
export function extractImageRefs(text: string): string[] {
  const out = new Set<string>();
  const re = /linebook-image:\/\/[^\s)"'<>]+/g;
  for (const m of text.matchAll(re)) {
    const p = parseImageRef(m[0]);
    if (p) out.add(p);
  }
  return [...out];
}

/** Turn whatever is stored in notes.content into Markdown. Legacy HTML is converted on read; nothing is rewritten until the user edits. */
export function toMarkdown(content: string): string {
  if (!content) return "";
  const md = isLegacyHtml(content) ? htmlToMarkdown(content).replace(/\n+$/, "\n") : content;
  return canonicalizeSignedUrls(md);
}

export function imageMarkdown(objectPath: string, alt = ""): string {
  return `![${alt.replace(/[[\]]/g, "")}](${toImageRef(objectPath)})`;
}

export function fileMarkdown(objectPath: string, name: string): string {
  return `[${name.replace(/[[\]]/g, "")}](${toImageRef(objectPath)})`;
}
