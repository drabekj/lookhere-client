// Makes the npm package in packages/playwright/release/ with a real @lookhere/cli version
// (not workspace:*). Usage: node pack-release.mjs   (then: cd release && npm publish --access public)
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL(".", import.meta.url));
const out = join(root, "release");
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const cli = JSON.parse(readFileSync(join(root, "../cli/package.json"), "utf8"));
rmSync(out, { recursive: true, force: true });
mkdirSync(out);
for (const f of pkg.files) cpSync(join(root, f), join(out, f));
cpSync(join(root, "../cli/LICENSE"), join(out, "LICENSE"));
const release = { ...pkg, files: [...pkg.files, "LICENSE"], dependencies: { ...pkg.dependencies, "@lookhere/cli": `^${cli.version}` } };
// Every dependency must be a real version (0.1.0 lost @ffmpeg-installer/ffmpeg here: no video in CI).
for (const [name, v] of Object.entries(release.dependencies)) if (String(v).startsWith("workspace:")) throw new Error(`${name} is ${v}`);
if (!release.dependencies["@ffmpeg-installer/ffmpeg"]) throw new Error("@ffmpeg-installer/ffmpeg is missing");
writeFileSync(join(out, "package.json"), JSON.stringify(release, null, 2) + "\n");
const files = readdirSync(out);
const text = files.map((f) => readFileSync(join(out, f), "utf8")).join("\n");
// Extra private words (one regex per line) from ../../scripts/banned-words.txt when it exists.
const list = join(root, "../../scripts/banned-words.txt");
const words = existsSync(list) ? readFileSync(list, "utf8").split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#")) : [];
const banned = new RegExp(["\\/Users\\/", "\\/home\\/[a-z]", ...words].join("|"), "i");
const hit = banned.exec(text);
if (hit) throw new Error(`Forbidden word in the package: "${hit[0]}"`);
console.log(`release/ ready: ${files.join(", ")}\nThen: cd ${out} && npm publish --access public`);
