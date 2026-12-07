import { useEffect, useState } from "react";
import { useNavigate } from "@/lib/router";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "@/hooks/use-toast";
import { getSupabaseErrorMessage } from "@/lib/supabaseError";

const inputCls =
  "flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-base focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring md:text-sm";
const labelCls = "text-sm font-medium leading-none";

const Auth = () => {
  const navigate = useNavigate();
  const [mode, setMode] = useState<"signin" | "signup">("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const signup = mode === "signup";

  useEffect(() => {
    document.title = "登录 / 注册 · 我的笔记";
    supabase.auth.getSession().then(({ data }) => {
      if (data.session) navigate("/", { replace: true });
    });
  }, [navigate]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    const { error } = signup
      ? await supabase.auth.signUp({ email, password, options: { emailRedirectTo: `${window.location.origin}/` } })
      : await supabase.auth.signInWithPassword({ email, password });
    setLoading(false);
    if (error) {
      toast({ title: signup ? "注册失败" : "登录失败", description: getSupabaseErrorMessage(error, "auth"), variant: "destructive" });
      return;
    }
    // auto_confirm_email is on, so signUp should leave a session behind
    const { data } = await supabase.auth.getSession();
    if (data.session) navigate("/", { replace: true });
    else toast({ title: "注册成功", description: "请使用您的邮箱登录" });
  };

  const tab = (m: typeof mode, text: string) => (
    <button
      type="button"
      role="tab"
      aria-selected={mode === m}
      onClick={() => setMode(m)}
      className={`rounded-sm px-3 py-1.5 text-sm font-medium ${mode === m ? "bg-background shadow-sm" : "text-muted-foreground"}`}
    >
      {text}
    </button>
  );

  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <div className="w-full max-w-sm">
        <h1 className="mb-8 text-center text-2xl font-medium text-foreground">我的笔记</h1>
        <div role="tablist" className="mb-6 grid w-full grid-cols-2 rounded-md bg-muted p-1">
          {tab("signin", "登录")}
          {tab("signup", "注册")}
        </div>
        <form onSubmit={submit} className="space-y-4">
          <div className="space-y-2">
            <label htmlFor="email" className={labelCls}>邮箱</label>
            <input id="email" type="email" autoComplete="username" required className={inputCls} value={email} onChange={(e) => setEmail(e.target.value)} />
          </div>
          <div className="space-y-2">
            <label htmlFor="password" className={labelCls}>{signup ? "密码（至少 6 位）" : "密码"}</label>
            <input id="password" type="password" autoComplete={signup ? "new-password" : "current-password"} required minLength={signup ? 6 : undefined} className={inputCls} value={password} onChange={(e) => setPassword(e.target.value)} />
          </div>
          <button
            type="submit"
            disabled={loading}
            className="inline-flex h-10 w-full items-center justify-center rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
          >
            {loading ? (signup ? "注册中…" : "登录中…") : signup ? "注册并登录" : "登录"}
          </button>
        </form>
      </div>
    </div>
  );
};

export default Auth;
