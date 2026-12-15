import { defineProject } from "vitest/config";

// Tests run the built CLI (dist/), so the global setup builds it first.
export default defineProject({
  test: {
    name: "@lookhere/cli",
    globalSetup: ["./test/globalSetup.ts"],
    testTimeout: 60_000,
    hookTimeout: 60_000,
    // The machine's git / OS name must not change test recordings (only `hide` in config.json counts).
    env: { LOOKHERE_IDENTITY_AUTO: "0" },
  },
});
