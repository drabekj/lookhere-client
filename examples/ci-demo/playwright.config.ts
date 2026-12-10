import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "tests",
  retries: 1,
  reporter: [["list"], ["@lookhere/playwright/reporter"]],
  use: { baseURL: "http://localhost:4600" },
  workers: 1,
  webServer: { command: "node server.mjs 4600", url: "http://localhost:4600", reuseExistingServer: !process.env.CI },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
});
