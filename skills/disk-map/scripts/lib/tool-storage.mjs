// Inventories and exact, non-forced operations for the developer storage dialog.
import fsp from 'node:fs/promises';
import path from 'node:path';
import { FLAG, subtreeDigest } from './scanner.mjs';
import { openPathsUnder } from './recipes.mjs';
import { protectionReason } from './policy.mjs';
import { canonicalJson, identityOf, isInside, isSameOrInside, sha256 } from './util.mjs';
import { worktreeDependencyVerifier } from './worktree-dependencies.mjs';

const git = (ctx, dir, args, options) => ctx.exec('/usr/bin/git', ['--no-optional-locks', '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-C', dir, ...args], { timeoutMs: 30_000, ...options });
const rows = output => output.trim().split('\n').filter(Boolean);
const diskId = /^[a-f0-9]{64}$/;
const imageId = /^sha256:[a-f0-9]{64}$/;
const cacheId = /^[a-z0-9]{12,80}$/;
const same = (a, b) => canonicalJson(a) === canonicalJson(b);
const commitId = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const MAX_RESIDUE_ENTRIES = 100;
const MAX_RESIDUE_BYTES = 16_384;
const MAX_REFLOG_ENTRIES = 1_000;

/**
 * Name a known worktree store so both the map and the verified inventory can group it.
 * Git registration and current evidence determine whether a checkout can be removed.
 *
 * @example
 * worktreeTool('/Users/me/.codex/worktrees', '/Users/me');
 */
export function worktreeTool(target, home) {
  const rel = path.relative(home, target);
  for (const [regex, tool] of [
    [/(?:^|\/)\.codex\/worktrees(?:\/|$)/, 'Codex'],
    [/(?:^|\/)\.claude\/worktrees(?:\/|$)/, 'Claude Code'],
    [/(?:^|\/)\.cursor\/worktrees(?:\/|$)/, 'Cursor'],
    [/(?:^|\/)(?:\.opencode\/worktrees?|\.local\/share\/opencode\/worktree)(?:\/|$)/, 'OpenCode'],
    [/^conductor\/workspaces(?:\/|$)/i, 'Conductor'],
    [/^\.superset\/worktrees(?:\/|$)/, 'Superset'],
  ]) if (regex.test(rel)) return tool;
  return 'otherWorktrees';
}

/** Match a linked checkout to its own Git registration, including locked and detached states. */
async function worktreeInfo(ctx, dir) {
  const result = await git(ctx, dir, ['worktree', 'list', '--porcelain', '-z']);
  if (result.code !== 0) return null;
  const entries = result.stdout.split('\0\0').filter(Boolean).map(record => Object.fromEntries(record.split('\0').filter(Boolean).map(field => {
    const space = field.indexOf(' ');
    return space < 0 ? [field, true] : [field.slice(0, space), field.slice(space + 1)];
  })));
  const item = entries.slice(1).find(entry => entry.worktree === dir);
  if (!item || !commitId.test(item.HEAD)) return null;
  return { main: entries[0].worktree, head: item.HEAD, branch: item.branch ?? null, locked: 'locked' in item || 'prunable' in item };
}

/**
 * Collect a bounded list of relative Git status paths for discussing a checkout.
 * Every reported record is complete. An incomplete listing cannot authorize removal.
 *
 * @example
 * const { residue, residueTruncated } = await worktreeResidue(ctx, checkout);
 */
async function worktreeResidue(ctx, dir) {
  const status = await git(ctx, dir, ['status', '--porcelain=v1', '-z', '--no-renames', '--untracked-files=normal', '--ignored=matching', '--ignore-submodules=none'],
    { maxBuffer: 4 * MAX_RESIDUE_BYTES });
  const residue = [];
  let bytes = 0;
  let residueTruncated = status.code !== 0;
  // Stop at a complete record when the response cannot contain every path.
  for (let start = 0; start < status.stdout.length;) {
    const end = status.stdout.indexOf('\0', start);
    if (end < 0 || residue.length === MAX_RESIDUE_ENTRIES) {
      residueTruncated = true;
      break;
    }
    const record = status.stdout.slice(start, end);
    bytes += Buffer.byteLength(record) + 1;
    if (bytes > MAX_RESIDUE_BYTES || record.includes('\uFFFD')) {
      residueTruncated = true;
      break;
    }
    residue.push(record);
    start = end + 1;
  }
  return { residue, residueTruncated };
}

/**
 * Check whether removing this checkout would drop the only reflog for local commits.
 * Inspect hashes from its HEAD reflog, using retained branches, remotes and tags as anchors.
 *
 * @example
 * const { blocked } = await worktreeReflog(ctx, checkout);
 */
async function worktreeReflog(ctx, dir) {
  const result = await git(ctx, dir, ['reflog', 'show', `--max-count=${MAX_REFLOG_ENTRIES + 1}`, '--format=%H', 'HEAD']);
  const hashes = rows(result.stdout);
  if (result.code !== 0 || hashes.length > MAX_REFLOG_ENTRIES || hashes.some(hash => !commitId.test(hash))) return { blocked: 'wtUnknown' };
  if (hashes.length) {
    // Reflog tips are positive revisions. Exclude only refs that survive removing this worktree.
    const unique = [...new Set(hashes)];
    const lost = await git(ctx, dir, ['rev-list', '--max-count=1', ...unique, '--not', '--branches', '--remotes', '--tags']);
    if (lost.code !== 0) return { blocked: 'wtUnknown' };
    if (lost.stdout.trim()) return { blocked: 'wtReflog', blockDetail: { reason: 'The HEAD reflog contains a commit unreachable from any retained branch, remote or tag.' } };
  }
  return { reflog: sha256(result.stdout) };
}

/**
 * Apply the hard Git checks to a registered checkout before considering its ignored paths.
 * A passing result identifies the private Git admin directory and exact index and reflog state.
 *
 * @example
 * const gitState = await worktreeGitState(ctx, checkout, info, home);
 */
async function worktreeGitState(ctx, dir, info, home) {
  if (info.locked) return { blocked: 'wtLocked' };
  if (!info.branch) {
    const refs = await git(ctx, dir, ['for-each-ref', '--count=1', '--format=%(refname)', '--contains', info.head, 'refs/heads/', 'refs/remotes/', 'refs/tags/']);
    if (refs.code !== 0 || !refs.stdout.trim()) return { blocked: 'wtDetached' };
  }
  const [files, admin, reflogState] = await Promise.all([
    git(ctx, dir, ['ls-files', '-v', '--stage', '-z']),
    git(ctx, dir, ['rev-parse', '--path-format=absolute', '--git-dir']),
    worktreeReflog(ctx, dir),
  ]);
  if (reflogState.blocked) return reflogState;
  if ([files, admin].some(result => result.code !== 0)) return { blocked: 'wtUnknown' };
  if (/(?:^|\0)(?:[a-zS] |. 160000 )/.test(files.stdout)) return { blocked: 'wtIndex' };
  const gitDir = admin.stdout.replace(/\n$/, '');
  const realDir = await fsp.realpath(gitDir).catch(() => null);
  if (!realDir || realDir !== gitDir || !isInside(gitDir, home)) return { blocked: 'wtProtected' };
  const [markers, stat] = await Promise.all([
    fsp.readdir(gitDir).catch(() => null),
    fsp.lstat(gitDir, { bigint: true }).catch(() => null),
  ]);
  if (!markers || markers.some(name => /^(MERGE_HEAD|REBASE_HEAD|CHERRY_PICK_HEAD|REVERT_HEAD|BISECT_START|rebase-apply|rebase-merge|sequencer|index\.lock)$/.test(name))) return { blocked: 'wtInProgress' };
  if (!stat?.isDirectory() || Number(stat.uid) !== ctx.uid) return { blocked: 'wtProtected' };
  return { gitDir, identity: identityOf(stat), index: sha256(files.stdout), reflog: reflogState.reflog };
}

// Only a recognized rebuildable output can be selected without an explicit review.
const generatedPath = file => /(?:^|\/)(?:node_modules|\.next|\.turbo|\.vite|coverage|test-results|playwright-report)\/$/.test(file) ||
  /(?:^|\/)(?:[^/]+\.tsbuildinfo|\.DS_Store|\.eslintcache)$/.test(file);

/** Inspect the exact registered worktree and preserve any existing Keep or container constraints. */
async function worktreeRow(session, index, ctx) {
  const tree = session.scan.tree;
  const node = tree.nodes[index];
  if (node.removed || !(node.flags & FLAG.REPO_ROOT)) return null;
  const dir = tree.pathOf(index);
  const home = session.config.home;
  if (!isInside(dir, home) || !(await fsp.lstat(path.join(dir, '.git')).catch(() => null))?.isFile()) return null;
  const info = await worktreeInfo(ctx, dir);
  if (!info) return null;
  const stat = await fsp.lstat(dir, { bigint: true }).catch(() => null);
  if (!stat) return null;
  const identity = identityOf(stat);
  const { residue, residueTruncated } = await worktreeResidue(ctx, dir);
  const reason = protectionReason({ path: dir, kind: 'dir', flags: node.flags & (FLAG.HAS_VM_DESC | FLAG.HAS_BOUNDARY_DESC) }, session.policyCtx);
  const kept = session.policyCtx.preservedPaths().some(item => item.keep && item.path === dir);
  const protectedRoot = reason || kept || !node.complete || !stat.isDirectory() || Number(stat.uid) !== ctx.uid ||
    await fsp.realpath(dir).catch(() => null) !== dir || !isSameOrInside(info.main, home) ||
    await fsp.realpath(info.main).catch(() => null) !== info.main;
  const gitState = protectedRoot ? { blocked: 'wtProtected' } : await worktreeGitState(ctx, dir, info, home);
  let blocked = gitState.blocked ?? null;
  let blockDetail = reason ? { reason } : gitState.blockDetail;
  if (kept) blockDetail = { reason: 'Protected: this worktree is marked Keep.' };
  if (!blocked && residue.some(record => !record.startsWith('!! '))) blocked = 'wtChanges';
  if (!blocked && residueTruncated) blocked = 'wtUnknown';
  const paths = residue.filter(record => record.startsWith('!! ')).map(record => record.slice(3)).sort();
  let digest = null;
  let review;
  let selectionKey;
  if (!blocked) {
    // Include ignored content in protection checks before considering an override.
    const snapshot = await subtreeDigest(dir, { worktree: true, verifyWorktreeDependency: worktreeDependencyVerifier(paths) }).catch(error => ({
      protectedReason: error.code === 'E2BIG' ? 'The worktree has too many entries to verify.' : 'The worktree metadata could not be verified.',
    }));
    if (!snapshot.digest || snapshot.boundaryFound || snapshot.protectedFound) {
      blocked = 'wtProtected';
      blockDetail = {
        reason: snapshot.protectedReason,
        ...(snapshot.protectedPath ? { path: snapshot.protectedPath.slice(0, 1024) } : {}),
      };
    } else {
      const handles = await openPathsUnder(dir, ctx, true);
      if (!handles || handles.length) {
        blocked = 'wtInUse';
        blockDetail = { reason: handles ? 'A process has a file or working directory open in this checkout.' : 'Could not check open files; usage is unknown.' };
      } else {
        digest = snapshot.digest;
        selectionKey = sha256(canonicalJson({ dir, identity, info, gitState, paths, digest }));
        if (paths.some(file => !generatedPath(file))) {
          blocked = 'wtIgnored';
          review = { key: selectionKey, paths };
        }
      }
    }
  }
  return { type: 'worktree', digest, group: worktreeTool(dir, home), name: path.basename(dir), path: dir, nodeId: tree.idOf(index), bytes: String(node.alloc),
    identity, info, generated: blocked ? [] : paths, detail: info.branch?.replace(/^refs\/heads\//, '') ?? info.head.slice(0, 12),
    blocked, residue, residueTruncated, selectionKey, ...(review ? { review } : {}), ...(blockDetail ? { blockDetail } : {}) };
}

/**
 * Re-read one server-owned worktree target by scan node ID for planning or execution.
 *
 * @example
 * const fresh = await inspectWorktree(session, selected.nodeId);
 */
export async function inspectWorktree(session, nodeId) {
  const index = session.scan.tree.indexOf(nodeId);
  return index === undefined ? null : worktreeRow(session, index, session.recipeCtx);
}

/**
 * Share a read-only handle snapshot across a batch of inventory rows.
 * Individual execution checks use the unsnapshotted recipe context.
 *
 * @example
 * const ctx = inventoryContext(session);
 */
function inventoryContext(session) {
  const ctx = session.recipeCtx;
  const lsof = ctx.lsofPath ?? '/usr/sbin/lsof';
  let handles;
  return { ...ctx, exec: (file, args, opts) => file === lsof ? (handles ??= ctx.exec(file, args, opts)) : ctx.exec(file, args, opts) };
}

/**
 * Re-read selected worktrees for a batch of review decisions, using one process snapshot.
 * Return one row or null for each input node ID, in the caller's order.
 *
 * @example
 * const [fresh] = await inspectWorktrees(session, [selected.nodeId]);
 */
export async function inspectWorktrees(session, nodeIds) {
  const ctx = inventoryContext(session);
  const result = [];
  for (const nodeId of nodeIds) {
    const index = session.scan.tree.indexOf(nodeId);
    result.push(index === undefined ? null : await worktreeRow(session, index, ctx));
  }
  return result;
}

/** Discover linked worktrees inside the scan. Ordinary repositories and submodules have no matching registration. */
async function scanWorktrees(session) {
  const result = [];
  const tree = session.scan.tree;
  // Share a read-only handle snapshot across the inventory, never with the executor.
  const ctx = inventoryContext(session);
  for (let index = 0; index < tree.nodes.length; index++) {
    const node = tree.nodes[index];
    if (node.removed || !(node.flags & FLAG.REPO_ROOT)) continue;
    const row = await worktreeRow(session, index, ctx);
    if (row) result.push(row);
  }
  return result.sort((a, b) => a.group.localeCompare(b.group) || Number(b.bytes) - Number(a.bytes));
}

// Fixed format fields exclude environment variables, run commands and build descriptions.
const callDocker = (ctx, args) => ctx.exec(ctx.cli.docker.exe, args, { timeoutMs: 45_000 });
const docker = (ctx, engine, args) => callDocker(ctx, ['--context', engine.context, ...args]);

/** Pin the chosen Docker context to a local socket and daemon ID before inspecting any resource. */
async function localEngine(ctx) {
  if (!ctx.cli?.docker?.exe) return null;
  const selected = await callDocker(ctx, ['context', 'show']);
  const context = selected.stdout.trim();
  if (selected.code !== 0 || !/^[\w][\w.-]*$/.test(context)) return null;
  const socket = await callDocker(ctx, ['context', 'inspect', context, '--format', '{{.Endpoints.docker.Host}}']);
  const host = socket.stdout.trim();
  if (socket.code !== 0 || !host.startsWith('unix:///') || (process.env.DOCKER_HOST && !process.env.DOCKER_CONTEXT && process.env.DOCKER_HOST !== host)) return null;
  const id = await docker(ctx, { context }, ['info', '--format', '{{.ID}}']);
  return id.code === 0 && id.stdout.trim() ? { context, host, id: id.stdout.trim() } : null;
}

/** Use only the single docker-driver builder backed by the selected context's engine. */
async function localBuilder(ctx, engine) {
  const response = await docker(ctx, engine, ['buildx', 'inspect', engine.context]);
  const endpoints = [...response.stdout.matchAll(/^Endpoint:\s+(\S+)\s*$/gm)].map(match => match[1]);
  return response.code === 0 && /^Driver:\s+docker\s*$/m.test(response.stdout) &&
    endpoints.length === 1 && [engine.context, engine.host].includes(endpoints[0]);
}

/**
 * Find images or networks configured on every container, including stopped ones.
 * The Docker inventory calls this to avoid removing resources needed when a container starts again.
 *
 * @example
 * const networkReferences = await referencedDockerObjects(ctx, engine, 'networks');
 */
async function referencedDockerObjects(ctx, engine, type) {
  const list = await docker(ctx, engine, ['container', 'ls', '-aq', '--no-trunc']);
  if (list.code !== 0) return null;
  const ids = rows(list.stdout);
  if (!ids.every(id => diskId.test(id))) return null;
  const found = new Set();
  for (let start = 0; start < ids.length; start += 100) {
    const batch = ids.slice(start, start + 100);
    const format = type === 'images' ? '{{.Image}}' :
      '{{.Id}}{{range $name, $net := .NetworkSettings.Networks}}|{{$name}}={{$net.NetworkID}}{{end}}';
    const refs = await docker(ctx, engine, ['container', 'inspect', '--format', format, ...batch]);
    if (refs.code !== 0) return null;
    const lines = rows(refs.stdout);
    if (lines.length !== batch.length) return null;
    for (const [offset, line] of lines.entries()) {
      if (type === 'images') {
        if (!imageId.test(line)) return null;
        found.add(line);
      } else {
        const [container, ...networks] = line.split('|');
        if (container !== batch[offset]) return null;
        for (const network of networks) {
          const [name, id, rest] = network.split('=');
          if (!name || id === undefined || (id && !diskId.test(id)) || rest !== undefined) return null;
          found.add(id || name);
        }
      }
    }
  }
  return found;
}

/** Enumerate objects by immutable ID. Partial Docker support leaves other groups usable. */
async function dockerRows(ctx, engine, type, onlyId) {
  const filter = onlyId ? ['--filter', 'id=' + onlyId] : [];
  let args;
  switch (type) {
    case 'containers': args = ['container', 'ls', '-a', '--no-trunc', ...filter, '--format', '{{.ID}}|{{.Names}}|{{.State}}']; break;
    case 'networks': args = ['network', 'ls', '--no-trunc', '--filter', 'type=custom', '--filter', 'scope=local', ...filter, '--format', '{{.ID}}|{{.Name}}']; break;
    case 'images': args = ['image', 'ls', '--no-trunc', '--filter', 'dangling=true', '--format', '{{.ID}}|{{.Size}}']; break;
    case 'buildCache':
      if (!await localBuilder(ctx, engine)) return null;
      args = ['buildx', 'du', '--builder', engine.context, ...filter, '--format', '{{.ID}}|{{.Reclaimable}}|{{.Size}}|{{.Type}}']; break;
    default: return null;
  }
  const result = await docker(ctx, engine, args);
  if (result.code !== 0) return null;
  const inUse = ['images', 'networks'].includes(type) ? await referencedDockerObjects(ctx, engine, type) : new Set();
  if (!inUse) return null;
  const found = new Map();
  for (const line of rows(result.stdout)) {
    const [id, field, size, kind] = line.split('|');
    if (!(type === 'images' ? imageId : type === 'buildCache' ? cacheId : diskId).test(id) || (onlyId && id !== onlyId)) continue;
    let blocked = null;
    if (type === 'containers' && !['created', 'exited', 'dead'].includes(size)) blocked = 'dockerContainerActive';
    if (type === 'networks' && (inUse.has(id) || inUse.has(field))) blocked = 'dockerNetworkActive';
    if (type === 'images' && inUse.has(id)) blocked = 'dockerImageActive';
    if (type === 'buildCache' && (field !== 'true' || !kind || ['internal', 'frontend'].includes(kind))) blocked = 'dockerCacheActive';
    found.set(id, { type, group: type, objectId: id, name: type === 'containers' || type === 'networks' ? field : id, detail: type === 'images' ? field : size ?? '', blocked });
  }
  return [...found.values()];
}

export const dockerGroups = ['containers', 'networks', 'images', 'buildCache'];

/** Load both inventories on explicit inspection. An unavailable Docker engine does not hide Git results. */
export async function inspectToolStorage(session) {
  const ctx = session.recipeCtx;
  const [worktrees, engine] = await Promise.all([scanWorktrees(session), localEngine(ctx)]);
  const groups = engine ? await Promise.all(dockerGroups.map(type => dockerRows(ctx, engine, type))) : [];
  return { engine, unavailable: dockerGroups.filter((_, i) => !groups[i]), items: [...worktrees, ...groups.flatMap(group => group ?? [])] };
}

/** Resolve the selected Docker IDs again before sealing their manifest. A changed daemon rejects the plan. */
export async function dockerSelectionCurrent(ctx, engine, items) {
  const selected = items.filter(item => item.type !== 'worktree');
  if (!selected.length) return true;
  if (!same(await localEngine(ctx), engine)) return false;
  for (const type of new Set(selected.map(item => item.type))) {
    const current = await dockerRows(ctx, engine, type);
    if (!current) return false;
    const byId = new Map(current.map(item => [item.objectId, item]));
    if (selected.some(item => {
      if (item.type !== type) return false;
      const now = byId.get(item.objectId);
      return now?.name !== item.name || now.blocked;
    })) return false;
  }
  return true;
}

/** Construct fixed commands from server-discovered IDs only, never from viewer-submitted paths or arguments. */
function dockerCommand(item, engine) {
  const id = item.objectId;
  switch (item.type) {
    case 'containers': return ['container', 'rm', id];
    case 'networks': return ['network', 'rm', id];
    case 'images': return ['image', 'rm', '--no-prune', id];
    case 'buildCache': return ['buildx', 'prune', '--builder', engine.context, '--filter', 'id=' + id, '--force'];
  }
}

/** Turn an explicitly selected row into an irreversible entry for the existing sealed plan. */
export async function toolEntry(session, item, engine) {
  const worktree = item.type === 'worktree';
  let digest = null;
  let reviewed = false;
  if (worktree) {
    if (session.keptWorktrees?.has(item.nodeId)) return null;
    const fresh = await inspectWorktree(session, item.nodeId);
    if (!fresh || fresh.path !== item.path || fresh.blocked !== item.blocked || !fresh.selectionKey || fresh.selectionKey !== item.selectionKey) return null;
    // Only the exact current ignored-only review can override the inventory block.
    reviewed = fresh.blocked === 'wtIgnored' && !!fresh.review && fresh.review.key === item.review?.key &&
      session.worktreeDecisions?.get(fresh.review.key) === 'remove' && same(fresh.review.paths, item.review.paths);
    if (fresh.blocked && !reviewed) return null;
    digest = fresh.digest;
  }
  const args = worktree ? ['worktree', 'remove', '--', item.path] : dockerCommand(item, engine);
  return { action: 'clean', operation: 'cli', recipe: worktree ? 'git-worktree' : 'docker-' + item.type,
    path: worktree ? item.path : engine.context + '/' + item.type + '/' + item.name + ' [' + item.objectId + ']',
    candidateId: item.nodeId ?? null, allocatedBytes: item.bytes ?? null, irreversible: true,
    generated: reviewed ? item.review.paths : worktree ? item.generated : [],
    ...(reviewed ? { reviewed: true } : {}),
    command: (worktree ? 'git' : 'docker --context ' + engine.context) + ' ' + args.map(arg => /\s/.test(arg) ? JSON.stringify(arg) : arg).join(' '),
    tool: { item, engine: worktree ? null : engine, digest } };
}

/** Recheck identity, Git state or Docker eligibility after confirmation, then act on just that entry. */
export async function executeToolEntry(entry, session, planIsCurrent) {
  const { item, engine, digest } = entry.tool;
  const ctx = session.recipeCtx;
  const skip = { status: 'skipped', reason: 'The selected resource changed or is in use.' };
  let result;
  if (item.type === 'worktree') {
    const fresh = await toolEntry(session, item, null);
    if (!fresh || fresh.tool.digest !== digest || !planIsCurrent()) return skip;
    result = await git(ctx, item.info.main, ['worktree', 'remove', '--', item.path]);
  } else {
    if (!same(await localEngine(ctx), engine)) return skip;
    const current = await dockerRows(ctx, engine, item.type, item.objectId);
    if (current?.[0]?.name !== item.name || current[0].blocked || !planIsCurrent()) return skip;
    result = await docker(ctx, engine, dockerCommand(item, engine));
  }
  if (result.timedOut) return { status: 'unknown', reason: 'The tool timed out; its effect is unknown.' };
  if (result.code !== 0) return { status: 'failed', reason: 'The tool declined the operation.' };
  if (item.type === 'buildCache') {
    // A cache can become in use during prune and the CLI can report success while keeping it.
    const check = await docker(ctx, engine, ['buildx', 'du', '--builder', engine.context, '--filter', 'id=' + item.objectId, '--format', '{{.ID}}']);
    if (check.code !== 0) return { status: 'unknown', reason: 'Could not verify removal.' };
    if (rows(check.stdout).includes(item.objectId)) return skip;
  }
  return { status: 'succeeded', reason: 'The tool reported success.', evidenceKind: item.type === 'worktree' ? 'filesystem-operation' : 'cli-report' };
}
