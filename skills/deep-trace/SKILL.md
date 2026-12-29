---
name: deep-trace
description: Line-by-line diff trace
argument-hint: "[pr-number, file, function, or question]"
---

# Deep Trace

Trace the path the code really takes and print a table that the [Deep Trace Navigation](https://github.com/laststance/deep-trace-extension) extension loads from the clipboard. The user reads the code in the editor, step by step, so the reply does not explain it.

## Reply

The whole reply is these three parts, in this order:

1. One Mermaid `sequenceDiagram` of the path.
2. One fenced `markdown` block with the trace table.
3. One sentence, in the user's language, that says to copy the table and run **Deep Trace: Load Trace from Clipboard**.

The first line of the reply is ```` ```mermaid ````, and the sentence is the last line. Write nothing else: no lead-in such as "I have read the code, here is the trace", no heading, summary, observation, code excerpt, second table or test result. Write no text between tool calls. Do not draft the table first; write it once, in the reply.

If nothing matches the target, reply with one sentence that names what you looked for. Leave out the diagram and the table.

When another skill uses this one to find a path, do only the Trace section and reply the way that skill says.

## Trace

1. Find the target:

   | Argument | Target |
   |---|---|
   | PR number | `gh pr diff <number>` |
   | None, or `--diff` | Changes on this branch since it left the default branch, plus uncommitted changes |
   | File path | Its exported functions and components |
   | Function name | That function |
   | Question, such as "How does login work?" | All the code that answers it, from the first user action to the last effect |

2. Go up through the callers to the entry point: a page, API route, event handler, command or job.
3. Follow the calls down from the entry point, in the order they run, until the result reaches the user or leaves the application.

Use symbol tools, such as Serena `find_symbol` and `find_referencing_symbols`, when you have them. Otherwise search the text.

Reading the code is enough. Do not run tests, start the application, write files, or copy to the clipboard.

## Table

The header is always `| file | line | col | reason |`.

- **Rows**: one per step, in the order the code runs. A step calls something, decides, changes data or answers. Lines that belong to one step share its row: the arguments and options of one call, a chain of calls that builds one value, or several values read together. Skip imports, types and plain rendering. A library call is one step. At a branch, follow the main path and give the other path one row.
- **Number of rows**: at most 60 for a question, a file or a function, because the user steps through every row. When the flow needs more, merge the smallest steps, and keep at least one row for every part of the flow. A PR or a diff has no limit: every changed step gets a row, on every path.
- **`file`**: the full path from the workspace root. Never shorten it.
- **`line`**: the line number in the workspace file, because the extension opens that file. Read it from the file; do not guess it. If the PR is not checked out, use the numbers on its branch and say in the closing sentence to run `gh pr checkout <number>` first.
- **`col`**: always `1`.
- **`reason`**: what the line does, then ` — `, then what triggers it, in about 60 characters. Never use `|`, even escaped, because the extension cuts the text there. Write "or" instead of `||`.

## Example

`/deep-trace How does logout work?`

```mermaid
sequenceDiagram
    actor User
    participant Menu as AccountMenu
    participant API as /api/logout
    participant Store as Session store
    User->>Menu: Click Logout
    Menu->>API: POST
    API->>Store: Delete session
    API-->>Menu: Expired cookie
    Menu-->>User: Landing page
```

```markdown
| file | line | col | reason |
| --- | --- | --- | --- |
| src/app/AccountMenu.tsx | 55 | 1 | Start logout — Menu click |
| src/app/AccountMenu.tsx | 31 | 1 | POST /api/logout — Logout handler |
| api/logout.ts | 32 | 1 | Delete the session — Session ID present |
| api/logout.ts | 41 | 1 | Expire the cookie — Logout response |
| src/app/AccountMenu.tsx | 40 | 1 | Open the landing page — Logout succeeded |
```

Copy the table and run **Deep Trace: Load Trace from Clipboard**.
