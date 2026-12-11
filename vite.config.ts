import { defineConfig } from "vite";
import { relative } from "node:path";

export default defineConfig(({ mode }) => {
  const viewer = mode === "viewer";
  const single = mode === "single" || viewer;
  return {
    base: "./",
    define: { __VIEWER_BUILD__: JSON.stringify(viewer) },
    plugins: viewer ? [{
      name: "viewer-module-budget",
      generateBundle(_options, bundle) {
        const modules = Object.values(bundle).flatMap(file => file.type === "chunk" ? Object.entries(file.modules).filter(([, info]) => info.renderedLength > 0).map(([id]) => relative(process.cwd(), id).replaceAll("\\", "/")) : []);
        this.emitFile({ type: "asset", fileName: "modules.json", source: JSON.stringify(modules.sort(), null, 2) });
      }
    }] : [],
    server: { host: "127.0.0.1", port: 5173, strictPort: true },
    preview: { host: "127.0.0.1" },
    worker: { format: "iife" },
    build: {
      target: ["es2022", "chrome98", "edge98", "firefox102", "safari15.4"],
      outDir: viewer ? "dist-viewer" : single ? "dist-single" : "dist",
      emptyOutDir: true,
      copyPublicDir: !single,
      assetsInlineLimit: single ? Number.MAX_SAFE_INTEGER : 4096,
      cssCodeSplit: !single,
      chunkSizeWarningLimit: 900,
      rollupOptions: single ? { ...(viewer ? { input: "viewer.html" } : {}), output: { inlineDynamicImports: true, format: "iife", entryFileNames: "app.js" } } : {}
    },
  };
});
