import { memo } from "react";
import { Check, ChevronDown, Copy, Download, Terminal } from "lucide-react";
import { agentText, baseName, type Recording } from "@lookhere/format/browser";
import { useCopy } from "@/lib/copy";
import { Button } from "@/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/ui/dropdown-menu";
import { AGENT_PROMPTS, promptWithData } from "../agentPrompts";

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

/** The header "Copy for agent" menu: the Agent tab prompts (with data), the data alone, the JSON file. */
export const CopyMenu = memo(function CopyMenu({ recording }: { recording: Recording }) {
  const { copied, copy } = useCopy();
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button size="sm" className="mr-1">
          {copied ? <Check /> : <Copy />}
          {copied ? "Copied for agent" : "Copy for agent"}
          <ChevronDown className="-mr-0.5 opacity-70" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64">
        <DropdownMenuLabel>Prompt with data</DropdownMenuLabel>
        {AGENT_PROMPTS.map((p) => (
          <DropdownMenuItem key={p.id} onSelect={() => copy(promptWithData(p, recording), p.id)}>
            <Terminal />
            {p.title}
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => copy(agentText(recording), "data")}>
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
