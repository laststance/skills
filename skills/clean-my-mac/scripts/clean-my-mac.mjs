#!/usr/bin/env node

import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const VERSION = 1;
const HOME = path.resolve(process.env.CMM_HOME || os.homedir());
const UID = typeof process.getuid === 'function' ? process.getuid() : 0;
const TRASH_DIR = path.resolve(process.env.CMM_TRASH_DIR || path.join(HOME, '.Trash'));
const STATE_DIR = path.resolve(process.env.CMM_STATE_DIR || path.join(HOME, '.clean-my-mac'));
const SYSTEM_LIBRARY_DIR = path.resolve(process.env.CMM_SYSTEM_LIBRARY_DIR || '/Library');
const APPLICATIONS_DIR = path.resolve(process.env.CMM_APPLICATIONS_DIR || '/Applications');
const VOLUMES_DIR = path.resolve(process.env.CMM_VOLUMES_DIR || '/Volumes');
const DAY = 24 * 60 * 60 * 1000;
const MIB = 1024 * 1024;

const ALL_CATEGORIES = [
  'system-junk',
  'ai-clutter',
  'mail-attachments',
  'trash-bins',
  'large-files',
  'duplicates',
  'similar-images',
  'mole-clean'
];

const DEFAULT_SCAN_EXCLUDES = new Set([
  '.Trash', '.git', '.hg', '.svn', '.cache', '.claude', '.codex', '.cursor', '.gemini',
  'Library', 'node_modules', '.npm', '.pnpm-store', '.yarn', '.gradle', '.cargo', '.rustup'
]);

const PROTECTED_EXACT = new Set([
  '/', '/System', '/Library', '/private', '/private/etc', '/private/var', '/usr', '/bin', '/sbin',
  '/Applications', HOME, path.join(HOME, 'Library'), path.join(HOME, 'Library', 'Caches'),
  path.join(HOME, 'Library', 'Logs'), TRASH_DIR
]);

function expandHome(value) {
  if (!value) return value;
  if (value === '~') return HOME;
  if (value.startsWith('~/')) return path.join(HOME, value.slice(2));
  return value;
}

function resolvePath(value) {
  return path.resolve(expandHome(value));
}

function parseArgs(argv) {
  const out = { _: [], yes: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith('--')) {
      out._.push(arg);
      continue;
    }
    const eq = arg.indexOf('=');
    if (eq !== -1) {
      out[arg.slice(2, eq)] = arg.slice(eq + 1);
      continue;
    }
    const key = arg.slice(2);
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith('--')) {
      out[key] = next;
      i += 1;
    } else {
      out[key] = true;
    }
  }
  return out;
}

function boolOption(value) {
  return value === true || value === 'true' || value === '1' || value === 'yes';
}

function numberOption(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function parseCategories(value, fallback = ALL_CATEGORIES) {
  if (!value || value === 'all') return [...fallback];
  const requested = String(value).split(',').map((x) => x.trim()).filter(Boolean);
  const unknown = requested.filter((x) => !ALL_CATEGORIES.includes(x));
  if (unknown.length) throw new Error(`unknown categories: ${unknown.join(', ')}`);
  return requested;
}

function nowId() {
  return new Date().toISOString().replace(/[:.]/g, '-');
}

function sha1(text) {
  return crypto.createHash('sha1').update(text).digest('hex');
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes)) return 'unknown';
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(value >= 10 || unit === 0 ? 0 : 1)} ${units[unit]}`;
}

async function exists(target) {
  try {
    await fs.lstat(target);
    return true;
  } catch {
    return false;
  }
}

async function listDir(target) {
  try {
    return await fs.readdir(target, { withFileTypes: true });
  } catch {
    return [];
  }
}

/**
 * Calculate recursive file size without following symlinks or double-counting hardlinks.
 *
 * Used during scans and again immediately before cleanup when a directory must
 * be proven unchanged since review.
 *
 * @param {string} target - File or directory to measure.
 * @param {{seen:Set<string>, errors:Array<object>}} state - Shared hardlink/error state.
 * @returns {Promise<number>} Total logical bytes attributable to the target.
 */
async function sizeOf(target, state = { seen: new Set(), errors: [] }) {
  let st;
  try {
    st = await fs.lstat(target);
  } catch (error) {
    state.errors.push({ path: target, error: error.code || String(error) });
    return 0;
  }
  if (st.isSymbolicLink()) return 0;
  if (st.isFile()) {
    if (st.nlink > 1) {
      const key = `${st.dev}:${st.ino}`;
      if (state.seen.has(key)) return 0;
      state.seen.add(key);
    }
    return st.size;
  }
  if (!st.isDirectory()) return st.size || 0;
  let total = 0;
  let entries = [];
  try {
    entries = await fs.readdir(target);
  } catch (error) {
    state.errors.push({ path: target, error: error.code || String(error) });
    return 0;
  }
  for (const entry of entries) {
    total += await sizeOf(path.join(target, entry), state);
  }
  return total;
}

function itemFor(category, group, target, size, extra = {}) {
  return {
    id: sha1(`${category}\0${group}\0${target}`),
    category,
    group,
    path: target,
    size,
    action: 'trash',
    preselected: false,
    requiresAdmin: false,
    review: 'manual',
    ...extra
  };
}

async function addPath(ctx, category, group, target, extra = {}) {
  const resolved = resolvePath(target);
  if (!(await exists(resolved))) return null;
  const st = await fs.lstat(resolved);
  const size = await sizeOf(resolved, ctx.sizeState);
  const item = itemFor(category, group, resolved, size, {
    kind: st.isDirectory() ? 'directory' : st.isFile() ? 'file' : 'other',
    mtimeMs: st.mtimeMs,
    ...extra
  });
  ctx.items.push(item);
  return item;
}

async function addChildren(ctx, category, group, directory, extra = {}) {
  const resolved = resolvePath(directory);
  const entries = await listDir(resolved);
  for (const entry of entries) {
    if (entry.name === '.DS_Store') continue;
    await addPath(ctx, category, group, path.join(resolved, entry.name), extra);
  }
}

/**
 * Build a conservative set of running executable-name tokens for cache protection.
 *
 * The scanner uses this when deciding whether an application cache is safe to
 * preselect; it intentionally avoids matching arbitrary command arguments so a
 * cache is not suppressed merely because a path or test fixture contains the same word.
 *
 * @returns {Set<string>} Lower-cased executable basename tokens.
 */
async function readProcessTable() {
  try {
    const { stdout } = await execFileAsync('/bin/ps', ['-eo', 'comm='], { maxBuffer: 8 * MIB });
    const tokens = new Set();
    for (const line of stdout.split('\n')) {
      const executable = path.basename(line.trim()).toLowerCase();
      if (!executable) continue;
      tokens.add(executable);
      for (const token of executable.split(/[.\-_ ]+/).filter((part) => part.length >= 4)) tokens.add(token);
    }
    return tokens;
  } catch {
    return new Set();
  }
}

/**
 * Check whether a reverse-DNS cache directory appears to belong to a running app.
 *
 * @param {string} cacheName - Directory name inside ~/Library/Caches.
 * @param {Set<string>} processTokens - Tokens returned by {@link readProcessTable}.
 * @returns {boolean} True when a significant application token is currently running.
 */
function cacheLooksRunning(cacheName, processTokens) {
  const base = cacheName.toLowerCase().replace(/^com\.|^org\.|^io\.|^net\.|^dev\./, '');
  const parts = base.split(/[.\-_ ]+/).filter((part) => part.length >= 4);
  return parts.some((part) => processTokens.has(part));
}

/**
 * Identify caches whose system role, download cost, or rebuild cost deserves manual review.
 *
 * Mole treats package caches differently because a cache miss can trigger a
 * large network or compile rebuild. This reproduction also keeps Apple/system-service,
 * cloud-sync, updater, and browser-runner caches review-only because their exact
 * ownership semantics are not safe to infer from a directory name. The scanner uses
 * this before marking user caches as preselected.
 *
 * @param {string} cacheName - Directory name inside a cache root.
 * @returns {boolean} True when the cache should be review-only.
 */
function cacheNeedsManualReview(cacheName) {
  if (/^com\.apple\.|^cloudkit$|^geoservices$/i.test(cacheName)) return true;
  if (/(^|[.\-_])(npm|yarn|pnpm|bun|cocoapods|gradle|maven|pip|uv|homebrew|playwright|ms-playwright|swiftpm|jetbrains)([.\-_]|$)/i.test(cacheName)) return true;
  return /(^|[.\-_])(updater|update|installer|sparkle)([.\-_]|$)/i.test(cacheName);
}

/**
 * Scan known Chromium profile cache files that live outside ~/Library/Caches.
 *
 * Cookies, history, login state, service-worker storage, and profile structure are
 * intentionally excluded; only regenerable cache leaf directories are candidates.
 *
 * @param {object} ctx - Active scan context.
 * @returns {Promise<void>} Nothing; rows are appended to the context.
 */
async function scanBrowserCaches(ctx) {
  const browserSpecs = [
    {
      label: 'Chrome',
      processToken: 'chrome',
      base: path.join(HOME, 'Library', 'Application Support', 'Google', 'Chrome'),
      leaves: [
        path.join('Default', 'Cache'), path.join('Default', 'Code Cache'), path.join('Default', 'GPUCache'),
        path.join('Default', 'DawnCache'), path.join('Default', 'GrShaderCache'), 'ShaderCache', 'GrShaderCache',
        'GraphiteDawnCache', 'GPUPersistentCache', 'component_crx_cache', path.join('Crashpad', 'completed')
      ]
    },
    {
      label: 'Microsoft Edge',
      processToken: 'edge',
      base: path.join(HOME, 'Library', 'Application Support', 'Microsoft Edge'),
      leaves: [path.join('Default', 'Cache'), path.join('Default', 'Code Cache'), path.join('Default', 'GPUCache')]
    },
    {
      label: 'Brave',
      processToken: 'brave',
      base: path.join(HOME, 'Library', 'Application Support', 'BraveSoftware', 'Brave-Browser'),
      leaves: [path.join('Default', 'Code Cache'), path.join('Default', 'GPUCache')]
    }
  ];
  for (const spec of browserSpecs) {
    const running = ctx.processTable.has(spec.processToken);
    for (const leaf of spec.leaves) {
      const target = path.join(spec.base, leaf);
      try {
        if ((await fs.lstat(target)).isSymbolicLink()) continue;
      } catch {
        continue;
      }
      await addPath(ctx, 'system-junk', `${spec.label} browser cache`, target, {
        preselected: !running,
        review: running ? 'running-browser-cache' : 'preselected-browser-cache',
        reason: running ? 'browser appears to be running; profile cache is skipped by default' : 'regenerable browser cache; cookies/history/login state are excluded'
      });
    }
  }
}

async function scanSystemJunk(ctx) {
  const processTable = ctx.processTable;
  const userCaches = path.join(HOME, 'Library', 'Caches');
  for (const entry of await listDir(userCaches)) {
    if (entry.name === '.DS_Store') continue;
    const running = cacheLooksRunning(entry.name, processTable);
    const needsManualReview = cacheNeedsManualReview(entry.name);
    await addPath(ctx, 'system-junk', 'User Cache Files', path.join(userCaches, entry.name), {
      preselected: !running && !needsManualReview,
      review: needsManualReview ? 'manual-cache-review' : running ? 'running-app-cache' : 'preselected-cache',
      reason: needsManualReview
        ? 'cache has system, sync, update, download, or rebuild cost; manual review only'
        : running
          ? 'cache appears to belong to a running app; skipped by default'
          : 'regenerable application cache'
    });
  }

  await scanBrowserCaches(ctx);

  await addChildren(ctx, 'system-junk', 'User Log Files', path.join(HOME, 'Library', 'Logs'), {
    preselected: true,
    review: 'preselected-log',
    reason: 'rotatable or diagnostic user log'
  });

  for (const [group, target, processToken] of [
    ['Adobe media cache', path.join(HOME, 'Library', 'Application Support', 'Adobe', 'Common', 'Media Cache Files'), 'adobe'],
    ['Adobe media cache metadata', path.join(HOME, 'Library', 'Application Support', 'Adobe', 'Common', 'Media Cache'), 'adobe'],
    ['Spotify persistent cache', path.join(HOME, 'Library', 'Application Support', 'Spotify', 'PersistentCache', 'Storage'), 'spotify']
  ]) {
    const running = processTable.has(processToken);
    await addPath(ctx, 'system-junk', group, target, {
      preselected: !running,
      review: running ? 'running-app-cache' : 'preselected-app-media-cache',
      reason: running ? 'owning app appears to be running; cache is skipped by default' : 'regenerable application media cache'
    });
  }

  await addChildren(ctx, 'system-junk', 'System Cache Files', path.join(SYSTEM_LIBRARY_DIR, 'Caches'), {
    requiresAdmin: true,
    review: 'admin-cache',
    reason: 'system cache; scan is reported but not cleaned without administrator review'
  });
  await addChildren(ctx, 'system-junk', 'System Log Files', path.join(SYSTEM_LIBRARY_DIR, 'Logs'), {
    requiresAdmin: true,
    review: 'admin-log',
    reason: 'system log; scan is reported but not cleaned without administrator review'
  });

  const xcode = path.join(HOME, 'Library', 'Developer');
  const preselectedXcode = [
    ['Xcode Derived Data', path.join(xcode, 'Xcode', 'DerivedData')],
    ['Xcode Device Logs', path.join(xcode, 'Xcode', 'iOS Device Logs')],
    ['Xcode Core Simulator Caches', path.join(xcode, 'CoreSimulator', 'Caches')]
  ];
  for (const [group, dir] of preselectedXcode) {
    await addChildren(ctx, 'system-junk', group, dir, {
      preselected: true,
      review: 'preselected-xcode-junk',
      reason: 'regenerable Xcode cache or diagnostic data'
    });
  }

  const manualXcode = [
    ['Xcode Archives', path.join(xcode, 'Xcode', 'Archives')],
    ['Xcode iOS Device Support', path.join(xcode, 'Xcode', 'iOS DeviceSupport')],
    ['Xcode macOS Device Support', path.join(xcode, 'Xcode', 'macOS DeviceSupport')],
    ['Xcode tvOS Device Support', path.join(xcode, 'Xcode', 'tvOS DeviceSupport')],
    ['Xcode watchOS Device Support', path.join(xcode, 'Xcode', 'watchOS DeviceSupport')],
    ['Xcode Simulator Runtimes', path.join(xcode, 'CoreSimulator', 'Runtimes')],
    ['Mobile Device Backups', path.join(HOME, 'Library', 'Application Support', 'MobileSync', 'Backup')]
  ];
  for (const [group, dir] of manualXcode) {
    await addChildren(ctx, 'system-junk', group, dir, {
      review: 'manual-xcode-or-backup',
      reason: 'large reusable or restorable data; never auto-selected'
    });
  }
}

const AI_EXACT_PATHS = [
  ['Claude telemetry', '.claude/telemetry'],
  ['Claude stats cache', '.claude/stats-cache.json'],
  ['Claude MCP auth cache', '.claude/mcp-needs-auth-cache.json'],
  ['Claude plugin install-count cache', '.claude/plugins/install-counts-cache.json'],
  ['Claude debug cache', '.claude/debug'],
  ['Claude cache', '.claude/cache'],
  ['Codex app tools cache', '.codex/cache/codex_apps_tools'],
  ['Codex app server-info cache', '.codex/cache/codex_apps_server_info'],
  ['Codex temporary files', '.codex/tmp'],
  ['Gemini temporary files', '.gemini/tmp'],
  ['OpenCode cache', '.cache/opencode'],
  ['OpenCode logs', '.local/share/opencode/log'],
  ['Claude Desktop cache', 'Library/Caches/com.anthropic.claudefordesktop'],
  ['Claude Code Node cache', 'Library/Caches/claude-cli-nodejs'],
  ['Codex cache', 'Library/Caches/Codex'],
  ['Cursor Agent cache', '.cache/cursor-agent'],
  ['GitHub Copilot project context cache', '.cache/github-copilot/project-context'],
  ['GitHub Copilot project index cache', '.cache/github-copilot/project-index'],
  ['Copilot cache', '.cache/copilot'],
  ['QwenWork download cache', '.qwenworkcn/cache/dws-releases'],
  ['DoubaoWork resource cache', 'Library/Application Support/DoubaoWork/gecko_cache'],
  ['DoubaoWork download cache', 'Library/Application Support/DoubaoWork/sandbox_runtime/downloads'],
  ['Devin cache', '.cache/devin'],
  ['chrome-devtools MCP cache', '.cache/chrome-devtools-mcp']
];

const AI_CHROMIUM_CACHE_BASENAMES = [
  'Cache', 'Code Cache', 'GPUCache', 'DawnGraphiteCache', 'DawnWebGPUCache', 'GraphiteDawnCache',
  'component_crx_cache', 'extensions_crx_cache', path.join('Shared Dictionary', 'cache'), path.join('Crashpad', 'completed'), path.join('Crashpad', 'pending')
];

async function scanAiExact(ctx) {
  for (const [group, rel] of AI_EXACT_PATHS) {
    await addPath(ctx, 'ai-clutter', group, path.join(HOME, rel), {
      preselected: true,
      review: 'preselected-ai-cache',
      reason: 'regenerable AI tool cache, telemetry, or temporary data; memories, plans and skills are excluded'
    });
  }

  for (const appName of ['Claude', 'Codex']) {
    const base = path.join(HOME, 'Library', 'Application Support', appName);
    const appRunning = ctx.processTable.has(appName.toLowerCase());
    for (const leaf of AI_CHROMIUM_CACHE_BASENAMES) {
      await addPath(ctx, 'ai-clutter', `${appName} ${path.basename(leaf)}`, path.join(base, leaf), {
        preselected: !appRunning,
        review: appRunning ? 'running-ai-app-cache' : 'preselected-ai-app-cache',
        reason: appRunning ? 'AI desktop app appears to be running; cache is skipped by default' : 'regenerable Chromium/Electron cache'
      });
    }
  }

  const geminiBase = path.join(HOME, '.gemini', 'antigravity-browser-profile');
  const geminiLeaves = [
    path.join('Default', 'Cache'), path.join('Default', 'Code Cache'), path.join('Default', 'GPUCache'),
    path.join('Default', 'DawnGraphiteCache'), path.join('Default', 'DawnWebGPUCache'),
    path.join('Default', 'Service Worker', 'CacheStorage'), 'GraphiteDawnCache', 'component_crx_cache', 'extensions_crx_cache'
  ];
  for (const leaf of geminiLeaves) {
    await addPath(ctx, 'ai-clutter', 'Gemini browser-profile cache', path.join(geminiBase, leaf), {
      preselected: true,
      review: 'preselected-ai-app-cache',
      reason: 'regenerable Chromium profile cache'
    });
  }
}

async function scanOldToolVersions(ctx, group, versionsDir, currentLink) {
  const dir = resolvePath(versionsDir);
  const entries = await listDir(dir);
  if (entries.length < 2) return;
  let currentTarget = null;
  try {
    currentTarget = path.resolve(path.dirname(currentLink), await fs.readlink(currentLink));
  } catch {}
  const compareVersionNames = (a, b) => {
    const left = a.split(/[.\-_+]/).map((part) => (/^\d+$/.test(part) ? Number(part) : part));
    const right = b.split(/[.\-_+]/).map((part) => (/^\d+$/.test(part) ? Number(part) : part));
    for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
      const x = left[index] ?? 0;
      const y = right[index] ?? 0;
      if (x === y) continue;
      if (typeof x === 'number' && typeof y === 'number') return x - y;
      return String(x).localeCompare(String(y));
    }
    return 0;
  };
  const names = entries
    .filter((entry) => entry.isDirectory() || entry.isFile())
    .map((entry) => entry.name)
    .filter((name) => /^v?\d+(?:\.\d+)+/.test(name))
    .sort(compareVersionNames);
  if (names.length < 2) return;
  const latest = names[names.length - 1];
  for (const name of names) {
    const target = path.join(dir, name);
    const isCurrent = name === latest || (currentTarget && path.resolve(target) === currentTarget);
    if (isCurrent) continue;
    await addPath(ctx, 'ai-clutter', group, target, {
      preselected: true,
      review: 'preselected-ai-old-version',
      reason: `superseded command-line tool build; current candidate is ${latest}`,
      currentLink,
      versionsDir: dir,
      versionName: name
    });
  }
}

/**
 * Walk user-visible files with symlink, hidden-directory, dependency, and budget guards.
 *
 * Large-file, duplicate, image, and AI-session scanners call this shared walker;
 * it invokes {@link addPath} indirectly through each scanner's callback rather than
 * mutating cleanup state itself.
 *
 * @param {string} root - Directory to traverse.
 * @param {object} options - Exclusion and file-budget settings.
 * @param {(target:string, stat:import('node:fs').Stats)=>Promise<void>} onFile - Per-file callback.
 * @returns {Promise<object>} Walk statistics including truncation and permission errors.
 */
async function walkFiles(root, options, onFile) {
  const result = { files: 0, truncated: false, errors: [] };
  const maxFiles = options.maxFiles || 50000;
  const excludeNames = options.excludeNames || DEFAULT_SCAN_EXCLUDES;
  const stack = [resolvePath(root)];
  while (stack.length) {
    if (result.files >= maxFiles) {
      result.truncated = true;
      break;
    }
    const dir = stack.pop();
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch (error) {
      result.errors.push({ path: dir, error: error.code || String(error) });
      continue;
    }
    for (const entry of entries) {
      if (result.files >= maxFiles) {
        result.truncated = true;
        break;
      }
      const target = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (/\.(photoslibrary|photolibrary|musiclibrary|imovielibrary|vlibrary|aplibrary|migratedaplibrary|app|framework|bundle)$/i.test(entry.name)) continue;
        if (excludeNames.has(entry.name) || (options.skipHiddenDirs !== false && entry.name.startsWith('.'))) continue;
        stack.push(target);
      } else if (entry.isFile()) {
        result.files += 1;
        let st;
        try {
          st = await fs.stat(target);
        } catch (error) {
          result.errors.push({ path: target, error: error.code || String(error) });
          continue;
        }
        await onFile(target, st);
      }
    }
  }
  return result;
}

async function scanAiSessions(ctx) {
  const sessionRoots = [
    ['Claude Code sessions', path.join(HOME, '.claude', 'projects'), 30],
    ['Codex sessions', path.join(HOME, '.codex', 'sessions'), 30],
    ['Codex archived sessions', path.join(HOME, '.codex', 'archived_sessions'), 30],
    ['OpenCode sessions', path.join(HOME, '.local', 'share', 'opencode', 'storage'), 30]
  ];
  const cutoff = Date.now();
  for (const [group, root, days] of sessionRoots) {
    if (!(await exists(root))) continue;
    await walkFiles(root, { maxFiles: 5000, excludeNames: new Set(), skipHiddenDirs: false }, async (target, st) => {
      const ageDays = (cutoff - st.mtimeMs) / DAY;
      if (ageDays >= days && st.size > 0) {
        ctx.items.push(itemFor('ai-clutter', group, target, st.size, {
          kind: 'file',
          mtimeMs: st.mtimeMs,
          review: 'manual-ai-session',
          reason: `session data older than ${days} days; never auto-selected`
        }));
      }
    });
  }

  for (const [group, root] of [
    ['Claude file history', path.join(HOME, '.claude', 'file-history')],
    ['Claude session environment', path.join(HOME, '.claude', 'session-env')],
    ['Codex generated images', path.join(HOME, '.codex', 'generated_images')],
    ['Codex visualizations', path.join(HOME, '.codex', 'visualizations')],
    ['Codex chat history', path.join(HOME, '.config', 'chat-history', 'codex')],
    ['Claude Code chat history', path.join(HOME, '.config', 'chat-history', 'claude-code')]
  ]) {
    await addChildren(ctx, 'ai-clutter', group, root, {
      review: 'manual-ai-artifact',
      reason: 'AI conversation artifact or generated file; verify reuse value before removal'
    });
  }

  for (const [group, root] of [
    ['Claude worktrees', path.join(HOME, '.claude', 'worktrees')],
    ['Codex worktrees', path.join(HOME, '.codex', 'worktrees')]
  ]) {
    await addChildren(ctx, 'ai-clutter', group, root, {
      review: 'manual-ai-worktree',
      reason: 'agent worktree; verify unique commits and merge state before removal'
    });
  }
}

async function scanAiClutter(ctx) {
  await scanAiExact(ctx);
  await scanOldToolVersions(ctx, 'Claude Code old versions', path.join(HOME, '.local', 'share', 'claude', 'versions'), path.join(HOME, '.local', 'bin', 'claude'));
  await scanOldToolVersions(ctx, 'Cursor Agent old versions', path.join(HOME, '.local', 'share', 'cursor-agent', 'versions'), path.join(HOME, '.local', 'bin', 'cursor-agent'));
  await scanAiSessions(ctx);
}

async function scanMailAttachments(ctx) {
  const mailDownloads = path.join(HOME, 'Library', 'Containers', 'com.apple.mail', 'Data', 'Library', 'Mail Downloads');
  await addChildren(ctx, 'mail-attachments', 'Mail downloaded attachments', mailDownloads, {
    review: 'manual-mail-attachment',
    reason: 'downloaded attachment may be user data; never auto-selected'
  });
}

async function scanTrashBins(ctx) {
  await addChildren(ctx, 'trash-bins', 'User Trash', TRASH_DIR, {
    action: 'permanent',
    review: 'manual-trash-empty',
    reason: 'already in Trash; cleaning is permanent and never auto-selected'
  });

  const iCloudTrash = path.join(HOME, 'Library', 'Mobile Documents', '.Trash');
  await addChildren(ctx, 'trash-bins', 'iCloud Trash', iCloudTrash, {
    action: 'permanent',
    review: 'manual-trash-empty',
    reason: 'already in iCloud Trash; cleaning is permanent and never auto-selected'
  });

  for (const volume of await listDir(VOLUMES_DIR)) {
    const trash = path.join(VOLUMES_DIR, volume.name, '.Trashes', String(UID));
    await addChildren(ctx, 'trash-bins', `Volume Trash (${volume.name})`, trash, {
      action: 'permanent',
      review: 'manual-trash-empty',
      reason: 'already in volume Trash; cleaning is permanent and never auto-selected'
    });
  }
}

async function scanLargeFiles(ctx) {
  const threshold = ctx.minLargeBytes;
  const scan = await walkFiles(ctx.root, { maxFiles: ctx.maxFiles }, async (target, st) => {
    if (st.size >= threshold) {
      ctx.items.push(itemFor('large-files', 'Large Files', target, st.size, {
        kind: 'file',
        mtimeMs: st.mtimeMs,
        review: 'manual-large-file',
        reason: `file is at least ${formatBytes(threshold)}; never auto-selected`
      }));
    }
  });
  if (scan.truncated) ctx.warnings.push(`large-files scan truncated at ${scan.files} files`);
}

async function hashFile(target) {
  const hash = crypto.createHash('sha256');
  await new Promise((resolve, reject) => {
    const stream = fsSync.createReadStream(target);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', resolve);
  });
  return hash.digest('hex');
}

async function scanDuplicates(ctx) {
  const bySize = new Map();
  const scan = await walkFiles(ctx.root, { maxFiles: ctx.maxFiles }, async (target, st) => {
    if (st.size < ctx.minDuplicateBytes) return;
    if (!bySize.has(st.size)) bySize.set(st.size, []);
    bySize.get(st.size).push({ path: target, stat: st });
  });
  if (scan.truncated) ctx.warnings.push(`duplicates scan truncated at ${scan.files} files`);

  let hashed = 0;
  for (const [size, files] of bySize) {
    if (files.length < 2) continue;
    const byHash = new Map();
    for (const file of files) {
      if (hashed >= ctx.maxHashFiles) break;
      hashed += 1;
      try {
        const digest = await hashFile(file.path);
        if (!byHash.has(digest)) byHash.set(digest, []);
        byHash.get(digest).push(file);
      } catch {}
    }
    for (const [digest, duplicates] of byHash) {
      if (duplicates.length < 2) continue;
      duplicates.sort((a, b) => a.path.length - b.path.length || a.path.localeCompare(b.path));
      const keeper = duplicates[0];
      for (const duplicate of duplicates.slice(1)) {
        ctx.items.push(itemFor('duplicates', 'Duplicate Files', duplicate.path, size, {
          kind: 'file',
          mtimeMs: duplicate.stat.mtimeMs,
          review: 'manual-duplicate',
          reason: `same SHA-256 as keeper ${keeper.path}; never auto-selected`,
          duplicateOf: keeper.path,
          sha256: digest
        }));
      }
    }
  }
  if (hashed >= ctx.maxHashFiles) ctx.warnings.push(`duplicate hashing stopped at ${ctx.maxHashFiles} files`);
}

function hammingDistanceHex(a, b) {
  let distance = 0;
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i += 1) {
    const diff = parseInt(a[i], 16) ^ parseInt(b[i], 16);
    distance += diff.toString(2).split('').filter((bit) => bit === '1').length;
  }
  return distance + Math.abs(a.length - b.length) * 4;
}

function parseBmp8x8(buffer) {
  if (buffer.length < 54 || buffer.toString('ascii', 0, 2) !== 'BM') return null;
  const dataOffset = buffer.readUInt32LE(10);
  const width = buffer.readInt32LE(18);
  const heightRaw = buffer.readInt32LE(22);
  const bpp = buffer.readUInt16LE(28);
  const compression = buffer.readUInt32LE(30);
  if (width !== 8 || Math.abs(heightRaw) !== 8 || compression !== 0 || ![24, 32].includes(bpp)) return null;
  const bytesPerPixel = bpp / 8;
  const rowSize = Math.floor((bpp * width + 31) / 32) * 4;
  const values = [];
  for (let y = 0; y < 8; y += 1) {
    const sourceY = heightRaw > 0 ? 7 - y : y;
    for (let x = 0; x < 8; x += 1) {
      const offset = dataOffset + sourceY * rowSize + x * bytesPerPixel;
      if (offset + 2 >= buffer.length) return null;
      const blue = buffer[offset];
      const green = buffer[offset + 1];
      const red = buffer[offset + 2];
      values.push(Math.round((red * 299 + green * 587 + blue * 114) / 1000));
    }
  }
  const average = values.reduce((sum, value) => sum + value, 0) / values.length;
  let bits = 0n;
  for (const value of values) {
    bits = (bits << 1n) | (value >= average ? 1n : 0n);
  }
  return bits.toString(16).padStart(16, '0');
}

async function perceptualImageHash(target) {
  const tmp = path.join(os.tmpdir(), `cmm-image-${process.pid}-${sha1(target)}.bmp`);
  try {
    await execFileAsync('/usr/bin/sips', ['-s', 'format', 'bmp', '-z', '8', '8', target, '--out', tmp], { maxBuffer: MIB });
    const bmp = await fs.readFile(tmp);
    return parseBmp8x8(bmp);
  } catch {
    return null;
  } finally {
    await fs.rm(tmp, { force: true }).catch(() => {});
  }
}

async function scanSimilarImages(ctx) {
  const extensions = new Set(['.jpg', '.jpeg', '.png', '.gif', '.heic', '.heif', '.webp', '.tif', '.tiff', '.bmp']);
  const images = [];
  const scan = await walkFiles(ctx.root, { maxFiles: ctx.maxFiles }, async (target, st) => {
    if (st.size >= 100 * 1024 && extensions.has(path.extname(target).toLowerCase()) && images.length < ctx.maxImageFiles) {
      images.push({ path: target, stat: st });
    }
  });
  if (scan.truncated) ctx.warnings.push(`similar-images scan truncated at ${scan.files} files`);

  const hashed = [];
  for (const image of images) {
    const hash = await perceptualImageHash(image.path);
    if (hash) hashed.push({ ...image, hash });
  }

  const parent = new Map(hashed.map((_, index) => [index, index]));
  function find(x) {
    while (parent.get(x) !== x) {
      parent.set(x, parent.get(parent.get(x)));
      x = parent.get(x);
    }
    return x;
  }
  function union(a, b) {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent.set(rb, ra);
  }
  for (let i = 0; i < hashed.length; i += 1) {
    for (let j = i + 1; j < hashed.length; j += 1) {
      if (hammingDistanceHex(hashed[i].hash, hashed[j].hash) <= 6) union(i, j);
    }
  }
  const groups = new Map();
  hashed.forEach((image, index) => {
    const root = find(index);
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root).push(image);
  });
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    group.sort((a, b) => b.stat.size - a.stat.size);
    const best = group[0];
    for (const image of group.slice(1)) {
      ctx.items.push(itemFor('similar-images', 'Similar Images', image.path, image.stat.size, {
        kind: 'file',
        mtimeMs: image.stat.mtimeMs,
        review: 'manual-similar-image',
        reason: `perceptually similar to ${best.path} (8×8 average hash distance ≤ 6); never auto-selected`,
        similarTo: best.path,
        perceptualHash: image.hash
      }));
    }
  }
}

async function scanMoleClean(ctx) {
  const installerExtensions = new Set(['.dmg', '.pkg', '.iso']);
  const cutoff = Date.now() - 14 * DAY;
  for (const folder of [path.join(HOME, 'Downloads'), path.join(HOME, 'Desktop')]) {
    for (const entry of await listDir(folder)) {
      if (!entry.isFile() || !installerExtensions.has(path.extname(entry.name).toLowerCase())) continue;
      const target = path.join(folder, entry.name);
      try {
        const st = await fs.stat(target);
        if (st.mtimeMs <= cutoff) {
          ctx.items.push(itemFor('mole-clean', 'Old Installers', target, st.size, {
            kind: 'file',
            mtimeMs: st.mtimeMs,
            review: 'manual-old-installer',
            reason: 'installer left in Downloads or Desktop for over two weeks; never auto-selected'
          }));
        }
      } catch {}
    }
  }

  const buildNames = new Set(['build', 'dist', 'target', '.build', '.next', 'DerivedData', '__pycache__', 'coverage']);
  const artifacts = [];
  const stack = [ctx.root];
  let visited = 0;
  while (stack.length && artifacts.length < 200 && visited < 20000) {
    const dir = stack.pop();
    visited += 1;
    for (const entry of await listDir(dir)) {
      const target = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (!entry.isDirectory()) continue;
      if (buildNames.has(entry.name)) {
        artifacts.push(target);
      } else if (!/\.(photoslibrary|photolibrary|musiclibrary|imovielibrary|vlibrary|aplibrary|migratedaplibrary|app|framework|bundle)$/i.test(entry.name)
        && !DEFAULT_SCAN_EXCLUDES.has(entry.name)
        && !(entry.name.startsWith('.') && entry.name !== '.build')) {
        stack.push(target);
      }
    }
  }
  for (const target of artifacts) {
    await addPath(ctx, 'mole-clean', 'Generated project output', target, {
      review: 'manual-project-output',
      reason: 'generated output can usually be rebuilt; dependency folders are intentionally not offered'
    });
  }

  await addChildren(ctx, 'mole-clean', 'Aerial wallpaper videos', path.join(HOME, 'Library', 'Application Support', 'com.apple.wallpaper', 'aerials', 'videos'), {
    review: 'manual-wallpaper-download',
    reason: 'large re-downloadable aerial wallpaper video; network cost makes it manual-review only'
  });
  await addChildren(ctx, 'mole-clean', 'Wallpaper render cache', path.join(HOME, 'Library', 'Containers', 'com.apple.wallpaper.agent', 'Data', 'Library', 'Caches', 'com.apple.wallpaper.caches'), {
    preselected: true,
    review: 'preselected-wallpaper-cache',
    reason: 'regenerable wallpaper render cache'
  });

  try {
    const { stdout } = await execFileAsync('/usr/bin/tmutil', ['listlocalsnapshots', '/'], { maxBuffer: MIB });
    const snapshots = stdout.split('\n').map((line) => line.trim()).filter((line) => line.startsWith('com.apple.TimeMachine.'));
    for (const snapshot of snapshots) {
      ctx.items.push(itemFor('mole-clean', 'Local Time Machine snapshots', snapshot, 0, {
        kind: 'snapshot',
        action: 'command',
        review: 'manual-local-snapshot',
        reason: 'local APFS snapshot is purgeable system data; use maintenance purgeable after review'
      }));
    }
  } catch {}

  for (const entry of await listDir(APPLICATIONS_DIR)) {
    if (!entry.name.startsWith('Install macOS')) continue;
    await addPath(ctx, 'mole-clean', 'Old macOS installers', path.join(APPLICATIONS_DIR, entry.name), {
      requiresAdmin: true,
      review: 'manual-macos-installer',
      reason: 'large installer application; never auto-selected'
    });
  }
}

/**
 * Build the read-only scan report consumed by review and cleanup.
 *
 * @param {object} options - Parsed CLI scan options.
 * @returns {Promise<object>} Versioned JSON report with category summaries and item rows.
 */
async function makeReport(options) {
  const categories = parseCategories(options.categories);
  const ctx = {
    root: resolvePath(options.root || HOME),
    categories,
    minLargeBytes: numberOption(options['min-large-mb'], 100) * MIB,
    minDuplicateBytes: numberOption(options['min-duplicate-mb'], 1) * MIB,
    maxFiles: numberOption(options['max-files'], 50000),
    maxHashFiles: numberOption(options['max-hash-files'], 2000),
    maxImageFiles: numberOption(options['max-image-files'], 250),
    processTable: await readProcessTable(),
    sizeState: { seen: new Set(), errors: [] },
    items: [],
    warnings: []
  };

  if (categories.includes('system-junk')) await scanSystemJunk(ctx);
  if (categories.includes('ai-clutter')) await scanAiClutter(ctx);
  if (categories.includes('mail-attachments')) await scanMailAttachments(ctx);
  if (categories.includes('trash-bins')) await scanTrashBins(ctx);
  if (categories.includes('large-files')) await scanLargeFiles(ctx);
  if (categories.includes('duplicates')) await scanDuplicates(ctx);
  if (categories.includes('similar-images')) await scanSimilarImages(ctx);
  if (categories.includes('mole-clean')) await scanMoleClean(ctx);

  const deduped = new Map();
  const analysisCategories = new Set(['large-files', 'duplicates', 'similar-images']);
  for (const item of ctx.items) {
    // A path can be discovered by both broad cache scanning and a tool-specific scanner.
    // Keep one actionable row and merge risk flags conservatively so cleanup never processes it twice.
    const key = analysisCategories.has(item.category) ? `${item.category}\0${item.path}` : item.path;
    const existing = deduped.get(key);
    if (!existing) {
      deduped.set(key, item);
      continue;
    }
    const mergedPreselected = existing.preselected && item.preselected;
    const mergedRequiresAdmin = existing.requiresAdmin || item.requiresAdmin;
    const mergedAction = item.action === 'permanent' || existing.action === 'permanent' ? 'permanent' : existing.action;
    const specificity = (category) => (category === 'ai-clutter' ? 2 : 1);
    const preferred = specificity(item.category) > specificity(existing.category) ? item : existing;
    const other = preferred === item ? existing : item;
    preferred.alsoCategories = [...new Set([...(preferred.alsoCategories || []), other.category, ...(other.alsoCategories || [])])];
    preferred.preselected = mergedPreselected;
    preferred.requiresAdmin = mergedRequiresAdmin;
    preferred.action = mergedAction;
    if (!preferred.size && other.size) preferred.size = other.size;
    deduped.set(key, preferred);
  }
  const items = [...deduped.values()].sort((a, b) => b.size - a.size || a.path.localeCompare(b.path));
  const byCategory = {};
  for (const item of items) {
    if (!byCategory[item.category]) byCategory[item.category] = { count: 0, bytes: 0, preselectedCount: 0, preselectedBytes: 0 };
    byCategory[item.category].count += 1;
    byCategory[item.category].bytes += item.size;
    if (item.preselected) {
      byCategory[item.category].preselectedCount += 1;
      byCategory[item.category].preselectedBytes += item.size;
    }
  }
  return {
    version: VERSION,
    createdAt: new Date().toISOString(),
    home: HOME,
    root: ctx.root,
    categories,
    summary: {
      count: items.length,
      bytes: items.reduce((sum, item) => sum + item.size, 0),
      preselectedCount: items.filter((item) => item.preselected).length,
      preselectedBytes: items.filter((item) => item.preselected).reduce((sum, item) => sum + item.size, 0),
      byCategory
    },
    warnings: ctx.warnings,
    scanErrors: ctx.sizeState.errors.slice(0, 200),
    items
  };
}

function protectedReason(target) {
  const resolved = path.resolve(target);
  if (PROTECTED_EXACT.has(resolved)) return `protected exact path: ${resolved}`;
  if (resolved === path.parse(resolved).root) return 'filesystem root';
  if (resolved.startsWith('/System/') || resolved.startsWith('/private/etc/') || resolved.startsWith('/usr/') || resolved.startsWith('/bin/') || resolved.startsWith('/sbin/')) return 'system-owned path';
  if (resolved.includes('.app/Contents/') && !path.basename(resolved).startsWith('Install macOS')) return 'application bundle content';
  if (/\.(photoslibrary|photolibrary|musiclibrary|imovielibrary|vlibrary|aplibrary|migratedaplibrary)\//i.test(`${resolved}/`)) return 'media library package content';
  return null;
}

async function verifyItemFresh(item) {
  let st;
  try {
    st = await fs.lstat(item.path);
  } catch {
    return 'path no longer exists';
  }
  if (item.kind === 'file' && st.isFile()) {
    if (st.size !== item.size) return `file size changed since scan (${item.size} -> ${st.size})`;
    if (Math.abs(st.mtimeMs - item.mtimeMs) > 2) return 'file modification time changed since scan';
  }
  if (item.kind === 'directory') {
    if (!st.isDirectory()) return 'path kind changed since scan';
    const currentSize = await sizeOf(item.path, { seen: new Set(), errors: [] });
    if (currentSize !== item.size) return `directory size changed since scan (${item.size} -> ${currentSize})`;
  }
  if (item.review === 'preselected-ai-old-version' && item.currentLink) {
    try {
      const currentTarget = path.resolve(path.dirname(item.currentLink), await fs.readlink(item.currentLink));
      if (path.resolve(item.path) === currentTarget) return 'tool version became the current symlink target after scan';
    } catch {
      return 'tool current-version symlink is unreadable after scan';
    }
  }
  return null;
}

async function uniqueTrashDestination(target) {
  await fs.mkdir(TRASH_DIR, { recursive: true, mode: 0o700 });
  const base = path.basename(target);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const ext = path.extname(base);
  const stem = ext ? base.slice(0, -ext.length) : base;
  let candidate = path.join(TRASH_DIR, `${base}.cmm-${stamp}`);
  for (let index = 2; await exists(candidate); index += 1) {
    candidate = path.join(TRASH_DIR, `${stem} ${stamp}-${index}${ext}`);
  }
  return candidate;
}

/**
 * Execute or dry-run cleanup from a previously generated scan report.
 *
 * This is the destructive boundary of the skill: it revalidates every row,
 * moves ordinary rows to Trash, and permanently touches only explicit Trash rows.
 *
 * @param {object} options - Parsed CLI clean options.
 * @returns {Promise<object>} Cleanup manifest with moved, skipped, deleted, and error rows.
 */
async function cleanReport(options) {
  const reportPath = resolvePath(options.report || options._[0] || '');
  if (!reportPath || reportPath === '.') throw new Error('clean requires --report /path/to/report.json');
  const report = JSON.parse(await fs.readFile(reportPath, 'utf8'));
  if (report.version !== VERSION) throw new Error(`unsupported report version ${report.version}`);
  if (!Array.isArray(report.items) || report.items.some((item) => !item || typeof item.path !== 'string' || typeof item.category !== 'string')) {
    throw new Error('report items are malformed; rescan instead of editing the report');
  }
  const createdAtMs = Date.parse(report.createdAt);
  if (!Number.isFinite(createdAtMs)) throw new Error('report createdAt is invalid; rescan');
  const ageMs = Date.now() - createdAtMs;
  if (ageMs > 60 * 60 * 1000 && !boolOption(options['allow-stale'])) {
    throw new Error('report is older than 60 minutes; rescan or pass --allow-stale');
  }

  const categories = parseCategories(options.categories, ALL_CATEGORIES);
  const includeManual = boolOption(options['include-manual']);
  const includeTrash = boolOption(options['include-trash']);
  const permanent = boolOption(options.permanent);
  const selectedRows = report.items.filter((item) => {
    if (!categories.includes(item.category)) return false;
    if (item.requiresAdmin) return false;
    if (item.action === 'command') return false;
    if (item.category === 'trash-bins') return includeTrash;
    return item.preselected || includeManual;
  });
  const selectedByPath = new Map();
  for (const item of selectedRows) {
    // Analytical categories may intentionally overlap; deletion still processes each path once.
    if (!selectedByPath.has(item.path)) selectedByPath.set(item.path, item);
  }
  const deduped = [...selectedByPath.values()];

  const result = {
    version: VERSION,
    startedAt: new Date().toISOString(),
    report: reportPath,
    dryRun: !boolOption(options.yes),
    moved: [],
    permanentlyDeleted: [],
    skipped: [],
    errors: []
  };

  // Rows nested inside another selected directory are already covered by that directory's move;
  // processing them after the parent move would fail with ENOENT and produce misleading errors.
  const directoryRows = deduped.filter((item) => item.kind === 'directory');
  const selected = [];
  for (const item of deduped) {
    const covering = directoryRows.find((dir) => dir.path !== item.path && item.path.startsWith(`${dir.path}/`));
    if (covering) {
      result.skipped.push({ item, reason: `covered by selected directory ${covering.path}` });
    } else {
      selected.push(item);
    }
  }

  for (const item of selected) {
    const guard = protectedReason(item.path);
    if (guard) {
      result.skipped.push({ item, reason: guard });
      continue;
    }
    const stale = await verifyItemFresh(item);
    if (stale && !boolOption(options['allow-changed'])) {
      result.skipped.push({ item, reason: stale });
      continue;
    }
    if (!boolOption(options.yes)) {
      result.moved.push({ item, destination: null, dryRun: true });
      continue;
    }
    try {
      if (item.action === 'permanent' || permanent) {
        await fs.rm(item.path, { recursive: true, force: true });
        result.permanentlyDeleted.push({ item });
      } else {
        const destination = await uniqueTrashDestination(item.path);
        await fs.rename(item.path, destination);
        result.moved.push({ item, destination });
      }
    } catch (error) {
      result.errors.push({ item, error: error.code || error.message || String(error) });
    }
  }

  result.finishedAt = new Date().toISOString();
  result.summary = {
    selected: selected.length,
    moved: result.moved.length,
    permanentlyDeleted: result.permanentlyDeleted.length,
    skipped: result.skipped.length,
    errors: result.errors.length,
    bytesSelected: selected.reduce((sum, item) => sum + item.size, 0),
    bytesMoved: result.moved.reduce((sum, entry) => sum + entry.item.size, 0),
    bytesPermanentlyDeleted: result.permanentlyDeleted.reduce((sum, entry) => sum + entry.item.size, 0)
  };

  result.manifestPath = null;
  if (boolOption(options.yes)) {
    await fs.mkdir(path.join(STATE_DIR, 'manifests'), { recursive: true, mode: 0o700 });
    const manifestPath = path.join(STATE_DIR, 'manifests', `clean-${nowId()}.json`);
    result.manifestPath = manifestPath;
    await fs.writeFile(manifestPath, JSON.stringify(result, null, 2), { mode: 0o600 });
  }
  return result;
}

async function runCommand(command, args, { sudo = false } = {}) {
  const executable = sudo ? '/usr/bin/sudo' : command;
  const finalArgs = sudo ? ['-n', command, ...args] : args;
  return execFileAsync(executable, finalArgs, { maxBuffer: 4 * MIB });
}

async function flushDns() {
  const attempts = [];
  let lastError = null;
  for (const sudo of [false, true]) {
    try {
      await runCommand('/usr/bin/dscacheutil', ['-flushcache'], { sudo });
      await runCommand('/usr/bin/killall', ['-HUP', 'mDNSResponder'], { sudo });
      attempts.push({ command: 'dscacheutil -flushcache', sudo, ok: true });
      attempts.push({ command: 'killall -HUP mDNSResponder', sudo, ok: true });
      return { ok: true, attempts };
    } catch (error) {
      lastError = error.stderr || error.message || String(error);
      attempts.push({ command: 'dscacheutil/killall mDNSResponder', sudo, ok: false, error: lastError });
    }
  }
  return { ok: false, attempts, error: lastError };
}

async function parseAvailBytes() {
  const { stdout } = await execFileAsync('/bin/df', ['-k', '/']);
  const lines = stdout.trim().split('\n');
  const fields = lines[lines.length - 1].trim().split(/\s+/);
  return Number(fields[3]) * 1024;
}

/**
 * Run bounded purgeable-space maintenance and measure available bytes before/after.
 *
 * Triggered only by an explicit maintenance command; it thins local snapshots when
 * permitted and never intentionally fills the disk.
 *
 * @param {object} options - Parsed maintenance options.
 * @returns {Promise<object>} Maintenance result with snapshot, pressure, and space measurements.
 */
async function freePurgeable(options) {
  const availableBefore = await parseAvailBytes();
  const result = { ok: true, snapshots: null, pressure: null, warnings: [], availableBytesBefore: availableBefore };
  try {
    const list = await execFileAsync('/usr/bin/tmutil', ['listlocalsnapshots', '/'], { maxBuffer: MIB });
    const snapshots = list.stdout.split('\n').filter((line) => line.trim().startsWith('com.apple.TimeMachine.'));
    result.snapshots = { count: snapshots.length, names: snapshots.map((line) => line.trim()) };
    if (snapshots.length) {
      const bytes = numberOption(options['thin-bytes'], 2 * 1024 * MIB);
      try {
        await runCommand('/usr/bin/tmutil', ['thinlocalsnapshots', '/', String(Math.floor(bytes)), '4']);
        result.snapshots.thinned = true;
      } catch {
        try {
          await runCommand('/usr/bin/tmutil', ['thinlocalsnapshots', '/', String(Math.floor(bytes)), '4'], { sudo: true });
          result.snapshots.thinned = true;
          result.snapshots.sudo = true;
        } catch (error) {
          result.snapshots.thinned = false;
          result.snapshots.error = error.stderr || error.message || String(error);
          result.warnings.push('local snapshots could not be thinned without administrator approval');
        }
      }
    }
  } catch (error) {
    result.snapshots = { error: error.stderr || error.message || String(error) };
  }

  const maxWrite = numberOption(options['max-write-mib'], 256) * MIB;
  const reserve = numberOption(options['reserve-gib'], 5) * 1024 * MIB;
  const writeBytes = Math.max(0, Math.min(maxWrite, availableBefore - reserve));
  if (writeBytes >= 16 * MIB) {
    const pressurePath = path.join(STATE_DIR, `.purgeable-pressure-${process.pid}`);
    await fs.mkdir(STATE_DIR, { recursive: true, mode: 0o700 });
    const handle = await fs.open(pressurePath, 'w');
    // Incompressible data prevents APFS compression from trivially absorbing the pressure write.
    const chunk = crypto.randomBytes(4 * MIB);
    let written = 0;
    try {
      while (written < writeBytes) {
        const amount = Math.min(chunk.length, writeBytes - written);
        await handle.write(chunk, 0, amount);
        written += amount;
      }
      await handle.sync();
    } finally {
      await handle.close();
      await fs.rm(pressurePath, { force: true });
    }
    result.pressure = { attemptedBytes: writeBytes, writtenBytes: written, removed: true };
  } else {
    result.pressure = { attemptedBytes: 0, skipped: `not enough free space after reserve (${formatBytes(availableBefore)} available)` };
  }
  result.availableBytesAfter = await parseAvailBytes();
  result.netAvailableBytesChange = result.availableBytesAfter - availableBefore;
  return result;
}

async function maintenance(options) {
  const kind = options._[0];
  if (!boolOption(options.yes)) {
    return { dryRun: true, kind, message: 'pass --yes to run maintenance; no system change was made' };
  }
  if (kind === 'flush-dns') return flushDns();
  if (kind === 'purgeable') return freePurgeable(options);
  throw new Error('maintenance kind must be flush-dns or purgeable');
}

function printHumanReport(report) {
  console.log(`clean-my-mac scan ${report.createdAt}`);
  console.log(`root: ${report.root}`);
  console.log(`items: ${report.summary.count} (${formatBytes(report.summary.bytes)})`);
  console.log(`preselected: ${report.summary.preselectedCount} (${formatBytes(report.summary.preselectedBytes)})`);
  for (const [category, summary] of Object.entries(report.summary.byCategory)) {
    console.log(`  ${category}: ${summary.count} items, ${formatBytes(summary.bytes)}; preselected ${summary.preselectedCount}, ${formatBytes(summary.preselectedBytes)}`);
  }
  if (report.warnings.length) {
    console.log('warnings:');
    for (const warning of report.warnings) console.log(`  - ${warning}`);
  }
}

async function writeJsonOutput(data, output) {
  const json = JSON.stringify(data, null, 2);
  if (output) {
    const target = resolvePath(output);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, `${json}\n`, { mode: 0o600 });
    console.log(target);
  } else {
    console.log(json);
  }
}

function usage() {
  return `clean-my-mac — reverse-engineered macOS cleanup scanner

Usage:
  node scripts/clean-my-mac.mjs scan [path] [--categories all|system-junk,ai-clutter,...] [--root ~/] [--output report.json] [--human]
  node scripts/clean-my-mac.mjs clean --report report.json [--yes] [--include-manual] [--include-trash] [--categories system-junk,ai-clutter]
  node scripts/clean-my-mac.mjs maintenance flush-dns [--yes]
  node scripts/clean-my-mac.mjs maintenance purgeable [--yes] [--max-write-mib 256]

  The scan path may be passed positionally or as --root. flush-dns/purgeable also work as bare commands.

Defaults:
  scan is read-only. clean without --yes is a dry run. Without --include-manual only preselected caches/logs/temp files are selected.
  Manual-review rows include large files, duplicates, similar images, mail attachments, Trash, old installers, backups, sessions and worktrees.
  Trash moves are recoverable. Rows already inside Trash are permanent and require both --yes and --include-trash.
`;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  let command = args._.shift();
  try {
    if (!command || command === 'help' || boolOption(args.help)) {
      console.log(usage());
      return;
    }
    // Bare maintenance kinds mirror the slash-command argument hint (`flush-dns` / `purgeable`).
    if (command === 'flush-dns' || command === 'purgeable') {
      args._ = [command, ...args._];
      command = 'maintenance';
    }
    if (command === 'scan') {
      // A positional path mirrors the `[path]` argument hint; it must agree with --root when both are given.
      const [positionalRoot, ...extra] = args._;
      if (extra.length) throw new Error(`unexpected scan arguments: ${extra.join(' ')}`);
      if (positionalRoot) {
        if (args.root && resolvePath(args.root) !== resolvePath(positionalRoot)) {
          throw new Error('conflicting scan roots: pass either a positional path or --root, not both');
        }
        args.root = args.root || positionalRoot;
      }
      if (args.root && !(await exists(resolvePath(args.root)))) {
        throw new Error(`scan root does not exist: ${resolvePath(args.root)}`);
      }
      const report = await makeReport(args);
      if (boolOption(args.human)) printHumanReport(report);
      await writeJsonOutput(report, args.output || args.out);
      return;
    }
    if (command === 'clean') {
      if (args._.length) throw new Error(`unexpected clean arguments: ${args._.join(' ')}`);
      const result = await cleanReport(args);
      await writeJsonOutput(result, args.output || args.out);
      return;
    }
    if (command === 'maintenance') {
      const result = await maintenance(args);
      await writeJsonOutput(result, args.output || args.out);
      return;
    }
    throw new Error(`unknown command: ${command}`);
  } catch (error) {
    console.error(`clean-my-mac: ${error.message || error}`);
    process.exitCode = 64;
  }
}

await main();
