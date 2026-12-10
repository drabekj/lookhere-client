import { existsSync } from "node:fs";
import { defineConfig } from "@playwright/test";

const MAC_CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const chrome = process.env.CHROME_PATH ?? (existsSync(MAC_CHROME) ? MAC_CHROME : undefined);

// e2e for the single-file export. Headless Google Chrome with Playwright's own temp profile
// (no CDP port), or Playwright's Chromium in CI. The global setup exports the CLI sample to a temp folder.
export default defineConfig({
  testDir: "e2e",
  globalSetup: "./e2e/globalSetup.ts",
  timeout: 30_000,
  workers: 2,
  retries: process.env.CI ? 1 : 0,
  // LookHere records each test page and keeps one .lookhere.html per failed test (lookhere-report/).
  reporter: [["list"], ["@lookhere/playwright/reporter"]],
  use: {
    headless: true,
    viewport: { width: 1440, height: 900 },
    ...(chrome ? { launchOptions: { executablePath: chrome } } : {}),
  },
});
