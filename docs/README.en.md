# Project Resources for Orca

[日本語](README.ja.md) · **English** · [简体中文](README.zh-CN.md) · [Repository](../README.md) · [Orca plugin directory](https://orca.dev/plugins/kmerdan/orca-project-resources)

Find out which processes are busy in your Orca session. Before cleaning up disk space, see which files belong to the checkout and which caches other projects share.

[Install](#install) · [Explore the sidebar](#explore-the-sidebar) · [Ask an agent](#ask-an-agent) · [Privacy](#privacy-and-controls) · [Build](#build-and-verify)

![Project Resources in Orca showing a terminal session’s memory by process type, CPU history and workspace storage.](../images/cover.png)

Project Resources follows the local workspace you select in Orca. It measures CPU, memory, disk I/O and storage. The sidebar, CLI and agents share the same disk readings. The plugin has no commands to delete files, prune Docker or stop processes.

## Install

**Orca Desktop 1.4.323+ · macOS 13+ · Apple silicon and Intel · English and Japanese**

[GitHub release v0.8.1](https://github.com/KMerdan/orca-project-resources/releases/tag/v0.8.1) · [Verification](verification.md)

Run this command in a terminal with the Orca CLI installed.

```sh
orca plugin install KMerdan/orca-project-resources@v0.8.1 --environment local --json
```

Review the [permissions](#privacy-and-controls) and follow the approval command Orca returns. If you already have a local development copy, disable it before enabling the GitHub copy. Only one worker can own the local agent socket.

On the first measurement, the worker detects your Mac’s processor, downloads the matching Rust collector from GitHub Releases, verifies it and caches it for offline use. You don’t need Rust, Xcode or a separate installer.

The builds use ad hoc macOS signatures. The worker checks the [SHA-256 pinned in the plugin](../native/collector.json), file size, CPU architecture and code signature. These builds lack Apple Developer ID signing and notarization. If macOS blocks a build, keep system protections enabled and use the [local build instructions](#build-and-verify).

1. Select a local workspace in Orca. The **Disk** status item starts updating automatically.
2. Open **Session Resources** in the right sidebar. Allow two samples for CPU and I/O rates to appear.
3. Choose **… → Language → 日本語** to switch from the default English interface to Japanese. Your choice carries over on update.

## Explore the sidebar

### Which process is busy?

Choose **By type** and sort by **Memory** or **CPU**. Expand a group to see its processes. In the sample session below, the agent uses 812 MiB, while three MCP servers together use 344 MiB. Select **TCP ports** to find a listening dev server.

![A terminal session using 1.8 GiB across nine processes, with three MCP servers expanded in the grouped view.](../images/session.png)

Check the label above the charts. **Terminal session** means Orca could identify one terminal process tree. **Shared workspace** includes other sessions in this checkout, for example when a native chat has no separate process. Select the label to see why. Remote and unselected workspaces have no readings.

<details>
<summary>Inspect a CPU spike or trace a process to its workspace</summary>

Select a metric for up to a minute of history, including the peak and average. Open a process for its usage at that moment. A dashed line means the plugin inferred the workspace from an ancestor process. Press **Esc** to go back.

![One minute of CPU history alongside a snapshot of esbuild and its inferred link to the workspace.](../images/activity.png)

Readings update about every two seconds while the panel is visible. CPU at 100% means one fully used core. Memory sums the footprints of the processes in scope.

</details>

### Where did the disk space go?

Storage covers the entire checkout, even in **Terminal session** mode. In this example, dependencies occupy 7.5 GiB of the 13 GiB checkout. Of the 10 GiB in external caches, 4 GiB is also linked to other workspaces.

![A 13 GiB workspace, 10 GiB of external cache with 4 GiB shared, and Docker build cache entries marked in use or shared.](../images/storage.png)

| Open | What to look for |
| --- | --- |
| **On disk** | Select a rectangle to match it to a category. Dependencies, build outputs, local caches, Git data and other files are all part of the checkout total. |
| **External cache** | Inspect linked packages, models and tool caches outside the checkout. The shared amount is already included in the total. |
| **Docker → Read Docker** | Query a running local engine for linked images, containers, volumes and build cache. Check which entries are in use or share layers. |

**Keep the three readings separate.** APFS clones, hard links, shared caches and Docker layers can overlap. The numbers help you decide what to investigate. They cannot predict how much space a deletion would free.

*All screenshots use the real sidebar with sample data. [View the Japanese interface](../images/japanese.png).*

## Ask an agent

In **Settings → MCP servers → From plugins**, assign **project-resources** to an agent and workspace. Then try this prompt.

> Use Project Resources to rank measured workspaces by space used by dependencies, build outputs and local caches. For the largest one, check for shared caches and stale readings. Leave all files in place.

The `get_disk_cleanup_context` tool reads existing snapshots without starting a scan. If you cloned the repository, run the shell client from its root to query the same data. The `cleanup` command only reports existing measurements.

```sh
sh skills/project-resources/scripts/project-resources cleanup --workspace "$PWD" --json
sh skills/project-resources/scripts/project-resources cleanup --all --json
```

Replace `"$PWD"` with the absolute path of a registered workspace to inspect another checkout. `--all` ranks up to 20 measured workspaces and reports coverage gaps. Select a missing workspace in Orca to collect its first reading.

The optional [agent skill](../skills/project-resources/SKILL.md) tells an agent to consult these snapshots first when you ask about cleanup. Install it separately using the [agent guide](agents.md).

## Privacy and controls

- **Collector download.** GitHub receives a request for one specific build when it is missing. The request contains no workspace paths, process names or measurements. The worker looks in `~/Library/Caches/project-resources` first. Upgrading to a different collector or clearing that cache requires a new download.
- **Collection.** By default the worker measures the focused workspace while Orca is open, even with the panel closed. Disk updates about every five minutes and linked caches every fifteen. Slow scans increase the interval. Use **Refresh** to measure sooner or **Cancel** to skip a scan. A `~` on **Disk** marks an old or incomplete reading. Choose **Background measurements → Sidebar only** to limit collection, or pause sampling in the panel. The plugin queries Docker only on request.
- **Agent access.** **Share disk snapshots with local agents** is on by default. Any process running as your macOS user can query paths and usage through the local socket. Agents can include those results in model requests. Turn sharing off to disconnect clients and disable both MCP and the CLI. Quitting Orca or disabling the plugin clears in-memory readings.
- **Permissions.** Orca runs the trusted worker with your account’s access. It requests `workspace:read`, `agent:read` and `settings:own`. It reads process metadata and checks a limited set of lockfiles, configuration, source snippets, indexes and manifests for cache references. It skips chat history, terminal output, process environments and model weights.
- **Export.** **… → Export JSON with workspace path** can include workspace paths, model names and container names. Review it before sharing.

<details>
<summary>Advanced settings and measurement limits</summary>

Orca supplies the list of local projects and workspaces. These optional JSON mappings refer only to existing projects.

| Setting | Example |
| --- | --- |
| Extra paths | `{"~/Builds/product":"~/Code/product"}` adds an external path to aggregate project accounting. The sidebar still scans only the current checkout. |
| Model links | `{"~/.cache/huggingface/hub#team%2Fmodel":["/Users/me/Code/product"]}` uses the store location and URL-encoded model identifier. |
| Docker links | `{"build:example-id":["/Users/me/Code/product"]}` also accepts complete image, volume and container IDs with their type prefixes. |

Disk measurements skip other volumes, symlinks and registered nested roots. Cache references indicate possible use. Unmatched entries may reflect missing evidence. Docker matches can come from Compose paths, mounts, references, build contexts and manual links.

The JSON export omits the process list. In schema 4, `workspace.cache` contains external caches and `workspace.disk.groups[4]` holds local cache metrics.

</details>

## Build and verify

For a local build with the collector included, use a Mac with Xcode Command Line Tools, Rust 1.88+, Node.js 24 and the Orca CLI. Run these commands from the repository root.

```sh
make package
orca plugin install "$PWD/dist/project-resources" --environment local --json
```

This folder installation runs the bundled collector without downloading one. The build also creates an archive for your architecture in `dist/`. To verify both, run `(cd dist && shasum -a 256 -c SHA256SUMS)`. Cargo uses a temporary target directory unless you set `CARGO_TARGET_DIR`.

For development, install the pinned test dependencies and provide Playwright Chromium or set `CHROME_PATH` to a local Chrome executable.

```sh
npm ci --ignore-scripts --no-audit --no-fund
make types
make lint typecheck check
node scripts/panel-check.mjs
make gallery
```

[Collector CI and releases](collectors.md) · [Verification](verification.md) · [Architecture (中文)](architecture.md) · [Marketplace materials](marketplace.md)

## License

Copyright 2026 Project Resources contributors. Project Resources is licensed under the [Apache License, Version 2.0](../LICENSE) (`Apache-2.0`).

See [NOTICE](../NOTICE) for credits. [Worktree Load](../third_party/Worktree-Load.LICENSE) and the [Rust dependencies](../third_party/Rust.LICENSES) retain their own licenses.
