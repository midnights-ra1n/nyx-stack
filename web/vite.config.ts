import { readFileSync, writeFileSync } from "node:fs"
import { resolve } from "node:path"
import { gzipSync } from "node:zlib"
import tailwind from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { defineConfig, type Plugin } from "vite"

/** Compresses code once, at build time: the server sends `x.js.gz` as it is (crates/nyx-srv/src/web.rs). */
const gzip = (): Plugin => ({
  name: "nyx-gzip",
  apply: "build",
  writeBundle: ({ dir }, bundle) => {
    for (const name of Object.keys(bundle)) if (/\.(js|css)$/.test(name)) writeFileSync(resolve(dir!, `${name}.gz`), gzipSync(readFileSync(resolve(dir!, name)), { level: 9 }))
  },
})

// Each role is a separate bundle, embedded in its own server binary.
export default defineConfig(({ mode }) => {
  const backend = process.env.NYX_BACKEND ?? (mode === "manager" ? "http://127.0.0.1:8082" : "http://127.0.0.1:8081")
  // The desktop app's home page, bundled with the app under /home/ (desktop/ui/home).
  if (mode === "desktop") return {
    root: resolve(__dirname, "src", "desktop"),
    base: "/home/",
    publicDir: false,
    plugins: [react(), tailwind()],
    build: { outDir: resolve(__dirname, "..", "desktop", "ui", "home"), emptyOutDir: true },
  }
  return {
    root: mode === "test" ? __dirname : resolve(__dirname, "src", mode),
    publicDir: resolve(__dirname, "public"),
    plugins: [react(), tailwind(), gzip()],
    build: { outDir: resolve(__dirname, "dist", mode), emptyOutDir: true },
    // /sim/: the simulator's control API (dev/fake-agents.mjs), for the dev-only /dev page.
    server: { proxy: { "/api": backend, "/sim/": process.env.NYX_SIM ?? "http://127.0.0.1:8089" } },
  }
})
