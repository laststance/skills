import test from 'node:test';
import assert from 'node:assert/strict';
import { matchInventory } from '../scripts/match.mjs';
import { compareAssessments } from '../scripts/assessment.mjs';
import { renderReport } from '../scripts/report.mjs';

test('a disabled browser extension matches only its exact ID, affected version and browser host', () => {
  // Arrange
  const inventory = { browserExtensions: [
    { browser: 'chrome', id: 'a'.repeat(32), version: '1.2.3', active: false, path: '/synthetic/chrome/old' },
    { browser: 'edge', id: 'a'.repeat(32), version: '1.2.3', active: true, path: '/synthetic/edge/current' },
    { browser: 'chrome', id: 'b'.repeat(32), name: 'Same display name', version: '1.2.3', path: '/synthetic/chrome/other' },
  ] };
  const news = { items: [{ id: 'GHSA-fixture-browser', title: 'Extension issue', needsReview: false, url: 'https://github.com/advisories/GHSA-fixture-browser',
    affected: [{ ecosystem: 'Chrome Web Store', name: 'a'.repeat(32), range: '< 2.0.0', fixed: '2.0.0' }] }] };
  // Act
  const result = matchInventory(inventory, news);
  // Assert
  assert.equal(result.findings.length, 1);
  assert.equal(result.findings[0].status, '可能性高');
  assert.equal(result.findings[0].product, 'chrome: aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
  assert.deepEqual(result.findings[0].localEvidence, ['/synthetic/chrome/old']);
  assert.equal(result.findings[0].impact.executionConfirmed, false);
});

test('every affected range is checked before an installed extension is classified outside the advisory', () => {
  // Arrange
  const inventory = { extensions: [{ editor: 'zed', id: 'example', version: '2.5.0', path: '/synthetic/zed' }] };
  const affected = [{ ecosystem: 'Zed', name: 'example', range: '< 1.0.0' }, { ecosystem: 'Zed', name: 'example', range: '>= 2.0.0, < 3.0.0' }];
  // Act
  const first = matchInventory(inventory, { items: [{ id: 'GHSA-fixture-ranges', needsReview: false, affected }] });
  const reversed = matchInventory(inventory, { items: [{ id: 'GHSA-fixture-ranges', needsReview: false, affected: [...affected].reverse() }] });
  // Assert
  assert.deepEqual(first.findings.map(item => item.status), ['可能性高']);
  assert.deepEqual(reversed.findings.map(item => item.status), ['可能性高']);
  assert.equal(first.findings[0].reasonCode, 'extension-advisory-affected');
});

test('unread JetBrains product profiles prevent an absent-plugin conclusion from another completed profile', () => {
  // Arrange
  const inventory = { extensions: [], coverage: [{ area: 'jetbrains-profiles', status: 'partial' }, { area: 'jetbrains-extensions', status: 'complete' }] };
  const news = { items: [{ id: 'GHSA-fixture-jetbrains', affected: [{ ecosystem: 'JetBrains', name: 'org.example.plugin', range: '< 2.0.0' }] }] };
  // Act
  const result = matchInventory(inventory, news, { packages: { coverage: [{ area: 'package-extraction', status: 'complete' }] } });
  // Assert
  assert.equal(result.newsAssessment[0].relevance, '確認候補');
});

test('a Chrome Web Store advisory remains a review candidate for the same ID installed in Brave', () => {
  // Arrange
  const inventory = { browserExtensions: [{ browser: 'brave', id: 'a'.repeat(32), version: '1.2.3', source: 'unknown', path: '/synthetic/brave' }],
    coverage: [{ area: 'chrome-extensions', status: 'absent' }, { area: 'chrome-canary-extensions', status: 'absent' }] };
  const news = { items: [{ id: 'GHSA-fixture-cross-store', needsReview: false, affected: [{ ecosystem: 'Chrome Web Store', name: 'a'.repeat(32), versions: ['1.2.3'] }] }] };
  // Act
  const result = matchInventory(inventory, news);
  // Assert
  assert.equal(result.findings.length, 0);
  assert.equal(result.newsAssessment[0].relevance, '確認候補');
  assert.deepEqual(result.newsAssessment[0].matchedProducts, ['aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa']);
});

test('opaque JetBrains IDs with different letter case never establish the same installed identity', () => {
  // Arrange
  const inventory = { extensions: [{ editor: 'jetbrains', id: 'org.Example.Plugin', version: '1.2.3', path: '/synthetic/jetbrains' }] };
  const news = { items: [{ id: 'GHSA-fixture-case', needsReview: false, affected: [{ ecosystem: 'JetBrains', name: 'org.example.plugin', versions: ['1.2.3'] }] }] };
  // Act
  const result = matchInventory(inventory, news);
  // Assert
  assert.equal(result.findings.length, 0);
});

test('one advisory keeps separate observations for matching editor IDs in different editor profiles', () => {
  // Arrange
  const inventory = { extensions: [
    { editor: 'vscode', id: 'example.plugin', version: '1.2.3', path: '/synthetic/vscode' },
    { editor: 'cursor', id: 'example.plugin', version: '1.2.3', path: '/synthetic/cursor' },
    { editor: 'jetbrains', id: 'example.plugin', version: '1.2.3', path: '/synthetic/jetbrains' },
  ] };
  const news = { items: [{ id: 'GHSA-fixture-editors', needsReview: false, affected: [{ ecosystem: 'VSCode', name: 'example.plugin', versions: ['1.2.3'] }] }] };
  // Act
  const result = matchInventory(inventory, news);
  const previous = compareAssessments([], result.findings);
  const current = matchInventory({ extensions: inventory.extensions.slice(0, 1) }, news);
  const changes = compareAssessments(previous.snapshot, current.findings);
  // Assert
  assert.deepEqual(result.findings.map(item => item.product).sort(), ['cursor: example.plugin', 'vscode: example.plugin']);
  assert.equal(changes.continuing.length, 1);
  assert.equal(changes.resolved.length, 0);
  assert.equal(changes.unconfirmed.length, 1);
  assert.equal(changes.unconfirmed[0].product, 'cursor: example.plugin');
});

test('an editor-specific malicious distribution never transfers to another editor with the same publisher ID', () => {
  // Arrange
  const inventory = { extensions: [{ editor: 'vscode', id: 'example.plugin', version: '1.2.3', path: '/synthetic/vscode' }] };
  const news = { items: [{ id: 'GHSA-fixture-malware', needsReview: false, advisoryType: 'malware', affected: [{ ecosystem: 'VSCode', editor: 'cursor', name: 'example.plugin', versions: ['1.2.3'] }] }] };
  // Act
  const result = matchInventory(inventory, news);
  // Assert
  assert.equal(result.findings.length, 0);
});

test('unreviewed text, unsupported versions and unverified distribution sources cannot establish affected extension versions', () => {
  // Arrange
  const inventory = { extensions: [{ editor: 'zed', id: 'example', version: '1.2.3', path: '/synthetic/zed', source: 'unknown' }] };
  const news = { items: [
    { id: 'GHSA-fixture-text', needsReview: true, affected: [{ ecosystem: 'Zed', name: 'example', versions: ['1.2.3'] }] },
    { id: 'GHSA-fixture-range', needsReview: false, affected: [{ ecosystem: 'Zed', name: 'example', range: '^1.0.0' }] },
    { id: 'GHSA-fixture-source', needsReview: false, affected: [{ ecosystem: 'Zed', name: 'example', versions: ['1.2.3'], source: 'marketplace' }] },
    { id: 'GHSA-fixture-withdrawn', needsReview: false, withdrawnAt: '2026-11-01', affected: [{ ecosystem: 'Zed', name: 'example', versions: ['1.2.3'] }] },
  ] };
  // Act
  const result = matchInventory(inventory, news);
  // Assert
  assert.deepEqual(result.findings.map(item => item.status), ['可能性あり', '可能性あり']);
});

test('completed dependency queries never establish that an uninspected browser extension is absent', () => {
  // Arrange
  const inventory = { browserExtensions: [], coverage: [{ area: 'chrome-extensions', status: 'partial' }] };
  const news = { items: [{ id: 'GHSA-fixture-coverage', affected: [{ ecosystem: 'Chrome Web Store', name: 'a'.repeat(32), range: '< 2.0.0' }] }] };
  // Act
  const result = matchInventory(inventory, news, { packages: { coverage: [{ area: 'package-extraction', status: 'complete' }] } });
  // Assert
  assert.equal(result.newsAssessment[0].relevance, '確認候補');
});

test('reports omit unscanned unmatched extensions in both languages while never leaking secret fields', () => {
  // Arrange
  const inventory = { extensions: [{ editor: 'zed', id: 'example', name: 'Example', version: '1.2.3', active: null, path: '/synthetic/zed', token: 'DO_NOT_RETAIN' }],
    browserExtensions: [{ browser: 'zen', id: 'example@extension.test', version: '2.3.4', active: false, path: '/synthetic/zen' }],
    coverage: [{ area: 'other-editor-extensions', status: 'unsupported', product: 'Unsupported editor', reasonCode: 'editor-reader-unsupported' }] };
  // Act
  const japanese = renderReport({ inventory, language: 'JA' });
  const english = renderReport({ inventory, language: 'EN' });
  // Assert
  assert.match(japanese, /特定のエディタ本体・エディタ拡張・ブラウザ拡張を対象とするCVE・告知の一致はありませんでした/);
  assert.match(japanese, /拡張のソースコード解析や実行は行わず/);
  assert.match(japanese, /個別CVEと無関係な未スキャン拡張一覧はレポート本文に表示せず/);
  assert.doesNotMatch(japanese, /未確認（取得済み告知にID一致なし）/);
  assert.doesNotMatch(japanese, /example&#64;extension\.test/);
  assert.match(english, /No retrieved public vulnerability or malicious-distribution advisory matched/);
  assert.match(english, /extension source code was neither statically analyzed nor executed/);
  assert.match(english, /Unmatched extensions are omitted from this report/);
  assert.doesNotMatch(english, /Unassessed; no ID match in retrieved advisories/);
  assert.doesNotMatch(english, /[\u3040-\u30ff\u3400-\u9fff]/);
  assert.equal((japanese + english).includes('DO_NOT_RETAIN'), false);
});

test('installed editor applications are shown only when matched by an advisory assessment', () => {
  // Arrange
  const inventory = { applications: [
    { name: 'Code', bundleId: 'com.microsoft.VSCode', version: '1.117.0', path: '/synthetic/Code.app', components: [{ name: 'electron', version: '40.0.0' }] },
    { name: 'Xcode', bundleId: 'com.apple.dt.Xcode', version: '27.2', path: '/synthetic/Xcode.app' },
    { name: 'Claude Code URL Handler', bundleId: 'com.anthropic.claude-code-url-handler', version: '1.0.0' },
  ] };
  const matchedFindings = [{ id: 'security-update:com.apple.dt.Xcode:27.2', product: 'Xcode', version: '27.2', fixed: '27.2', status: '影響なし', reasonCode: 'security-release-reached',
    installationEvidence: [{ path: '/synthetic/Xcode.app', version: '27.2' }] }];
  // Act
  const withoutAdvisory = renderReport({ inventory, language: 'EN' });
  const withAdvisory = renderReport({ inventory, match: { findings: matchedFindings }, language: 'EN' });
  // Assert
  assert.doesNotMatch(withoutAdvisory, /individual CVE applicability unassessed/);
  assert.doesNotMatch(withoutAdvisory, /Editor applications/);
  assert.match(withAdvisory, /Editor applications \(advisory matched\)/);
  assert.match(withAdvisory, /Xcode \/ com\.apple\.dt\.Xcode \| 27\.2/);
  assert.match(withAdvisory, /27\.2 \(applied\)/);
  assert.doesNotMatch(withAdvisory, /Code \/ com\.microsoft\.VSCode/);
  assert.doesNotMatch(withAdvisory, /Claude Code URL Handler/);
});

test('a browser advisory assessment reports only the matched extension and never leaks to another extension sharing the same profile path', () => {
  // Arrange
  const inventory = { browserExtensions: [
    { browser: 'firefox', id: 'affected@extension.test', version: '1.2.3', active: true, path: '/synthetic/profile' },
    { browser: 'firefox', id: 'other@extension.test', version: '1.2.3', active: true, path: '/synthetic/profile' },
  ] };
  const news = { items: [{ id: 'GHSA-fixture-profile', title: 'Firefox extension issue', needsReview: false, url: 'https://github.com/advisories/GHSA-fixture-profile',
    affected: [{ ecosystem: 'Firefox Add-ons', name: 'affected@extension.test', versions: ['1.2.3'], fixed: '1.2.4' }] }] };
  // Act
  const match = matchInventory(inventory, news);
  const report = renderReport({ inventory, match, language: 'EN' });
  // Assert
  const extensionSection = report.split('### Editor and browser extension observations')[1].split('### Compromise indicators')[0];
  assert.match(report.split('\n').find(line => line.includes('firefox: affected&#64;extension.test')), /Likely affected.*1\.2\.4 \(unpatched — upgrade needed\)/);
  assert.match(extensionSection.split('\n').find(line => line.includes('affected&#64;extension.test')), /Affected version installed \(unpatched — action needed\)/);
  assert.match(extensionSection, /Safe remediation guide:/);
  assert.equal(report.includes('other&#64;extension.test'), false);
});

test('bare generic extension IDs like html and Docker never match unrelated Swift or Docker Desktop advisories', () => {
  // Arrange
  const inventory = {
    extensions: [
      { editor: 'zed', id: 'html', name: 'HTML', version: '0.3.2', path: '/synthetic/zed/html' },
      { editor: 'jetbrains', profile: 'WebStorm2026.3', id: 'Docker', name: 'Docker', version: '263.7307.215', path: '/synthetic/jb/docker' },
    ],
    coverage: [{ area: 'zed-extensions', status: 'complete' }, { area: 'jetbrains-profiles', status: 'complete' }, { area: 'jetbrains-extensions', status: 'complete' }],
  };
  const news = { items: [
    { id: 'GHSA-4hfh-fch3-5q7p', title: 'Leaf-kit html escaping does not work on extended grapheme cluster', needsReview: false,
      url: 'https://github.com/advisories/GHSA-4hfh-fch3-5q7p', affected: [{ ecosystem: 'swift', name: 'github.com/vapor/leaf-kit', range: '>= 1.13.0, < 1.14.1', fixed: '1.14.1' }] },
    { id: 'docker-desktop-update', title: 'Docker Desktop 4.86.0 security update: CVE-2026-17106', url: 'https://docs.docker.com/security/security-announcements/#docker-desktop-4860' },
  ] };
  // Act
  const match = matchInventory(inventory, news);
  const report = renderReport({ inventory, match, language: 'JA' });
  // Assert
  assert.equal(match.findings.length, 0);
  assert.equal(match.newsAssessment.some(item => (item.matchedProducts || []).includes('html')), false);
  assert.equal(match.newsAssessment.some(item => (item.matchedProducts || []).includes('Docker')), false);
  assert.match(report, /特定のエディタ本体・エディタ拡張・ブラウザ拡張を対象とするCVE・告知の一致はありませんでした/);
});

test('a VS Code extension CVE filed under npm checks installed affected, patched, absent and incomplete states', () => {
  // Arrange
  const advisory = {
    id: 'GHSA-9q2g-22gh-hmgg', aliases: ['CVE-2026-69154'],
    title: 'Coder VS Code extension allowed workspace settings to trigger command execution',
    url: 'https://github.com/advisories/GHSA-9q2g-22gh-hmgg', needsReview: false, severity: 'HIGH',
    affected: [{ ecosystem: 'npm', name: 'coder.coder-remote', range: '>= 0.1.20, < 1.14.6', fixed: '1.14.6' }],
  };
  const completeCoverage = [
    { area: 'vscode-extensions', status: 'complete' },
    { area: 'vscode-insiders-extensions', status: 'absent' },
    { area: 'cursor-extensions', status: 'complete' },
  ];
  // Act
  const affectedMatch = matchInventory({ extensions: [{ editor: 'vscode', id: 'coder.coder-remote', version: '1.14.5', active: true, path: '/synthetic/vscode/coder' }], coverage: completeCoverage }, { items: [advisory] });
  const patchedMatch = matchInventory({ extensions: [{ editor: 'cursor', id: 'coder.coder-remote', version: '1.14.6', active: true, path: '/synthetic/cursor/coder' }], coverage: completeCoverage }, { items: [advisory] });
  const absentMatch = matchInventory({ extensions: [], coverage: completeCoverage }, { items: [advisory] });
  const partialMatch = matchInventory({ extensions: [], coverage: [{ area: 'vscode-extensions', status: 'partial', causes: ['denied'] }] }, { items: [advisory] });
  const affectedReport = renderReport({ inventory: { extensions: [{ editor: 'vscode', id: 'coder.coder-remote', version: '1.14.5', active: true, path: '/synthetic/vscode/coder' }] }, match: affectedMatch, language: 'JA' });
  const patchedReport = renderReport({ inventory: { extensions: [{ editor: 'cursor', id: 'coder.coder-remote', version: '1.14.6', active: true, path: '/synthetic/cursor/coder' }] }, match: patchedMatch, language: 'JA' });
  const absentReport = renderReport({ inventory: { extensions: [] }, match: absentMatch, language: 'JA' });
  const partialReport = renderReport({ inventory: { extensions: [], coverage: [{ area: 'vscode-extensions', status: 'partial', causes: ['denied'] }] }, match: partialMatch, language: 'JA' });
  // Assert
  assert.equal(affectedMatch.findings[0].status, '可能性高');
  assert.equal(affectedMatch.extensionAdvisoryChecks[0].result, 'affected');
  assert.match(affectedReport, /対象版を検出（修正未適用・要対応）/);
  assert.match(affectedReport, /複数の最新ソース/);
  assert.equal(patchedMatch.findings[0].status, '影響なし');
  assert.equal(patchedMatch.extensionAdvisoryChecks[0].result, 'patched');
  assert.match(patchedReport, /修正版 \(1\.14\.6\) 適用済み/);
  assert.equal(absentMatch.findings.length, 0);
  assert.equal(absentMatch.extensionAdvisoryChecks[0].result, 'not-installed');
  assert.match(absentReport, /未導入（確認範囲内）/);
  assert.equal(partialMatch.extensionAdvisoryChecks[0].result, 'coverage-incomplete');
  assert.match(partialReport, /読取未完了のため未確認/);
  assert.match(partialReport, /今回の脆弱性確認に関係する権限制限が 1 件あります/);
  assert.match(partialReport, /ls -la "~\/\.vscode\/extensions" \| grep -i "coder\.coder-remote"/);
  assert.match(partialReport, /問題ありの出力例:/);
  assert.match(partialReport, /問題なしの出力例:/);
  assert.match(affectedReport, /code --install-extension coder\.coder-remote@1\.14\.6/);
  assert.match(affectedReport, /CVE\.org/);
  assert.match(affectedReport, /NVD/);
  assert.match(affectedReport, /VS Code Marketplace/);
  assert.match(affectedReport, /Open VSX/);
});

test('named browser and editor host aliases map to normalized coverage areas and emit read-only verification commands when denied', () => {
  // Arrange
  const chromeAdvisory = {
    id: 'GHSA-chrome-alias', aliases: ['CVE-2026-77701'], title: 'Malicious Chrome extension', needsReview: false,
    url: 'https://github.com/advisories/GHSA-chrome-alias',
    affected: [{ ecosystem: 'Chrome Web Store', browser: 'Chrome', name: 'a'.repeat(32), range: '< 2.0.0', fixed: '2.0.0' }],
  };
  const cursorAdvisory = {
    id: 'GHSA-cursor-alias', aliases: ['CVE-2026-77702'], title: 'Remote execution in FooBar extension for VS Code', needsReview: false,
    url: 'https://github.com/advisories/GHSA-cursor-alias',
    affected: [{ ecosystem: 'npm', name: 'example.foobar', range: '< 1.5.0', fixed: '1.5.0' }],
  };
  const inventory = {
    extensions: [], browserExtensions: [],
    coverage: [
      { area: 'chrome-extensions', status: 'partial', causes: ['denied'] },
      { area: 'cursor-extensions', status: 'partial', causes: ['denied'] },
      { area: 'vscode-extensions', status: 'complete' },
      { area: 'vscode-insiders-extensions', status: 'absent' },
    ],
  };
  // Act
  const match = matchInventory(inventory, { items: [chromeAdvisory, cursorAdvisory] });
  const jaReport = renderReport({ inventory, match, language: 'JA' });
  const enReport = renderReport({ inventory, match, language: 'EN' });
  // Assert
  assert.deepEqual(match.extensionAdvisoryChecks.map(check => [check.advisoryId, check.result]), [
    ['GHSA-chrome-alias', 'coverage-incomplete'],
    ['GHSA-cursor-alias', 'coverage-incomplete'],
  ]);
  assert.match(jaReport, /今回の脆弱性確認に関係する権限制限が 2 件あります（chrome-extensions, cursor-extensions）/);
  assert.match(jaReport, /find "~\/Library\/Application Support\/Google\/Chrome"/);
  assert.match(jaReport, /ls -la "~\/\.cursor\/extensions" \| grep -i "example\.foobar"/);
  assert.match(enReport, /2 permission-restricted areas affect vulnerabilities reported in this run \(chrome-extensions, cursor-extensions\)/);
  assert.match(enReport, /Problem output:/);
  assert.match(enReport, /Safe output:/);
  assert.doesNotMatch(enReport, /[\u3040-\u30ff\u3400-\u9fff]/);
});
