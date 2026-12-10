# @lookhere/playwright

When a Playwright test fails in CI, get one file that shows why: video, test steps, console, network with bodies, and the failed assertion (expected, received, file:line). It opens offline with a double click. Coding agents read it as text.

Guide and live example: https://lookhere.dev/use-cases/ci-test-failures

## Setup

```sh
npm i -D @lookhere/playwright
```

```ts
// playwright.config.ts
reporter: [["list"], ["@lookhere/playwright/reporter"]],
```

```ts
// your tests: change one import
import { test, expect } from "@lookhere/playwright";
```

Own fixtures file? `export const test = base.extend(lookhereFixtures)` (`import { lookhereFixtures } from "@lookhere/playwright"`).

Failed tests go to `lookhere-report/<test>.lookhere.html`, with `index.md` and `summary.json`. Upload the folder as a CI artifact.

## GitHub Actions

```yaml
permissions:
  contents: read
  pull-requests: write   # optional: PR comment
steps:
  - run: npx playwright test
    env:
      GITHUB_TOKEN: ${{ secrets.GITHUB_TOKEN }}         # optional: PR comment
      LOOKHERE_API_KEY: ${{ secrets.LOOKHERE_API_KEY }} # optional: share links
  - uses: actions/upload-artifact@v4
    if: ${{ !cancelled() }}
    with: { name: lookhere-report, path: lookhere-report/ }
```

- Job summary: always, in GitHub Actions.
- PR comment: one comment, updated on each run, when `GITHUB_TOKEN` is set in a pull request run.
- Share links: when `LOOKHERE_API_KEY` is set. Uploads from CI are deleted after 90 days (`expireDays`). Without a key, nothing leaves the runner.

## Fix with an agent

```sh
npx -y @lookhere/cli read summary lookhere-report/<file>.lookhere.html
npx -y @lookhere/cli read network lookhere-report/<file>.lookhere.html --status 4xx,5xx
```

## Options

- `LOOKHERE_RECORD=retain-on-failure` (default) | `on` | `off`, or `test.use({ lookhere: "on" })`.
- Reporter: `["@lookhere/playwright/reporter", { outputDir, upload: "auto" | "off", comment: "auto" | "off", share: "org" | "public" }]`.
- Chromium only (Chrome DevTools Protocol). Other browsers run without recording.
- Video needs ffmpeg. No `ffmpeg` on the PATH: the static build from npm (`@ffmpeg-installer/ffmpeg`) is used. Set `LOOKHERE_FFMPEG` for your own.

MIT
