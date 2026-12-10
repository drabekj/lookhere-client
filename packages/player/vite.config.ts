import { createReadStream, existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const here = fileURLToPath(new URL(".", import.meta.url));
/** Recording folder served in dev. Default: the CLI test sample. Override with LOOKHERE_DIR. */
const recordingDir = process.env.LOOKHERE_DIR ?? join(here, "../cli/test/sample");

/** Dev only: serves the recording folder at /__lookhere/recording.json and /__lookhere/video.mp4 (with Range). */
function devRecording(): Plugin {
  return {
    name: "lookhere-dev-sample",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use("/__lookhere", (req, res, next) => {
        const path = (req.url ?? "/").split("?")[0];
        if (path === "/recording.json") {
          // ssrLoadModule: the format package ships TS source, which plain Node cannot load.
          server
            .ssrLoadModule("@lookhere/format")
            .then((m) => (m as typeof import("@lookhere/format")).readRecording(recordingDir))
            .then(
              (ex) => {
                res.setHeader("Content-Type", "application/json");
                res.end(JSON.stringify(ex));
              },
              (err: unknown) => {
                res.statusCode = 500;
                res.end(String(err));
              },
            );
          return;
        }
        if (path === "/video.mp4") {
          const file = join(recordingDir, "video.mp4");
          if (!existsSync(file)) {
            res.statusCode = 404;
            res.end();
            return;
          }
          const size = statSync(file).size;
          res.setHeader("Content-Type", "video/mp4");
          res.setHeader("Accept-Ranges", "bytes");
          const range = /bytes=(\d*)-(\d*)/.exec(req.headers.range ?? "");
          if (range) {
            const start = range[1] ? Number(range[1]) : 0;
            const end = range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
            res.statusCode = 206;
            res.setHeader("Content-Range", `bytes ${start}-${end}/${size}`);
            res.setHeader("Content-Length", String(end - start + 1));
            if (req.method === "HEAD") return void res.end();
            createReadStream(file, { start, end }).pipe(res);
            return;
          }
          res.setHeader("Content-Length", String(size));
          if (req.method === "HEAD") return void res.end();
          createReadStream(file).pipe(res);
          return;
        }
        next();
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), devRecording()],
  resolve: { alias: { "@": join(here, "src") } },
  server: { port: 5199, strictPort: false },
});
