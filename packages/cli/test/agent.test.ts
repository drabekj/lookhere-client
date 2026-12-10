import { describe, expect, it } from "vitest";
import { INTRO_DEFAULT_MS, detectAgent, introFor, parseAgent, parseKind } from "../src/agent.js";

describe("detectAgent", () => {
  const cases: [string, Record<string, string>, "agent" | "human", string, string | undefined][] = [
    // 1. --agent / $LOOKHERE_AGENT wins over env markers and the name.
    ["LOOKHERE_AGENT wins", { LOOKHERE_AGENT: "codex", CLAUDECODE: "1" }, "agent", "Claude", "codex"],
    ["LOOKHERE_AGENT other", { LOOKHERE_AGENT: "other" }, "agent", "Claude", "other"],
    // 2. Env markers.
    ["CLAUDECODE", { CLAUDECODE: "1" }, "agent", "Bot", "claude"],
    ["CLAUDE_CODE_ENTRYPOINT", { CLAUDE_CODE_ENTRYPOINT: "cli" }, "agent", "Bot", "claude"],
    ["CODEX_HOME", { CODEX_HOME: "/x" }, "agent", "Bot", "codex"],
    ["CODEX_SANDBOX", { CODEX_SANDBOX: "seatbelt" }, "agent", "Bot", "codex"],
    ["CODEX_ any", { CODEX_THREAD_ID: "t" }, "agent", "Bot", "codex"],
    ["GEMINI_CLI", { GEMINI_CLI: "1" }, "agent", "Bot", "gemini"],
    ["GEMINI_CLI* marker", { GEMINI_CLI_NO_RELAUNCH: "1" }, "agent", "Bot", "gemini"],
    ["bare GEMINI_API_KEY is no marker", { GEMINI_API_KEY: "k" }, "agent", "Bot", "other"],
    ["other GEMINI_ vars are no marker", { GEMINI_MODEL: "pro" }, "agent", "Bot", "other"],
    ["CURSOR_TRACE_ID", { CURSOR_TRACE_ID: "t" }, "agent", "Bot", "cursor"],
    ["CURSOR_AGENT", { CURSOR_AGENT: "1" }, "agent", "Bot", "cursor"],
    ["COPILOT_", { COPILOT_AGENT_ID: "1" }, "agent", "Bot", "copilot"],
    ["GITHUB_COPILOT_", { GITHUB_COPILOT_AGENT: "1" }, "agent", "Bot", "copilot"],
    ["COPILOT_ key is no marker", { COPILOT_API_KEY: "k" }, "agent", "Bot", "other"],
    ["GITHUB_COPILOT_ token is no marker", { GITHUB_COPILOT_TOKEN: "t" }, "agent", "Bot", "other"],
    ["env marker beats name", { CODEX_HOME: "/x" }, "agent", "Claude", "codex"],
    // 3. Name rule (case-insensitive contains).
    ["name claude", {}, "agent", "Claude", "claude"],
    ["name anthropic", {}, "agent", "agent:Anthropic bot", "claude"],
    ["name codex", {}, "agent", "Codex", "codex"],
    ["name openai", {}, "agent", "OpenAI agent", "codex"],
    ["name gpt", {}, "agent", "ChatGPT", "codex"],
    ["name gemini", {}, "agent", "Gemini", "gemini"],
    ["name google", {}, "agent", "Google agent", "gemini"],
    ["name cursor", {}, "agent", "cursor", "cursor"],
    ["name copilot", {}, "agent", "GitHub Copilot", "copilot"],
    // 4. Agent, no match -> other. Human -> no field.
    ["agent no match", {}, "agent", "Robo", "other"],
    ["human", { CLAUDECODE: "1" }, "human", "Jan", undefined],
    ["human named Claude", {}, "human", "Claude", undefined],
  ];
  it.each(cases)("%s", (_, env, kind, name, want) => {
    expect(detectAgent(env, kind, name)).toBe(want);
  });

  it("a bad LOOKHERE_AGENT throws a usage error", () => {
    expect(() => detectAgent({ LOOKHERE_AGENT: "bard" }, "agent", "x")).toThrow(/Unknown agent "bard"/);
  });
});

describe("parseAgent / parseKind", () => {
  it("accepts known ids, case-insensitive, rejects others", () => {
    expect(parseAgent("Claude")).toBe("claude");
    expect(() => parseAgent("bard")).toThrow(/claude, codex, gemini, cursor, copilot, other/);
    expect(parseKind("feature")).toBe("feature");
    expect(() => parseKind("story")).toThrow(/bug, feature, demo/);
  });
});

describe("introFor", () => {
  const cases: [string | undefined, "bug" | "feature" | "demo" | undefined, unknown][] = [
    ["Save fails", "bug", { text: "Bug report: Save fails.", durMs: INTRO_DEFAULT_MS }],
    ["Save fails", undefined, { text: "Bug report: Save fails.", durMs: INTRO_DEFAULT_MS }],
    ["Dark mode", "feature", { text: "Feature idea: Dark mode.", durMs: INTRO_DEFAULT_MS }],
    ["New export!", "demo", { text: "Demo: New export!", durMs: INTRO_DEFAULT_MS }],
    // A prefix the user typed stays (format's introBody rule: exact label + ": ").
    ["Bug report: Save fails", "bug", { text: "Bug report: Save fails", durMs: INTRO_DEFAULT_MS }],
    ["Demo: quick tour", "bug", { text: "Demo: quick tour", durMs: INTRO_DEFAULT_MS }],
    ["  padded  ", "bug", { text: "Bug report: padded.", durMs: INTRO_DEFAULT_MS }],
    // No text: no intro (narrate/export make it from kind + title).
    [undefined, "bug", undefined],
    ["   ", "bug", undefined],
  ];
  it.each(cases)("%s / %s", (text, kind, want) => {
    expect(introFor(text, kind)).toEqual(want);
  });

  it("placeholder length is 3500 ms", () => expect(INTRO_DEFAULT_MS).toBe(3500));
});
