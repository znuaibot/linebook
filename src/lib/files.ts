import type { Upload as TusUpload } from "tus-js-client";
import { supabase } from "@/integrations/supabase/client";

export const IMAGE_BUCKET = "note-images";
export const FILE_BUCKET = "note-files";

export const MAX_FILE_BYTES = 50 * 1024 * 1024; // Supabase Free per-file ceiling
export const STANDARD_UPLOAD_LIMIT = 6 * 1024 * 1024; // above this, use resumable TUS
export const IMAGE_PAGE_SIZE = 24;
export const FILE_PAGE_SIZE = 30;
export const SIGNED_URL_TTL = 60 * 60; // 1 hour

/** Raster formats that are safe to render inline. SVG is deliberately excluded (can carry script). */
const RASTER_MIME = new Set(["image/png", "image/jpeg", "image/gif", "image/webp", "image/bmp", "image/avif"]);

export type FileKind = "image" | "file";

export function isRasterImage(mime: string): boolean {
  return RASTER_MIME.has(mime.toLowerCase());
}

export function kindOf(mime: string): FileKind {
  return isRasterImage(mime) ? "image" : "file";
}

export function bucketFor(kind: FileKind): string {
  return kind === "image" ? IMAGE_BUCKET : FILE_BUCKET;
}

/** Keep the original name readable but safe as an object key segment. */
export function sanitizeFileName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? "";
  const cleaned = base
    .normalize("NFKC")
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f<>:"|?*#%{}^~`[\]]/g, "_")
    .replace(/\s+/g, "_")
    .replace(/^\.+/, "")
    .trim();
  const limited = cleaned.length > 120 ? cleaned.slice(0, 100) + cleaned.slice(cleaned.lastIndexOf(".") > 0 ? cleaned.lastIndexOf(".") : cleaned.length).slice(0, 20) : cleaned;
  return limited || "file";
}

/** `<userId>/<uuid>-<safeName>` so the original name survives and nothing is ever overwritten. */
export function buildObjectPath(userId: string, fileName: string, uuid: string = crypto.randomUUID()): string {
  return `${userId}/${uuid}-${sanitizeFileName(fileName)}`;
}

/** Strip the `<uuid>-` prefix to get the display name back. */
export function displayNameOf(objectName: string): string {
  const m = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}-(.+)$/i.exec(objectName);
  return m ? m[1] : objectName;
}

export function formatSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

export function validateSize(size: number): string | null {
  if (size <= 0) return "文件为空";
  if (size > MAX_FILE_BYTES) return `文件超过 ${formatSize(MAX_FILE_BYTES)} 上限`;
  return null;
}

export function needsResumable(size: number): boolean {
  return size > STANDARD_UPLOAD_LIMIT;
}

export function pageRange(page: number, pageSize: number): { offset: number; limit: number } {
  const p = Math.max(0, Math.floor(page));
  return { offset: p * pageSize, limit: pageSize };
}

/** Hosted projects get the direct storage hostname (recommended for large uploads); anything else keeps the configured URL. */
export function tusEndpoint(supabaseUrl: string): string {
  const m = /^https:\/\/([a-z0-9]{20})\.supabase\.co\/?$/i.exec(supabaseUrl.trim());
  const base = m ? `https://${m[1]}.storage.supabase.co` : supabaseUrl.trim().replace(/\/+$/, "");
  return `${base}/storage/v1/upload/resumable`;
}

export interface UploadHandle {
  promise: Promise<void>;
  cancel: () => void;
}

export interface UploadOptions {
  file: File;
  userId: string;
  kind: FileKind;
  onProgress?: (fraction: number) => void;
}

export interface UploadResult {
  bucket: string;
  path: string;
  name: string;
  kind: FileKind;
}

const HEIF_BRANDS = new Set(["heic", "heix", "hevc", "hevx", "heim", "heis", "hevm", "hevs", "mif1", "msf1", "heif"]);

/** Phones can label HEIC as image/jpeg (.jpg), and browsers can't decode it, so trust the bytes, not `file.type`. */
export async function isHeicBytes(file: Blob): Promise<boolean> {
  const b = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  const s = (from: number, to: number) => String.fromCharCode(...b.slice(from, to));
  return b.length >= 12 && s(4, 8) === "ftyp" && HEIF_BRANDS.has(s(8, 12));
}

/** HEIC -> real JPEG (converter loaded lazily). Anything else, or a failed conversion, passes through untouched. */
export async function normalizeImage(file: File): Promise<File> {
  try {
    if (!(await isHeicBytes(file))) return file;
    const { heicTo } = await import("heic-to");
    const blob = await heicTo({ blob: file, type: "image/jpeg", quality: 0.9 });
    return new File([blob], file.name.replace(/\.[^.]+$/, "") + ".jpg", { type: "image/jpeg" });
  } catch {
    return file;
  }
}

/** Normalizes the image (HEIC -> JPEG), then uploads. */
export function uploadFile(opts: UploadOptions): { handle: UploadHandle; result: Promise<UploadResult> } {
  let inner: UploadHandle | undefined;
  let cancelled = false;
  const result = normalizeImage(opts.file).then((file) => {
    if (cancelled) throw new Error("已取消");
    const r = uploadRaw({ ...opts, file });
    inner = r.handle;
    return r.result;
  });
  const promise = result.then(() => {});
  promise.catch(() => {});
  return { handle: { promise, cancel: () => { cancelled = true; inner?.cancel(); } }, result };
}

/** Uploads one file. <=6 MiB goes through the SDK; larger files use resumable TUS with automatic retry/resume. */
function uploadRaw(opts: UploadOptions): { handle: UploadHandle; result: Promise<UploadResult> } {
  const { file, userId, kind, onProgress } = opts;
  const bucket = bucketFor(kind);
  const path = buildObjectPath(userId, file.name);
  const contentType = file.type || "application/octet-stream";
  const result: UploadResult = { bucket, path, name: file.name, kind };

  const sizeError = validateSize(file.size);
  if (sizeError) {
    const rejected = Promise.reject(new Error(sizeError));
    rejected.catch(() => {});
    return { handle: { promise: rejected, cancel: () => {} }, result: rejected as Promise<UploadResult> };
  }

  if (!needsResumable(file.size)) {
    const ctrl = { cancelled: false };
    const promise = (async () => {
      onProgress?.(0);
      const { error } = await supabase.storage.from(bucket).upload(path, file, { contentType, upsert: false });
      if (ctrl.cancelled) throw new Error("已取消");
      if (error) throw error;
      onProgress?.(1);
    })();
    return {
      handle: { promise, cancel: () => { ctrl.cancelled = true; } },
      result: promise.then(() => result),
    };
  }

  let upload: TusUpload | null = null;
  const promise = (async () => {
    const { data } = await supabase.auth.getSession();
    const token = data.session?.access_token;
    if (!token) throw new Error("登录状态已失效，请重新登录");
    const anonKey = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string;
    const endpoint = tusEndpoint(import.meta.env.VITE_SUPABASE_URL as string);

    const { Upload } = await import("tus-js-client");
    await new Promise<void>((resolve, reject) => {
      upload = new Upload(file, {
        endpoint,
        retryDelays: [0, 3000, 5000, 10000, 20000],
        headers: { authorization: `Bearer ${token}`, apikey: anonKey, "x-upsert": "false" },
        uploadDataDuringCreation: true,
        removeFingerprintOnSuccess: true,
        chunkSize: STANDARD_UPLOAD_LIMIT,
        metadata: {
          bucketName: bucket,
          objectName: path,
          contentType,
          cacheControl: "3600",
        },
        onError: (err) => reject(err),
        onProgress: (sent, total) => onProgress?.(total ? sent / total : 0),
        onSuccess: () => { onProgress?.(1); resolve(); },
      });
      upload.findPreviousUploads().then((prev) => {
        if (prev.length) upload!.resumeFromPreviousUpload(prev[0]);
        upload!.start();
      }, () => upload!.start());
    });
  })();

  return {
    handle: { promise, cancel: () => { void upload?.abort(true); } },
    result: promise.then(() => result),
  };
}

export interface StoredFile {
  bucket: string;
  path: string;
  name: string;
  size: number;
  mime: string;
  createdAt: string;
  kind: FileKind;
}

/** One page of the user's objects, newest first. Returns hasMore by over-fetching a single item. */
export async function listFiles(userId: string, kind: FileKind, page: number): Promise<{ items: StoredFile[]; hasMore: boolean }> {
  const bucket = bucketFor(kind);
  const pageSize = kind === "image" ? IMAGE_PAGE_SIZE : FILE_PAGE_SIZE;
  const { offset } = pageRange(page, pageSize);
  const { data, error } = await supabase.storage.from(bucket).list(userId, {
    limit: pageSize + 1,
    offset,
    sortBy: { column: "created_at", order: "desc" },
  });
  if (error) throw error;
  const rows = (data ?? []).filter((o) => o.id); // folders have no id
  const items = rows.slice(0, pageSize).map((o) => {
    const meta = (o.metadata ?? {}) as { size?: number; mimetype?: string };
    return {
      bucket,
      path: `${userId}/${o.name}`,
      name: displayNameOf(o.name),
      size: meta.size ?? 0,
      mime: meta.mimetype ?? "application/octet-stream",
      createdAt: o.created_at ?? "",
      kind,
    } satisfies StoredFile;
  });
  return { items, hasMore: rows.length > pageSize };
}

/** Batch-sign object paths (<=100 per request). Missing/denied entries are simply absent from the map. */
export async function signPaths(
  bucket: string,
  paths: string[],
  ttl = SIGNED_URL_TTL,
  /** Filename to force a download (Content-Disposition: attachment); cross-origin `<a download>` is ignored by browsers. */
  download?: string,
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const unique = [...new Set(paths)];
  for (let i = 0; i < unique.length; i += 100) {
    const chunk = unique.slice(i, i + 100);
    const { data, error } = await supabase.storage
      .from(bucket)
      .createSignedUrls(chunk, ttl, download ? { download } : undefined);
    if (error || !data) continue;
    for (const row of data) {
      if (row.path && row.signedUrl && !row.error) out.set(row.path, row.signedUrl);
    }
  }
  return out;
}

export async function deleteFile(file: Pick<StoredFile, "bucket" | "path">): Promise<void> {
  const { error } = await supabase.storage.from(file.bucket).remove([file.path]);
  if (error) throw error;
}

/** Pull every file out of a clipboard/drag payload, not just the first image. */
export function filesFromTransfer(dt: DataTransfer | null): File[] {
  if (!dt) return [];
  const out: File[] = [];
  if (dt.items && dt.items.length) {
    for (const item of Array.from(dt.items)) {
      if (item.kind !== "file") continue;
      const f = item.getAsFile();
      if (f) out.push(f);
    }
  }
  if (!out.length && dt.files) out.push(...Array.from(dt.files));
  return out;
}

/** Images only, for clipboard paste into the file panel (some platforms omit the MIME type, so check the extension too). */
export function imagesFromTransfer(dt: DataTransfer | null): File[] {
  return filesFromTransfer(dt).filter(
    (f) => f.type.startsWith("image/") || /\.(png|jpe?g|gif|webp|bmp|avif|heic|heif)$/i.test(f.name),
  );
}
