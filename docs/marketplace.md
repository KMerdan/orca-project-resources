# Project Resources · Orca プラグインディレクトリ

[掲載ページと審査状況](https://orca.dev/plugins/kmerdan/orca-project-resources) · [日本語](README.ja.md) · [English](README.en.md) · [简体中文](README.zh-CN.md)

## v0.8.1 の紹介文

セッションのCPU・メモリ使用量と、ワークスペースのディスク使用量を表示。初回にGitHubから計測ツールを自動取得します。 Track CPU, memory and disk on macOS. Downloads a collector from GitHub on first use.

Orca の右サイドバーで **Session Resources** を開き、**… → Language → 日本語** を選びます。端末セッションを特定できない場合は「ワークスペース共有」と表示し、他のセッションも含めた使用量を示します。ディスクとキャッシュは常にワークスペース全体が対象です。

初回の計測時に [GitHub リリース](https://github.com/KMerdan/orca-project-resources/releases/tag/v0.8.1) から Mac の CPU に合う計測ツールをダウンロードします。サイズ、CPU の種類、[SHA-256](../native/collector.json)、コード署名を検証して保存します。次回からはオフラインでも使えます。

計測ツールはアドホック署名で、Apple Developer ID による署名と Apple の公証は受けていません。

プラグインはログイン中のユーザー権限で動作します。初期設定では、選択中のワークスペースをバックグラウンドで計測し、同じ macOS ユーザーで動くアプリにパスや使用量をローカルソケット経由で共有します。計測と共有は個別に設定できます。[権限とプライバシー](README.ja.md#権限とプライバシー)

## Gallery

The [manifest](../orca-plugin.json) sets the display order. The [renderer](../scripts/gallery.mjs) uses the actual sidebar and sample data. Run `make gallery` with [Playwright Chromium](README.en.md#build-and-verify) to reproduce the images. The icon is the only gallery file in the optional local package.

| Position | Image | Pixels | Caption |
| --- | --- | --- | --- |
| Icon | [icon.png](../images/icon.png) | 256 × 256 | Project Resources |
| Cover | [cover-ja.png](../images/cover-ja.png) | 1600 × 1000 | Project Resources。Orcaの日本語サイドバーに、メモリ使用量、CPUの推移、ディスクと外部キャッシュの容量を表示。 |
| 1 | [japanese.png](../images/japanese.png) | 2400 × 1500 | メモリを使っているプロセスと、他のプロジェクトも使うキャッシュを確認できます。 |
| 2 | [storage-ja.png](../docs/images/storage-ja.png) | 2560 × 1600 | ディスクを整理する前に、依存関係やビルド成果物の容量と、使用中のDockerキャッシュを確認できます。 |
| 3 | [activity-ja.png](../docs/images/activity-ja.png) | 2080 × 1300 | CPU使用率の推移をたどり、気になるプロセスを開いてワークスペースとの関係を調べられます。 |
| 4 | [session.png](../images/session.png) | 2304 × 1440 | Compare the memory used by agents, dev servers and builds, then expand a group to find the process. |
| 5 | [storage.png](../images/storage.png) | 2560 × 1600 | See which files are in the checkout and which caches other workspaces also use. |
| 6 | [activity.png](../images/activity.png) | 2080 × 1300 | Check a CPU spike and see how a process was linked to the workspace. |

## Distribution and permissions

- **Compatibility** · Orca Desktop 1.4.323+ on macOS 13+, Apple silicon and Intel. Local workspaces only. English by default with Japanese in the panel menu. Docker is optional.
- **Collector** · On first use the worker downloads one executable from the matching GitHub Release. It checks the pinned SHA-256, file size, CPU and signature before caching the file. This version uses ad hoc signatures and lacks Apple Developer ID signing and notarization.
- **Access** · The worker runs as the current user. Background measurements and local socket access are enabled by default. Other processes running as that user can query workspace paths and usage. See [settings and permissions](README.en.md#privacy-and-controls).
- **License** · [Apache-2.0](../LICENSE), Project Resources contributors. See [NOTICE](../NOTICE) for credits.

## Before publishing

1. Check both languages, the screenshots, permissions and [listing policy](https://github.com/stablyai/orca/blob/main/docs/reference/plugin-listing-policy.md). Review the tagged files for private data, binary executables, symlinks and archives.
2. Run the [build and installation tests](collectors.md) and [Orca’s validator](https://orca.dev/plugins/add) on a clean checkout of the committed release. Compare the hashes from the validator and `orca plugin release-entry . --json`.
3. Publish a matching version tag and check both public collector downloads. Keep the repository public with the `orca-plugin` topic.
4. Check [listing status](https://orca.dev/plugins/kmerdan/orca-project-resources) and verify the version, commit and content hash in the [community catalog](https://github.com/stablyai/orca-community-plugins). Publish changes under a new version tag.
