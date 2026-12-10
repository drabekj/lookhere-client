import type { Reporter } from "@playwright/test/reporter";

export type LookHereReporterOptions = {
  /** Report folder. Default `lookhere-report` (next to the config). */
  outputDir?: string;
  /** Upload each file and link it. `auto` (default): when `LOOKHERE_API_KEY` is set. */
  upload?: "auto" | "off";
  /** Share link visibility. Default `org`. `public` = anyone with the link. */
  share?: "org" | "public";
  /** Days the uploaded copies are kept (1-365). Default 90. */
  expireDays?: number;
  /** PR comment in GitHub Actions. `auto` (default): when `GITHUB_TOKEN` is set in a pull request run. */
  comment?: "auto" | "off";
};

export default class LookHereReporter implements Reporter {
  constructor(options?: LookHereReporterOptions);
}
