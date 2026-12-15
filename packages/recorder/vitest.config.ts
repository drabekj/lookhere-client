import { defineProject } from "vitest/config";

// Own config so `pnpm -F @lookhere/recorder test` works from the package dir.
// Hooks launch Chrome (up to 30 s under load, see test/chrome.ts), so allow more than 10 s.
// Tests drive a real Chrome: 5 s is too short when the machine is busy (full parallel run).
export default defineProject({
  // LOOKHERE_IDENTITY_AUTO=0: the machine's git / OS name must not change test recordings.
  test: { name: "@lookhere/recorder", hookTimeout: 40_000, testTimeout: 30_000, env: { LOOKHERE_IDENTITY_AUTO: "0" } },
});
