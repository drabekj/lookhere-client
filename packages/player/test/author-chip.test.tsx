import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { AuthorChip, agentFromName, authorInfo } from "../src/ui/author-chip";
import { AgentLogo, agentDisplayName, hasAgentLogo } from "../src/ui/agent-logos";

const agentManifest = { kind: "agent" as const, name: "Claude" };
const humanManifest = { kind: "human" as const, name: "Ada Lovelace" };

describe("authorInfo", () => {
  it("an agent: prefix is an agent, the name is the trimmed rest", () => {
    expect(authorInfo("agent: Claude ", humanManifest)).toMatchObject({ kind: "agent", name: "Claude" });
    expect(authorInfo("agent:", humanManifest)).toMatchObject({ kind: "agent", name: "Agent" });
  });

  it("the manifest agent's own name is an agent", () => {
    expect(authorInfo("Claude", agentManifest)).toMatchObject({ kind: "agent", name: "Claude" });
    expect(authorInfo("Claude", humanManifest).kind).toBe("human");
  });

  it("humans get initials from up to 2 words; a human: prefix is dropped", () => {
    expect(authorInfo("Ada Lovelace", agentManifest)).toEqual({ kind: "human", name: "Ada Lovelace", initials: "AL" });
    expect(authorInfo("Ada Lovelace", agentManifest).agent).toBeUndefined();
    expect(authorInfo("human:Ada Maria Lovelace", agentManifest)).toEqual({
      kind: "human",
      name: "Ada Maria Lovelace",
      initials: "AM",
    });
    expect(authorInfo("pavel", agentManifest).initials).toBe("P");
  });

  it("an email uses the part before @", () => {
    expect(authorInfo("ada.lovelace@example.com", agentManifest).initials).toBe("AL");
    expect(authorInfo("x@y.z", agentManifest).initials).toBe("X");
  });
});

describe("agent id", () => {
  it("the manifest agent gets manifest.author.agent", () => {
    for (const agent of ["claude", "codex", "gemini", "cursor", "copilot", "other"] as const) {
      expect(authorInfo("Bot 9", { kind: "agent", name: "Bot 9", agent }).agent).toBe(agent);
    }
  });

  it("the manifest agent without the field (1.0/1.1 files) maps by name", () => {
    expect(authorInfo("Claude", agentManifest).agent).toBe("claude");
    expect(authorInfo("Robo", { kind: "agent", name: "Robo" }).agent).toBe("other");
  });

  it("an agent: author with the manifest agent's name gets the manifest agent id", () => {
    expect(authorInfo("agent:Bot 9", { kind: "agent", name: "Bot 9", agent: "cursor" }).agent).toBe("cursor");
  });

  it("an agent: author maps by name, case-insensitive contains", () => {
    const cases: [string, string][] = [
      ["agent:Claude Code", "claude"],
      ["agent:anthropic-bot", "claude"],
      ["agent:Codex CLI", "codex"],
      ["agent:OpenAI", "codex"],
      ["agent:gpt-5", "codex"],
      ["agent:Gemini CLI", "gemini"],
      ["agent:google agent", "gemini"],
      ["agent:Cursor", "cursor"],
      ["agent:GitHub Copilot", "copilot"],
      ["agent:Robo", "other"],
      ["agent:", "other"],
    ];
    for (const [author, agent] of cases) expect(authorInfo(author, humanManifest).agent, author).toBe(agent);
  });

  it("agentFromName: no match is undefined", () => {
    expect(agentFromName("CLAUDE")).toBe("claude");
    expect(agentFromName("Robo")).toBeUndefined();
  });
});

describe("AgentLogo", () => {
  it("known agents: one path, currentColor, viewBox 24; other: no logo", () => {
    for (const agent of ["claude", "codex", "gemini", "cursor", "copilot"] as const) {
      expect(hasAgentLogo(agent)).toBe(true);
      const { container, unmount } = render(<AgentLogo agent={agent} />);
      const svg = container.querySelector("svg")!;
      expect(svg.getAttribute("viewBox")).toBe("0 0 24 24");
      expect(svg.getAttribute("fill")).toBe("currentColor");
      expect(svg.getAttribute("aria-hidden")).toBe("true");
      expect(svg.dataset.agent).toBe(agent);
      expect(svg.querySelectorAll("path")).toHaveLength(1);
      unmount();
    }
    expect(hasAgentLogo("other")).toBe(false);
  });

  it("other falls back to the bot icon; a title makes it an image", () => {
    const { container } = render(<AgentLogo agent="other" />);
    expect(container.querySelector("svg")!.dataset.agent).toBeUndefined();
    render(<AgentLogo agent="gemini" title="Gemini" />);
    expect(screen.getByRole("img", { name: "Gemini" })).toBeTruthy();
  });

  it("display names", () => {
    expect(agentDisplayName("claude")).toBe("Claude");
    expect(agentDisplayName("codex")).toBe("Codex");
    expect(agentDisplayName("copilot")).toBe("Copilot");
    expect(agentDisplayName("other")).toBe("Agent");
  });
});

describe("AuthorChip", () => {
  it("agent with a known logo: the logo in the chip, same size and label", () => {
    for (const agent of ["claude", "codex", "gemini", "cursor", "copilot"] as const) {
      const { unmount } = render(<AuthorChip author={authorInfo("Bot 9", { kind: "agent", name: "Bot 9", agent })} />);
      const chip = screen.getByRole("img", { name: "Agent: Bot 9" });
      expect(chip.dataset.agent).toBe(agent);
      expect(chip.className).toContain("size-4");
      expect(chip.className).toContain("ring-1");
      expect(chip.querySelector(`svg[data-agent="${agent}"]`)).not.toBeNull();
      unmount();
    }
  });

  it("agent other: the bot icon, no logo", () => {
    render(<AuthorChip author={authorInfo("agent:Robo", humanManifest)} />);
    const chip = screen.getByRole("img", { name: "Agent: Robo" });
    expect(chip.querySelector("svg")).not.toBeNull();
    expect(chip.querySelector("svg[data-agent]")).toBeNull();
  });

  it("agent: bot icon and an accessible label", () => {
    const { container } = render(<AuthorChip author={authorInfo("agent:Claude", humanManifest)} />);
    const chip = screen.getByRole("img", { name: "Agent: Claude" });
    expect(chip.dataset.authorKind).toBe("agent");
    expect(chip.querySelector("svg")).not.toBeNull();
    expect(container.textContent).toBe("");
  });

  it("human: initials, name only with showName", () => {
    const info = authorInfo("Ada Lovelace", agentManifest);
    const { container, rerender } = render(<AuthorChip author={info} size="md" />);
    const chip = screen.getByRole("img", { name: "Human: Ada Lovelace" });
    expect(chip.textContent).toBe("AL");
    expect(chip.className).toContain("size-5");
    expect(container.textContent).toBe("AL");
    rerender(<AuthorChip author={info} showName />);
    expect(container.textContent).toBe("ALAda Lovelace");
    expect(screen.getByRole("img").className).toContain("size-4");
  });

  it("label goes before the name", () => {
    const { container } = render(<AuthorChip author={authorInfo("Claude", agentManifest)} showName label="Recorded by" />);
    expect(container.textContent).toBe("Recorded by Claude");
  });
});
