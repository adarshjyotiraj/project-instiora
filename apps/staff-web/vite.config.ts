import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv } from "vite";

const envDir = fileURLToPath(new URL("../../", import.meta.url));

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, envDir, "VITE_");
  const proxy = {
    "/api": { target: env.VITE_API_PROXY_TARGET ?? "http://localhost:4000" },
  };

  return {
    base: "/staff/",
    envDir,
    plugins: [react()],
    server: { host: "localhost", port: 5174, strictPort: true, proxy },
    preview: { host: "localhost", port: 5174, strictPort: true, proxy },
  };
});
