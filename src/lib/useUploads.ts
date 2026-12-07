import { useCallback, useEffect, useRef, useState } from "react";
import { kindOf, uploadFile, validateSize, type UploadHandle, type UploadResult } from "@/lib/files";

export const UPLOAD_CONCURRENCY = 3;

export type UploadStatus = "queued" | "uploading" | "done" | "error";

export interface UploadItem {
  id: string;
  name: string;
  size: number;
  progress: number; // 0..1
  status: UploadStatus;
  error?: string;
}

interface Internal {
  file: File;
  handle?: UploadHandle;
  cancelled?: boolean;
}

/**
 * Upload queue shared by paste/drop in the editor and the file panel.
 * `onDone` fires once per successful file with the id returned by `enqueue`, so callers can swap a placeholder for the final reference.
 * `onFail` fires for errors and cancellations so placeholders can be removed.
 */
export function useUploads(
  userId: string | null,
  onDone: (id: string, result: UploadResult) => void,
  onFail?: (id: string, message: string) => void,
) {
  const [items, setItems] = useState<UploadItem[]>([]);
  const internals = useRef(new Map<string, Internal>());
  const running = useRef(0);
  const onDoneRef = useRef(onDone);
  const onFailRef = useRef(onFail);
  const userRef = useRef(userId);
  onDoneRef.current = onDone;
  onFailRef.current = onFail;
  userRef.current = userId;

  const patch = useCallback((id: string, p: Partial<UploadItem>) => {
    setItems((prev) => prev.map((it) => (it.id === id ? { ...it, ...p } : it)));
  }, []);

  const pump = useCallback(() => {
    const uid = userRef.current;
    if (!uid) return;
    for (const [id, inner] of internals.current) {
      if (running.current >= UPLOAD_CONCURRENCY) break;
      if (inner.handle || inner.cancelled) continue;
      running.current += 1;
      patch(id, { status: "uploading", progress: 0, error: undefined });
      const { handle, result } = uploadFile({
        file: inner.file,
        userId: uid,
        kind: kindOf(inner.file.type),
        onProgress: (f) => patch(id, { progress: f }),
      });
      inner.handle = handle;
      result.then(
        (r) => {
          running.current -= 1;
          internals.current.delete(id);
          patch(id, { status: "done", progress: 1 });
          onDoneRef.current(id, r);
          pump();
        },
        (err: unknown) => {
          running.current -= 1;
          const message = err instanceof Error ? err.message : String(err ?? "上传失败");
          // keep the file around (without a handle) so the user can retry
          inner.handle = undefined;
          inner.cancelled = true;
          patch(id, { status: "error", error: message });
          onFailRef.current?.(id, message);
          pump();
        },
      );
    }
  }, [patch]);

  const enqueue = useCallback(
    (files: File[]): string[] => {
      const ids: string[] = [];
      const added: UploadItem[] = [];
      for (const file of files) {
        const id = crypto.randomUUID();
        ids.push(id);
        const sizeError = validateSize(file.size);
        if (sizeError) {
          added.push({ id, name: file.name, size: file.size, progress: 0, status: "error", error: sizeError });
          onFailRef.current?.(id, sizeError);
          continue;
        }
        internals.current.set(id, { file });
        added.push({ id, name: file.name, size: file.size, progress: 0, status: "queued" });
      }
      setItems((prev) => [...prev, ...added]);
      queueMicrotask(pump);
      return ids;
    },
    [pump],
  );

  const cancel = useCallback(
    (id: string) => {
      const inner = internals.current.get(id);
      if (inner) {
        inner.cancelled = true;
        inner.handle?.cancel();
        if (!inner.handle) internals.current.delete(id);
      }
      if (!inner?.handle) {
        setItems((prev) => prev.filter((it) => it.id !== id));
        onFailRef.current?.(id, "已取消");
      }
    },
    [],
  );

  const retry = useCallback(
    (id: string) => {
      const inner = internals.current.get(id);
      if (!inner) return;
      inner.cancelled = false;
      inner.handle = undefined;
      patch(id, { status: "queued", progress: 0, error: undefined });
      queueMicrotask(pump);
    },
    [patch, pump],
  );

  const dismiss = useCallback((id: string) => {
    internals.current.delete(id);
    setItems((prev) => prev.filter((it) => it.id !== id));
  }, []);

  // Drop finished rows a few seconds after they complete.
  useEffect(() => {
    if (!items.some((it) => it.status === "done")) return;
    const t = window.setTimeout(() => setItems((prev) => prev.filter((it) => it.status !== "done")), 2500);
    return () => window.clearTimeout(t);
  }, [items]);

  return { items, enqueue, cancel, retry, dismiss };
}
