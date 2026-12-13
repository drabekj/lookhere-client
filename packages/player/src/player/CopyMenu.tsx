import { memo } from "react";
import { Check, ChevronDown, CircleX, Copy, Download, Terminal } from "lucide-react";
import { agentText, baseName, type Recording } from "@lookhere/format/browser";
import { useCopy } from "@/lib/copy";
import { useSource } from "@/lib/source";
import { Button } from "@/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/ui/dropdown-menu";
import { AGENT_PROMPTS, cliCommands, promptWithData } from "../agentPrompts";

/** Saves `text` as a file through a temporary Blob URL. */
function download(text: string, name: string, type: string): void {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** `text`, then the CLI commands that read `source`. No source: `text` as is (it has the recording id). */
function withSource(text: string, source: string | undefined): string {
  return source ? `${text}\nRead the full recording with the LookHere CLI:\n\n${cliCommands(source).join("\n")}\n` : text;
}

type CopyMenuProps = {
  recording: Recording;
  /** URL or file name for the CLI commands added to the copied text. Missing: no commands. */
  source?: string;
  /** Gives the source when `source` is missing. Called on each copy. */
  resolveSource?: () => Promise<string>;
};

/** The header "Copy for agent" menu: the Agent tab prompts (with data), the data alone, the JSON file. */
export const CopyMenu = memo(function CopyMenu({ recording, source, resolveSource }: CopyMenuProps) {
  const { copied, failed, copy } = useCopy();
  const getSource = useSource(source, resolveSource);
  // With only `resolveSource` the copy starts in the click (see copyText): the text is a promise until the source is known.
  // Without it the text is known now: a plain string, written the old way.
  const copyText = (text: string, key: string) =>
    copy(source === undefined && resolveSource ? getSource().then((src) => withSource(text, src)) : withSource(text, source), key);
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button size="sm" className="mr-1">
          {copied ? <Check /> : failed ? <CircleX /> : <Copy />}
          {copied ? "Copied for agent" : failed ? "Copy failed" : "Copy for agent"}
          <ChevronDown className="-mr-0.5 opacity-70" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64">
        <DropdownMenuLabel>Prompt with data</DropdownMenuLabel>
        {AGENT_PROMPTS.map((p) => (
          <DropdownMenuItem key={p.id} onSelect={() => copyText(promptWithData(p, recording), p.id)}>
            <Terminal />
            {p.title}
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => copyText(agentText(recording), "data")}>
          <Copy />
          Copy data for agent
        </DropdownMenuItem>
        <DropdownMenuItem
          onSelect={() => download(`${JSON.stringify(recording, null, 2)}\n`, `${baseName(recording)}.lookhere.json`, "application/json")}
        >
          <Download />
          Download JSON file
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
});
