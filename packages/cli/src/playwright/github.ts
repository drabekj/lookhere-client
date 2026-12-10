/** GitHub Actions output: job summary and one PR comment (created, then updated on each run). */
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { COMMENT_MARKER } from "./core.js";

type Env = NodeJS.ProcessEnv;

export const inGitHubActions = (env: Env = process.env): boolean => env.GITHUB_ACTIONS === "true";

/** The run page; its Artifacts section has the report. */
export function runUrl(env: Env = process.env): string | undefined {
  const { GITHUB_SERVER_URL: server, GITHUB_REPOSITORY: repo, GITHUB_RUN_ID: run } = env;
  return server && repo && run ? `${server}/${repo}/actions/runs/${run}` : undefined;
}

export function writeJobSummary(markdown: string, env: Env = process.env): boolean {
  const file = env.GITHUB_STEP_SUMMARY;
  if (!file) return false;
  appendFileSync(file, `${markdown}\n`);
  return true;
}

/** The PR number of a `pull_request` / `pull_request_target` run, from the event file. */
export function prNumber(env: Env = process.env): number | undefined {
  const path = env.GITHUB_EVENT_PATH;
  if (!path || !existsSync(path)) return undefined;
  try {
    const event = JSON.parse(readFileSync(path, "utf8")) as { pull_request?: { number?: number }; number?: number };
    return event.pull_request?.number ?? undefined;
  } catch {
    return undefined;
  }
}

type Comment = { id: number; body?: string };

/**
 * Creates or updates the LookHere comment on the PR. With no failures and no earlier comment,
 * it posts nothing (no noise on green PRs). Needs `GITHUB_TOKEN` with `pull-requests: write`.
 * Returns what it did, or throws with the API message.
 */
export async function upsertPrComment(
  markdown: string,
  o: { hasFailures: boolean; env?: Env; fetchImpl?: typeof fetch },
): Promise<"created" | "updated" | "skipped"> {
  const env = o.env ?? process.env;
  const f = o.fetchImpl ?? fetch;
  const token = env.GITHUB_TOKEN;
  const repo = env.GITHUB_REPOSITORY;
  const pr = prNumber(env);
  if (!token || !repo || pr === undefined) return "skipped";
  const api = (env.GITHUB_API_URL ?? "https://api.github.com").replace(/\/+$/, "");
  const headers = { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "Content-Type": "application/json" };
  const call = async (url: string, init: RequestInit = {}) => {
    const res = await f(url, { ...init, headers });
    if (!res.ok) throw new Error(`GitHub API ${res.status}: ${(await res.text()).slice(0, 200)}`);
    return res;
  };
  let existing: Comment | undefined;
  for (let page = 1; page <= 10 && !existing; page++) {
    const list = (await (await call(`${api}/repos/${repo}/issues/${pr}/comments?per_page=100&page=${page}`)).json()) as Comment[];
    existing = list.find((c) => c.body?.includes(COMMENT_MARKER));
    if (list.length < 100) break;
  }
  if (existing) {
    await call(`${api}/repos/${repo}/issues/comments/${existing.id}`, { method: "PATCH", body: JSON.stringify({ body: markdown }) });
    return "updated";
  }
  if (!o.hasFailures) return "skipped";
  await call(`${api}/repos/${repo}/issues/${pr}/comments`, { method: "POST", body: JSON.stringify({ body: markdown }) });
  return "created";
}
