import { defineProject } from "vitest/config";

// Own config so `pnpm -F @lookhere/format test` works from the package dir.
export default defineProject({
  test: { name: "@lookhere/format" },
});
