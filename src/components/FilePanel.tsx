import { memo, useCallback, useEffect, useRef, useState } from "react";
import { Download, FileText, Plus, RefreshCw, Trash2, X } from "lucide-react";
import {
  deleteFile,
  filesFromTransfer,
  formatSize,
  imagesFromTransfer,
  listFiles,
  signPaths,
  type FileKind,
  type StoredFile,
} from "@/lib/files";
import type { UploadItem } from "@/lib/useUploads";

interface Props {
  userId: string;
  uploads: UploadItem[];
  /** Bumped by the parent whenever an upload finishes, so the list reloads. */
  refreshKey: number;
  /** Storage object paths currently referenced by the note (used for the delete warning). */
  referenced: Set<string>;
  onUpload: (files: File[]) => void;
  onCancel: (id: string) => void;
  onRetry: (id: string) => void;
  onDismiss: (id: string) => void;
  onInsert: (file: StoredFile) => void;
  onError: (message: string) => void;
}

const btn = "inline-flex items-center justify-center rounded p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground";

const FilePanel = ({ userId, uploads, refreshKey, referenced, onUpload, onCancel, onRetry, onDismiss, onInsert, onError }: Props) => {
  const [tab, setTab] = useState<FileKind>("image");
  const [page, setPage] = useState(0);
  const [items, setItems] = useState<StoredFile[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [urls, setUrls] = useState<Map<string, string>>(new Map());
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [dragging, setDragging] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const reqId = useRef(0);
  const onUploadRef = useRef(onUpload);
  onUploadRef.current = onUpload;

  const load = useCallback(async () => {
    const id = ++reqId.current;
    setLoading(true);
    try {
      const { items: rows, hasMore: more } = await listFiles(userId, tab, page);
      if (id !== reqId.current) return;
      setItems(rows);
      setHasMore(more);
      setSelected(new Set());
      if (rows.length) {
        const map = await signPaths(rows[0].bucket, rows.map((r) => r.path));
        if (id === reqId.current) setUrls(map);
      } else {
        setUrls(new Map());
      }
    } catch (e) {
      if (id === reqId.current) onError(e instanceof Error ? e.message : "列表加载失败");
    } finally {
      if (id === reqId.current) setLoading(false);
    }
  }, [userId, tab, page, onError]);

  useEffect(() => {
    void load();
  }, [load, refreshKey]);

  // Signed URLs last an hour; refresh the visible page when the tab becomes visible again.
  useEffect(() => {
    const onVis = () => document.visibilityState === "visible" && void load();
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, [load]);

  // Paste images anywhere outside the editor's textarea (the editor handles its own paste and inserts into the note).
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      if (e.defaultPrevented) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest("textarea, input, [contenteditable='true']")) return;
      const files = imagesFromTransfer(e.clipboardData);
      if (!files.length) return;
      e.preventDefault();
      onUploadRef.current(files);
    };
    document.addEventListener("paste", onPaste);
    return () => document.removeEventListener("paste", onPaste);
  }, []);

  const switchTab = (k: FileKind) => {
    setTab(k);
    setPage(0);
  };

  const toggle = (path: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });

  const download = async (f: StoredFile) => {
    // 服务端 Content-Disposition 会把 ( ) 等符号转成 %28 %29 且浏览器按字面保存，
    // 所以优先取成 Blob，再由前端用原始文件名保存；失败时回退到服务端下载。
    const map = await signPaths(f.bucket, [f.path], 300);
    const url = map.get(f.path);
    if (!url) return onError("下载地址生成失败");
    let href = url;
    let blobUrl: string | null = null;
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error(String(res.status));
      blobUrl = URL.createObjectURL(await res.blob());
      href = blobUrl;
    } catch {
      const fallback = await signPaths(f.bucket, [f.path], 300, f.name);
      href = fallback.get(f.path) ?? url;
    }
    const a = document.createElement("a");
    a.href = href;
    a.download = f.name;
    a.rel = "noopener";
    document.body.appendChild(a);
    a.click();
    a.remove();
    if (blobUrl) setTimeout(() => URL.revokeObjectURL(blobUrl!), 30_000);
  };

  const remove = async (targets: StoredFile[]) => {
    if (!targets.length) return;
    const used = targets.filter((t) => referenced.has(t.path));
    const msg =
      `删除 ${targets.length} 个${tab === "image" ? "图片" : "文件"}？此操作无法撤销。` +
      (used.length ? `\n\n其中 ${used.length} 个仍被当前笔记引用，删除后笔记中会出现失效的引用。` : "");
    if (!window.confirm(msg)) return;
    const results = await Promise.allSettled(targets.map((t) => deleteFile(t)));
    const failed = results.filter((r) => r.status === "rejected").length;
    if (failed) onError(`${failed} 个删除失败`);
    void load();
  };

  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDragging(false);
    const files = filesFromTransfer(e.dataTransfer);
    if (files.length) onUpload(files);
  };

  const picked = items.filter((i) => selected.has(i.path));

  return (
    <div
      className={`flex h-full flex-col ${dragging ? "bg-muted/60" : ""}`}
      onDragOver={(e) => {
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={onDrop}
    >
      <div className="flex items-center justify-between border-b px-3 py-2">
        <div className="flex gap-1 text-sm">
          {(["image", "file"] as const).map((k) => (
            <button
              key={k}
              type="button"
              onClick={() => switchTab(k)}
              className={`rounded px-2.5 py-1 ${tab === k ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-muted"}`}
            >
              {k === "image" ? "图片" : "文件"}
            </button>
          ))}
        </div>
        <div className="flex items-center">
          <button type="button" className={btn} onClick={() => void load()} aria-label="刷新" title="刷新">
            <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} />
          </button>
          <button type="button" className={btn} onClick={() => inputRef.current?.click()} aria-label="上传" title="上传">
            <Plus className="h-4 w-4" />
          </button>
          <input
            ref={inputRef}
            type="file"
            multiple
            hidden
            onChange={(e) => {
              const files = Array.from(e.target.files ?? []);
              e.target.value = "";
              if (files.length) onUpload(files);
            }}
          />
        </div>
      </div>

      {uploads.length > 0 && (
        <ul className="space-y-1 border-b px-3 py-2 text-xs">
          {uploads.map((u) => (
            <li key={u.id} className="flex items-center gap-2">
              <span className="min-w-0 flex-1 truncate" title={u.name}>{u.name}</span>
              {u.status === "error" ? (
                <>
                  <span className="max-w-[40%] truncate text-destructive" title={u.error}>{u.error}</span>
                  {u.size > 0 && u.error && !u.error.includes("上限") && u.error !== "文件为空" && (
                    <button type="button" className="underline" onClick={() => onRetry(u.id)}>重试</button>
                  )}
                  <button type="button" aria-label="移除" onClick={() => onDismiss(u.id)}><X className="h-3.5 w-3.5" /></button>
                </>
              ) : (
                <>
                  <span className="tabular-nums text-muted-foreground">
                    {u.status === "queued" ? "排队中" : `${Math.round(u.progress * 100)}%`}
                  </span>
                  {u.status !== "done" && (
                    <button type="button" aria-label="取消" onClick={() => onCancel(u.id)}><X className="h-3.5 w-3.5" /></button>
                  )}
                </>
              )}
            </li>
          ))}
        </ul>
      )}

      {picked.length > 0 && (
        <div className="flex items-center justify-between border-b px-3 py-1.5 text-xs">
          <span>已选 {picked.length} 项</span>
          <button type="button" className="text-destructive underline" onClick={() => void remove(picked)}>删除所选</button>
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto p-3">
        {!items.length && !loading && (
          <p className="py-8 text-center text-sm text-muted-foreground">
            还没有{tab === "image" ? "图片" : "文件"}，拖拽或粘贴图片到此处，或点击 + 上传
          </p>
        )}

        {tab === "image" ? (
          <div className="grid grid-cols-2 gap-2">
            {items.map((f) => (
              <div key={f.path} className={`group relative overflow-hidden rounded border ${selected.has(f.path) ? "ring-2 ring-primary" : ""}`}>
                <button type="button" className="block aspect-square w-full bg-muted" onClick={() => toggle(f.path)} title={f.name}>
                  {urls.get(f.path) && <img src={urls.get(f.path)} alt={f.name} loading="lazy" className="h-full w-full object-cover" />}
                </button>
                <div className="px-1.5 py-1 text-[11px] leading-tight">
                  <div className="truncate">{f.name}</div>
                  <div className="text-muted-foreground">{formatSize(f.size)}</div>
                </div>
                <div className="absolute right-1 top-1 hidden gap-0.5 rounded bg-background/90 group-hover:flex">
                  <button type="button" className={btn} onClick={() => onInsert(f)} aria-label="插入" title="插入到笔记"><Plus className="h-3.5 w-3.5" /></button>
                  <button type="button" className={btn} onClick={() => void download(f)} aria-label="下载"><Download className="h-3.5 w-3.5" /></button>
                  <button type="button" className={btn} onClick={() => void remove([f])} aria-label="删除"><Trash2 className="h-3.5 w-3.5" /></button>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <ul className="space-y-1">
            {items.map((f) => (
              <li key={f.path} className={`flex items-center gap-2 rounded border px-2 py-1.5 ${selected.has(f.path) ? "ring-2 ring-primary" : ""}`}>
                <input type="checkbox" checked={selected.has(f.path)} onChange={() => toggle(f.path)} aria-label={`选择 ${f.name}`} />
                <FileText className="h-4 w-4 shrink-0 text-muted-foreground" />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm" title={f.name}>{f.name}</div>
                  <div className="text-[11px] text-muted-foreground">
                    {formatSize(f.size)} · {f.createdAt ? new Date(f.createdAt).toLocaleString() : ""}
                  </div>
                </div>
                <button type="button" className={btn} onClick={() => onInsert(f)} aria-label="插入" title="插入链接"><Plus className="h-4 w-4" /></button>
                <button type="button" className={btn} onClick={() => void download(f)} aria-label="下载"><Download className="h-4 w-4" /></button>
                <button type="button" className={btn} onClick={() => void remove([f])} aria-label="删除"><Trash2 className="h-4 w-4" /></button>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="flex items-center justify-between border-t px-3 py-1.5 text-xs text-muted-foreground">
        <button type="button" disabled={page === 0 || loading} onClick={() => setPage((p) => p - 1)} className="disabled:opacity-40">上一页</button>
        <span>第 {page + 1} 页</span>
        <button type="button" disabled={!hasMore || loading} onClick={() => setPage((p) => p + 1)} className="disabled:opacity-40">下一页</button>
      </div>
    </div>
  );
};

export default memo(FilePanel);
