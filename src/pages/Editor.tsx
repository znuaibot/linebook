import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { toast } from "@/hooks/use-toast";
import { Download, LogOut } from "lucide-react";
import { getDeviceId } from "@/lib/deviceId";
import { htmlToMarkdown } from "@/lib/htmlToMarkdown";
import { getCaretOffset, setCaretOffset } from "@/lib/cursor";
import { getSupabaseErrorMessage } from "@/lib/supabaseError";

type Status = "idle" | "saving" | "saved" | "offline" | "failed";

const Editor = () => {
  const navigate = useNavigate();
  const editorRef = useRef<HTMLDivElement>(null);
  const [userId, setUserId] = useState<string | null>(null);
  const [email, setEmail] = useState<string>("");
  const [status, setStatus] = useState<Status>("idle");
  const deviceId = useRef<string>(getDeviceId());
  const lastSavedHtml = useRef<string>("");
  const saveTimer = useRef<number | null>(null);
  const isApplyingRemote = useRef(false);
  const syncRequestId = useRef(0);

  const save = useCallback(
    async (manual = false) => {
      if (!userId || !editorRef.current) return;
      const html = editorRef.current.innerHTML;
      if (html === lastSavedHtml.current && !manual) {
        return;
      }
      setStatus("saving");
      const { error } = await supabase
        .from("notes")
        .upsert(
          { user_id: userId, content: html, updated_by_device: deviceId.current },
          { onConflict: "user_id" },
        );
      if (error) {
        setStatus("failed");
        if (manual) toast({ title: "保存失败", description: getSupabaseErrorMessage(error, "save"), variant: "destructive" });
        return;
      }
      lastSavedHtml.current = html;
      setStatus("saved");
      if (manual) toast({ title: "已保存" });
    },
    [userId],
  );

  const scheduleSave = useCallback(() => {
    if (saveTimer.current) window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => save(false), 600);
  }, [save]);

  // Auth gate
  useEffect(() => {
    document.title = "我的笔记";
    const { data: sub } = supabase.auth.onAuthStateChange((_event, session) => {
      if (!session) {
        navigate("/auth", { replace: true });
      } else {
        setUserId(session.user.id);
        setEmail(session.user.email ?? "");
      }
    });
    supabase.auth.getSession().then(({ data }) => {
      if (!data.session) {
        navigate("/auth", { replace: true });
      } else {
        setUserId(data.session.user.id);
        setEmail(data.session.user.email ?? "");
      }
    });
    return () => sub.subscription.unsubscribe();
  }, [navigate]);

  // Initial load + realtime subscription
  useEffect(() => {
    if (!userId) return;
    let cancelled = false;
    const queueSave = () => {
      if (saveTimer.current) window.clearTimeout(saveTimer.current);
      saveTimer.current = window.setTimeout(() => save(false), 600);
    };

    const load = async () => {
      const { data, error } = await supabase
        .from("notes")
        .select("content")
        .eq("user_id", userId)
        .maybeSingle();
      if (cancelled) return;
      if (error) {
        toast({ title: "加载失败", description: getSupabaseErrorMessage(error, "load"), variant: "destructive" });
        return;
      }
      const content = data?.content ?? "";
      if (!data) {
        const { error: insertError } = await supabase.from("notes").upsert({
          user_id: userId,
          content: "",
          updated_by_device: deviceId.current,
        }, { onConflict: "user_id" });
        if (insertError) {
          if (!cancelled) toast({ title: "初始化失败", description: getSupabaseErrorMessage(insertError, "save"), variant: "destructive" });
          return;
        }
      }
      lastSavedHtml.current = content;
      if (editorRef.current && editorRef.current.innerHTML !== content) {
        isApplyingRemote.current = true;
        editorRef.current.innerHTML = content;
        isApplyingRemote.current = false;
      }
    };

    const syncFromServer = async (preserveCaret: boolean) => {
      const requestId = ++syncRequestId.current;
      const { data, error } = await supabase
        .from("notes")
        .select("content")
        .eq("user_id", userId)
        .maybeSingle();

      if (cancelled || requestId !== syncRequestId.current || !editorRef.current) return;
      if (error) {
        setStatus("offline");
        return;
      }

      const newContent = data?.content ?? "";
      const currentHtml = editorRef.current.innerHTML;

      if (currentHtml === newContent) {
        lastSavedHtml.current = newContent;
        return;
      }

      if (currentHtml !== lastSavedHtml.current) {
        queueSave();
        return;
      }

      const offset = preserveCaret ? getCaretOffset(editorRef.current) : null;
      isApplyingRemote.current = true;
      editorRef.current.innerHTML = newContent;
      isApplyingRemote.current = false;
      lastSavedHtml.current = newContent;

      if (offset != null) {
        try {
          setCaretOffset(editorRef.current, Math.min(offset, editorRef.current.innerText.length));
        } catch {
          /* noop */
        }
      }
    };

    load();

    const channel = supabase
      .channel(`notes:${userId}`)
      .on(
        "postgres_changes",
        { event: "UPDATE", schema: "public", table: "notes", filter: `user_id=eq.${userId}` },
        (payload) => {
          const newRow = payload.new as { content: string; updated_by_device: string | null };
          if (newRow.updated_by_device === deviceId.current) return; // own echo
          void syncFromServer(true);
        },
      )
      .subscribe();

    return () => {
      cancelled = true;
      supabase.removeChannel(channel);
    };
  }, [save, userId]);

  const handleInput = () => {
    if (isApplyingRemote.current) return;
    setStatus("saving");
    scheduleSave();
  };

  // Ctrl+S
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        save(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [save]);

  // Paste images -> upload to storage
  const handlePaste = async (e: React.ClipboardEvent<HTMLDivElement>) => {
    if (!userId) return;
    const items = Array.from(e.clipboardData.items);
    const imageItem = items.find((i) => i.type.startsWith("image/"));
    if (!imageItem) return; // let default paste happen
    e.preventDefault();
    const file = imageItem.getAsFile();
    if (!file) return;
    const ext = (file.type.split("/")[1] || "png").replace("+xml", "");
    const path = `${userId}/${crypto.randomUUID()}.${ext}`;
    const { error: upErr } = await supabase.storage.from("note-images").upload(path, file, {
      contentType: file.type,
      upsert: false,
    });
    if (upErr) {
      toast({ title: "图片上传失败", description: getSupabaseErrorMessage(upErr, "upload"), variant: "destructive" });
      return;
    }
    const { data: signed } = await supabase.storage
      .from("note-images")
      .createSignedUrl(path, 60 * 60 * 24 * 365);
    const url = signed?.signedUrl;
    if (!url) {
      toast({ title: "图片地址生成失败", variant: "destructive" });
      return;
    }
    document.execCommand("insertHTML", false, `<img src="${url}" alt="" style="max-width:100%;" />`);
    scheduleSave();
  };

  const handleSignOut = async () => {
    await save(false);
    await supabase.auth.signOut();
    navigate("/auth", { replace: true });
  };

  const handleDownload = () => {
    if (!editorRef.current) return;
    const md = htmlToMarkdown(editorRef.current.innerHTML);
    const blob = new Blob([md], { type: "text/markdown;charset=utf-8" });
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
    <div className="min-h-screen bg-background text-foreground">
      <header className="fixed top-0 left-0 right-0 z-10 flex items-center justify-between px-4 py-2 bg-background/70 backdrop-blur-sm">
        <div className="text-xs text-muted-foreground truncate max-w-[40%]">{email}</div>
        <div className="flex items-center gap-2">
          <span className="text-xs text-muted-foreground min-w-[3rem] text-right">{statusLabel}</span>
          {status === "failed" && (
            <Button variant="ghost" size="sm" onClick={() => save(true)}>重试</Button>
          )}
          <Button variant="ghost" size="sm" onClick={handleDownload} aria-label="下载为 Markdown">
            <Download />
            <span className="hidden sm:inline">下载</span>
          </Button>
          <Button variant="ghost" size="sm" onClick={handleSignOut} aria-label="退出登录">
            <LogOut />
            <span className="hidden sm:inline">退出</span>
          </Button>
        </div>
      </header>

      <main className="px-6 sm:px-10 pt-16 pb-24">
        <div
          ref={editorRef}
          contentEditable
          suppressContentEditableWarning
          onInput={handleInput}
          onPaste={handlePaste}
          spellCheck={false}
          className="min-h-[80vh] w-full outline-none text-base leading-7 whitespace-pre-wrap break-words"
        />
      </main>
    </div>
  );
};

export default Editor;
