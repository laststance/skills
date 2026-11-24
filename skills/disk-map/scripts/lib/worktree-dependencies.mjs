import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { identityMismatch, identityOf } from './util.mjs';

// Published app-builder-lib@26.18.0 npm tarball, package/certs/root_certs.keychain.
const PUBLIC_ROOT_CERTS = '4dacee80dd413ba54ba834a677028866a21c07d3b18486e908c89f0f3bcb86db';
const ROOT_CERTS = /^(?:\.pnpm\/app-builder-lib@[^/]+\/node_modules\/)?app-builder-lib\/certs\/root_certs\.keychain$/;
const ELECTRON_APP = /^(?:\.pnpm\/electron@[^/]+\/node_modules\/)?electron\/dist\/Electron\.app$/;
// Whole-bundle digests from the checksummed macOS archives at github.com/electron/electron/releases/tag/v45.3.3.
const PUBLIC_ELECTRON_BUNDLES = new Set([
  '01010395af9b50abf10c7b265a967ae5b54c11e14ebbc9402e0c4c822ba5c6b8',
  '9bcc1868ffeb1d9d752a8a750316321c8b4d7046c772134c9e5d7bc3665575d5',
]);

/** Hash the exact file seen by the vendor-artifact check, without following links or reading unbounded data. */
async function fileFingerprint(file, snapshot) {
  const descriptor = await fsp.open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await descriptor.stat({ bigint: true });
    if (!stat.isFile() || identityMismatch(identityOf(snapshot), identityOf(stat))) return null;
    const hash = createHash('sha256');
    // Read at most one byte beyond the expected size so growth cannot turn verification into an unbounded read.
    for await (const chunk of descriptor.createReadStream({ autoClose: false, end: Number(stat.size) })) hash.update(chunk);
    return hash.digest('hex');
  } finally {
    await descriptor.close();
  }
}

/**
 * Compute a content fingerprint for a known vendor bundle's files, directories and link destinations.
 * Called for exact Electron dependency paths and when verifying the reference release archive.
 *
 * @example
 * const fingerprint = await vendorBundleFingerprint('/tmp/public-release/Electron.app');
 */
export async function vendorBundleFingerprint(root) {
  const rootStat = await fsp.lstat(root, { bigint: true });
  if (!rootStat.isDirectory() || await fsp.realpath(root) !== root) return null;
  const hash = createHash('sha256');
  let bytes = 0n;
  let entries = 0;
  const pending = [''];
  while (pending.length) {
    const relative = pending.pop();
    const absolute = path.join(root, relative);
    const stat = relative ? await fsp.lstat(absolute, { bigint: true }) : rootStat;
    if (++entries > 10_000 || stat.dev !== rootStat.dev || stat.uid !== rootStat.uid || relative.includes('\uFFFD')) return null;
    if (stat.isDirectory()) {
      const names = await fsp.readdir(absolute);
      if (entries + pending.length + names.length > 10_000) return null;
      for (const name of names.sort().reverse()) pending.push(relative ? relative + '/' + name : name);
      hash.update(JSON.stringify([relative, 'directory']) + '\n');
    } else if (stat.isSymbolicLink()) {
      const destination = await fsp.readlink(absolute, { encoding: 'buffer' });
      hash.update(JSON.stringify([relative, 'link', destination.toString('hex')]) + '\n');
    } else {
      bytes += stat.size;
      if (!stat.isFile() || bytes > 768n * 1024n * 1024n) return null;
      const fingerprint = await fileFingerprint(absolute, stat);
      if (!fingerprint) return null;
      hash.update(JSON.stringify([relative, 'file', fingerprint]) + '\n');
    }
  }
  return hash.digest('hex');
}

/**
 * Recognize byte-for-byte vendor payloads only under Git-reported ignored node_modules directories.
 * The worktree snapshot calls this for protected names. Other credentials and app bundles stay protected.
 *
 * @example
 * const verify = worktreeDependencyVerifier(['node_modules/']);
 * const matches = await verify(checkout, relativePath, stat);
 */
export function worktreeDependencyVerifier(ignored) {
  const dependencyRoots = ignored.filter(relative => /(?:^|\/)node_modules\/$/.test(relative));
  const verifiedApps = new Set();
  return async (root, relative, stat) => {
    if (stat.isDirectory() && /\.app$/i.test(relative)) {
      // The entire known bundle, including nested helper applications, matched the upstream release.
      if ([...verifiedApps].some(bundle => relative.startsWith(bundle + '/'))) return true;
      const dependencyRoot = dependencyRoots.find(prefix => relative.startsWith(prefix) && ELECTRON_APP.test(relative.slice(prefix.length)));
      if (!dependencyRoot) return false;
      const fingerprint = await vendorBundleFingerprint(path.join(root, relative)).catch(() => null);
      if (!PUBLIC_ELECTRON_BUNDLES.has(fingerprint)) return false;
      verifiedApps.add(relative);
      return true;
    }
    if (!stat.isFile() || stat.size !== 24440n || !dependencyRoots.some(prefix => relative.startsWith(prefix) && ROOT_CERTS.test(relative.slice(prefix.length)))) return false;
    const target = path.join(root, relative);
    if (await fsp.realpath(target).catch(() => null) !== target) return false;
    return await fileFingerprint(target, stat).catch(() => null) === PUBLIC_ROOT_CERTS;
  };
}
