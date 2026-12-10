import { memo, type ReactNode } from "react";
import { Check, Copy, Database, Terminal } from "lucide-react";
import type { Recording } from "@lookhere/format/browser";
import { useCopy } from "@/lib/copy";
import { Button } from "@/ui/button";
import { AGENT_PROMPTS, cliCommands, promptWithCli, promptWithData } from "../agentPrompts";

type AgentPanelProps = { recording: Recording; /** File name or id for the CLI snippets (see recordingSource). */ source: string };

const copied = (done: boolean, icon: ReactNode, label: string, doneLabel: string) => (
  <>
    {done ? <Check aria-hidden="true" /> : icon}
    {done ? doneLabel : label}
  </>
);

export const AgentPanel = memo(function AgentPanel({ recording, source }: AgentPanelProps) {
  const { copied: copiedId, copy } = useCopy();
  const lines = cliCommands(source);
  const commands = lines.join("\n");
  return (
    <div className="lookhere-scroll min-h-0 flex-1 overflow-auto px-4 py-4">
      <p className="text-muted-foreground text-xs leading-5">
        Copy a prompt for your agent. "Copy with data" adds the errors, steps and failed requests. "Copy with CLI" adds
        the commands that read this recording.
      </p>
      <ul className="mt-3 flex flex-col gap-2">
        {AGENT_PROMPTS.map((p) => (
          <li key={p.id} className="bg-surface rounded-md border px-3 py-2.5">
            <h3 className="text-foreground text-[13px] font-[550]">{p.title}</h3>
            <p className="text-ink-2 mt-1 text-xs leading-5">{p.prompt}</p>
            <div className="mt-2 flex flex-wrap gap-2">
              <Button
                variant="secondary"
                size="sm"
                className="h-7 text-xs shadow-none"
                onClick={() => copy(promptWithData(p, recording), `${p.id}:data`)}
              >
                {copied(copiedId === `${p.id}:data`, <Database aria-hidden="true" />, "Copy with data", "Copied for agent")}
              </Button>
              <Button
                variant="secondary"
                size="sm"
                className="h-7 text-xs shadow-none"
                onClick={() => copy(promptWithCli(p, source), `${p.id}:cli`)}
              >
                {copied(copiedId === `${p.id}:cli`, <Terminal aria-hidden="true" />, "Copy with CLI", "Copied for agent")}
              </Button>
            </div>
          </li>
        ))}
      </ul>
      {/* The commands are real terminal input: a dark code block (`dark`: the mark uses dark tokens on the stage). */}
      <section className="dark bg-stage text-stage-foreground border-stage-line mt-5 overflow-hidden rounded-md border">
        <div className="border-stage-line flex min-h-9 items-center justify-between gap-2 border-b py-1.5 pr-1.5 pl-3">
          <h3 className="text-[13px] font-[550]">CLI</h3>
          <button
            type="button"
            onClick={() => copy(commands, "cli")}
            className="text-stage-foreground hover:bg-stage-raised focus-visible:ring-stage-foreground/40 inline-flex h-6 items-center gap-1.5 rounded-sm px-2 text-xs font-medium transition-colors duration-150 outline-none focus-visible:ring-2 [&_svg]:size-3.5"
          >
            {copied(copiedId === "cli", <Copy aria-hidden="true" />, "Copy commands", "Copied commands")}
          </button>
        </div>
        <pre className="lookhere-scroll overflow-x-auto px-3 py-2.5 font-mono text-xs leading-5">
          {/* One static mark per view: on the first command (guide "Accent mark"). */}
          {lines[0] ? <span className="lh-mark">{lines[0]}</span> : null}
          {lines.length > 1 && `\n${lines.slice(1).join("\n")}`}
        </pre>
      </section>
    </div>
  );
});
