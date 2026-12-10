import { fileURLToPath } from "node:url";
import { defineProject } from "vitest/config";

export default defineProject({
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  esbuild: { jsx: "automatic" },
  test: {
    name: "@lookhere/player",
    environment: "jsdom",
    setupFiles: ["./test/setup.ts"],
    // e2e/ is Playwright (pnpm e2e), not vitest.
    include: ["test/**/*.test.{ts,tsx}"],
    // jsdom renders are slow when the machine is busy; 5 s flakes in a full parallel run.
    testTimeout: 20_000,
  },
});
