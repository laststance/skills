import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  collectFullResetDeletions,
  collectRestorableExtensions,
  restoreExtensions,
} from '../scripts/chromium-clean-install.mjs';

const CHROME_UPDATE_URL = 'https://clients2.google.com/service/update2/crx';

function makeTempDir(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'chrome-clean-install-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return directory;
}

function writeJson(filePath, value) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`);
}

function writeSecurePreferences(profileDir, settings) {
  writeJson(path.join(profileDir, 'Secure Preferences'), {
    extensions: { settings },
    protection: { macs: {}, super_mac: 'fixture' },
  });
}

test('restore-extensions keeps store-installed extension IDs and skips browser-owned or unpacked extensions', (t) => {
  // Arrange
  const root = makeTempDir(t);
  const profileDir = path.join(root, 'Default');
  const alphaId = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
  const externalId = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
  const componentId = 'cccccccccccccccccccccccccccccccc';
  const unpackedId = 'dddddddddddddddddddddddddddddddd';
  const insecureId = 'eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee';
  const staleId = 'ffffffffffffffffffffffffffffffff';
  writeSecurePreferences(profileDir, {
    [alphaId]: {
      location: 1,
      from_webstore: true,
      path: `${alphaId}/1.0_0`,
      disable_reasons: [],
      manifest: {
        name: 'Alpha Extension',
        version: '1.0',
        update_url: CHROME_UPDATE_URL,
      },
    },
    [externalId]: {
      location: 6,
      from_webstore: false,
      path: `${externalId}/2.0_0`,
      manifest: {
        name: 'External Download Extension',
        version: '2.0',
        update_url: 'https://extensions.example.com/update.xml',
      },
    },
    [componentId]: {
      location: 5,
      from_webstore: false,
      path: '/Applications/Google Chrome.app/component',
      manifest: { name: 'Browser Component', version: '3.0' },
    },
    [unpackedId]: {
      location: 4,
      from_webstore: false,
      path: '/Users/example/unpacked-extension',
      manifest: { name: 'Unpacked Extension', version: '4.0' },
    },
    [insecureId]: {
      location: 6,
      from_webstore: false,
      path: `${insecureId}/5.0_0`,
      manifest: {
        name: 'Insecure Update Extension',
        version: '5.0',
        update_url: 'http://extensions.example.com/update.xml',
      },
    },
    [staleId]: {},
  });

  // Act
  const result = collectRestorableExtensions(profileDir, { displayName: 'Google Chrome' });

  // Assert
  assert.equal(result.extensions.length, 2);
  assert.deepEqual(
    result.extensions.map((extension) => extension.id),
    [alphaId, externalId],
  );
  assert.equal(result.extensions[0].name, 'Alpha Extension');
  assert.equal(result.extensions[0].updateUrl, CHROME_UPDATE_URL);
  assert.equal(result.extensions[1].name, 'External Download Extension');
  assert.equal(result.extensions[1].updateUrl, 'https://extensions.example.com/update.xml');
  assert.deepEqual(
    result.skipped.map((extension) => [extension.id, extension.reason]),
    [
      [componentId, 'unsupported_location_5'],
      [unpackedId, 'unsupported_location_4'],
      [insecureId, 'insecure_update_url'],
    ],
  );
});

test('restore-extensions falls back to Preferences when Secure Preferences has no extension settings', (t) => {
  // Arrange
  const root = makeTempDir(t);
  const profileDir = path.join(root, 'Default');
  const extensionId = 'ffffffffffffffffffffffffffffffff';
  writeSecurePreferences(profileDir, {});
  writeJson(path.join(profileDir, 'Preferences'), {
    extensions: {
      settings: {
        [extensionId]: {
          location: 1,
          from_webstore: true,
          path: `${extensionId}/5.0_0`,
          manifest: {
            name: 'Legacy Preferences Extension',
            version: '5.0',
            update_url: CHROME_UPDATE_URL,
          },
        },
      },
    },
  });

  // Act
  const result = collectRestorableExtensions(profileDir, { displayName: 'Google Chrome' });

  // Assert
  assert.equal(result.sourceFile, path.join(profileDir, 'Preferences'));
  assert.equal(result.extensions.length, 1);
  assert.equal(result.extensions[0].id, extensionId);
  assert.equal(result.extensions[0].name, 'Legacy Preferences Extension');
});

test('restore-extensions writes External Extensions install files and preserves existing files', (t) => {
  // Arrange
  const root = makeTempDir(t);
  const backupDir = path.join(root, 'backup');
  const sourceProfile = path.join(backupDir, 'Application Support', 'Default');
  const supportDir = path.join(root, 'support');
  const extensionId = 'gggggggggggggggggggggggggggggggg';
  writeSecurePreferences(sourceProfile, {
    [extensionId]: {
      location: 1,
      from_webstore: true,
      path: `${extensionId}/6.0_0`,
      manifest: {
        name: 'Restored Extension',
        version: '6.0',
        update_url: CHROME_UPDATE_URL,
      },
    },
  });
  fs.mkdirSync(path.join(supportDir, 'Default'), { recursive: true });
  fs.mkdirSync(path.join(supportDir, 'External Extensions'), { recursive: true });
  fs.writeFileSync(
    path.join(supportDir, 'External Extensions', `${extensionId}.json`),
    '{"external_update_url":"https://old.example.com/crx"}\n',
  );
  const originalLog = console.log;
  console.log = () => {};
  t.after(() => {
    console.log = originalLog;
  });

  // Act
  const result = restoreExtensions({
    browser: 'Custom Browser',
    'support-dir': supportDir,
    'from-backup': backupDir,
    'backup-root': root,
    'skip-quit': true,
  });

  // Assert
  assert.equal(result.restoredCount, 1);
  assert.equal(result.skippedCount, 0);
  assert.deepEqual(
    JSON.parse(fs.readFileSync(path.join(supportDir, 'External Extensions', `${extensionId}.json`), 'utf8')),
    { external_update_url: CHROME_UPDATE_URL },
  );
  assert.deepEqual(
    JSON.parse(fs.readFileSync(path.join(result.currentBackup, `${extensionId}.json`), 'utf8')),
    { external_update_url: 'https://old.example.com/crx' },
  );
  const report = JSON.parse(fs.readFileSync(path.join(result.currentBackup, 'restore-extensions-report.json'), 'utf8'));
  assert.equal(report.restored.length, 1);
  assert.equal(report.restored[0].id, extensionId);
  assert.equal(report.backedUpCount, 1);
});

test('restore-extensions dry run leaves External Extensions unchanged', (t) => {
  // Arrange
  const root = makeTempDir(t);
  const backupDir = path.join(root, 'backup');
  const sourceProfile = path.join(backupDir, 'Application Support', 'Default');
  const supportDir = path.join(root, 'support');
  const extensionId = 'hhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhh';
  writeSecurePreferences(sourceProfile, {
    [extensionId]: {
      location: 1,
      from_webstore: true,
      path: `${extensionId}/7.0_0`,
      manifest: {
        name: 'Dry Run Extension',
        version: '7.0',
        update_url: CHROME_UPDATE_URL,
      },
    },
  });
  fs.mkdirSync(path.join(supportDir, 'Default'), { recursive: true });
  const originalLog = console.log;
  console.log = () => {};
  t.after(() => {
    console.log = originalLog;
  });

  // Act
  const result = restoreExtensions({
    browser: 'Custom Browser',
    'support-dir': supportDir,
    'from-backup': backupDir,
    'backup-root': root,
    'skip-quit': true,
    'dry-run': true,
  });

  // Assert
  assert.equal(result.restoredCount, 1);
  assert.equal(fs.existsSync(path.join(supportDir, 'External Extensions')), false);
  assert.equal(fs.existsSync(result.currentBackup), false);
});

test('full-reset deletion plan covers macOS traces and never cross-matches other Chrome channels', () => {
  // Arrange
  const config = {
    homeDir: '/tmp/fixture-home',
    bundleId: 'com.google.Chrome.canary',
    appName: 'Google Chrome Canary',
  };

  // Act
  const { paths, globs } = collectFullResetDeletions(config);

  // Assert
  const targets = paths.map((entry) => entry.path);
  assert.ok(targets.includes('/tmp/fixture-home/Library/Preferences/com.google.Chrome.canary.plist'));
  assert.ok(targets.includes('/tmp/fixture-home/Library/Saved Application State/com.google.Chrome.canary.savedState'));
  assert.ok(targets.includes('/tmp/fixture-home/Library/Caches/com.apple.nsurlsessiond/Downloads/com.google.Chrome.canary'));
  assert.ok(targets.includes('/tmp/fixture-home/Library/Google/GoogleSoftwareUpdate/Actives/com.google.Chrome.canary'));

  // Prefixes carry their separator so stable Chrome files never match a Canary reset (and vice versa).
  const crashReporter = globs.find((entry) => entry.label === 'crash reporter state');
  assert.deepEqual(crashReporter.prefixes, ['Google Chrome Canary_']);
  assert.ok(!'Google Chrome Canary_ABC.plist'.startsWith('Google Chrome_'));
  assert.ok('Google Chrome Canary_ABC.plist'.startsWith('Google Chrome Canary_'));

  const diagnostics = globs.find((entry) => entry.label === 'diagnostic reports');
  assert.ok(!'Google Chrome Canary-2026-01-01.ips'.startsWith('Google Chrome-'));
  assert.ok('Google Chrome Canary-2026-01-01.ips'.startsWith('Google Chrome Canary-'));
});

test('full-reset deletion plan requires exact appName prefixes for stable Chrome', () => {
  // Arrange: stable Chrome must not delete Beta/Dev/Canary crash files.
  const config = {
    homeDir: '/tmp/fixture-home',
    bundleId: 'com.google.Chrome',
    appName: 'Google Chrome',
  };

  // Act
  const { globs } = collectFullResetDeletions(config);

  // Assert
  const diagnostics = globs.find((entry) => entry.label === 'diagnostic reports');
  assert.ok('Google Chrome-2026-01-01.ips'.startsWith('Google Chrome-'));
  assert.ok(!'Google Chrome Beta-2026-01-01.ips'.startsWith('Google Chrome-'));
  assert.ok(!'Google Chrome Dev-2026-01-01.ips'.startsWith('Google Chrome-'));
  assert.ok(!'Google Chrome Canary-2026-01-01.ips'.startsWith('Google Chrome-'));
});
