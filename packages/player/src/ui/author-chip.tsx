import type { AgentId } from "@lookhere/format/browser";
import { Bot } from "lucide-react";
import { cn } from "@/lib/utils";
import { AgentLogo, hasAgentLogo } from "@/ui/agent-logos";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/ui/tooltip";

export type AuthorKind = "agent" | "human";
/** `agent` is set for agents only ("other" when no known agent matches). */
export type AuthorInfo = { kind: AuthorKind; name: string; initials: string; agent?: AgentId };
type ManifestAuthor = { kind: AuthorKind; name: string; agent?: AgentId };

/** Name rules, first match wins (case-insensitive contains). Same rules as the CLI. */
const NAME_RULES: [RegExp, AgentId][] = [
  [/claude|anthropic/i, "claude"],
  [/codex|openai|gpt/i, "codex"],
  [/gemini|google/i, "gemini"],
  [/cursor/i, "cursor"],
  [/copilot/i, "copilot"],
];

/** Agent id from a name, or undefined when no rule matches. */
export function agentFromName(name: string): AgentId | undefined {
  return NAME_RULES.find(([re]) => re.test(name))?.[1];
}

/** The manifest agent's id: the stored field, else from its name (1.0/1.1 files). */
function manifestAgent(m: ManifestAuthor): AgentId {
  return m.agent ?? agentFromName(m.name) ?? "other";
}

/** Initials: first letter of up to 2 words, upper case. An email uses the part before "@". */
function initialsOf(name: string): string {
  const base = name.includes("@") ? name.slice(0, name.indexOf("@")) : name;
  const words = base.split(/[\s._-]+/).filter(Boolean);
  const out = words
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join("");
  return out || "?";
}

/**
 * Who wrote a mark, annotation or comment. Agent: an "agent:" prefix, or the manifest agent's own name.
 * Human otherwise (a "human:" prefix is dropped).
 */
export function authorInfo(author: string, manifestAuthor: ManifestAuthor): AuthorInfo {
  const isManifestAgent = (name: string) => manifestAuthor.kind === "agent" && name === manifestAuthor.name;
  if (author.toLowerCase().startsWith("agent:")) {
    const rest = author.slice("agent:".length).trim();
    const name = rest || "Agent";
    const agent = isManifestAgent(rest) ? manifestAgent(manifestAuthor) : (agentFromName(rest) ?? "other");
    return { kind: "agent", name, initials: initialsOf(name), agent };
  }
  if (isManifestAgent(author)) {
    return { kind: "agent", name: author, initials: initialsOf(author), agent: manifestAgent(manifestAuthor) };
  }
  const name = (author.toLowerCase().startsWith("human:") ? author.slice("human:".length) : author).trim() || "Unknown";
  return { kind: "human", name, initials: initialsOf(name) };
}

export function authorLabel(author: AuthorInfo): string {
  return `${author.kind === "agent" ? "Agent" : "Human"}: ${author.name}`;
}

type AuthorChipProps = {
  author: AuthorInfo;
  size?: "sm" | "md";
  /** Show the name in small muted text after the chip. */
  showName?: boolean;
  /** Words before the name, with `showName` (for example "Recorded by"). */
  label?: string;
  className?: string;
};

/** Small round chip: agent logo (bot icon when unknown) for an agent, initials for a human. Full name in a tooltip. */
export function AuthorChip({ author, size = "sm", showName = false, label: prefix, className }: AuthorChipProps) {
  const label = authorLabel(author);
  const chip = (
    <span
      role="img"
      aria-label={showName ? (author.kind === "agent" ? "Agent" : "Human") : label}
      data-slot="author-chip"
      data-author-kind={author.kind}
      data-agent={author.agent}
      className={cn(
        "bg-muted text-muted-foreground ring-border inline-flex shrink-0 items-center justify-center rounded-full font-medium ring-1 select-none",
        size === "sm" ? "size-4 text-[9px]" : "size-5 text-[10px]",
      )}
    >
      {author.kind === "agent" && hasAgentLogo(author.agent) ? (
        <AgentLogo agent={author.agent} className={size === "sm" ? "text-foreground size-2.5" : "text-foreground size-3"} />
      ) : author.kind === "agent" ? (
        <Bot aria-hidden="true" className={size === "sm" ? "size-2.5" : "size-3"} />
      ) : (
        <span aria-hidden="true" className="leading-none">
          {author.initials}
        </span>
      )}
    </span>
  );
  return (
    <TooltipProvider delayDuration={150}>
      <Tooltip>
        <TooltipTrigger asChild>
          <span className={cn("inline-flex min-w-0 items-center gap-1.5", className)}>
            {chip}
            {showName && (
              <span className="text-muted-foreground truncate text-xs">
                {prefix ? (
                  <>
                    {prefix} <span className="text-ink-2 font-medium">{author.name}</span>
                  </>
                ) : (
                  author.name
                )}
              </span>
            )}
          </span>
        </TooltipTrigger>
        <TooltipContent>{label}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}
