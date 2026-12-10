// Video needs ffmpeg. CI images often have none (GitHub's Ubuntu runner has none), so use the
// static build from npm when there is no ffmpeg on the PATH and LOOKHERE_FFMPEG is not set.
import { spawnSync } from "node:child_process";
import { accessSync, chmodSync, constants } from "node:fs";
import { createRequire } from "node:module";

if (!process.env.LOOKHERE_FFMPEG && spawnSync("ffmpeg", ["-version"], { stdio: "ignore" }).status !== 0) {
  try {
    const path = createRequire(import.meta.url)("@ffmpeg-installer/ffmpeg").path;
    try {
      accessSync(path, constants.X_OK);
    } catch {
      chmodSync(path, 0o755); // pnpm 10 skips the package's chmod postinstall
    }
    process.env.LOOKHERE_FFMPEG = path;
  } catch {
    // No build for this platform: the recording has no video; the recorder says so.
  }
}
