/** Exit codes: 0 ok, 1 usage or user error, 2 Chrome/CDP error, 3 not found. */
export const EXIT = { ok: 0, usage: 1, chrome: 2, notFound: 3 } as const;

/** An error for the user: `main` prints `message` as one line to stderr and exits with `exitCode`. */
export class CliError extends Error {
  constructor(
    readonly exitCode: number,
    message: string,
    /** The API error code (`plan_limit`, `missing_scope`, ...), when the error came from the API. */
    readonly apiCode?: string,
    /** The upgrade link of a `plan_limit` error. */
    readonly upgradeUrl?: string,
  ) {
    super(message);
  }
}

/** First line of an error message, without Playwright's `browserType.x: ` prefix. */
export function oneLine(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  return (msg.split("\n")[0] ?? "").replace(/^[a-zA-Z]+\.[a-zA-Z]+: /, "").trim();
}

/** Prints JSON (`--json`) or the text form to stdout. */
export function print(json: boolean | undefined, value: unknown, text: string): void {
  process.stdout.write(json ? `${JSON.stringify(value, null, 2)}\n` : `${text}\n`);
}

/** `m:ss`. */
export function clock(ms: number): string {
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
