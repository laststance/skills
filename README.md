# Laststance Skills

[![Agent Skills](https://img.shields.io/badge/Agent_Skills-open_standard-2F855A?style=flat-square)](https://agentskills.io/)
[![Claude Code](https://img.shields.io/badge/Claude_Code-compatible-D97757?style=flat-square&logo=claude&logoColor=white)](https://code.claude.com/docs/en/skills)
[![Cursor](https://img.shields.io/badge/Cursor-compatible-000000?style=flat-square&logo=cursor&logoColor=white)](https://cursor.com/docs/skills)
[![OpenAI Codex](https://img.shields.io/badge/OpenAI_Codex-compatible-111827?style=flat-square&logo=openai&logoColor=white)](https://developers.openai.com/codex/skills)
[![Skills](https://img.shields.io/badge/skills-37-2563EB?style=flat-square)](#available-skills)

Agent skills for AI coding assistants. Install via [skills.sh](https://skills.sh).

## Installation

Install all skills:

```bash
npx skills add laststance/skills
```

Install a specific skill:

```bash
npx skills add laststance/skills --skill analyze-app
npx skills add laststance/skills --skill chrome-clean-install
npx skills add laststance/skills --skill claude-skill-name-only
npx skills add laststance/skills --skill clean-gstack
npx skills add laststance/skills --skill cleanup
npx skills add laststance/skills --skill code-step-tour
npx skills add laststance/skills --skill code-trace
npx skills add laststance/skills --skill codebase-litter-audit
npx skills add laststance/skills --skill colorful-type
npx skills add laststance/skills --skill component-hierarchy
npx skills add laststance/skills --skill cookie
npx skills add laststance/skills --skill deep-trace
npx skills add laststance/skills --skill design-review
npx skills add laststance/skills --skill dnd
npx skills add laststance/skills --skill explain
npx skills add laststance/skills --skill explain-diff-html
npx skills add laststance/skills --skill generate-impeccable-prompt
npx skills add laststance/skills --skill generating-codebase-wiki
npx skills add laststance/skills --skill learn-html
npx skills add laststance/skills --skill locate-ui-from-code
npx skills add laststance/skills --skill mac-security-sweep
npx skills add laststance/skills --skill macos-app-shell
npx skills add laststance/skills --skill multi-provider-search
npx skills add laststance/skills --skill pr-tour
npx skills add laststance/skills --skill product-ideas
npx skills add laststance/skills --skill prop-drill
npx skills add laststance/skills --skill qa-video-evidence
npx skills add laststance/skills --skill setup-claude-md-with-agents-md-symlink
npx skills add laststance/skills --skill skill-retro
npx skills add laststance/skills --skill source-grounded-research
npx skills add laststance/skills --skill ts-pattern-refactor
npx skills add laststance/skills --skill type-expand
npx skills add laststance/skills --skill ux-gap-detector
npx skills add laststance/skills --skill ux-inspiration
npx skills add laststance/skills --skill ux-opportunities
npx skills add laststance/skills --skill visual-lint
npx skills add laststance/skills --skill zoxide-style-help
```

## Available Skills

| Skill | Description | Dependencies |
|-------|-------------|--------------|
| [analyze-app](skills/analyze-app/) | Analyze macOS `.app` bundles to identify technology stacks (Electron, Flutter, Qt, SwiftUI, native AppKit, Catalyst) by inspecting frameworks, binaries, resources, signing, and plist metadata in a delegated subagent. | macOS **(required)** |
| [chrome-clean-install](skills/chrome-clean-install/) | Refresh Chromium-based browsers by backing up profile/cache data, guiding a clean reinstall, and restoring bookmarks only. Handles Chrome, Chrome Canary, Edge, Brave, Arc, Dia, and custom Chromium browser paths. | [Node.js](https://nodejs.org/) **(required)** |
| [claude-skill-name-only](skills/claude-skill-name-only/) | Set every user skill in `~/.claude/skills` and every command in `~/.claude/commands` to `"name-only"` in the `skillOverrides` of `~/.claude/settings.json`, and drop stale `name-only` entries whose skill no longer exists. | Python 3 **(required)** |
| [clean-gstack](skills/clean-gstack/) | Free disk space in gstack's local data (`~/.gstack`, `~/.gstack-dev`, leftover worktrees of the gstack checkout) and remove the documents of deleted projects from the artifacts repository on GitHub and from gbrain. Scans first, follows renamed repositories, moves files to the Trash, and keeps running work, saved logins, and gstack's memory files. | macOS **(required)**, Python 3 **(required)**, [gstack](https://github.com/garrytan/gstack) **(required)**, [GitHub CLI](https://cli.github.com/) (recommended) |
| [cleanup](skills/cleanup/) | Delete what the current project no longer needs and a reboot would not clear, whether this session or an earlier one made it: scratch folders, screenshots, logs, downloads, build output, Docker images, merged git worktrees and their branches. Keeps deliverables, unsaved work, credentials, and everything that no session of the project made, and reports what it left and why. | — |
| [code-step-tour](skills/code-step-tour/) | Step-through sequence of a real code path: file tree on the left, one arrow per click, and the functions or callbacks on that step. For React, also shows the hook caller, the component hierarchy, and the Props or Context path. | [Node.js](https://nodejs.org/) **(required)** |
| [code-trace](skills/code-trace/) | Interactive code execution path tracer. Explains how code flows from entry point to output with step-by-step navigation. | — |
| [codebase-litter-audit](skills/codebase-litter-audit/) | Audit repositories for half-finished features, stale TODOs, no-op handlers, visible UI wired to stubs, disabled tests, stale docs, placeholder assets, suppressions, and other codebase litter that dead-code tools miss. | — |
| [colorful-type](skills/colorful-type/) | Replace colorless primitives (`string`, `number`, `boolean`) with domain-rich types. Adds branded types, JSDoc, and named type aliases to communicate intent. | — |
| [component-hierarchy](skills/component-hierarchy/) | Visualize where a React component sits in the Next.js tree (Page → target) as an ASCII diagram with file paths. Supports App Router and Pages Router. | — |
| [cookie](skills/cookie/) | Copy Google Chrome's cookies into `playwright-cli` (macOS) so its browser inherits every logged-in session (GitHub, etc.). Decrypts via the macOS Keychain, loads per-cookie, verifies before navigating, and deletes the plaintext token files after. | `playwright-cli` **(required)**, Node.js **(required)** |
| [deep-trace](skills/deep-trace/) | Trace the execution path of a PR, a diff, a file, a function, or a question about the code. Replies with only a Mermaid sequence diagram and a table to load into the [Deep Trace Navigation](https://github.com/laststance/deep-trace-extension) VS Code extension. | [Serena MCP](https://github.com/oraios/serena) (recommended) |
| [design-review](skills/design-review/) | Review rendered screens for hierarchy, text breaks, spacing and interaction problems. Check geometry against the pixels, then verify fixes when requested with `--fix`. | Screenshots or a browser. DOM measurements require page evaluation. |
| [dnd](skills/dnd/) | Browser drag-and-drop QA via coordinate-based pointer ops, plus video + drop+10-frame evidence for motion-sensitive bugs (DragOverlay rollback, ghost return). Knowledge-injection skill loaded by browser-using skills (e.g. `ux-gap-detector`) before any browser interaction — ref-based `drag` returns false success on `dnd-kit` and similar libraries. | `playwright-cli` **(required)**, `ffmpeg` (recommended for frame extraction) |
| [explain](skills/explain/) | Deep, systematic explanation of code, concepts, and system behavior. Always operates at advanced level with introspection markers and validation. | [Serena MCP](https://github.com/oraios/serena) (recommended), [Context7](https://github.com/upstash/context7) (recommended) |
| [explain-diff-html](skills/explain-diff-html/) | Explains a diff, branch, or PR as one self-contained interactive HTML page — deep background, core intuition with toy-data figures, a grouped code walkthrough, and a five-question multiple-choice quiz that checks the reader actually understood the change. Explores surrounding code for context; diagrams are HTML, never ASCII. | — |
| [generate-impeccable-prompt](skills/generate-impeccable-prompt/) | Turns a vague design wish ("make it prettier", "it looks amateur") into the right `/impeccable` command and a ready-to-send prompt. Reads the installed impeccable version, the project's rules, and the real screen, then replaces adjectives with measured problems and pass conditions. Writes the prompt only and never edits the project. | [Impeccable](https://github.com/pbakaus/impeccable) **(required)**, `playwright-cli` or another browser tool (recommended) |
| [generating-codebase-wiki](skills/generating-codebase-wiki/) | Generate a local DeepWiki-style static HTML site that explains a codebase with numbered chapters, mermaid diagrams that name real symbols, and path:line citations. | — |
| [learn-html](skills/learn-html/) | Answers a general "how does X work?" question as one self-contained interactive HTML explainer (background → intuition → mechanics → quiz). Every factual claim must be sourced — docs lookup, a live measurement, or a repo grep — and anything unverified is flagged inline rather than smoothed into confident prose. Output language follows the question's language. | [Context7 MCP](https://github.com/upstash/context7) (recommended) |
| [locate-ui-from-code](skills/locate-ui-from-code/) | Code → screen: locate UI with on-screen highlight overlay (ring + file badge), reach logic branches (`debugger`, `if`, `useEffect`, handlers) by executing the user operations that trigger them, and capture DOM dump + highlighted screenshots. Agent runs the reach recipe itself and leaves the browser open for DevTools. Tool-agnostic — `cursor-ide-browser` MCP (Cursor), `playwright-cli` (Codex/Claude Code), chrome-devtools MCP when available. | `playwright-cli` (Codex/Claude Code), cursor-ide-browser MCP (Cursor), chrome-devtools MCP (recommended) |
| [mac-security-sweep](skills/mac-security-sweep/) | Checks public CVEs and security advisories from the last 7 days (or a specified CVE/software) against this Mac, read-only. Proposes exact update commands for vulnerable installed versions or confirms no threats were detected. | macOS **(required)** |
| [macos-app-shell](skills/macos-app-shell/) | Gives a native macOS app the standard parts of a proper Mac app, following Apple's current guidelines: menu bar, About and Settings windows, app icon, window behavior, Liquid Glass, metadata, and optional widgets, Control Center controls and menu bar extras. Leaves the app's features and own design alone. | macOS and [Xcode](https://developer.apple.com/xcode/) 27 (recommended) |
| [multi-provider-search](skills/multi-provider-search/) | Searches with five providers at once (built-in web search, Tavily, Firecrawl, Context7, Exa), one subagent per provider, then merges the findings into one cited answer that shows which provider found what. A missing provider is reported, never replaced by another. | [Tavily CLI](https://github.com/tavily-ai/cli) or MCP (recommended), [Firecrawl CLI](https://github.com/firecrawl/cli) or MCP (recommended), [Context7](https://github.com/upstash/context7) (recommended), [Exa MCP](https://github.com/exa-labs/exa-mcp-server) (recommended) |
| [pr-tour](skills/pr-tour/) | Live onboarding tour of newly implemented code. Runs the target app in a debug session — the vscode-debug-mcp bridge and playwright-cli attach to the same Chrome — pauses at curated breakpoints inside the new code while driving the real UI, narrates each stop in chat mapping UI moments to exact file:line, and writes a replayable tour artifact (before/after screenshots + deep-trace-extension replay table). | `playwright-cli` **(required)**, [Debug MCP Bridge](https://github.com/laststance/vscode-debug-mcp) 0.2.1+ **(required)**, [Serena MCP](https://github.com/oraios/serena) (recommended) |
| [product-ideas](skills/product-ideas/) | Propose about 20 feature ideas for a product, each with a screen design, a user flow and a clickable three-screen mock. Sort them like cards into liked, disliked and partly liked, then combine what was liked into roadmap items. Asks each time whether to use your past preferences. | [Python 3](https://www.python.org/) (recommended), web search (recommended) |
| [prop-drill](skills/prop-drill/) | Trace React prop-drilling paths from origin definition to leaf consumers. Shows the original prop definition as a clickable code block, the full drilling route as a table, and a Mermaid flowchart. | [Serena MCP](https://github.com/oraios/serena) (recommended), [Context7](https://github.com/upstash/context7) (recommended) |
| [qa-video-evidence](skills/qa-video-evidence/) | Records a QA evidence video of a web app. The real browser session plays beside a HUD that names the step, its checks, the operation in progress, each API call with its real duration, and console errors and warnings. Idle time is fast-forwarded under a badge that says why. Writes one 1920×1080 mp4 plus `summary.json`, and ships a `CLAUDE.md` snippet that makes every browser QA leave one. | `playwright-cli` **(required)**, `ffmpeg` with `libx264` **(required)**, [Node.js](https://nodejs.org/) 20+ **(required)** |
| [setup-claude-md-with-agents-md-symlink](skills/setup-claude-md-with-agents-md-symlink/) | Convert AGENTS.md files under given directories into symlinks of CLAUDE.md as the single source of truth. Merges differing pairs only after verifying facts against project state, and respects conversion-forbidding project rules, upstream/vendored trees, and local-only gitignore policies. | [fd](https://github.com/sharkdp/fd) (recommended) |
| [skill-retro](skills/skill-retro/) | Reviews the last skill run, explains what caused any problems, and applies supported fixes to the skill's source. Use `--review-only` to see suggestions without editing. | — |
| [source-grounded-research](skills/source-grounded-research/) | Produces source-grounded research briefs with citations, contradiction handling, and query logs. Research-only — no implementation or speculative answers without sources. | [Context7](https://github.com/upstash/context7) (recommended), web search / MCP (recommended) |
| [ts-pattern-refactor](skills/ts-pattern-refactor/) | Detect and refactor conditional code to ts-pattern's `match().with().exhaustive()`. Refactors JSX branching, chained ternaries, and discriminated-union dispatch — but deliberately leaves plain single-condition if-chains alone. Codifies syntactic-form × context judgment criteria. | [ts-pattern](https://github.com/gvergnaud/ts-pattern) **(required)**, [Context7](https://github.com/upstash/context7) (recommended), [Serena MCP](https://github.com/oraios/serena) (recommended) |
| [type-expand](skills/type-expand/) | Expands TypeScript type aliases into concrete, primitive-resolved shapes — unions, intersections, generics, conditional types, infer-based types, and common utility types as far as statically resolvable. Use when IDE hover only shows alias names. | [tsx](https://github.com/privatenumber/tsx) (recommended), TypeScript project `tsconfig.json` **(required)** |
| [ux-gap-detector](skills/ux-gap-detector/) | Detects UI/UX quality gaps in authenticated SaaS web apps via `playwright-cli`. Crawls app interior, captures screenshots, scores across 4 dimensions (Typography & Spacing, Interactive States, Content Hierarchy, Loading & Error UX), and generates an actionable Markdown gap report. Optionally creates GitHub Issues. | `playwright-cli` **(required)**, [Serena MCP](https://github.com/oraios/serena) (recommended) |
| [ux-inspiration](skills/ux-inspiration/) | Provides UI/feature implementation inspiration by researching top-tier apps. Implements all proposed patterns in _trials/ folder for hands-on evaluation, records the research and its sources, and can save the proposals together with that record to a folder in your home directory. | [Tavily MCP](https://github.com/tavily-ai/tavily-mcp-server) (recommended) |
| [ux-opportunities](skills/ux-opportunities/) | Find what to add, move or remove in an existing app. Compares user journeys with sourced market examples and previous outcomes, then presents ranked changes in an offline before-and-after HTML report. | [Python 3.9+ with SQLite](https://docs.python.org/3/library/sqlite3.html) **(required)** |
| [visual-lint](skills/visual-lint/) | ESLint for rendered UI. Screenshots a running app via `playwright-cli` to detect wrapping, clipping, overlap, misalignment, and unreadable badge text. Checks colored badges against their backgrounds and explicit foreground requirements in light/dark themes. Baseline-free and read-only — reports cited findings without editing source or claiming unmeasured contrast ratios. | `playwright-cli` **(required)** |
| [zoxide-style-help](skills/zoxide-style-help/) | Gives a CLI the `--help` screen of zoxide: version, author, URL and a one-line description, then bold underlined titles over aligned lists. Adds a `--version` flag that prints the same first line, and keeps pipes and dumb terminals free of escape codes. Works with or without an argument parser. | [zoxide](https://github.com/ajeetdsouza/zoxide) (recommended, to compare) |

## Usage

After installation, invoke skills as slash commands in your AI coding assistant:

```
/analyze-app Figma                    # Identify a Mac app's technology stack
/chrome-clean-install Chrome Canary # Clean-refresh a Chromium browser profile/cache
/claude-skill-name-only             # Sync user skills/commands to "name-only" in skillOverrides
/clean-gstack all                   # Move data of deleted projects and finished work to the Trash
/cleanup                            # Delete what the project's sessions left behind
/code-step-tour checkout submit     # Step through a call path, including React props and context
/code-trace                         # Trace code execution paths
/codebase-litter-audit              # Find half-finished codebase litter
/colorful-type                       # Replace primitives with domain types
/component-hierarchy Button.tsx      # ASCII tree from Page down to target component
/cookie                             # Import Chrome cookies into a playwright-cli session
/deep-trace 42                      # Trace PR #42 line-by-line
/deep-trace How does login work?    # Trace the code that answers a question
/design-review /settings --quick    # Review a screen and its next state
/design-review /settings --fix      # Repair and recheck confirmed defects
/dnd                                # Load drag-and-drop coordinate-based verification protocol
/explain src/auth/middleware.ts      # Deep code explanation
/explain-diff-html 42               # Interactive HTML PR walkthrough + quiz
/generate-impeccable-prompt the cards feel cluttered  # Pick the /impeccable command and write its prompt
/generating-codebase-wiki <repo>    # DeepWiki-style static HTML wiki of a codebase
/learn-html compositionend          # Sourced HTML explainer: background → mechanics → quiz
/locate-ui-from-code FolderHeader     # Locate render target with screenshot + DOM dump
/locate-ui-from-code src/Foo.tsx:139  # Locate UI + reach debugger/effect/handler at pinned line
/mac-security-sweep                 # Check last 7 days of CVEs against this Mac (read-only)
/macos-app-shell ~/dev/MyApp        # Add the standard Mac menus, About, Settings and icon to an app
/multi-provider-search what changed in React 19  # One subagent per search provider, one merged answer
/pr-tour                             # Live debug-session tour of newly written code
/product-ideas Notion               # Sort about 20 feature ideas and turn the liked ones into a roadmap
/prop-drill orderData OrderTable    # Trace prop-drilling path
/qa-video-evidence 42 --url http://localhost:3000  # Record a QA evidence video for PR #42
/skill-retro                         # Review the last skill run and apply supported fixes
/skill-retro --review-only           # Show findings and proposed edits
/source-grounded-research React 19  # Cited research brief (no code changes)
/ts-pattern-refactor                # Sweep codebase for ts-pattern refactor opportunities
/type-expand OrderItemSetting       # Expand a TypeScript type alias to its concrete shape
/ux-gap-detector                    # Detect UX gaps in authenticated SaaS web app
/ux-inspiration                     # Get UI/feature inspiration
/ux-opportunities                   # Discover and compare the most useful UX changes for this app
/visual-lint                        # Check rendered UI defects and badge readability across themes
/zoxide-style-help ~/dev/mytool     # Give a CLI zoxide's --help layout and a --version flag
```

## License

MIT
