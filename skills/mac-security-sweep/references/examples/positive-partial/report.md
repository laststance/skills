説明用の合成データです。実在の脆弱性・実Macの監査結果ではありません。

被害の有無: 侵害を示すIOCの確定 0 件。脆弱性への該当だけでは侵害・窃取を確認したことにはなりません。
要確認: 1 判定（依存 1 種類／アドバイザリ 1 種類／依存と告知の一致 1 件、感染件数ではない）。未確認範囲 1 件・方針上の対象外 0 件。
最優先: 影響する対象の利用条件と修正版を確認。

# Mac セキュリティ巡回 2026-11-03

実行: 2026-11-03T00:00:00.000Z → 2026-11-03T00:00:00.000Z (UTC). 所要時間: 0.0 秒. 表題の日付: Asia/Tokyo.
収集期間: 2026-10-04T00:00:00.000Z → 2026-11-03T00:00:00.000Z.
処理: 一部未完了; ローカル取得: 一部未完了; 照会: 完了.
指定言語: ja; 基準レポート: ja; 翻訳: 翻訳不要.

ローカルスキャンは一部未完了です。完了した観測だけを示しています。

## 重要なニュース

- **example 1.0.0: synthetic security advisory** ([出典](https://github.com/advisories/GHSA-fixture-positive))
  公開: 2026-11-02T00:00:00.000Z; 更新: 2026-11-02T12:00:00.000Z. 関連あり. 告知の対象名とエコシステムが観測記録に一致。影響版・配布元は個別判定を参照。

### チャットに記載する重要告知

各告知について、一次資料の対象条件とこのMacの観測を照合してください。確認中の案件も本文に残します。

- example 1.0.0: synthetic security advisory （公開深刻度が高以上 / 関連する導入記録あり） [出典](https://github.com/advisories/GHSA-fixture-positive)

## このMacの確認結果

調査対象は変更していません。脆弱性の対象条件への一致と、侵害・窃取の成立は別の判定です。

- macOS: 26.0。アプリ 0 件、ロックファイル 0 件、抽出したパッケージ 1 件。
- 由来未検証のinstalled-global例外: 0 件。公開パッケージと確認できた件数ではありません。queryUnknownGlobals=false で照会を停止できます。

### 影響する可能性がある対象

| 判定 | 対象・バージョン / 告知 | 観測 | 深刻度 | 修正版 | 範囲 | 根拠 |
|---|---|---|---|---|---|---|
| 影響する可能性が高い | example 1.0.0; GHSA-fixture-positive | ロック/グローバル記録・実物は未確認 | 高 | 一次資料で対象条件を確認 | 端末 | OSV がロックまたはグローバル記録のパッケージ版を影響範囲と判定。実際のインストール・実行・到達可能性・攻撃 IOC は未確認 npm / 2026-11-03T00:00:00.000Z [出典](https://osv.dev/vulnerability/GHSA-fixture-positive) |

### 対象条件に該当しないことを確認した対象

この区分の判定はありません。未確認の対象は別欄に残しています。

「影響なし」は、記載したバージョン・配布元・告知・取得時点の範囲での判定です。Mac全体の安全を示すものではありません。

### 判断に必要な情報が不足している対象

この区分の判定はありません。未確認の対象は別欄に残しています。

判定数: 1. [全件の証拠](evidence.json). ロック記録はインストールや実行の証明ではありません。

### エディタ・ブラウザ拡張の確認結果

判定方法: 拡張のソースコード解析や実行は行わず、導入メタデータ（拡張ID・バージョン・ホスト等）のみを読み取り、取得済みの公開脆弱性・悪性配布告知に該当するバージョンが導入されていないかを照合しています。導入記録・有効状態・残存版を区別し、告知とのID一致がない拡張も未確認として表示します。導入一覧は外部送信しません。

#### エディタ拡張・プラグイン

この実行では導入記録を取得していません。未導入・安全の証明ではありません。

#### ブラウザ拡張

この実行では導入記録を取得していません。未導入・安全の証明ではありません。

### 侵害の痕跡

適用可能な指標の確認結果がありません。侵害の有無は未確認です。

不一致は、記載した指標を今回観測できなかったことを示します。過去の侵害や、調べていないマルウェアの不在は証明しません。

## 継続して確認する項目

前回との差分: 新規 1 件、継続 0 件、再確認による解消 0 件、今回は確認不能 0 件。

前回の陽性記録と、期間外で継続する告知はありません。

## カテゴリ別ニュース

| 分類 | 状態 | 期間内と確認できた記事数 | 取得 | 確認内容 |
|---|---|---|---|---|
| macOS | 今回取得 | 0 | 2026-11-03T00:00:00.000Z | 取得済みの情報では、期間内と確認できた記事は0件です。 |
| iOS / iPadOS | 今回取得 | 0 | 2026-11-03T00:00:00.000Z | 取得済みの情報では、期間内と確認できた記事は0件です。 |
| Macアプリ | 今回取得 | 0 | 2026-11-03T00:00:00.000Z | 取得済みの情報では、期間内と確認できた記事は0件です。 |
| Homebrew | 今回取得 | 0 | 2026-11-03T00:00:00.000Z | 取得済みの情報では、期間内と確認できた記事は0件です。 |
| Linux | 今回取得 | 0 | 2026-11-03T00:00:00.000Z | 取得済みの情報では、期間内と確認できた記事は0件です。 |
| PHP | 今回取得 | 0 | 2026-11-03T00:00:00.000Z | 取得済みの情報では、期間内と確認できた記事は0件です。 |
| TLS / OpenSSL | 今回取得 | 0 | 2026-11-03T00:00:00.000Z | 取得済みの情報では、期間内と確認できた記事は0件です。 |
| ImageMagick | 今回取得 | 0 | 2026-11-03T00:00:00.000Z | 取得済みの情報では、期間内と確認できた記事は0件です。 |
| Ruby | 今回取得 | 0 | 2026-11-03T00:00:00.000Z | 取得済みの情報では、期間内と確認できた記事は0件です。 |
| Java / JDK | 今回取得 | 0 | 2026-11-03T00:00:00.000Z | 取得済みの情報では、期間内と確認できた記事は0件です。 |
| Docker / コンテナ | 今回取得 | 0 | 2026-11-03T00:00:00.000Z | 取得済みの情報では、期間内と確認できた記事は0件です。 |
| 侵害・マルウェア | 今回取得 | 0 | 2026-11-03T00:00:00.000Z | 取得済みの情報では、期間内と確認できた記事は0件です。 |
| その他 | 今回取得 | 1 | 2026-11-03T00:00:00.000Z |  |

## 未確認・取得制限

対応の目安: 「上限による持越し」は通常の再実行で自動継続します。「方針上の対象外」や配信元の履歴制約は仕様上の境界であり作業不要です。「取得失敗」「未確認」のうち手動確認が必要な項目だけ個別に確認してください。

| 対象 | 分類 | 状態 | 件数 | 確認内容 |
|---|---|---|---|---|
| synthetic-local-scope | 未確認 | 一部未完了 | / | 合成テストで再現した読取制限 |

## 次に確認すること

- 影響する依存の利用箇所・外部入力への到達性と、告知の修正版を確認して更新を計画してください。ロック記録だけで全資格情報のローテーションを必須としません。
- 取得に失敗した情報源と未確認の対象を補完してください。再試行は、記録した待機期限・提供元の復旧・形式修正を確認してから行います。

## 証拠と情報源

[全件の証拠](evidence.json).

### 情報源の取得状況

| 情報源 | 状態 | 記事数 | ページ数 | 取得 | 確認内容 |
|---|---|---|---|---|---|
| Apple Security Releases | 取得成功 | 0 | 1 | 2026-11-03T00:00:00.000Z | 期間内と確認できた記事数: 0. [出典](https://support.apple.com/en-us/100100) |
| Chrome Releases | 取得成功 | 0 | 1 | 2026-11-03T00:00:00.000Z | 期間内と確認できた記事数: 0. [出典](https://feeds.feedburner.com/GoogleChromeReleases) |
| Mozilla Security Advisories | 取得成功 | 0 | 1 | 2026-11-03T00:00:00.000Z | 期間内と確認できた記事数: 0. [出典](https://www.mozilla.org/en-US/security/advisories/) |
| Electron Security Advisories | 取得成功 | 0 | 1 | 2026-11-03T00:00:00.000Z | 期間内と確認できた記事数: 0. [出典](https://api.github.com/repos/electron/electron/security-advisories) |
| Node.js Security Releases | 取得成功 | 0 | 1 | 2026-11-03T00:00:00.000Z | 期間内と確認できた記事数: 0. [出典](https://nodejs.org/en/feed/vulnerability.xml) |
| Homebrew Advisory Database | 取得成功 | 0 | 1 | 2026-11-03T00:00:00.000Z | 期間内と確認できた記事数: 0.  |
| Debian Security Advisories | 取得成功 | 0 | 1 | 2026-11-03T00:00:00.000Z | 期間内と確認できた記事数: 0. [出典](https://www.debian.org/security/dsa-long.rdf) |
| Ubuntu Security Notices | 取得成功 | 0 | 1 | 2026-11-03T00:00:00.000Z | 期間内と確認できた記事数: 0. [出典](https://ubuntu.com/security/notices/rss.xml) |
| Red Hat Security Data | 取得成功 | 0 | 1 | 2026-11-03T00:00:00.000Z | 期間内と確認できた記事数: 0. [出典](https://access.redhat.com/hydra/rest/securitydata/cve.json) |
| Alpine 3.22 main security fixes | 取得成功 | 0 | 1 | 2026-11-03T00:00:00.000Z | 期間内と確認できた記事数: 0. [出典](https://secdb.alpinelinux.org/v3.22/main.json) |
| PHP News | 取得成功 | 0 | 1 | 2026-11-03T00:00:00.000Z | 期間内と確認できた記事数: 0. [出典](https://www.php.net/feed.atom) |
| PHP Core Security Advisories | 取得成功 | 0 | 1 | 2026-11-03T00:00:00.000Z | 期間内と確認できた記事数: 0. [出典](https://api.github.com/repos/php/php-src/security-advisories) |
| OpenSSL Security Advisories | 取得成功 | 0 | 1 | 2026-11-03T00:00:00.000Z | 期間内と確認できた記事数: 0. [出典](https://openssl-library.org/news/secjson/) |
| ImageMagick Security Advisories | 取得成功 | 0 | 1 | 2026-11-03T00:00:00.000Z | 期間内と確認できた記事数: 0. [出典](https://api.github.com/repos/ImageMagick/ImageMagick/security-advisories) |
| Ruby News | 取得成功 | 0 | 1 | 2026-11-03T00:00:00.000Z | 期間内と確認できた記事数: 0. [出典](https://www.ruby-lang.org/en/feeds/news.rss) |
| Ruby Security Announcements | 取得成功 | 0 | 1 | 2026-11-03T00:00:00.000Z | 期間内と確認できた記事数: 0. [出典](https://www.ruby-lang.org/en/security/) |
| OpenJDK Security Advisories | 取得成功 | 0 | 1 | 2026-11-03T00:00:00.000Z | 期間内と確認できた記事数: 0. [出典](https://openjdk.org/groups/vulnerability/advisories/) |
| Oracle Security Alerts | 取得成功 | 0 | 1 | 2026-11-03T00:00:00.000Z | 期間内と確認できた記事数: 0. [出典](https://www.oracle.com/security-alerts/) |
| Docker Security Announcements | 取得成功 | 0 | 1 | 2026-11-03T00:00:00.000Z | 期間内と確認できた記事数: 0. [出典](https://docs.docker.com/security/security-announcements/) |
| CISA KEV | 取得成功 | 0 | 1 | 2026-11-03T00:00:00.000Z | 期間内と確認できた記事数: 0. [出典](https://www.cisa.gov/sites/default/files/feeds/known%5Fexploited%5Fvulnerabilities.json) |
| CISA Cybersecurity Advisories | 取得成功 | 0 | 1 | 2026-11-03T00:00:00.000Z | 期間内と確認できた記事数: 0. [出典](https://www.cisa.gov/cybersecurity-advisories/cybersecurity-advisories.xml) |
| CISA Analysis Reports | 取得成功 | 0 | 1 | 2026-11-03T00:00:00.000Z | 期間内と確認できた記事数: 0. [出典](https://www.cisa.gov/cybersecurity-advisories/analysis-reports.xml) |
| Microsoft Security Research | 取得成功 | 0 | 1 | 2026-11-03T00:00:00.000Z | 期間内と確認できた記事数: 0. [出典](https://www.microsoft.com/en-us/security/blog/feed/) |
| JPCERT/CC Analysis | 取得成功 | 0 | 1 | 2026-11-03T00:00:00.000Z | 期間内と確認できた記事数: 0. [出典](https://blogs.jpcert.or.jp/en/atom.xml) |
| GitHub Advisory reviewed | 取得成功 | 1 | 1 | 2026-11-03T00:00:00.000Z | 期間内と確認できた記事数: 1. [出典](https://api.github.com/advisories) |
| GitHub Advisory malware | 取得成功 | 0 | 1 | 2026-11-03T00:00:00.000Z | 期間内と確認できた記事数: 0. [出典](https://api.github.com/advisories) |
| JPCERT/CC | 取得成功 | 0 | 1 | 2026-11-03T00:00:00.000Z | 期間内と確認できた記事数: 0. [出典](https://www.jpcert.or.jp/rss/jpcert.rdf) |
| IPA | 取得成功 | 0 | 1 | 2026-11-03T00:00:00.000Z | 期間内と確認できた記事数: 0. [出典](https://www.ipa.go.jp/security/rss/alert.rdf) |
| The Hacker News | 取得成功 | 0 | 1 | 2026-11-03T00:00:00.000Z | 期間内と確認できた記事数: 0. [出典](https://feeds.feedburner.com/TheHackersNews) |
| BleepingComputer | 取得成功 | 0 | 1 | 2026-11-03T00:00:00.000Z | 期間内と確認できた記事数: 0. [出典](https://www.bleepingcomputer.com/feed/) |
| Socket | 取得成功 | 0 | 1 | 2026-11-03T00:00:00.000Z | 期間内と確認できた記事数: 0. [出典](https://socket.dev/api/blog/feed.json) |
| OpenSourceMalware | 取得成功 | 0 | 1 | 2026-11-03T00:00:00.000Z | 期間内と確認できた記事数: 0. [出典](https://opensourcemalware.com/rss.xml) |
| Security NEXT | 取得成功 | 0 | 1 | 2026-11-03T00:00:00.000Z | 期間内と確認できた記事数: 0. [出典](https://www.security-next.com/feed) |
| piyolog | 取得成功 | 0 | 1 | 2026-11-03T00:00:00.000Z | 期間内と確認できた記事数: 0. [出典](https://piyolog.hatenadiary.jp/feed) |

### ランタイムの確認結果

| ランタイム | バージョン | 利用状況 | 判定 | 根拠 |
|---|---|---|---|---|

### 実行したコマンド

| コマンド | 状態 | 時間ms |
|---|---|---|
