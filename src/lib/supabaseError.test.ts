import { describe, expect, it } from "vitest";
import { getSupabaseErrorMessage } from "./supabaseError";

describe("getSupabaseErrorMessage", () => {
  it("explains missing table privileges", () => {
    expect(getSupabaseErrorMessage({ code: "42501", message: "permission denied for table notes" }, "save"))
      .toBe("数据库访问被拒绝，请联系管理员检查笔记表权限。");
  });

  it("helps users who have not registered", () => {
    expect(getSupabaseErrorMessage({ code: "invalid_credentials" }, "auth"))
      .toContain("请先切换到“注册”");
  });

  it("handles registered and unconfirmed accounts", () => {
    expect(getSupabaseErrorMessage({ code: "user_already_exists" }, "auth")).toContain("请直接登录");
    expect(getSupabaseErrorMessage({ code: "email_not_confirmed" }, "auth")).toContain("验证邮件");
  });

  it("does not expose raw database errors", () => {
    expect(getSupabaseErrorMessage({ message: "permission denied for table notes" }, "save"))
      .toBe("内容暂未保存，请检查网络后点击重试。");
  });
});
