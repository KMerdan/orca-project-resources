# Project Resources for Orca

**[日本語ガイド](docs/README.ja.md)** · [English](docs/README.en.md) · [简体中文](docs/README.zh-CN.md) · [Orca プラグインディレクトリ](https://orca.dev/plugins/kmerdan/orca-project-resources)

Project Resources は、Orca のサイドバーで作業中のセッションの CPU・メモリ使用量を確認できる macOS 向けプラグインです。Mac の動作が重いときは負荷の高いプロセスを、ディスクを整理するときは容量の大きなビルド成果物や共有キャッシュを探せます。

[インストール](#install) · [画面の見方](#explore-the-sidebar) · [エージェントへの質問例](#ask-an-agent) · [権限とプライバシー](#privacy-and-controls)

![Project Resources の日本語サイドバー。プロセスの種類別にメモリ使用量を表示し、CPU の推移やワークスペースの容量も確認できます。](images/cover-ja.png)

*画面はすべてサンプルデータを使った表示例です。[プロセスと共有キャッシュの内訳を見る](images/japanese.png)*

<a name="install"></a>

## インストールと日本語への切り替え

**macOS 13 以降 · Apple シリコン搭載 Mac / Intel 搭載 Mac · Orca Desktop 1.4.323 以降**

Orca CLI を使えるターミナルで、次のコマンドを実行します。

```sh
orca plugin install KMerdan/orca-project-resources@v0.8.1 --environment local --json
```

1. Orca が表示する配布元と[権限](#privacy-and-controls)を確認し、承認する場合は表示されたコマンドを実行します。
2. ローカルのワークスペースを選び、右サイドバーで **Session Resources** を開きます。
3. 右上の **… → Language → 日本語** を選びます。初期表示は英語です。次回からは日本語で開きます。

初回の計測時に、Mac の CPU に合う計測ツールを [GitHub リリース](https://github.com/KMerdan/orca-project-resources/releases/tag/v0.8.1) から自動でダウンロードします。
[SHA-256](native/collector.json)、ファイルサイズ、CPU の種類とコード署名を確認し、Mac に保存します。次回からはオフラインでも使えます。Rust や Xcode のインストールは不要です。

<a name="explore-the-sidebar"></a>
<a name="which-process-is-busy"></a>

## 画面の見方

| 調べたいこと | サイドバーでの操作 |
| --- | --- |
| どのプロセスが重いか | 「種類別」で「メモリ」か「CPU」を選び、使用量の多いグループを開きます。[CPU の推移とプロセスの詳細](docs/images/activity-ja.png) |
| 他のセッションも集計に含まれるか | グラフの上の「端末セッション」か「ワークスペース共有」を選ぶと、集計範囲とその理由がわかります。 |
| ディスクの空き容量が少ないのはなぜか | 「ディスク」で依存関係やビルド成果物の内訳を確認し、「外部キャッシュ」で他のワークスペースとの共有分を確認します。 |
| Docker のビルドキャッシュが使用中か | ローカルの Docker を起動した状態で「Docker」→「Docker を取得」を選びます。 |

<a name="where-did-the-disk-space-go"></a>

![ディスクの内訳、外部キャッシュの共有分、Docker のビルドキャッシュを日本語で表示した例](docs/images/storage-ja.png)

ディスクとキャッシュの集計対象はワークスペース全体です。共有ファイルや Docker のレイヤーが重複するため、表示された容量を足しても、削除で空く容量はわかりません。

<a name="ask-an-agent"></a>

## エージェントへの質問例

Orca の **Settings → MCP servers → From plugins** で `project-resources` を選び、使いたいエージェントとワークスペースに割り当てます。

> Project Resources の計測結果から、ビルド成果物や依存関係、ローカルキャッシュの容量が大きい順にワークスペースを並べてください。上位 3 件について、他のプロジェクトと共有しているものと、計測結果が古いものを教えてください。ファイルは削除しないでください。

エージェントはサイドバーと同じ計測結果を使います。問い合わせのたびにディスクをスキャンすることはありません。プラグインには、ファイルの削除、Docker のクリーンアップ、プロセスの停止を行う機能はありません。

<a name="privacy-and-controls"></a>

## 権限とプライバシー

- プラグインはログイン中のユーザー権限で動作し、ワークスペースやターミナルの情報、エージェントの状態を読み取ります。プラグイン自身の設定を保存する権限も求めます。
- 初期設定では、サイドバーを閉じていても選択中のワークスペースを計測します。「バックグラウンド計測」を「サイドバーのみ」に変更できます。
- ローカルエージェントとの共有は初期設定でオンです。同じ macOS ユーザーで動くアプリもパスや使用量を取得できます。エージェントが計測結果をモデルに送信する場合があります。
- 共有を止めるには「ローカルエージェントに使用量を共有」をオフにします。

[収集する情報と共有範囲](docs/README.ja.md#権限とプライバシー) · [English privacy guide](docs/README.en.md#privacy-and-controls) · [隐私与权限](docs/README.zh-CN.md#隐私与权限)

<a name="build-and-verify"></a>

## ビルドと検証

v0.8.1 の計測ツールはアドホック署名です。Apple Developer ID による署名と Apple の公証は受けていません。macOS が実行をブロックした場合は、保護機能を有効にしたまま[手元の Mac でビルド](docs/README.ja.md#ビルドと検証)してください。

[Build and verify](docs/README.en.md#build-and-verify) · [构建与验证](docs/README.zh-CN.md#构建与验证) · [検証結果](docs/verification.md) · [リリース手順](docs/collectors.md)

<a name="license"></a>

## ライセンス

Copyright 2026 Project Resources contributors · [Apache License 2.0](LICENSE) · [クレジット](NOTICE) · [Worktree Load](third_party/Worktree-Load.LICENSE) · [Rust の依存ライブラリ](third_party/Rust.LICENSES)
