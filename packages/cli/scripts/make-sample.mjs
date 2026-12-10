// Makes the shared sample recording in test/sample/ (test data for the read commands and the player).
// Run: `node scripts/make-sample.mjs` from packages/cli. It bundles make-sample.ts with esbuild
// (the workspace .ts sources need a build step) and runs it. The recorder test helpers stay
// external: Node runs them as .ts (type stripping, Node >= 22.18).
import { build } from "esbuild";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const outfile = fileURLToPath(new URL("../dist/make-sample.mjs", import.meta.url));
await build({
  entryPoints: [fileURLToPath(new URL("make-sample.ts", import.meta.url))],
  outfile,
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  logLevel: "warning",
  plugins: [
    {
      name: "external-npm",
      setup(b) {
        // The fixture reads its files next to itself: load it from source (Node strips the types).
        b.onResolve({ filter: /\/recorder\/test\// }, (args) => ({
          path: pathToFileURL(resolve(args.resolveDir, args.path).replace(/\.js$/, ".ts")).href,
          external: true,
        }));
        b.onResolve({ filter: /^[^./]/ }, (args) =>
          args.path.startsWith("@lookhere/") ? undefined : { path: args.path, external: true },
        );
      },
    },
  ],
});
await import(outfile);
