import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "@/lib/router";
import { Download, Eye, LogOut, Paperclip, Pencil } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "@/hooks/use-toast";
import { getDeviceId } from "@/lib/deviceId";
import { getSupabaseErrorMessage } from "@/lib/supabaseError";
import { filesFromTransfer, type StoredFile } from "@/lib/files";
import {
  canonicalizeSignedUrls,
  extractImageRefs,
  fileMarkdown,
  imageMarkdown,
  toMarkdown,
} from "@/lib/noteFormat";
import { useUploads } from "@/lib/useUploads";
import FilePanel from "@/components/FilePanel";
const NotePreview = lazy(() => import("@/components/NotePreview"));

type Status = "idle" | "saving" | "saved" | "offline" | "failed";

const SAVE_DELAY = 1000;
const PLACEHOLDER_RE = /!?\[上传中[^\]]*\]\(uploading:[^)]*\)/g;
/** Unfinished uploads are local-only: never persist their placeholders. */
const stripPlaceholders = (s: string) => s.replace(PLACEHOLDER_RE, "");

const headerBtn =
  "inline-flex items-center gap-1 rounded px-2 py-1 text-sm text-muted-foreground hover:bg-muted hover:text-foreground";

const Editor = () => {
  const navigate = useNavigate();
  const areaRef = useRef<HTMLTextAreaElement>(null);
  const [userId, setUserId] = useState<string | null>(null);
  const [email, setEmail] = useState("");
  const [status, setStatus] = useState<Status>("idle");
  const [content, setContent] = useState("");
  const [preview, setPreview] = useState(false);
  const [panelOpen, setPanelOpen] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  const [conflict, setConflict] = useState(false);

  const deviceId = useRef(getDeviceId());
  const contentRef = useRef(""); // latest text, readable from async callbacks
  const lastSaved = useRef(""); // markdown form of what the server holds
  const remoteLatest = useRef<string | null>(null);
  const saveTimer = useRef<number | null>(null);
  const saveChain = useRef<Promise<void>>(Promise.resolve());
  const composing = useRef(false);
  const pendingRemote = useRef(false);
  const placeholders = useRef(new Map<string, string>()); // upload id -> placeholder token
  const loaded = useRef(false);

  const update = useCallback((next: string) => {
    contentRef.current = next;
    setContent(next);
  }, []);

  const doSave = useCallback(
    async (manual: boolean) => {
      if (!userId || !loaded.current) return;
      const md = canonicalizeSignedUrls(stripPlaceholders(contentRef.current));
      if (md === lastSaved.current && !manual) {
        setStatus("saved");
        return;
      }
      setStatus("saving");
      const { error } = await supabase
        .from("notes")
        .upsert({ user_id: userId, content: md, updated_by_device: deviceId.current }, { onConflict: "user_id" });
      if (error) {
        setStatus("failed");
        if (manual) toast({ title: "保存失败", description: getSupabaseErrorMessage(error, "save"), variant: "destructive" });
        return;
      }
      lastSaved.current = md;
      setConflict(false);
      remoteLatest.current = null;
      // Typed more while the request was in flight: a newer save is already scheduled.
      if (canonicalizeSignedUrls(stripPlaceholders(contentRef.current)) === md) setStatus("saved");
      if (manual) toast({ title: "已保存" });
    },
    [userId],
  );

  /** Saves run strictly one after another so a slow old response can never overwrite a newer one. */
  const save = useCallback(
    (manual = false) => {
      saveChain.current = saveChain.current.then(() => doSave(manual)).catch(() => {});
      return saveChain.current;
    },
    [doSave],
  );

  const scheduleSave = useCallback(() => {
    if (saveTimer.current) window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => void save(false), SAVE_DELAY);
  }, [save]);

  // Auth gate
  useEffect(() => {
    document.title = "我的笔记";
    const apply = (session: { user: { id: string; email?: string | null } } | null) => {
      if (!session) navigate("/auth", { replace: true });
      else {
        setUserId(session.user.id);
        setEmail(session.user.email ?? "");
      }
    };
    const { data: sub } = supabase.auth.onAuthStateChange((_e, session) => apply(session));
    supabase.auth.getSession().then(({ data }) => apply(data.session));
    return () => sub.subscription.unsubscribe();
  }, [navigate]);

  // Initial load + realtime
  useEffect(() => {
    if (!userId) return;
    let cancelled = false;

    const applyRemote = (md: string) => {
      lastSaved.current = md;
      remoteLatest.current = null;
      setConflict(false);
      update(md);
    };

    const fetchRemote = async (): Promise<string | null> => {
      const { data, error } = await supabase.from("notes").select("content").eq("user_id", userId).maybeSingle();
      if (error) {
        if (!cancelled) setStatus("offline");
        return null;
      }
      return toMarkdown(data?.content ?? "");
    };

    const syncFromServer = async () => {
      const md = await fetchRemote();
      if (cancelled || md === null) return;
      const local = canonicalizeSignedUrls(stripPlaceholders(contentRef.current));
      if (md === local) {
        lastSaved.current = md;
        return;
      }
      // Unsaved local edits, or an IME composition in progress: never clobber the user's text.
      if (local !== lastSaved.current) {
        remoteLatest.current = md;
        setConflict(true);
        return;
      }
      if (composing.current) {
        pendingRemote.current = true;
        return;
      }
      applyRemote(md);
    };
    (window as unknown as { __syncRemote?: () => void }).__syncRemote = () => void syncFromServer();

    const load = async () => {
      const { data, error } = await supabase.from("notes").select("content").eq("user_id", userId).maybeSingle();
      if (cancelled) return;
      if (error) {
        toast({ title: "加载失败", description: getSupabaseErrorMessage(error, "load"), variant: "destructive" });
        return;
      }
      if (!data) {
        const { error: insertError } = await supabase
          .from("notes")
          .upsert({ user_id: userId, content: "", updated_by_device: deviceId.current }, { onConflict: "user_id" });
        if (insertError) {
          if (!cancelled) toast({ title: "初始化失败", description: getSupabaseErrorMessage(insertError, "save"), variant: "destructive" });
          return;
        }
      }
      const md = toMarkdown(data?.content ?? "");
      // Legacy HTML is shown as Markdown but not rewritten until the user actually edits it.
      lastSaved.current = md;
      loaded.current = true;
      update(md);
    };
    void load();

    const onChange = (payload: { new: unknown }) => {
      const row = payload.new as { updated_by_device?: string | null } | undefined;
      if (row?.updated_by_device === deviceId.current) return; // own echo
      void syncFromServer();
    };
    const channel = supabase
      .channel(`notes:${userId}`)
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "notes", filter: `user_id=eq.${userId}` }, onChange)
      .on("postgres_changes", { event: "UPDATE", schema: "public", table: "notes", filter: `user_id=eq.${userId}` }, onChange)
      .subscribe();

    const onVis = () => document.visibilityState === "visible" && void syncFromServer();
    document.addEventListener("visibilitychange", onVis);

    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", onVis);
      delete (window as unknown as { __syncRemote?: () => void }).__syncRemote;
      void supabase.removeChannel(channel);
    };
  }, [userId, update]);

  // Ctrl/Cmd+S
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        void save(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [save]);

  // Flush on page hide so a closing tab/app does not lose the last second of typing.
  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === "hidden") void save(false);
    };
    document.addEventListener("visibilitychange", onHide);
    return () => document.removeEventListener("visibilitychange", onHide);
  }, [save]);

  const handleChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    update(e.target.value);
    setStatus("saving");
    scheduleSave();
  };

  /** Insert at the caret via execCommand so the browser's native undo stack keeps working. */
  const insertAtCaret = useCallback(
    (text: string) => {
      const el = areaRef.current;
      if (!el) {
        update(contentRef.current + text);
        return;
      }
      el.focus();
      if (document.execCommand && document.execCommand("insertText", false, text)) return; // fires onChange
      const { selectionStart: s, selectionEnd: e } = el;
      el.setRangeText(text, s, e, "end");
      update(el.value);
    },
    [update],
  );

  const replaceToken = useCallback(
    (token: string, replacement: string) => {
      if (!contentRef.current.includes(token)) return false;
      update(contentRef.current.replace(token, replacement));
      setStatus("saving");
      scheduleSave();
      return true;
    },
    [update, scheduleSave],
  );

  const onUploadDone = useCallback(
    (id: string, r: { path: string; name: string; kind: "image" | "file" }) => {
      setRefreshKey((k) => k + 1);
      const token = placeholders.current.get(id);
      if (!token) return; // uploaded from the panel: nothing to splice into the note
      placeholders.current.delete(id);
      const md = r.kind === "image" ? imageMarkdown(r.path, r.name) : fileMarkdown(r.path, r.name);
      if (!replaceToken(token, md)) {
        // The placeholder was edited away; the file is still in the panel, so just tell the user.
        toast({ title: "上传完成", description: `${r.name} 已在右侧面板，可手动插入` });
      }
    },
    [replaceToken],
  );

  const onUploadFail = useCallback(
    (id: string, message: string) => {
      const token = placeholders.current.get(id);
      if (token) {
        placeholders.current.delete(id);
        replaceToken(token, "");
      }
      if (message !== "已取消") toast({ title: "上传失败", description: message, variant: "destructive" });
    },
    [replaceToken],
  );

  const uploads = useUploads(userId, onUploadDone, onUploadFail);

  /** Reserve one placeholder per file synchronously, in order, so completion order never reorders attachments. */
  const uploadFromEditor = useCallback(
    (files: File[]) => {
      if (!files.length) return;
      const ids = uploads.enqueue(files);
      const tokens = ids.map((id, i) => {
        const isImage = files[i].type.startsWith("image/");
        const label = `上传中 ${files[i].name}`.replace(/[[\]()]/g, "");
        const token = `${isImage ? "!" : ""}[${label}](uploading:${id})`;
        placeholders.current.set(id, token);
        return token;
      });
      insertAtCaret(tokens.join("\n") + "\n");
    },
    [uploads, insertAtCaret],
  );

  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const files = filesFromTransfer(e.clipboardData);
    if (!files.length) return; // plain text: let the browser paste natively
    e.preventDefault();
    uploadFromEditor(files);
  };

  const handleDrop = (e: React.DragEvent<HTMLTextAreaElement>) => {
    const files = filesFromTransfer(e.dataTransfer);
    if (!files.length) return;
    e.preventDefault();
    uploadFromEditor(files);
  };

  const insertStored = useCallback(
    (f: StoredFile) => {
      if (preview) setPreview(false);
      // wait a frame so the textarea exists again after leaving preview
      requestAnimationFrame(() =>
        insertAtCaret((f.kind === "image" ? imageMarkdown(f.path, f.name) : fileMarkdown(f.path, f.name)) + "\n"),
      );
      setPanelOpen(false);
    },
    [insertAtCaret, preview],
  );

  const panelUpload = useCallback((files: File[]) => void uploads.enqueue(files), [uploads]);
  const panelError = useCallback(
    (message: string) => toast({ title: "文件操作失败", description: message, variant: "destructive" }),
    [],
  );

  // Stable identity unless the set of referenced files changes, so typing does not re-render the side panel.
  const refsKey = JSON.stringify(extractImageRefs(content).sort());
  const referenced = useMemo(() => new Set<string>(JSON.parse(refsKey)), [refsKey]);

  const loadRemote = () => {
    if (remoteLatest.current === null) return;
    if (!window.confirm("载入其他设备的版本？当前未保存的修改将被丢弃。")) return;
    lastSaved.current = remoteLatest.current;
    update(remoteLatest.current);
    remoteLatest.current = null;
    setConflict(false);
    setStatus("saved");
  };

  const handleSignOut = async () => {
    if (saveTimer.current) window.clearTimeout(saveTimer.current);
    await save(false);
    await supabase.auth.signOut();
    navigate("/auth", { replace: true });
  };

  const handleDownload = () => {
    const blob = new Blob([stripPlaceholders(contentRef.current)], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `note-${new Date().toISOString().slice(0, 10)}.md`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const statusLabel =
    status === "saving" ? "保存中…" : status === "saved" ? "已保存" : status === "failed" ? "保存失败" : status === "offline" ? "离线" : "";

  return (
    <div className="flex h-[100dvh] flex-col bg-background text-foreground">
      <header className="flex h-12 shrink-0 items-center justify-between gap-2 border-b px-3 pt-[env(safe-area-inset-top)]">
        <div className="min-w-0 truncate text-xs text-muted-foreground">{email}</div>
        <div className="flex shrink-0 items-center gap-1">
          <span className="min-w-[3rem] text-right text-xs text-muted-foreground">{statusLabel}</span>
          {status === "failed" && (
            <button type="button" className={headerBtn} onClick={() => void save(true)}>重试</button>
          )}
          <button type="button" className={headerBtn} onClick={() => setPreview((p) => !p)} aria-label={preview ? "编辑" : "预览"}>
            {preview ? <Pencil className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
            <span className="hidden sm:inline">{preview ? "编辑" : "预览"}</span>
          </button>
          <button type="button" className={`${headerBtn} lg:hidden`} onClick={() => setPanelOpen((o) => !o)} aria-label="文件">
            <Paperclip className="h-4 w-4" />
          </button>
          <button type="button" className={headerBtn} onClick={handleDownload} aria-label="下载为 Markdown">
            <Download className="h-4 w-4" />
            <span className="hidden sm:inline">下载</span>
          </button>
          <button type="button" className={headerBtn} onClick={() => void handleSignOut()} aria-label="退出登录">
            <LogOut className="h-4 w-4" />
            <span className="hidden sm:inline">退出</span>
          </button>
        </div>
      </header>

      {conflict && (
        <div className="flex shrink-0 items-center justify-between gap-2 bg-muted px-3 py-1.5 text-xs">
          <span>其他设备更新了这篇笔记。你的本地修改已保留，下次保存将覆盖远程版本。</span>
          <button type="button" className="shrink-0 underline" onClick={loadRemote}>载入远程版本</button>
        </div>
      )}

      <div className="flex min-h-0 flex-1">
        <main className="min-w-0 flex-1 overflow-y-auto">
          <div className="mx-auto h-full w-full max-w-3xl px-5 py-4 sm:px-8">
            {preview ? (
              <Suspense fallback={<p className="text-sm text-muted-foreground">加载预览…</p>}>
                <NotePreview content={stripPlaceholders(content)} />
              </Suspense>
            ) : (
              <textarea
                ref={areaRef}
                value={content}
                onChange={handleChange}
                onPaste={handlePaste}
                onDrop={handleDrop}
                onBlur={() => {
                  if (saveTimer.current) window.clearTimeout(saveTimer.current);
                  void save(false);
                }}
                onCompositionStart={() => {
                  composing.current = true;
                }}
                onCompositionEnd={() => {
                  composing.current = false;
                  if (pendingRemote.current) {
                    pendingRemote.current = false;
                    (window as unknown as { __syncRemote?: () => void }).__syncRemote?.();
                  }
                }}
                spellCheck={false}
                placeholder="开始记录…（支持 Markdown，可粘贴或拖入图片和文件）"
                className="block h-full min-h-[70dvh] w-full resize-none bg-transparent text-base leading-7 outline-none"
              />
            )}
          </div>
        </main>

        {userId && (
          <aside
            className={
              panelOpen
                ? "fixed inset-x-0 bottom-0 top-12 z-20 bg-background pb-[env(safe-area-inset-bottom)] lg:static lg:inset-auto lg:block lg:w-80 lg:shrink-0 lg:border-l lg:pb-0"
                : "hidden lg:block lg:w-80 lg:shrink-0 lg:border-l"
            }
          >
            <FilePanel
              userId={userId}
              uploads={uploads.items}
              refreshKey={refreshKey}
              referenced={referenced}
              onUpload={panelUpload}
              onCancel={uploads.cancel}
              onRetry={uploads.retry}
              onDismiss={uploads.dismiss}
              onInsert={insertStored}
              onError={panelError}
            />
          </aside>
        )}
      </div>
    </div>
  );
};

export default Editor;
