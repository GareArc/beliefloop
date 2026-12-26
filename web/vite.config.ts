import path from "node:path"
import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { defineConfig } from "vite"

const rootDir = import.meta.dirname
const apiTarget = process.env.VITE_API_TARGET ?? "http://127.0.0.1:3000"

export default defineConfig({
  root: rootDir,
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "@": path.resolve(rootDir, "src"),
      // Longer names first, because an alias also matches as a prefix.
      "@contracts/http/examples": path.resolve(rootDir, "../contracts/http/examples.ts"),
      "@contracts/http": path.resolve(rootDir, "../contracts/http/index.ts"),
      "@contracts": path.resolve(rootDir, "../contracts/index.ts"),
    },
  },
  build: {
    outDir: path.resolve(rootDir, "../dist/web"),
    emptyOutDir: true,
    sourcemap: false,
  },
  server: {
    host: "127.0.0.1",
    port: 5173,
    proxy: {
      "/readyz": { target: apiTarget, changeOrigin: true },
      "/api": { target: apiTarget, changeOrigin: true },
      "/events": { target: apiTarget, changeOrigin: true },
    },
  },
})
