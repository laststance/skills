# Assessment rules

An assessment is a proposal. The runtime applies its own eligibility rules and can only make an item *less* permissive than you proposed.

## Evidence

| Kind | What counts | What does not |
|---|---|---|
| `local` | `probe --revision N --candidate-id UUID` readiness and sanitized usage; `git check-ignore`, resolved tool cache roots, file dates/counts from `ls`/`stat` | Names, size, age, "usually safe", or raw process arguments |
| `documentation` | An `https://` page from the tool or platform that says the data is regenerable (for example the recipe links below) | Blog posts that only recommend deleting; private filenames in a search query |

Search documentation with generic product questions only ("Xcode DerivedData safe to delete"), never with private paths or file names.

Do not bulk-read file contents. Never read conversations, browser profiles (Cookies, Login Data, Local Storage, IndexedDB), credentials, keychains, mail or messages.

## Risk levels

| Risk | When | Viewer behavior |
|---|---|---|
| `safe` | A permanent-cleanup recipe matches the exact path, local + documentation evidence, consequences stated, executor checks pass | Available to check |
| `review` | Personal or uncertain data such as old recordings, downloads, model files, inactive agent conversation archives, `node_modules` or unknown app data | The user can add an eligible item to the cleanup list, keep it, or ask about it. A selected item moves to Trash when the user confirms the final manifest. |
| `protected` | Credentials, settings, active work, source, Docker/VM disks, app bundles, browser site data | Folder details explain why cleanup is unavailable. |
| `blocked` | Incomplete scan, missing tool, unsupported location | Folder details show the condition that prevents cleanup. |

The runtime protects these regardless of your proposal: credentials (`.ssh`, `.gnupg`, `.aws`, `.kube`, Keychains), browser site/auth stores (Cookies, Login Data, Sessions, Local Storage, IndexedDB, Service Worker), `~/Library/Preferences`, Mail/Messages/Safari/iCloud, the Chrome and Chrome Canary profiles, dotfiles in your home, agent settings (`~/.claude.json`, `~/.claude/settings.json`, `~/.codex/auth.json`, `~/.codex/config.toml`), repository and worktree roots, tracked source and Git work trees outside the verified build-output exceptions, `*.app` bundles, Photos/Music libraries, Docker/VM disks, anything outside your home, folders that contain any of these, broad roots (`~`, `~/Library`, `~/Library/Caches`, `~/Library/Application Support`, `~/.cache`, …) and whole application data folders. A generic "yes" in chat cannot change this.

Protection applies to children of protected containers and to containers holding protected descendants. A narrow `--root` scan retains the enclosing Git repository context. An agent's `protected` assessment or a user's **Keep** decision also prevents cleanup through a parent selection. The whole conflicting target is refused; disk-map never claims to exclude a child while recursively removing its parent.

Agent `protected` assessments default to `protectionScope: "subtree"`. Use `"container"` when only deletion of the parent as a whole is prohibited, such as Cursor's data root with independently verified Cache/Code Cache leaves. It still blocks the parent and its ancestors. The `affected` assessment response reveals changed child/parent risk and selection. Runtime protections and user **Keep** remain stronger; changing the assessment cannot clear Keep. Lume/OrbStack/Tart/Colima storage roots and individual disk files remain protected, including narrow scans. For a broad container use container scope, then investigate a specific child. When the path is already runtime-protected, avoid duplicating the lock on every child.

### Individual Trash review

Probe the selected item. If the user is asking about a protected parent, identify a specific child by ID from the probe's largest immediate child directories or the size-ordered pages. When an earlier agent assessment was based on uncertain ownership, ask whether the user still needs the data and reassess that exact item. A chat answer supplies context. The user stages the folder with **Add to cleanup** and authorizes the operation in the final manifest.

| Probe target | Required local checks | Ask about |
|---|---|---|
| `lume-vm` | One directly owned instance under `~/.lume`, recognized bundle files, exact storage and name in Lume, stopped with no provisioning or saved state, no open handles | Will you need this guest or anything stored only inside it? Moving the bundle makes the whole guest unavailable until restored. |
| `ignored-output` | A specific `target`, `build` or `dist` directory inside a Git worktree, ignored and free of tracked files, no active project handles | Can these outputs be regenerated, or do they contain an artifact you want to keep? |

Use a question, consequences and local probe evidence in the review assessment. Each target gets its own decision; the runtime checks again at selection, planning and execution. Unsupported layouts and unknown usage stay protected. [Lume VM management](https://cua.ai/docs/lume/guides/manage-vms)

Use `probe` for process evidence. It emits only known app/tool labels and readiness, never raw `ps` lines, argv or environment values. Do not use `ps aux`, `ps … args`, `pgrep -af`, or copy raw diagnostic output into evidence. Write explanations in the invocation language.

### Examples

| Path | Proposal | Why |
|---|---|---|
| `~/code/shop/.next` (Git-ignored, no dev server open) | `safe`, `build-output` | Regenerated by `next build`; the runtime verifies Git-ignore and open files |
| `~/Library/Developer/Xcode/DerivedData/Shop-abcdefghijklmnopqrstuvwxyzab` | `safe`, `derived-data` when Xcode is not running | One project folder only, never `DerivedData` itself |
| `~/Library/Application Support/Cursor/Cache` with Cursor quit | `safe`, `app-cache` | Verified leaf (see below) |
| `~/Library/Caches/com.tinyspeck.slackmacgap` | `review` | Leaf not verified on the reference Mac; Trash only |
| `~/.codex/archived_sessions` | `review` | Conversation history; only the user can decide |
| `~/Downloads/old-installers` | `review` | Personal files |
| `~/Library/Containers/com.docker.docker` | `protected` | VM disk; lifecycle operations are out of scope |
| `~/Library/Application Support/Google/Chrome/Default` | `protected` | Contains Cookies/Login Data |
| `~/Library/Caches/com.google.SoftwareUpdate` | `review` | Google updater caches are separate visible candidates, never hidden |

## Recipes

The executor runs only these fixed operations. You cannot supply commands, argv or paths for them.

| Recipe | Exact target | Operation | Usage check |
|---|---|---|---|
| `build-output` | A `.next` or `.turbo` folder inside a Git work tree that `git check-ignore` reports ignored | Staged permanent removal of that folder only | No open file or working folder inside the project |
| `derived-data` | One `<Project>-<28 letters>` folder directly inside `~/Library/Developer/Xcode/DerivedData` | Staged permanent removal | Xcode, `xcodebuild`, `XCBBuildService`, `swift-frontend` not running; no open files |
| `app-cache` | A verified leaf in the table below | Staged permanent removal | Owner app not running; no open files |
| `npm-cache` | `<npm config get cache>/_cacache` | `npm cache clean --force --cache <root>` | No `npm`/`npx` process |
| `pnpm-store` | The path printed by `pnpm store path` | `pnpm store prune --store-dir <store-dir>` (removes unreferenced packages only; represented bytes are not a reclaim promise) | No `pnpm` process |
| `uv-cache` | The path printed by `uv cache dir` | `uv cache clean --cache-dir <dir>` (bounded timeout) | No `uv` process |
| `trash` | A user-reviewed, non-protected item owned by you on the same volume as the Trash | Move into `~/.Trash/disk-map-<operation-id>/` | No open files |

Tools must be on `PATH` (npm 7+, pnpm 7+, uv). Missing or incompatible tools make the candidate `blocked`/`review`.

Documentation: [Next.js CLI](https://nextjs.org/docs/app/api-reference/cli/next), [Turborepo caching](https://turborepo.com/docs/crafting-your-repository/caching), [Xcode build system](https://developer.apple.com/documentation/xcode/build-system), [npm cache](https://docs.npmjs.com/cli/commands/npm-cache), [pnpm store](https://pnpm.io/cli/store), [uv cache](https://docs.astral.sh/uv/concepts/cache/).

## Application cache leaves

Verified on 2026-10-18: the leaf existed on the reference Mac **and** the linked documentation describes it as a regenerable cache. Unverified leaves are recognized but stay review-required (Trash only).

| App | Leaf (relative to `~`) | Status | Documentation |
|---|---|---|---|
| Cursor | `Library/Application Support/Cursor/Cache` | verified | [Electron session](https://www.electronjs.org/docs/latest/api/session), [Chromium disk cache](https://www.chromium.org/developers/design-documents/network-stack/disk-cache/) |
| Cursor | `Library/Application Support/Cursor/Code Cache` | verified | [Electron session](https://www.electronjs.org/docs/latest/api/session), [V8 code caching](https://v8.dev/blog/code-caching-for-devs) |
| Cursor | `…/Cursor/GPUCache`, `…/DawnGraphiteCache`, `…/DawnWebGPUCache` | verified | [Chromium GPU disk cache types](https://source.chromium.org/chromium/chromium/src/+/main:gpu/ipc/common/gpu_disk_cache_type.cc) |
| VS Code | `Library/Caches/com.microsoft.VSCode.ShipIt` | verified | [Apple Caches directory](https://developer.apple.com/documentation/foundation/filemanager/searchpathdirectory/cachesdirectory) |
| VS Code | `Library/Application Support/Code/{Cache,Code Cache,GPUCache}` | unverified (not present locally) | — |
| Codex | `Library/Caches/com.openai.codex` | verified | [Apple Caches directory](https://developer.apple.com/documentation/foundation/filemanager/searchpathdirectory/cachesdirectory) |
| Claude Desktop | `Library/Application Support/Claude/{Cache,Code Cache,GPUCache}` | unverified (not present locally) | — |
| Raycast | `Library/Caches/com.raycast.macos` | unverified (not present locally) | — |
| Slack | `Library/Caches/com.tinyspeck.slackmacgap`, `Library/Application Support/Slack/{Cache,Code Cache,GPUCache}` | unverified | — |
| Notion | `Library/Caches/notion.id`, `Library/Application Support/Notion/{Cache,Code Cache,GPUCache}` | unverified (not installed) | — |
| Figma | `Library/Caches/com.figma.Desktop` | unverified (not installed) | — |

To verify a leaf, a maintainer confirms it on a real Mac with the app installed, links documentation, and sets `verified` in `scripts/lib/recipes.mjs`.
