# Linebook

个人笔记应用，支持邮箱登录、实时多端同步和私有图片上传，可打包为 Android APK。基于 React、Vite、Supabase 和 Capacitor。

## 许可证

[MIT](LICENSE)

## 开发

```bash
npm install
cp .env.example .env.local
# 填写 Supabase URL 和 publishable key
npm run dev
```

`.env.local` 不会提交到 Git。Vite 会把这两个公开配置写入前端包，请勿填写 secret/service-role key。

## 数据库

数据库使用 Supabase。`supabase/migrations/` 按文件名顺序保存：

1. 笔记表、用户级 RLS、更新时间触发器、Realtime 发布和私有 `note-images` 存储桶。
2. Realtime 频道授权策略。
3. MCP 会话表（笔记客户端不使用，可按需部署）。

当前 Supabase CLI 未登录，可通过 Dashboard 的 SQL Editor 按顺序执行迁移；部署到自己的项目前，请先把 `supabase/config.toml` 的 `project_id` 改为自己的项目标识。`realtime.messages` 的 RLS 默认已开启，不需要也不允许执行 `ALTER TABLE ... ENABLE ROW LEVEL SECURITY`。

## 构建 Android APK

环境要求：Node 24+、JDK 21、Android SDK Platform（API 37.2）和 Build-Tools 37.0.0。

```bash
npm run android:debug
```

产物：`android/app/build/outputs/apk/debug/app-debug.apk`

这是使用 debug 签名的测试安装包，不能直接用于正式上架。真机安装：

```bash
adb install -r android/app/build/outputs/apk/debug/app-debug.apk
```

网页资源打包在 APK 内，不依赖远程 `server.url`。路由使用 HashRouter，Android WebView 不需要额外的路径重写服务。
