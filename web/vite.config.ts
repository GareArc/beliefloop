import path from "node:path"
import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { defineConfig } from "vitest/config"

const rootDir = import.meta.dirname
const apiTarget = process.env.VITE_API_TARGET ?? "http://127.0.0.1:3000"

export default defineConfig({
  root: rootDir,
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: { "@": path.resolve(rootDir, "src") },
    // The contracts are linked and stand outside this folder. They use the zod of this project, as in tsconfig.json.
    dedupe: ["zod"],
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    sourcemap: false,
  },
  server: {
    host: "localhost",
    port: 5173,
    fs: { allow: [rootDir, path.resolve(rootDir, "../contracts"), path.resolve(rootDir, "../openapi")] },
    proxy: {
      "/readyz": { target: apiTarget, changeOrigin: true },
      "/api": { target: apiTarget, changeOrigin: true },
      "/events": { target: apiTarget, changeOrigin: true },
    },
  },
  test: {
    projects: [
      {
        extends: true,
        test: {
          name: "node",
          environment: "node",
          include: ["tests/**/*.test.ts"],
          exclude: ["tests/ui/**"],
        },
      },
      {
        extends: true,
        test: {
          name: "ui",
          environment: "jsdom",
          environmentOptions: {
            jsdom: {
              url: "http://localhost:5173",
            },
          },
          include: ["tests/ui/**/*.test.{ts,tsx}"],
          setupFiles: ["tests/ui/setup.ts"],
        },
      },
    ],
  },
})
