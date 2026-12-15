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

## Privacy

LookHere masks secrets (auth headers, cookies, tokens, passwords) before it writes a recording. It also hides your own name and email: they show as `[name]` and `[email]`.

```sh
lookhere hide list             # values from git, the OS user, lookhere login and config
lookhere hide add "Jane Doe"   # also hide this value
lookhere record run --no-hide-identity ...   # keep them for one recording
```

`export` and `upload` stop when your name or email is still in the text data (`--allow-identity` goes on). The video is not changed: blur parts with `lookhere annotate --shape blur`.

## Share by link (cloud beta)

```sh
lookhere login --api-key lh_live_...
lookhere upload <id> --share
```

All commands: https://lookhere.dev/docs/cli

License: MIT
