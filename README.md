# LookHere client

LookHere is a bug-repro recorder for AI agents. Your agent records a bug in Chrome: video, steps, console and network, in one offline `.lookhere.html` file. People open it with a double click. Agents read it as text (CLI or MCP).

Website and docs: https://lookhere.dev

This repo is the open-source client (MIT):

| Package | What |
|---|---|
| [`packages/cli`](packages/cli) | `@lookhere/cli`: the `lookhere` CLI and MCP server |
| [`packages/playwright`](packages/playwright) | `@lookhere/playwright`: Playwright reporter and fixture for CI |
| [`packages/recorder`](packages/recorder) | Captures video, actions, console and network over CDP |
| [`packages/format`](packages/format) | The recording format (schema, read, write) |
| [`packages/player`](packages/player) | The player inside each `.lookhere.html` |
| [`packages/brand`](packages/brand) | Design tokens and fonts |
| [`examples/ci-demo`](examples/ci-demo) | A small shop with Playwright tests, one fails on purpose |

## Install

Needs Node.js 22.12 or later and Chrome. Export needs `ffmpeg`.

```sh
npm install -g @lookhere/cli
claude mcp add lookhere -- lookhere mcp   # connect your agent
```

Playwright in CI: `npm i -D @lookhere/playwright`, see [packages/playwright](packages/playwright).

## Free and paid

Free forever, here and on npm: local use, the CLI, MCP, the Playwright reporter, the CI files and the PR comment.

The LookHere cloud (storage, share links, team features) is a paid service. It is not in this repo. See https://lookhere.dev.

## Build from source

```sh
pnpm install
pnpm build
pnpm test        # unit tests; some need Chrome (set CHROME_PATH) and ffmpeg
```

## Contributing

Issues and pull requests are welcome: https://github.com/drabekj/lookhere-client/issues. Security issues: hello@lookhere.dev.

## License

MIT, see [LICENSE](LICENSE).
