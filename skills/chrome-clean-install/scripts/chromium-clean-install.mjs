#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import childProcess from 'node:child_process';
import { fileURLToPath } from 'node:url';

const KNOWN_BROWSERS = [
  {
    aliases: ['chrome', 'google chrome'],
    displayName: 'Google Chrome',
    appName: 'Google Chrome',
    processName: 'Google Chrome',
    appPath: '/Applications/Google Chrome.app',
    supportDir: '~/Library/Application Support/Google/Chrome',
    cacheDir: '~/Library/Caches/Google/Chrome',
    bundleId: 'com.google.Chrome',
    keychainService: 'Chrome Safe Storage',
    downloadUrl: 'https://dl.google.com/chrome/mac/universal/stable/GGRO/googlechrome.dmg',
  },
  {
    aliases: ['chrome canary', 'google chrome canary', 'canary'],
    displayName: 'Google Chrome Canary',
    appName: 'Google Chrome Canary',
    processName: 'Google Chrome Canary',
    appPath: '/Applications/Google Chrome Canary.app',
    supportDir: '~/Library/Application Support/Google/Chrome Canary',
    cacheDir: '~/Library/Caches/Google/Chrome Canary',
    bundleId: 'com.google.Chrome.canary',
    keychainService: 'Chrome Canary Safe Storage',
    downloadUrl: 'https://dl.google.com/chrome/mac/universal/canary/googlechromecanary.dmg',
  },
  {
    aliases: ['chrome beta', 'google chrome beta', 'beta'],
    displayName: 'Google Chrome Beta',
    appName: 'Google Chrome Beta',
    processName: 'Google Chrome Beta',
    appPath: '/Applications/Google Chrome Beta.app',
    supportDir: '~/Library/Application Support/Google/Chrome Beta',
    cacheDir: '~/Library/Caches/Google/Chrome Beta',
    bundleId: 'com.google.Chrome.beta',
    keychainService: 'Chrome Beta Safe Storage',
    downloadUrl: 'https://dl.google.com/chrome/mac/universal/beta/googlechromebeta.dmg',
  },
  {
    aliases: ['chrome dev', 'google chrome dev', 'dev'],
    displayName: 'Google Chrome Dev',
    appName: 'Google Chrome Dev',
    processName: 'Google Chrome Dev',
    appPath: '/Applications/Google Chrome Dev.app',
    supportDir: '~/Library/Application Support/Google/Chrome Dev',
    cacheDir: '~/Library/Caches/Google/Chrome Dev',
    bundleId: 'com.google.Chrome.dev',
    keychainService: 'Chrome Dev Safe Storage',
    downloadUrl: 'https://dl.google.com/chrome/mac/universal/dev/googlechromedev.dmg',
  },
  {
    aliases: ['chrome for testing', 'google chrome for testing', 'cft'],
    displayName: 'Google Chrome for Testing',
    appName: 'Google Chrome for Testing',
    processName: 'Google Chrome for Testing',
    appPath: '/Applications/Google Chrome for Testing.app',
    supportDir: '~/Library/Application Support/Google/Chrome for Testing',
    cacheDir: '~/Library/Caches/Google/Chrome for Testing',
  },
  {
    aliases: ['chromium'],
    displayName: 'Chromium',
    appName: 'Chromium',
    processName: 'Chromium',
    appPath: '/Applications/Chromium.app',
    supportDir: '~/Library/Application Support/Chromium',
    cacheDir: '~/Library/Caches/Chromium',
  },
  {
    aliases: ['brave', 'brave browser'],
    displayName: 'Brave Browser',
    appName: 'Brave Browser',
    processName: 'Brave Browser',
    appPath: '/Applications/Brave Browser.app',
    supportDir: '~/Library/Application Support/BraveSoftware/Brave-Browser',
    cacheDir: '~/Library/Caches/BraveSoftware/Brave-Browser',
  },
  {
    aliases: ['edge', 'microsoft edge'],
    displayName: 'Microsoft Edge',
    appName: 'Microsoft Edge',
    processName: 'Microsoft Edge',
    appPath: '/Applications/Microsoft Edge.app',
    supportDir: '~/Library/Application Support/Microsoft Edge',
    cacheDir: '~/Library/Caches/Microsoft Edge',
  },
  {
    aliases: ['arc'],
    displayName: 'Arc',
    appName: 'Arc',
    processName: 'Arc',
    appPath: '/Applications/Arc.app',
    supportDir: '~/Library/Application Support/Arc',
    cacheDir: '~/Library/Caches/Arc',
  },
  {
    aliases: ['dia'],
    displayName: 'Dia',
    appName: 'Dia',
    processName: 'Dia',
    appPath: '/Applications/Dia.app',
    supportDir: '~/Library/Application Support/Dia',
    cacheDir: '~/Library/Caches/Dia',
  },
  {
    aliases: ['vivaldi'],
    displayName: 'Vivaldi',
    appName: 'Vivaldi',
    processName: 'Vivaldi',
    appPath: '/Applications/Vivaldi.app',
    supportDir: '~/Library/Application Support/Vivaldi',
    cacheDir: '~/Library/Caches/Vivaldi',
  },
  {
    aliases: ['opera'],
    displayName: 'Opera',
    appName: 'Opera',
    processName: 'Opera',
    appPath: '/Applications/Opera.app',
    supportDir: '~/Library/Application Support/com.operasoftware.Opera',
    cacheDir: '~/Library/Caches/com.operasoftware.Opera',
  },
];

const EXTENSION_ID_PATTERN = /^[a-z]{32}$/;
const CHROME_WEB_STORE_UPDATE_URL = 'https://clients2.google.com/service/update2/crx';

/** Parse CLI flags so the script can run backup or restore commands.
 * @param {string[]} argv Raw command arguments after node/script.
 * @returns {{command:string, options:Record<string, string|boolean>}} Parsed command and options.
 * @example parseArgs(['backup', '--browser', 'Chrome'])
 */
export function parseArgs(argv) {
  const [maybeCommand, ...rest] = argv;
  const command = maybeCommand && !maybeCommand.startsWith('--') ? maybeCommand : 'backup';
  const tokens = command === maybeCommand ? rest : argv;
  const options = {};
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (!token.startsWith('--')) continue;
    const key = token.slice(2);
    const next = tokens[index + 1];
    if (!next || next.startsWith('--')) {
      options[key] = true;
      continue;
    }
    options[key] = next;
    index += 1;
  }
  return { command, options };
}

/** Expand a path with ~ so browser profile paths are resolved for the selected user.
 * @param {string|undefined} value Path that may start with ~.
 * @param {string} homeDir Home directory used for expansion.
 * @returns {string|undefined} Absolute path or undefined.
 * @example expandHome('~/Library', '/Users/me')
 */
export function expandHome(value, homeDir = os.homedir()) {
  if (!value) return undefined;
  if (value === '~') return homeDir;
  if (value.startsWith('~/')) return path.join(homeDir, value.slice(2));
  return value;
}

/** Convert display names to filesystem-safe backup folder names.
 * @param {string} value Browser display name.
 * @returns {string} Lowercase slug.
 * @example slugify('Google Chrome Canary')
 */
export function slugify(value) {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

/** Format local time for human-readable backup folder names.
 * @param {Date} date Date to format.
 * @returns {string} Local timestamp as YYYYMMDDHHMMSS.
 * @example timestampNow(new Date('2026-07-02T09:30:00'))
 */
export function timestampNow(date = new Date()) {
  const pad = (value) => String(value).padStart(2, '0');
  return [
    date.getFullYear(),
    pad(date.getMonth() + 1),
    pad(date.getDate()),
    pad(date.getHours()),
    pad(date.getMinutes()),
    pad(date.getSeconds()),
  ].join('');
}

/** Resolve known or custom Chromium browser paths for backup/restore commands.
 * @param {Record<string, string|boolean>} options CLI options.
 * @returns {object} Browser config with expanded paths.
 * @example resolveBrowserConfig({ browser: 'Chrome Canary' })
 */
export function resolveBrowserConfig(options = {}) {
  const homeDir = String(options.home || os.homedir());
  const browserName = String(options.browser || 'Chrome');
  const normalized = browserName.trim().toLowerCase();
  const known = KNOWN_BROWSERS.find((browser) => browser.aliases.includes(normalized));
  const config = known
    ? { ...known }
    : {
        aliases: [normalized],
        displayName: browserName,
        appName: String(options['app-name'] || browserName),
        processName: String(options['process-name'] || options['app-name'] || browserName),
        appPath: String(options['app-path'] || ''),
        supportDir: options['support-dir'] ? String(options['support-dir']) : undefined,
        cacheDir: options['cache-dir'] ? String(options['cache-dir']) : undefined,
      };

  return {
    ...config,
    browserName,
    homeDir,
    profile: String(options.profile || 'Default'),
    appPath: expandHome(config.appPath, homeDir),
    supportDir: expandHome(config.supportDir, homeDir),
    cacheDir: expandHome(config.cacheDir, homeDir),
  };
}

/** Count URL bookmarks in Chrome's Bookmarks JSON file.
 * @param {string} filePath Bookmarks file path.
 * @returns {number} Number of url bookmark nodes.
 * @example countBookmarks('/tmp/Bookmarks')
 */
export function countBookmarks(filePath) {
  const data = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  const visit = (node) => {
    if (!node) return 0;
    if (Array.isArray(node)) return node.reduce((sum, item) => sum + visit(item), 0);
    if (node.type === 'url') return 1;
    return visit(node.children || []);
  };
  return visit(Object.values(data.roots || {}));
}

/** Read extension registration metadata without copying browser-protected preference entries.
 *
 * restore-extensions calls this while scanning the backed-up profile. Modern Chrome keeps
 * extension registration in `Secure Preferences`; older Chromium profiles may keep it in
 * `Preferences`, so the first non-empty settings object wins.
 *
 * @param {string} profileDir Profile directory such as `<user-data>/Default`.
 * @returns {{settings: Record<string, object>, sourceFile: string|undefined}} Settings object and its source file.
 * @throws SyntaxError when an existing preferences file contains invalid JSON.
 * @example readExtensionSettings('/tmp/backup/Application Support/Default')
 */
export function readExtensionSettings(profileDir) {
  let firstAvailable;
  for (const fileName of ['Secure Preferences', 'Preferences']) {
    const filePath = path.join(profileDir, fileName);
    if (!fs.existsSync(filePath)) continue;
    const preferences = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    const settings = preferences.extensions?.settings;
    if (!settings || typeof settings !== 'object' || Array.isArray(settings)) continue;
    const candidate = { settings, sourceFile: filePath };
    if (Object.keys(settings).length > 0) return candidate;
    firstAvailable ||= candidate;
  }
  return firstAvailable || { settings: {}, sourceFile: undefined };
}

/** Pick a Web Store update URL only for browser families that use the Chrome Web Store.
 * @param {object} config Browser config resolved by restore-extensions.
 * @returns {string|undefined} Fallback update URL, or undefined for browsers with another store.
 * @example fallbackUpdateUrl({ displayName: 'Google Chrome' })
 */
function fallbackUpdateUrl(config = {}) {
  const name = String(config.displayName || '').toLowerCase();
  if (/(chrome|chromium|brave|arc|dia|vivaldi)/.test(name)) return CHROME_WEB_STORE_UPDATE_URL;
  return undefined;
}

/** Check whether extension prefs point inside the profile rather than to unpacked code elsewhere.
 * @param {object} entry One `extensions.settings` entry.
 * @returns {boolean} True when the stored path is relative.
 * @example hasRelativeExtensionPath({ path: 'abcdef/1.0_0' })
 */
function hasRelativeExtensionPath(entry) {
  return typeof entry?.path === 'string' && entry.path.length > 0 && !path.isAbsolute(entry.path);
}

/** Extract extensions that Chromium can reinstall through the supported External Extensions mechanism.
 *
 * restore-extensions calls this after locating the backed-up profile. It intentionally skips
 * component, policy, command-line, unpacked, stale, and non-store installs because copying their
 * secure preference entries would tamper with Chromium's integrity-protected settings.
 *
 * @param {string} profileDir Backed-up profile directory to scan.
 * @param {object} config Browser config used for a browser-family update URL fallback.
 * @returns {{extensions: Array<object>, skipped: Array<object>, sourceFile: string|undefined}} Restore candidates, skips, and metadata source.
 * @throws SyntaxError when the backing preferences file contains invalid JSON.
 * @example collectRestorableExtensions('/tmp/backup/Application Support/Default', config)
 */
export function collectRestorableExtensions(profileDir, config = {}) {
  const { settings, sourceFile } = readExtensionSettings(profileDir);
  const extensions = [];
  const skipped = [];

  for (const [id, entry] of Object.entries(settings)) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;

    // Chromium leaves empty entries behind for some removed extensions; they are not install candidates.
    const hasInstallMetadata = 'location' in entry || 'from_webstore' in entry || 'manifest' in entry;
    if (!hasInstallMetadata) continue;

    const name = typeof entry.manifest?.name === 'string' && entry.manifest.name ? entry.manifest.name : id;
    const skip = (reason) => skipped.push({ id, name, reason });

    if (!EXTENSION_ID_PATTERN.test(id)) {
      skip('invalid_extension_id');
      continue;
    }

    const manifestUpdateUrl = typeof entry.manifest?.update_url === 'string' && entry.manifest.update_url
      ? entry.manifest.update_url
      : undefined;
    const updateUrl = manifestUpdateUrl || (entry.from_webstore === true ? fallbackUpdateUrl(config) : undefined);
    const location = typeof entry.location === 'number' ? entry.location : undefined;
    const internalUserInstall = location === 1;
    const legacyInternalInstall = location === undefined && hasRelativeExtensionPath(entry) && (entry.from_webstore === true || Boolean(updateUrl));
    const externalDownloadInstall = location === 6;

    if (!internalUserInstall && !legacyInternalInstall && !externalDownloadInstall) {
      skip(`unsupported_location_${location ?? 'missing'}`);
      continue;
    }
    if (!entry.manifest || typeof entry.manifest !== 'object') {
      skip('missing_manifest');
      continue;
    }
    if (!updateUrl) {
      skip('missing_update_url');
      continue;
    }
    if (!updateUrl.startsWith('https://')) {
      skip('insecure_update_url');
      continue;
    }

    extensions.push({
      id,
      name,
      version: typeof entry.manifest.version === 'string' ? entry.manifest.version : '',
      updateUrl,
      disabled: Array.isArray(entry.disable_reasons) && entry.disable_reasons.length > 0,
    });
  }

  extensions.sort((left, right) => (
    left.name.toLowerCase().localeCompare(right.name.toLowerCase()) || left.id.localeCompare(right.id)
  ));
  return { extensions, skipped, sourceFile };
}

/** Copy existing External Extensions JSON files before restore overwrites matching entries.
 * @param {string} externalDir Destination `External Extensions` directory.
 * @param {string} currentBackup Backup directory for pre-restore files.
 * @returns {number} Number of JSON files copied.
 * @example backupExistingExternalExtensions('/tmp/profile/External Extensions', '/tmp/backup')
 */
function backupExistingExternalExtensions(externalDir, currentBackup) {
  if (!fs.existsSync(externalDir)) return 0;
  let count = 0;
  for (const entry of fs.readdirSync(externalDir, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
    fs.copyFileSync(path.join(externalDir, entry.name), path.join(currentBackup, entry.name));
    count += 1;
  }
  return count;
}

/** Write JSON atomically so a browser launch cannot observe a partially written external extension file.
 * @param {string} filePath Destination JSON path.
 * @param {object} value JSON-serializable value.
 * @returns {void}
 * @example writeJsonAtomic('/tmp/id.json', { external_update_url: 'https://example.com/crx' })
 */
function writeJsonAtomic(filePath, value) {
  const temporaryPath = `${filePath}.tmp-${process.pid}`;
  fs.writeFileSync(temporaryPath, `${JSON.stringify(value, null, 2)}\n`);
  fs.renameSync(temporaryPath, filePath);
}

/** Print one log-safe extension label without embedded newlines.
 * @param {object} extension Extension restore candidate or skip record.
 * @returns {string} Single-line label.
 * @example formatExtensionLabel({ id: 'abcdef', name: 'Extension' })
 */
function formatExtensionLabel(extension) {
  const name = String(extension.name || extension.id).replace(/\s+/g, ' ').trim();
  const id = String(extension.id).replace(/\s+/g, ' ').trim();
  return `${name} (${id})`;
}

/** Quit the browser before profile files move so SQLite/JSON state is not mid-write.
 * @param {object} config Browser config with appName/processName.
 * @param {boolean} dryRun Print commands without executing.
 * @param {boolean} skipQuit Skip app/process termination for tests or already-closed browsers.
 * @returns {void}
 * @example quitBrowser(config, true, false)
 */
function quitBrowser(config, dryRun, skipQuit) {
  if (skipQuit) {
    console.log('skip_quit=true');
    return;
  }
  const quitCommand = `osascript -e 'quit app "${config.appName.replace(/"/g, '\\"')}"'`;
  const killCommand = `killall "${config.processName.replace(/"/g, '\\"')}"`;
  if (dryRun) {
    console.log(`[dry-run] ${quitCommand}`);
    console.log(`[dry-run] ${killCommand}`);
    return;
  }
  childProcess.spawnSync('osascript', ['-e', `quit app "${config.appName}"`], { stdio: 'ignore' });
  childProcess.spawnSync('/bin/sleep', ['1'], { stdio: 'ignore' });
  childProcess.spawnSync('killall', [config.processName], { stdio: 'ignore' });
}

/** Move a directory into backup storage without deleting the original data.
 * @param {string|undefined} source Existing source directory.
 * @param {string} destination Destination directory under backup.
 * @param {boolean} dryRun Print action without moving.
 * @returns {boolean} True when a move would happen or happened.
 * @example moveIfExists('/tmp/profile', '/tmp/backup/profile', false)
 */
function moveIfExists(source, destination, dryRun) {
  if (!source || !fs.existsSync(source)) {
    console.log(`missing=${source || '(not configured)'}`);
    return false;
  }
  if (dryRun) {
    console.log(`[dry-run] mv "${source}" "${destination}"`);
    return true;
  }
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.renameSync(source, destination);
  console.log(`moved=${destination}`);
  return true;
}

/** Find a backed-up Application Support directory from current and legacy backup layouts.
 * @param {string} backupDir Timestamped backup directory.
 * @returns {string} Directory containing backed-up browser user data.
 * @example findBackupSupportDir('/tmp/google-chrome-clean-backup')
 */
function findBackupSupportDir(backupDir) {
  const manifestPath = path.join(backupDir, 'manifest.json');
  if (fs.existsSync(manifestPath)) {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    if (manifest.moved?.supportDir && fs.existsSync(manifest.moved.supportDir)) {
      return manifest.moved.supportDir;
    }
  }
  const direct = path.join(backupDir, 'Application Support');
  if (fs.existsSync(direct)) return direct;

  // Keep compatibility with the first manual Chrome Canary cleanup layout.
  const legacy = fs
    .readdirSync(backupDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name.endsWith('Application Support'))
    .map((entry) => path.join(backupDir, entry.name));
  if (legacy[0]) return legacy[0];
  throw new Error(`No backed-up Application Support directory found in ${backupDir}`);
}

/** Backup browser user data and cache dirs into a timestamped Desktop folder.
 * @param {Record<string, string|boolean>} options CLI options.
 * @returns {string} Backup directory path.
 * @example backupBrowser({ browser: 'Chrome' })
 */
export function backupBrowser(options = {}) {
  const config = resolveBrowserConfig(options);
  if (!config.supportDir) {
    throw new Error('Unknown browser requires --support-dir; pass --cache-dir if available.');
  }
  const dryRun = Boolean(options['dry-run']);
  const backupRoot = expandHome(String(options['backup-root'] || '~/Desktop'), config.homeDir);
  const timestamp = String(options.timestamp || timestampNow());
  const backupDir = path.join(backupRoot, `${slugify(config.displayName)}-clean-backup-${timestamp}`);
  const moved = {
    supportDir: path.join(backupDir, 'Application Support'),
    cacheDir: path.join(backupDir, 'Caches'),
  };

  console.log(`browser=${config.displayName}`);
  console.log(`app=${config.appPath || '(custom app path not set)'}`);
  console.log(`support=${config.supportDir}`);
  console.log(`cache=${config.cacheDir || '(not configured)'}`);
  console.log(`backup=${backupDir}`);
  quitBrowser(config, dryRun, Boolean(options['skip-quit']));

  const supportMoved = moveIfExists(config.supportDir, moved.supportDir, dryRun);
  const cacheMoved = moveIfExists(config.cacheDir, moved.cacheDir, dryRun);

  // The manifest keeps enough state to restore bookmarks or manually undo later.
  if (!dryRun) {
    fs.mkdirSync(backupDir, { recursive: true });
    fs.writeFileSync(
      path.join(backupDir, 'manifest.json'),
      JSON.stringify({ config, moved, supportMoved, cacheMoved, createdAt: new Date().toISOString() }, null, 2),
    );
  }
  return backupDir;
}

/** Restore only bookmark files from backup into the clean regenerated profile.
 * @param {Record<string, string|boolean>} options CLI options.
 * @returns {{sourceCount:number, restoredCount:number, currentBackup:string}} Restore summary.
 * @example restoreBookmarks({ browser: 'Chrome', 'from-backup': '/tmp/backup' })
 */
export function restoreBookmarks(options = {}) {
  const config = resolveBrowserConfig(options);
  const fromBackup = expandHome(String(options['from-backup'] || ''), config.homeDir);
  if (!fromBackup) throw new Error('restore-bookmarks requires --from-backup "/path/to/backup".');
  if (!config.supportDir) throw new Error('Unknown browser requires --support-dir for restore.');

  const dryRun = Boolean(options['dry-run']);
  const backupSupportDir = findBackupSupportDir(fromBackup);
  const sourceProfile = path.join(backupSupportDir, config.profile);
  const destinationProfile = path.join(config.supportDir, config.profile);
  const sourceBookmarks = path.join(sourceProfile, 'Bookmarks');
  const sourceBookmarksBak = path.join(sourceProfile, 'Bookmarks.bak');
  const destinationBookmarks = path.join(destinationProfile, 'Bookmarks');
  const destinationBookmarksBak = path.join(destinationProfile, 'Bookmarks.bak');
  const currentBackup = path.join(
    expandHome(String(options['backup-root'] || '~/Desktop'), config.homeDir),
    `${slugify(config.displayName)}-current-bookmarks-before-restore-${timestampNow()}`,
  );

  if (!fs.existsSync(sourceBookmarks)) throw new Error(`Missing source bookmarks: ${sourceBookmarks}`);
  console.log(`browser=${config.displayName}`);
  console.log(`source=${sourceBookmarks}`);
  console.log(`destination=${destinationBookmarks}`);
  console.log(`current_backup=${currentBackup}`);
  quitBrowser(config, dryRun, Boolean(options['skip-quit']));

  if (!dryRun) {
    fs.mkdirSync(destinationProfile, { recursive: true });
    fs.mkdirSync(currentBackup, { recursive: true });
    if (fs.existsSync(destinationBookmarks)) fs.copyFileSync(destinationBookmarks, path.join(currentBackup, 'Bookmarks'));
    if (fs.existsSync(destinationBookmarksBak)) fs.copyFileSync(destinationBookmarksBak, path.join(currentBackup, 'Bookmarks.bak'));
    fs.copyFileSync(sourceBookmarks, destinationBookmarks);
    if (fs.existsSync(sourceBookmarksBak)) fs.copyFileSync(sourceBookmarksBak, destinationBookmarksBak);
  }

  const sourceCount = countBookmarks(sourceBookmarks);
  const restoredCount = dryRun ? sourceCount : countBookmarks(destinationBookmarks);
  console.log(`source_bookmark_count=${sourceCount}`);
  console.log(`restored_bookmark_count=${restoredCount}`);
  return { sourceCount, restoredCount, currentBackup };
}

/** Restore installed store extensions by writing Chromium External Extensions JSON files.
 *
 * restore-extensions runs after backup and after the browser has created a clean profile. It does
 * not copy `Extensions/` or integrity-protected `Secure Preferences` entries; Chromium downloads
 * current extension builds from their original update URLs and asks the user to approve them.
 * Extension settings, permissions, enabled state, and unpacked/policy/component extensions are not restored.
 *
 * @param {Record<string, string|boolean>} options CLI options including `from-backup`.
 * @returns {{restoredCount:number, skippedCount:number, backedUpCount:number, currentBackup:string, externalDir:string, extensions:Array<object>, skipped:Array<object>}} Restore summary.
 * @throws Error when no backup/profile metadata or no target support directory exists in the CLI options.
 * @example restoreExtensions({ browser: 'Chrome', 'from-backup': '/tmp/backup' })
 */
export function restoreExtensions(options = {}) {
  const config = resolveBrowserConfig(options);
  const fromBackup = expandHome(String(options['from-backup'] || ''), config.homeDir);
  if (!fromBackup) throw new Error('restore-extensions requires --from-backup "/path/to/backup".');
  if (!config.supportDir) throw new Error('Unknown browser requires --support-dir for restore.');

  const dryRun = Boolean(options['dry-run']);
  const backupSupportDir = findBackupSupportDir(fromBackup);
  const sourceProfile = path.join(backupSupportDir, config.profile);
  const destinationProfile = path.join(config.supportDir, config.profile);
  if (!fs.existsSync(sourceProfile)) throw new Error(`Missing source profile: ${sourceProfile}`);

  const { extensions, skipped, sourceFile } = collectRestorableExtensions(sourceProfile, config);
  const externalDir = path.join(config.supportDir, 'External Extensions');
  const currentBackup = path.join(
    expandHome(String(options['backup-root'] || '~/Desktop'), config.homeDir),
    `${slugify(config.displayName)}-current-external-extensions-before-restore-${timestampNow()}`,
  );

  console.log(`browser=${config.displayName}`);
  console.log(`source_profile=${sourceProfile}`);
  console.log(`settings_source=${sourceFile || '(not found)'}`);
  console.log(`external_extensions=${externalDir}`);
  console.log(`current_backup=${currentBackup}`);
  if (!fs.existsSync(destinationProfile)) console.log(`warning=destination profile not found: ${destinationProfile}`);
  for (const extension of extensions) console.log(`restore_extension=${formatExtensionLabel(extension)}`);
  for (const extension of skipped) console.log(`skip_extension=${formatExtensionLabel(extension)} reason=${extension.reason}`);
  quitBrowser(config, dryRun, Boolean(options['skip-quit']));

  let backedUpCount = 0;
  if (!dryRun) {
    fs.mkdirSync(externalDir, { recursive: true });
    fs.mkdirSync(currentBackup, { recursive: true });
    backedUpCount = backupExistingExternalExtensions(externalDir, currentBackup);
    for (const extension of extensions) {
      writeJsonAtomic(path.join(externalDir, `${extension.id}.json`), {
        external_update_url: extension.updateUrl,
      });
    }
    writeJsonAtomic(path.join(currentBackup, 'restore-extensions-report.json'), {
      browser: config.displayName,
      profile: config.profile,
      createdAt: new Date().toISOString(),
      sourceFile,
      externalDir,
      backedUpCount,
      restored: extensions,
      skipped,
      note: 'Chromium downloads current extension builds from these update URLs; extension settings are not restored.',
    });
  }

  console.log(`restorable_extension_count=${extensions.length}`);
  console.log(`skipped_extension_count=${skipped.length}`);
  console.log(`existing_external_extension_backup_count=${backedUpCount}`);
  console.log('note=External Extensions are browser-level; Chromium can offer the install in every local profile');
  console.log('next=relaunch the browser and approve the external extension prompt; extension settings are not restored');
  return {
    restoredCount: extensions.length,
    skippedCount: skipped.length,
    backedUpCount,
    currentBackup,
    externalDir,
    extensions,
    skipped,
  };
}


/** Collect every macOS trace a Chrome-family browser leaves outside its user-data/cache dirs.
 *
 * full-reset calls this to build its deletion plan. The list is empirically derived from what
 * Chrome actually reads at launch (cfprefsd-backed preferences, saved state, crash reporter
 * metadata, nsurlsessiond downloads, Google updater tickets) plus best-effort bundle-id
 * locations that only some versions create. Deleting missing paths is a no-op.
 *
 * Glob prefixes deliberately include the separator character (`<appName>_`, `<appName>-`) so
 * "Google Chrome" never matches "Google Chrome Canary" files.
 *
 * @param {object} config Browser config with homeDir, bundleId, and appName.
 * @returns {{paths: Array<{label:string,path:string}>, globs: Array<{label:string,dir:string,prefixes:string[]}>}} Deletion plan.
 * @example collectFullResetDeletions({ homeDir: '/tmp/h', bundleId: 'com.google.Chrome.canary', appName: 'Google Chrome Canary' })
 */
export function collectFullResetDeletions(config) {
  const library = path.join(config.homeDir, 'Library');
  const bundleId = String(config.bundleId || '');
  const appName = String(config.appName || config.displayName);
  const paths = [
    { label: 'preferences plist', path: path.join(library, 'Preferences', `${bundleId}.plist`) },
    { label: 'saved application state', path: path.join(library, 'Saved Application State', `${bundleId}.savedState`) },
    { label: 'http storage', path: path.join(library, 'HTTPStorages', bundleId) },
    { label: 'http storage cookies', path: path.join(library, 'HTTPStorages', `${bundleId}.binarycookies`) },
    { label: 'webkit data', path: path.join(library, 'WebKit', bundleId) },
    { label: 'binary cookies', path: path.join(library, 'Cookies', `${bundleId}.binarycookies`) },
    { label: 'bundle-id caches', path: path.join(library, 'Caches', bundleId) },
    { label: 'nsurlsession downloads', path: path.join(library, 'Caches', 'com.apple.nsurlsessiond', 'Downloads', bundleId) },
    { label: 'google updater ticket', path: path.join(library, 'Google', 'GoogleSoftwareUpdate', 'Actives', bundleId) },
    { label: 'app container', path: path.join(library, 'Containers', bundleId) },
  ];
  const globs = [
    {
      label: 'crash reporter state',
      dir: path.join(library, 'Application Support', 'CrashReporter'),
      prefixes: [`${appName}_`],
    },
    {
      label: 'diagnostic reports',
      dir: path.join(library, 'Logs', 'DiagnosticReports'),
      prefixes: [`${appName}-`, `${appName}_`],
    },
  ];
  return { paths, globs };
}

/** Delete one file or directory tree when present, logging the action.
 * @param {string} target Absolute path to remove.
 * @param {string} label Human-readable label for logs.
 * @param {boolean} dryRun Print without deleting.
 * @returns {boolean} True when the path existed.
 * @example deletePathIfExists('/tmp/x.plist', 'preferences plist', false)
 */
function deletePathIfExists(target, label, dryRun) {
  if (!fs.existsSync(target)) return false;
  if (dryRun) {
    console.log(`[dry-run] rm -rf "${target}" (${label})`);
    return true;
  }
  fs.rmSync(target, { recursive: true, force: true });
  console.log(`deleted=${target} (${label})`);
  return true;
}

/** Delete directory entries whose names start with one of the exact prefixes.
 * @param {string} dir Directory to scan.
 * @param {string[]} prefixes Exact filename prefixes; the separator avoids cross-channel matches.
 * @param {string} label Human-readable label for logs.
 * @param {boolean} dryRun Print without deleting.
 * @returns {number} Number of matched entries.
 * @example deleteGlobMatches('/tmp/reports', ['Google Chrome Canary_'], 'crash reporter state', false)
 */
function deleteGlobMatches(dir, prefixes, label, dryRun) {
  if (!fs.existsSync(dir)) return 0;
  let count = 0;
  for (const entry of fs.readdirSync(dir)) {
    if (!prefixes.some((prefix) => entry.startsWith(prefix))) continue;
    count += 1;
    deletePathIfExists(path.join(dir, entry), label, dryRun);
  }
  return count;
}

/** Run a best-effort system command, logging failures without aborting the reset.
 * @param {string} command Executable name.
 * @param {string[]} args Arguments.
 * @param {string} label Human-readable label for logs.
 * @param {boolean} dryRun Print without executing.
 * @returns {void}
 * @example runBestEffort('killall', ['cfprefsd'], 'restart cfprefsd', false)
 */
function runBestEffort(command, args, label, dryRun) {
  if (dryRun) {
    console.log(`[dry-run] ${command} ${args.join(' ')} (${label})`);
    return;
  }
  const result = childProcess.spawnSync(command, args, { stdio: 'ignore' });
  console.log(`ran=${command} ${args.join(' ')} (${label}${result.status === 0 ? '' : ', non-zero exit ignored'})`);
}

/** Download the official dmg with curl so the install never depends on a browser.
 * @param {string} url Official download URL.
 * @param {string} destination Temporary dmg path.
 * @returns {void}
 * @throws Error when curl fails or the download is implausibly small.
 * @example downloadDmg('https://dl.google.com/...dmg', '/tmp/chrome.dmg')
 */
function downloadDmg(url, destination) {
  console.log(`downloading=${url}`);
  const result = childProcess.spawnSync('curl', ['-sfL', '-o', destination, url], { stdio: 'inherit' });
  if (result.status !== 0) throw new Error(`Download failed: ${url}`);
  const size = fs.statSync(destination).size;
  if (size < 50 * 1024 * 1024) throw new Error(`Download looks truncated (${size} bytes): ${url}`);
  console.log(`downloaded_bytes=${size}`);
}

/** Mount a dmg at an explicit mount point and verify the expected app is inside.
 * @param {string} dmgPath Downloaded dmg path.
 * @param {string} appFileName Expected `<appName>.app` inside the dmg.
 * @param {string} mountPoint Explicit mount directory.
 * @returns {string} Path to the app inside the mounted dmg.
 * @throws Error when the mount fails or the app is missing.
 * @example mountDmgAndFindApp('/tmp/chrome.dmg', 'Google Chrome.app', '/tmp/chrome-mount')
 */
function mountDmgAndFindApp(dmgPath, appFileName, mountPoint) {
  fs.mkdirSync(mountPoint, { recursive: true });
  const attach = childProcess.spawnSync('hdiutil', ['attach', dmgPath, '-nobrowse', '-readonly', '-mountpoint', mountPoint, '-quiet'], { stdio: 'ignore' });
  if (attach.status !== 0) throw new Error(`hdiutil attach failed for ${dmgPath}`);
  const appInDmg = path.join(mountPoint, appFileName);
  if (!fs.existsSync(appInDmg)) {
    childProcess.spawnSync('hdiutil', ['detach', mountPoint, '-quiet'], { stdio: 'ignore' });
    throw new Error(`${appFileName} not found inside ${dmgPath}`);
  }
  return appInDmg;
}

/** Perform a complete clean install: backup, exhaustive trace deletion, and official reinstall.
 *
 * full-reset is the scorched-earth counterpart of backup. The browser profile/cache move to a
 * timestamped backup first (so restore-bookmarks/restore-extensions still work), then every
 * other macOS trace is deleted: cfprefsd-backed preferences, saved state, crash reporter data,
 * nsurlsessiond downloads, updater tickets, and best-effort bundle-id locations. The app itself
 * moves to Trash and a fresh copy is installed from the official Google dmg. The dmg downloads
 * and verifies BEFORE anything destructive so a network failure never strands the user.
 *
 * Supports the four Google Chrome channels that have official direct dmgs. Other Chromium
 * browsers need a manual reinstall, so they are refused rather than left without a browser.
 *
 * @param {Record<string, string|boolean>} options CLI options.
 * @returns {{backupDir:string, appPath:string}} Reset summary.
 * @throws Error for unsupported browsers or failed download/mount steps.
 * @example fullReset({ browser: 'Chrome Canary' })
 */
export function fullReset(options = {}) {
  const config = resolveBrowserConfig(options);
  if (!config.downloadUrl) {
    throw new Error(`full-reset supports Google Chrome, Chrome Beta, Chrome Dev, and Chrome Canary only; reinstall ${config.displayName} manually after running backup.`);
  }
  if (!config.supportDir) throw new Error('Unknown browser requires --support-dir; pass --cache-dir if available.');

  const dryRun = Boolean(options['dry-run']);
  const timestamp = String(options.timestamp || timestampNow());
  const backupRoot = expandHome(String(options['backup-root'] || '~/Desktop'), config.homeDir);
  const backupDir = path.join(backupRoot, `${slugify(config.displayName)}-clean-backup-${timestamp}`);
  const movedSupport = path.join(backupDir, 'Application Support');
  const movedCache = path.join(backupDir, 'Caches');
  const dmgPath = path.join(os.tmpdir(), `${slugify(config.displayName)}-full-reset-${timestamp}.dmg`);
  const mountPoint = path.join(os.tmpdir(), `${slugify(config.displayName)}-full-reset-mount-${timestamp}`);
  const appFileName = `${config.appName}.app`;
  const { paths: tracePaths, globs } = collectFullResetDeletions(config);

  console.log(`browser=${config.displayName}`);
  console.log(`app=${config.appPath}`);
  console.log(`backup=${backupDir}`);
  console.log(`dmg=${config.downloadUrl}`);
  quitBrowser(config, dryRun, Boolean(options['skip-quit']));

  // Download and mount-verify before any destructive step so network failure strands no one.
  let appInDmg;
  if (dryRun) {
    console.log(`[dry-run] curl -sfL -o "${dmgPath}" "${config.downloadUrl}"`);
    console.log(`[dry-run] hdiutil attach "${dmgPath}" -mountpoint "${mountPoint}"`);
  } else {
    downloadDmg(config.downloadUrl, dmgPath);
    appInDmg = mountDmgAndFindApp(dmgPath, appFileName, mountPoint);
  }

  // Move user data into backup before touching anything else; restore commands depend on it.
  moveIfExists(config.supportDir, movedSupport, dryRun);
  moveIfExists(config.cacheDir, movedCache, dryRun);
  if (!dryRun) {
    fs.mkdirSync(backupDir, { recursive: true });
    fs.writeFileSync(
      path.join(backupDir, 'manifest.json'),
      JSON.stringify({ config, moved: { supportDir: movedSupport, cacheDir: movedCache }, mode: 'full-reset', createdAt: new Date().toISOString() }, null, 2),
    );
  }

  for (const trace of tracePaths) deletePathIfExists(trace.path, trace.label, dryRun);
  for (const glob of globs) deleteGlobMatches(glob.dir, glob.prefixes, glob.label, dryRun);
  // cfprefsd caches preferences per-process, so plist deletion alone leaves stale state behind.
  runBestEffort('defaults', ['delete', config.bundleId], 'delete cached preferences', dryRun);
  runBestEffort('killall', ['cfprefsd'], 'restart cfprefsd', dryRun);
  runBestEffort('security', ['delete-generic-password', '-s', config.keychainService], 'delete safe-storage keychain item', dryRun);

  if (fs.existsSync(config.appPath)) {
    const trashedApp = path.join(config.homeDir, '.Trash', `${config.appName}.app.full-reset-${timestamp}`);
    if (dryRun) {
      console.log(`[dry-run] mv "${config.appPath}" "${trashedApp}"`);
    } else {
      fs.renameSync(config.appPath, trashedApp);
      console.log(`trashed_app=${trashedApp}`);
    }
  } else {
    console.log(`missing=${config.appPath} (app already absent)`);
  }

  if (dryRun) {
    console.log(`[dry-run] cp -R "<dmg>/${appFileName}" "/Applications/${appFileName}"`);
    console.log(`[dry-run] hdiutil detach "${mountPoint}"`);
  } else {
    try {
      fs.cpSync(appInDmg, path.join('/Applications', appFileName), { recursive: true });
      console.log(`installed=/Applications/${appFileName}`);
    } finally {
      childProcess.spawnSync('hdiutil', ['detach', mountPoint, '-quiet'], { stdio: 'ignore' });
      fs.rmSync(mountPoint, { recursive: true, force: true });
    }
    fs.rmSync(dmgPath, { force: true });
    if (!fs.existsSync(path.join('/Applications', appFileName))) {
      throw new Error(`Install verification failed: /Applications/${appFileName} is missing.`);
    }
  }

  console.log('next=launch the browser once to regenerate a clean profile, then verify the original issue');
  console.log(`next=restore bookmarks: node scripts/chromium-clean-install.mjs restore-bookmarks --browser "${config.displayName}" --from-backup "${backupDir}"`);
  console.log(`next=restore extensions: node scripts/chromium-clean-install.mjs restore-extensions --browser "${config.displayName}" --from-backup "${backupDir}"`);
  return { backupDir, appPath: path.join('/Applications', appFileName) };
}

/** Run the selected command and surface errors as concise CLI failures.
 * @param {string[]} argv Raw command arguments.
 * @returns {void}
 * @example main(['backup', '--browser', 'Chrome'])
 */
export function main(argv = process.argv.slice(2)) {
  const { command, options } = parseArgs(argv);
  if (command === 'backup') {
    backupBrowser(options);
    return;
  }
  if (command === 'restore-bookmarks') {
    restoreBookmarks(options);
    return;
  }
  if (command === 'restore-extensions') {
    restoreExtensions(options);
    return;
  }
  if (command === 'full-reset') {
    fullReset(options);
    return;
  }
  throw new Error(`Unknown command: ${command}`);
}

const isCli = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (isCli) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
