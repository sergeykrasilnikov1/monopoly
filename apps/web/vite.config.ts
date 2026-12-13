import { buildSync } from "esbuild";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  plugins: [react(), tailwindcss(), {
    name: "isolated-widget-runtime",
    resolveId(id) { if (id === "virtual:widget-runtime") return "\0" + id; },
    load(id) {
      if (id !== "\0virtual:widget-runtime") return;
      const result = buildSync({
        entryPoints: ["src/widget-runtime.tsx"], platform: "browser", format: "iife",
        jsx: "automatic", bundle: true, minify: true, write: false, metafile: true,
        define: { "process.env.NODE_ENV": '"production"' },
      });
      for (const input of Object.keys(result.metafile.inputs)) this.addWatchFile(input);
      return "export default " + JSON.stringify(result.outputFiles[0].text);
    },
  }],
  server: {
    port: 5173,
    host: true,
    proxy: {
      "/api": {
        target: "http://127.0.0.1:3001",
      },
      "/uploads": {
        target: "http://127.0.0.1:3001",
      },
      "/ws": {
        target: "ws://127.0.0.1:3001",
        ws: true,
      },
    },
  },
});
