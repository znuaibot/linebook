import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react-swc";
import path from "path";

// https://vitejs.dev/config/
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "VITE_SUPABASE_");
  for (const key of ["VITE_SUPABASE_URL", "VITE_SUPABASE_PUBLISHABLE_KEY"]) {
    if (!env[key]) throw new Error(`${key} is required. Copy .env.example to .env.local and fill it in.`);
  }
  if (env.VITE_SUPABASE_PUBLISHABLE_KEY.startsWith("sb_secret_")) {
    throw new Error("Use the Supabase publishable key, not a secret/service-role key.");
  }

  return {
    server: {
      host: "::",
      port: 8080,
      hmr: {
        overlay: false,
      },
    },
    build: {
      rollupOptions: {
        output: {
          manualChunks: (id: string) => {
            if (id.includes("@supabase") || id.includes("/node_modules/ws/")) return "supabase";
            if (id.includes("/node_modules/preact/")) return "react";
          },
        },
      },
    },
    plugins: [react()],
    resolve: {
      alias: {
        "@": path.resolve(__dirname, "./src"),
        // ponytail: Preact via compat layer, ~15 kB vs ~140 kB; drop these aliases to go back to React
        "react/jsx-runtime": "preact/jsx-runtime",
        "react/jsx-dev-runtime": "preact/jsx-runtime",
        "react-dom/client": "preact/compat/client",
        "react-dom": "preact/compat",
        react: "preact/compat",
      },
      dedupe: ["preact"],
    },
  };
});
