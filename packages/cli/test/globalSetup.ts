import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

/** The tests run the built CLI, so build it once before the run. */
export default function setup(): void {
  const cwd = fileURLToPath(new URL("..", import.meta.url));
  execFileSync(process.execPath, ["build.mjs"], { cwd, stdio: "inherit" });
}
