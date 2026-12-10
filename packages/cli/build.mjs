// Bundles the CLI. Workspace packages (@lookhere/*) go into the bundle; npm packages stay
// external (they are in this package's dependencies).
import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

// The single-file player (packages/player, vite.single.config.ts) goes next to main.js, so
// `lookhere export` finds it inside this package. Rebuilt here when its sources are newer.
const player = fileURLToPath(new URL("../player/", import.meta.url));
const playerHtml = join(player, "dist-single/player.html");

function newest(path) {
  const st = statSync(path);
  if (!st.isDirectory()) return st.mtimeMs;
  return Math.max(st.mtimeMs, ...readdirSync(path).map((f) => newest(join(path, f))));
}

// pnpm-lock.yaml: a dependency update (React, Vite) changes the bundle too.
const inputs = ["src", "player.html", "vite.single.config.ts", "package.json", "../format/src", "../../pnpm-lock.yaml"].map((p) => join(player, p));
if (!existsSync(playerHtml) || Math.max(...inputs.map(newest)) > statSync(playerHtml).mtimeMs) {
  execFileSync(process.execPath, [join(player, "node_modules/vite/bin/vite.js"), "build", "-c", "vite.single.config.ts", "--logLevel", "warn"], {
    cwd: player,
    stdio: "inherit",
    // Vitest runs this with NODE_ENV=test, which would give a React dev build.
    env: { ...process.env, NODE_ENV: "production" },
  });
}
// Clean dist first: old chunks (new hashes each build) and stray files would end up in the npm package.
const dist = fileURLToPath(new URL("./dist/", import.meta.url));
rmSync(dist, { recursive: true, force: true });
mkdirSync(dist, { recursive: true });
copyFileSync(playerHtml, join(dist, "player.html"));

const external = {
  name: "external-npm",
  setup(b) {
    b.onResolve({ filter: /^[^./]/ }, (args) =>
      args.path.startsWith("@lookhere/") ? undefined : { path: args.path, external: true },
    );
  },
};

await build({
  entryPoints: {
    main: "src/main.ts",
    daemon: "src/daemon.ts",
    lib: "src/lib.ts",
    playwright: "src/playwright/index.ts",
    "playwright-reporter": "src/playwright/reporter.ts",
  },
  outdir: "dist",
  absWorkingDir: fileURLToPath(new URL(".", import.meta.url)),
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  // Release build (scripts/pack-release.mjs): no source maps, they hold local paths and the source.
  sourcemap: process.env.LOOKHERE_RELEASE !== "1",
  // Chunks: a lazy `import()` (the MCP server) stays out of the startup path.
  splitting: true,
  chunkNames: "chunks/[name]-[hash]",
  plugins: [external],
  banner: { js: "#!/usr/bin/env node" },
  logLevel: "warning",
});

// The bin must stay runnable: esbuild writes files without the exec bit, which breaks the
// globally linked `lookhere` after each build.
chmodSync("dist/main.js", 0o755);
