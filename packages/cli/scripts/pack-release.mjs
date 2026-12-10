// Make the npm package in packages/cli/release/: a release build (no source maps), a package.json
// without workspace-only fields, LICENSE and README. Then pack it and scan the tarball.
// Usage: node scripts/pack-release.mjs   (then: cd release && npm publish --access public)
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const out = join(root, "release");

execFileSync(process.execPath, ["build.mjs"], { cwd: root, stdio: "inherit", env: { ...process.env, LOOKHERE_RELEASE: "1" } });

rmSync(out, { recursive: true, force: true });
mkdirSync(out);
cpSync(join(root, "dist"), join(out, "dist"), { recursive: true });
for (const f of ["LICENSE", "README.md"]) cpSync(join(root, f), join(out, f));

const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
// Workspace-only: `private` (stops a publish from the workspace), the src/ exports used by the cloud API, scripts, devDependencies.
const { private: _p, scripts: _s, devDependencies: _d, exports: _e, ...rest } = pkg;
// One bin only: with two bins, plain `npx @lookhere/cli` ran the old `exhibit` name. The workspace keeps `exhibit` for old local links.
const release = { ...rest, bin: { lookhere: pkg.bin.lookhere.replace(/^\.\//, "") }, license: "MIT", exports: { ".": "./dist/lib.js", "./playwright": "./dist/playwright.js", "./playwright/reporter": "./dist/playwright-reporter.js" }, files: ["dist", "LICENSE", "README.md"] };
writeFileSync(join(out, "package.json"), JSON.stringify(release, null, 2) + "\n");

// Pack and scan: no maps, no source, no local paths, no private names.
const tmp = mkdtempSync(join(tmpdir(), "lookhere-pack-"));
const tgz = execFileSync("npm", ["pack", "--pack-destination", tmp, "--silent"], { cwd: out, encoding: "utf8" }).trim().split("\n").pop();
execFileSync("tar", ["-xzf", join(tmp, tgz), "-C", tmp]);
const files = [];
const walk = (d) => readdirSync(d).forEach((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : files.push(join(d, f))));
walk(join(tmp, "package"));
// Extra private words (one regex per line) from ../../scripts/banned-words.txt when it exists.
const list = join(root, "../../scripts/banned-words.txt");
const words = existsSync(list) ? readFileSync(list, "utf8").split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#")) : [];
const banned = new RegExp(["\\/Users\\/", "\\/home\\/[a-z]", ...words].join("|"), "i");
const hits = [];
for (const f of files) {
  if (f.endsWith(".map") || /\/src\//.test(f.slice(tmp.length))) hits.push(`${f}: map or source file`);
  const lines = readFileSync(f, "latin1").split("\n");
  lines.forEach((l, i) => {
    const m = banned.exec(l);
    if (m) hits.push(`${f.slice(tmp.length)}:${i + 1}: "${l.slice(Math.max(0, m.index - 40), m.index + 40)}"`);
  });
}
console.log(`packed ${tgz}: ${files.length} files`);
if (hits.length) {
  console.error(`SCAN FAILED, ${hits.length} hits:\n` + hits.slice(0, 40).join("\n"));
  process.exit(1);
}
console.log(`scan: 0 hits (${words.length} private words, local paths, maps, src)`);
console.log(`publish: cd ${out} && npm publish --access public`);
