import { defineConfig } from "vite";

export default defineConfig(({ mode }) => {
  const single = mode === "single";
  return {
    base: "./",
    worker: { format: "iife" },
    build: {
      target: "es2022",
      outDir: single ? "dist-single" : "dist",
      emptyOutDir: true,
      copyPublicDir: !single,
      assetsInlineLimit: single ? Number.MAX_SAFE_INTEGER : 4096,
      cssCodeSplit: !single,
      chunkSizeWarningLimit: 900,
      rollupOptions: single ? { output: { inlineDynamicImports: true, format: "iife", entryFileNames: "app.js" } } : {}
    },
  };
});
