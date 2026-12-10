// Prompt templates for coding agents. Used by the Agent tab and by the "Copy for agent" menu.
import { agentText, exportFileName, slug, type Recording } from "@lookhere/format/browser";
import { shellQuote } from "./lib/shell";

export { slug };

export type AgentPrompt = { id: "fix" | "summarize" | "e2e" | "jira"; title: string; prompt: string };

export const AGENT_PROMPTS: readonly AgentPrompt[] = [
  { id: "fix", title: "Fix it", prompt: "Find the root cause of this bug and propose a fix. Use the evidence below." },
  {
    id: "summarize",
    title: "Summarize",
    prompt: "Summarize what happens in this recording in 5 bullets: steps, what went wrong, where.",
  },
  {
    id: "e2e",
    title: "Write E2E test",
    prompt: "Write an end-to-end test that reproduces these steps and fails on the bug.",
  },
  {
    id: "jira",
    title: "Write Jira ticket",
    prompt: "Write a short Jira bug: Problem, When, Repro, Expected. Under 80 words.",
  },
];

/**
 * What the CLI snippets read: `fileName` when the caller knows it (the HTML export),
 * else the default export name (`<baseName>.lookhere.html`).
 */
export function recordingSource(ex: Recording, fileName?: string): string {
  return fileName || exportFileName(ex);
}

/** The CLI commands that read the evidence of a recording. */
export function cliCommands(src: string): string[] {
  const a = shellQuote(src);
  return [
    `lookhere read summary ${a}`,
    `lookhere read console ${a} --level error`,
    `lookhere read network ${a} --status 4xx,5xx`,
    `lookhere read actions ${a}`,
  ];
}

/** "Copy with data": the prompt, then the agent text of the recording. */
export function promptWithData(p: AgentPrompt, ex: Recording): string {
  return `${p.prompt}\n\n${agentText(ex)}`;
}

/** "Copy with CLI": the prompt, then the commands that read the recording. */
export function promptWithCli(p: AgentPrompt, src: string): string {
  return `${p.prompt}\n\nRead the recording with the LookHere CLI:\n\n${cliCommands(src).join("\n")}\n`;
}
