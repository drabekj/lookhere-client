import type { Command } from "commander";

export function mcpCommand(program: Command, home: () => string): void {
  program
    .command("mcp")
    .description("Run the MCP server on stdio (read tools + add_mark, add_annotation, add_comment)")
    .action(async () => {
      // Lazy: the MCP SDK loads only for this command.
      const { serveMcp } = await import("../mcp.js");
      await serveMcp(home);
    });
}
