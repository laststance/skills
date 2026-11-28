import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const script = path.resolve(import.meta.dirname, '..', 'scripts', 'clean-my-mac.mjs');

function makeFixture(t) {
  // Arrange: build a miniature macOS home directory with deterministic cleanup candidates.
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'clean-my-mac-test-'));
  t.after(() => fs.rmSync(fixture, { recursive: true, force: true }));

  const home = path.join(fixture, 'home');
  const trash = path.join(fixture, 'trash');
  const state = path.join(fixture, 'state');
  const systemLibrary = path.join(fixture, 'system-library');
  const applications = path.join(fixture, 'applications');
  const volumes = path.join(fixture, 'volumes');
  const documents = path.join(home, 'Documents');
  const payload = Buffer.alloc(24 * 1024, 'x');

  fs.mkdirSync(path.join(home, 'Library', 'Caches', 'com.example.App'), { recursive: true });
  fs.writeFileSync(path.join(home, 'Library', 'Caches', 'com.example.App', 'cache.db'), payload);
  fs.mkdirSync(path.join(home, 'Library', 'Caches', 'Codex'), { recursive: true });
  fs.writeFileSync(path.join(home, 'Library', 'Caches', 'Codex', 'cache.db'), payload);
  fs.mkdirSync(path.join(home, 'Library', 'Caches', 'com.example.pnpm'), { recursive: true });
  fs.writeFileSync(path.join(home, 'Library', 'Caches', 'com.example.pnpm', 'cache.db'), payload);
  fs.mkdirSync(path.join(home, 'Library', 'Caches', 'com.node'), { recursive: true });
  fs.writeFileSync(path.join(home, 'Library', 'Caches', 'com.node', 'cache.db'), payload);
  fs.mkdirSync(path.join(home, '.local', 'share', 'claude', 'versions', '2.0.9'), { recursive: true });
  fs.writeFileSync(path.join(home, '.local', 'share', 'claude', 'versions', '2.0.9', 'claude'), payload);
  fs.mkdirSync(path.join(home, '.local', 'share', 'claude', 'versions', '2.0.10'), { recursive: true });
  fs.writeFileSync(path.join(home, '.local', 'share', 'claude', 'versions', '2.0.10', 'claude'), payload);
  fs.writeFileSync(path.join(home, '.local', 'share', 'claude', 'versions', 'notes.txt'), payload);
  fs.mkdirSync(path.join(home, '.local', 'bin'), { recursive: true });
  fs.symlinkSync(path.join('..', 'share', 'claude', 'versions', '2.0.10'), path.join(home, '.local', 'bin', 'claude'));
  fs.mkdirSync(path.join(home, 'Library', 'Logs'), { recursive: true });
  fs.writeFileSync(path.join(home, 'Library', 'Logs', 'example.log'), payload);
  fs.mkdirSync(path.join(home, '.claude', 'telemetry'), { recursive: true });
  fs.writeFileSync(path.join(home, '.claude', 'telemetry', 'event.json'), '{}');
  fs.mkdirSync(path.join(home, 'Library', 'Containers', 'com.apple.mail', 'Data', 'Library', 'Mail Downloads'), { recursive: true });
  fs.writeFileSync(path.join(home, 'Library', 'Containers', 'com.apple.mail', 'Data', 'Library', 'Mail Downloads', 'attachment.pdf'), payload);
  fs.mkdirSync(path.join(home, 'Downloads'), { recursive: true });
  const installer = path.join(home, 'Downloads', 'old-installer.dmg');
  fs.writeFileSync(installer, payload);
  const oldDate = new Date(Date.now() - 20 * 24 * 60 * 60 * 1000);
  fs.utimesSync(installer, oldDate, oldDate);
  fs.mkdirSync(documents, { recursive: true });
  fs.writeFileSync(path.join(documents, 'large-video.mov'), payload);
  fs.writeFileSync(path.join(documents, 'photo-a.jpg'), payload);
  fs.mkdirSync(path.join(documents, 'copies'), { recursive: true });
  fs.writeFileSync(path.join(documents, 'copies', 'photo-a-copy.jpg'), payload);
  fs.mkdirSync(path.join(documents, 'Photos Library.photoslibrary', 'originals'), { recursive: true });
  fs.writeFileSync(path.join(documents, 'Photos Library.photoslibrary', 'originals', 'master-image'), payload);
  fs.mkdirSync(path.join(trash), { recursive: true });
  fs.writeFileSync(path.join(trash, 'already-trashed.txt'), payload);
  fs.mkdirSync(path.join(systemLibrary, 'Caches'), { recursive: true });
  fs.mkdirSync(path.join(systemLibrary, 'Logs'), { recursive: true });
  fs.mkdirSync(applications, { recursive: true });
  fs.mkdirSync(volumes, { recursive: true });

  return { fixture, home, trash, state, systemLibrary, applications, volumes, documents };
}

function envFor(fixture) {
  return {
    ...process.env,
    CMM_HOME: fixture.home,
    CMM_TRASH_DIR: fixture.trash,
    CMM_STATE_DIR: fixture.state,
    CMM_SYSTEM_LIBRARY_DIR: fixture.systemLibrary,
    CMM_APPLICATIONS_DIR: fixture.applications,
    CMM_VOLUMES_DIR: fixture.volumes
  };
}

function writeBmpFixture(target, delta) {
  const width = 256;
  const height = 256;
  const rowSize = width * 3;
  const pixelBytes = rowSize * height;
  const header = Buffer.alloc(54);
  header.write('BM', 0, 'ascii');
  header.writeUInt32LE(54 + pixelBytes, 2);
  header.writeUInt32LE(54, 10);
  header.writeUInt32LE(40, 14);
  header.writeInt32LE(width, 18);
  header.writeInt32LE(height, 22);
  header.writeUInt16LE(1, 26);
  header.writeUInt16LE(24, 28);
  header.writeUInt32LE(pixelBytes, 34);
  const pixels = Buffer.alloc(pixelBytes);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const value = (x + y + delta) % 256;
      const offset = y * rowSize + x * 3;
      pixels[offset] = value;
      pixels[offset + 1] = Math.min(255, value + 10);
      pixels[offset + 2] = Math.max(0, value - 10);
    }
  }
  fs.writeFileSync(target, Buffer.concat([header, pixels]));
}

function runCli(fixture, args) {
  return execFileSync(process.execPath, [script, ...args], {
    cwd: path.resolve(import.meta.dirname, '..'),
    env: envFor(fixture),
    encoding: 'utf8'
  });
}

function scanFixture(fixture, extraArgs = []) {
  const reportPath = path.join(fixture.fixture, 'report.json');
  runCli(fixture, [
    'scan',
    '--categories', 'system-junk,ai-clutter,mail-attachments,trash-bins,large-files,duplicates,mole-clean',
    '--root', fixture.documents,
    '--min-large-mb', '0.01',
    '--min-duplicate-mb', '0.01',
    '--output', reportPath,
    ...extraArgs
  ]);
  return { reportPath, report: JSON.parse(fs.readFileSync(reportPath, 'utf8')) };
}

test('scan separates preselected regenerable junk from manual-review clutter', (t) => {
  // Arrange
  const fixture = makeFixture(t);

  // Act
  const { report } = scanFixture(fixture);

  // Assert
  const cache = report.items.find((item) => item.group === 'User Cache Files' && item.path === path.join(fixture.home, 'Library', 'Caches', 'com.example.App'));
  assert.equal(cache.preselected, true);
  assert.equal(cache.action, 'trash');
  const actionInventoryPaths = report.items
    .filter((item) => !['large-files', 'duplicates', 'similar-images'].includes(item.category))
    .map((item) => item.path);
  assert.equal(new Set(actionInventoryPaths).size, actionInventoryPaths.length);
  const overlappingCodexRows = report.items.filter((item) => item.path === path.join(fixture.home, 'Library', 'Caches', 'Codex'));
  assert.equal(overlappingCodexRows.length, 1);
  const packageCache = report.items.find((item) => item.path === path.join(fixture.home, 'Library', 'Caches', 'com.example.pnpm'));
  assert.equal(packageCache.preselected, false);
  assert.equal(packageCache.review, 'manual-cache-review');
  const runningCache = report.items.find((item) => item.path === path.join(fixture.home, 'Library', 'Caches', 'com.node'));
  assert.equal(runningCache.preselected, false);
  assert.equal(runningCache.review, 'running-app-cache');
  const oldVersion = report.items.find((item) => item.path === path.join(fixture.home, '.local', 'share', 'claude', 'versions', '2.0.9'));
  assert.equal(oldVersion.preselected, true);
  assert.equal(report.items.some((item) => item.path.endsWith('2.0.10')), false);
  assert.equal(report.items.some((item) => item.path.endsWith('notes.txt')), false);
  const aiCache = report.items.find((item) => item.group === 'Claude telemetry');
  assert.equal(aiCache.preselected, true);
  const attachment = report.items.find((item) => item.group === 'Mail downloaded attachments');
  assert.equal(attachment.preselected, false);
  const installer = report.items.find((item) => item.group === 'Old Installers');
  assert.equal(installer.preselected, false);
  const largeFile = report.items.find((item) => item.category === 'large-files');
  assert.equal(largeFile.preselected, false);
  const duplicate = report.items.find((item) => item.category === 'duplicates');
  assert.equal(duplicate.duplicateOf, path.join(fixture.documents, 'photo-a.jpg'));
  assert.equal(duplicate.preselected, false);
  const trashed = report.items.find((item) => item.category === 'trash-bins');
  assert.equal(trashed.action, 'permanent');
  assert.equal(trashed.preselected, false);
  assert.equal(report.items.some((item) => item.path.includes('.photoslibrary')), false);
});

test('clean moves only preselected junk to Trash in dry-run and real modes', (t) => {
  // Arrange
  const fixture = makeFixture(t);
  const { reportPath, report } = scanFixture(fixture);
  const cacheDir = report.items.find((item) => item.group === 'User Cache Files' && item.path === path.join(fixture.home, 'Library', 'Caches', 'com.example.App')).path;
  const telemetryDir = report.items.find((item) => item.group === 'Claude telemetry').path;
  const attachment = report.items.find((item) => item.group === 'Mail downloaded attachments').path;
  const duplicate = report.items.find((item) => item.category === 'duplicates').path;
  const alreadyTrashed = report.items.find((item) => item.category === 'trash-bins').path;

  // Act: first prove that omitting --yes is non-destructive.
  const dryRunOutput = path.join(fixture.fixture, 'dry-run.json');
  runCli(fixture, ['clean', '--report', reportPath, '--output', dryRunOutput]);
  const dryRun = JSON.parse(fs.readFileSync(dryRunOutput, 'utf8'));

  // Assert
  assert.equal(dryRun.dryRun, true);
  assert.equal(fs.existsSync(cacheDir), true);
  assert.equal(fs.existsSync(telemetryDir), true);

  // Act: run the same review with explicit confirmation.
  const cleanOutput = path.join(fixture.fixture, 'clean.json');
  runCli(fixture, ['clean', '--report', reportPath, '--yes', '--output', cleanOutput]);
  const cleaned = JSON.parse(fs.readFileSync(cleanOutput, 'utf8'));

  // Assert
  assert.equal(cleaned.summary.errors, 0);
  assert.equal(fs.existsSync(cacheDir), false);
  assert.equal(fs.existsSync(telemetryDir), false);
  assert.equal(fs.existsSync(attachment), true);
  assert.equal(fs.existsSync(duplicate), true);
  assert.equal(fs.existsSync(alreadyTrashed), true);
  assert.ok(cleaned.moved.some((entry) => entry.item.path === cacheDir && entry.destination.startsWith(fixture.trash)));
  assert.equal(fs.existsSync(cleaned.manifestPath), true);
});

test('clean refuses files that changed after the scan report', (t) => {
  // Arrange
  const fixture = makeFixture(t);
  const { reportPath, report } = scanFixture(fixture);
  const logFile = report.items.find((item) => item.group === 'User Log Files').path;
  fs.appendFileSync(logFile, 'changed after review');

  // Act
  const cleanOutput = path.join(fixture.fixture, 'stale-clean.json');
  runCli(fixture, ['clean', '--report', reportPath, '--yes', '--output', cleanOutput]);
  const cleaned = JSON.parse(fs.readFileSync(cleanOutput, 'utf8'));

  // Assert
  assert.equal(fs.existsSync(logFile), true);
  assert.ok(cleaned.skipped.some((entry) => entry.item.path === logFile && entry.reason.includes('changed since scan')));
});

test('scan groups visually similar images without marking them for deletion', (t) => {
  // Arrange
  const fixture = makeFixture(t);
  const first = path.join(fixture.documents, 'gradient-a.bmp');
  const second = path.join(fixture.documents, 'gradient-b.bmp');
  writeBmpFixture(first, 0);
  writeBmpFixture(second, 0);
  // Change one source pixel only: visually similar, but not byte-identical.
  const secondBytes = fs.readFileSync(second);
  secondBytes[100] = secondBytes[100] === 255 ? 254 : secondBytes[100] + 1;
  fs.writeFileSync(second, secondBytes);
  const reportPath = path.join(fixture.fixture, 'similar-report.json');

  // Act
  runCli(fixture, [
    'scan',
    '--categories', 'similar-images',
    '--root', fixture.documents,
    '--output', reportPath
  ]);
  const report = JSON.parse(fs.readFileSync(reportPath, 'utf8'));

  // Assert
  const similar = report.items.find((item) => item.category === 'similar-images');
  assert.ok(similar, 'expected a similar-image row');
  assert.equal(similar.preselected, false);
  assert.ok([first, second].includes(similar.path));
  assert.ok([first, second].includes(similar.similarTo));
  assert.notEqual(similar.path, similar.similarTo);
});

function runCliExpectingFailure(fixture, args) {
  return spawnSync(process.execPath, [script, ...args], {
    cwd: path.resolve(import.meta.dirname, '..'),
    env: envFor(fixture),
    encoding: 'utf8'
  });
}

test('scan accepts a positional path as the scan root', (t) => {
  // Arrange
  const fixture = makeFixture(t);
  const reportPath = path.join(fixture.fixture, 'positional-report.json');

  // Act
  runCli(fixture, [
    'scan', fixture.documents,
    '--categories', 'large-files',
    '--min-large-mb', '0.01',
    '--output', reportPath
  ]);
  const report = JSON.parse(fs.readFileSync(reportPath, 'utf8'));

  // Assert
  assert.equal(report.root, fixture.documents);
  assert.ok(report.items.some((item) => item.path === path.join(fixture.documents, 'large-video.mov')));
});

test('scan rejects a positional path that disagrees with --root', (t) => {
  // Arrange
  const fixture = makeFixture(t);

  // Act
  const result = runCliExpectingFailure(fixture, [
    'scan', fixture.documents,
    '--root', fixture.home,
    '--categories', 'large-files'
  ]);

  // Assert
  assert.equal(result.status, 64);
  assert.match(result.stderr, /conflicting scan roots/);
});

test('scan rejects a root that does not exist', (t) => {
  // Arrange
  const fixture = makeFixture(t);

  // Act
  const result = runCliExpectingFailure(fixture, [
    'scan', path.join(fixture.fixture, 'missing-directory'),
    '--categories', 'large-files'
  ]);

  // Assert
  assert.equal(result.status, 64);
  assert.match(result.stderr, /scan root does not exist/);
});

test('scan rejects extra positional arguments instead of ignoring them', (t) => {
  // Arrange
  const fixture = makeFixture(t);

  // Act
  const result = runCliExpectingFailure(fixture, [
    'scan', fixture.documents, fixture.home,
    '--categories', 'large-files'
  ]);

  // Assert
  assert.equal(result.status, 64);
  assert.match(result.stderr, /unexpected scan arguments/);
});

test('bare flush-dns behaves like the maintenance dry-run', (t) => {
  // Arrange
  const fixture = makeFixture(t);

  // Act
  const output = runCli(fixture, ['flush-dns']);
  const result = JSON.parse(output);

  // Assert
  assert.equal(result.kind, 'flush-dns');
  assert.equal(result.dryRun, true);
});

test('clean skips rows nested inside a selected directory instead of failing', (t) => {
  // Arrange: a generated-output directory whose large file is also inventoried as a separate row.
  const fixture = makeFixture(t);
  const projectBuild = path.join(fixture.documents, 'project', 'build');
  fs.mkdirSync(projectBuild, { recursive: true });
  const nestedFile = path.join(projectBuild, 'big-output.bin');
  fs.writeFileSync(nestedFile, Buffer.alloc(24 * 1024, 'y'));
  const reportPath = path.join(fixture.fixture, 'nested-report.json');
  runCli(fixture, [
    'scan',
    '--categories', 'mole-clean,large-files',
    '--root', fixture.documents,
    '--min-large-mb', '0.01',
    '--output', reportPath
  ]);
  const report = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
  assert.ok(report.items.some((item) => item.path === projectBuild), 'expected a project-output row for the build directory');
  assert.ok(report.items.some((item) => item.path === nestedFile), 'expected a large-file row for the nested file');

  // Act
  const cleanOutput = path.join(fixture.fixture, 'nested-clean.json');
  runCli(fixture, ['clean', '--report', reportPath, '--yes', '--include-manual', '--categories', 'mole-clean,large-files', '--output', cleanOutput]);
  const cleaned = JSON.parse(fs.readFileSync(cleanOutput, 'utf8'));

  // Assert
  assert.equal(cleaned.summary.errors, 0);
  assert.equal(fs.existsSync(projectBuild), false);
  assert.ok(cleaned.moved.some((entry) => entry.item.path === projectBuild));
  const covered = cleaned.skipped.find((entry) => entry.item.path === nestedFile);
  assert.ok(covered, 'expected the nested file row to be skipped as covered');
  assert.match(covered.reason, /covered by selected directory/);
  const buildMove = cleaned.moved.find((entry) => entry.item.path === projectBuild);
  assert.equal(fs.existsSync(path.join(buildMove.destination, 'big-output.bin')), true);
});
