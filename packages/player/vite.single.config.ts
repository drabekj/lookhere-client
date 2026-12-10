// The single-file player for the HTML export: dist-single/player.html with all JS, CSS and
// fonts inline. The CLI copies it and fills the lookhere-data slot (packages/cli/src/html.ts).
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { viteSingleFile } from "vite-plugin-singlefile";

const here = fileURLToPath(new URL(".", import.meta.url));

export default defineConfig({
  plugins: [react(), tailwindcss(), viteSingleFile({ removeViteModuleLoader: true })],
  resolve: { alias: { "@": join(here, "src") } },
  build: {
    outDir: "dist-single",
    emptyOutDir: true,
    // One inline module: no preload polyfill needed.
    modulePreload: { polyfill: false },
    rollupOptions: { input: join(here, "player.html") },
  },
});
