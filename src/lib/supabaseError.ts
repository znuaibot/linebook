export type ErrorContext = "auth" | "save" | "load" | "upload";

type ErrorLike = {
  message?: string;
  code?: string;
  status?: number;
  name?: string;
};

export function getSupabaseErrorMessage(error: ErrorLike, context: ErrorContext): string {
  if (error.code === "42501") {
    return "数据库访问被拒绝，请联系管理员检查笔记表权限。";
  }
  if (error.code === "42P01" || error.status === 404) {
    return "数据库尚未配置完成，请联系管理员检查笔记表。";
  }
  if (error.code === "23505") {
    return "该邮箱已注册，请直接登录。";
  }
  if (error.code === "invalid_credentials") {
    return "邮箱或密码不正确。如果还没有账号，请先切换到“注册”。";
  }
  if (error.code === "email_not_confirmed") {
    return "邮箱尚未验证，请查收验证邮件后重试。";
  }
  if (error.code === "weak_password") {
    return "密码强度不足，请使用更长的密码，避免常见密码。";
  }
  if (error.code === "over_email_send_rate_limit" || error.code === "over_request_rate_limit") {
    return "操作过于频繁，请稍等几分钟后再试。";
  }
  if (error.code === "user_already_exists") {
    return "该邮箱已注册，请直接登录。";
  }
  if (error.code === "PGRST301" || error.code === "bad_jwt") {
    return "登录状态已失效，请退出后重新登录。";
  }
  if (error.name === "AuthRetryableFetchError" || error.message === "Failed to fetch" || !navigator.onLine) {
    return "无法连接服务器，请检查网络连接后重试。";
  }

  switch (context) {
    case "auth":
      return "暂时无法完成操作，请稍后重试。";
    case "save":
      return "内容暂未保存，请检查网络后点击重试。";
    case "load":
      return "笔记加载失败，请检查网络后重试。";
    case "upload":
      return "图片上传失败，请检查网络和图片大小后重试。";
  }
}
