---
name: tool-description-graph
description: |
  Graph the tool descriptions Claude Code sends to Anthropic. Captures the first request of a new session through the local agent-proxy, ranks every tool by size, and saves an HTML graph and a JSON file in ~/.claude/tool-description-graph/.
  Use when: the user wants to see which tool or MCP server fills the context, read the tool descriptions that are really sent, or compare them before and after a settings change.
  Keywords: tool description, tool definitions, agent-proxy, context usage per tool, MCP tool size, ツールデスクリプション, ツール定義のサイズ, ツールをグラフで表示.
argument-hint: "[--from <log>.request.txt] [--model <model>]"
---

# Tool Description Graph

<essential_principles>
- **Run it in the folder the user asks about.** MCP servers, plugins and permissions differ per project, and so do the tools.
- **A capture is one real request.** It sends `Reply with exactly: ok` with the user's own login and model, so it counts toward their usage. `--from` sends nothing.
- **Never paste a raw agent-proxy log.** It holds CLAUDE.md and the messages. The graph and the JSON file hold tool names, descriptions and schemas only.
</essential_principles>

## 1. Capture

`<skill>` is this skill's folder. A capture takes about 15 seconds.

```bash
python3 <skill>/scripts/tool_description_graph.py
```

It opens the graph in the browser and prints the ten largest tools and both file paths.

| Option | Does |
|---|---|
| `--from <log>.request.txt` | Graphs a request agent-proxy already logged |
| `--model <model>` | Captures with another model; Claude Code changes some tools per model |
| `--proxy <proxy.mjs>` | Uses agent-proxy from another place than `~/.claude/tools/agent-proxy/proxy.mjs` |
| `--out <folder>` | Saves somewhere else |
| `--wait <seconds>` | Gives slow MCP servers more than 12 seconds to connect |
| `--no-open` | Leaves the browser closed |

When it stops with a message, do what the message says. For an untrusted folder, ask the user to open `claude` there once: trusting a folder is their choice.

## 2. Report

Tell the user, in their language:

- the total tokens of the tool definitions and their share of the request,
- the largest sources and tools,
- the path of the graph.

Tokens per tool are estimates from this request's own bytes per billed token. Say so.

A tool under **Sent by name only** costs little: tool search holds its description back. If an MCP server the user expects is in neither list, it had not connected; run again with a longer `--wait`.

To compare two settings, capture before and after, then compare the `tools` arrays of the two JSON files by `name` and `bytes`.
