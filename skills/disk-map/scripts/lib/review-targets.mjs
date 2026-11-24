// Additional Trash-only targets whose purpose and current usage must be checked individually.
import fsp from 'node:fs/promises';
import path from 'node:path';
import { isInside } from './util.mjs';

const VM_FILES = new Set(['disk.img', 'nvram.bin', 'config.json', '.manifest-digest', '.run-owner.json', 'vsock.json']);

/**
 * Identify an exact directory for which the viewer can request individual review.
 * {@link protectionReason} and the executor derive the type from the actual target.
 * @returns The required verification, or null for ordinary candidates.
 */
export function reviewTargetKind(candidate, home) {
  if (candidate.kind !== 'dir' || !home) return null;
  const name = path.basename(candidate.path);
  if (path.dirname(candidate.path) === path.join(home, '.lume') && /^[a-z\d][a-z\d._-]*$/i.test(name)) return 'lume-vm';
  if (candidate.repoRoot && isInside(candidate.path, candidate.repoRoot) && ['target', 'dist', 'build'].includes(name)) return 'ignored-output';
  return null;
}

/**
 * Restrict a reviewed Lume bundle to its recognized direct, owned, regular files.
 * {@link subtreeDigest} uses this for every entry before planning and moving a VM.
 */
export function isVmBundleFile(relativePath, stat, uid) {
  return VM_FILES.has(relativePath) && stat.isFile() && stat.uid === uid;
}

/**
 * Find the Cua-managed Lume binary when no standalone CLI was found on PATH.
 * Called by {@link resolveCli} during tool discovery. Only versioned runtime locations qualify.
 */
export async function bundledLume(home) {
  if (!home) return null;
  const base = path.join(home, '.cua/runtimes/lume');
  const names = await fsp.readdir(base).catch(() => []);
  const versions = names.filter(name => /^\d+\.\d+\.\d+$/.test(name)).sort((a, b) => b.localeCompare(a, 'en', { numeric: true }));
  for (const version of versions) {
    const file = path.join(base, version, 'lume');
    if (await fsp.access(file, fsp.constants.X_OK).then(() => true, () => false)) return file;
  }
  return null;
}

/**
 * Verify the named VM in the exact storage location before it can enter Trash.
 * {@link checkRecipe} uses only the lifecycle fields in the CLI response.
 */
export async function checkStoppedVm(candidate, ctx) {
  const exe = ctx.cli?.lume?.exe;
  const unknown = { ok: false, reason: 'Could not verify a stopped Lume VM in this storage location.' };
  if (!exe) return unknown;
  const name = path.basename(candidate.path);
  const storage = path.dirname(candidate.path);
  const result = await ctx.exec(exe, ['get', name, '--storage', storage, '--format', 'json'], { timeoutMs: 15_000 });
  if (result.code !== 0) return unknown;
  try {
    const rows = JSON.parse(result.stdout);
    const vm = Array.isArray(rows) && rows.length === 1 ? rows[0] : null;
    if (vm?.name !== name || vm.locationName !== storage) return unknown;
    if (vm.status !== 'stopped' || vm.provisioningOperation !== null || vm.savedState !== false) {
      return { ok: false, reason: 'The VM is running, provisioning, suspended, or its state is unknown.' };
    }
    return { ok: true };
  } catch {
    return unknown;
  }
}
