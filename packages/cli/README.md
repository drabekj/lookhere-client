# LookHere CLI

Bug-repro recorder for AI agents. Your agent records a bug repro in Chrome: video, steps with expected and actual, notes, voiceover, console and network. Engineers, and their agents, read the same recording.

Docs: https://lookhere.dev/docs/

## Install

Needs Node.js 22.12 or later and Chrome. Export needs `ffmpeg`.

```sh
npm install -g @lookhere/cli
lookhere --version
```

## Connect your agent (MCP)

```sh
claude mcp add lookhere -- lookhere mcp
```

Codex, Cursor, Gemini CLI: https://lookhere.dev/docs/mcp

## Record

```sh
lookhere browser --login   # once: log in, then close Chrome
lookhere browser           # headless Chrome on port 9334
lookhere record run --cdp 9334 --title "Save fails" --kind bug -- node repro.mjs
lookhere export <id> --out ./save-fails.lookhere.html
```

Or ask your agent: "Reproduce this bug and record it with LookHere."

## Read

```sh
lookhere read summary <id|file.lookhere.html|share url> --json
lookhere read network <src> --status 4xx,5xx
lookhere read console <src>
```

## Share by link (cloud beta)

```sh
lookhere login --api-key lh_live_...
lookhere upload <id> --share
```

All commands: https://lookhere.dev/docs/cli

License: MIT
