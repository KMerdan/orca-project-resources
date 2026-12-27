# Project Resources · Orca marketplace

Draft for a community listing. The [plugin manifest](../orca-plugin.json) holds the name, short description, artwork, captions and accessible image descriptions. The [README](../README.md) is the user guide.

## Listing copy

**Project Resources**

See which processes use CPU and memory in your Orca workspace. Check disk usage, shared caches and Docker before cleaning up.

Open **Session Resources** in Orca’s right sidebar to find the agent, dev server or build using the most memory. Switch to CPU to see what’s busy now. When Orca can identify a single terminal, the charts follow that session. Otherwise the label tells you when you’re seeing the shared workspace.

Running low on disk space? Open the storage map to compare dependencies, build outputs and local caches. Check which package or model caches other workspaces also use. Read Docker on demand to inspect images, containers, volumes and build cache.

Ask your agent to review the same disk readings through MCP, or query them with the included CLI. Both show the age and coverage of existing measurements. The plugin never deletes files, prunes Docker or stops processes.

**Compatibility** — Orca Desktop 1.4.323 or later on Apple silicon and Intel Macs running macOS 13 or later. Local workspaces only. English by default, with Japanese available in **… → Language**. Docker is optional.

**Access** — The trusted worker runs with the user’s account permissions. It measures the active workspace in the background. A local socket lets processes running as the same user read workspace paths and usage estimates. Both settings can be turned off independently. [Details and controls](../README.md#privacy-and-controls)

**GitHub preview** — After approval, the worker automatically selects the macOS collector for this Mac on first use. It downloads the pinned build from GitHub Releases and caches it for offline use. The preview binaries have ad hoc signatures and lack Apple notarization. [Installation guide](../README.md#install)

**License** — [Apache License, Version 2.0](../LICENSE) (`Apache-2.0`). Copyright 2026 Project Resources contributors. See [NOTICE](../NOTICE) for credits.

### Japanese summary

Orca のサイドバーで、CPU やメモリを多く使うプロセスを調べられます。ディスクを整理する前に、ビルド成果物の容量や、他のワークスペースと共有しているキャッシュを確認できます。Docker は必要なときだけ計測します。エージェントと CLI は、再スキャンせずに計測済みのデータを参照できます。

## Artwork

| Placement | Source | Pixels | Caption |
| --- | --- | --- | --- |
| Icon | [icon.png](../images/icon.png) | 256 × 256 | Workspace cube and resource ring |
| Cover | [cover.png](../images/cover.png) | 1600 × 1000 | Process groups and a minute of activity |
| 1 | [session.png](../images/session.png) | 2304 × 1440 | Compare the memory used by agents, dev servers and builds, then expand a group to find the process. |
| 2 | [storage.png](../images/storage.png) | 2560 × 1600 | See which files are in the checkout and which caches other workspaces also use. |
| 3 | [activity.png](../images/activity.png) | 2080 × 1300 | Check a CPU spike and see how a process was linked to the workspace. |
| 4 | [japanese.png](../images/japanese.png) | 2400 × 1500 | Switch between English and Japanese in the sidebar. |

Orca CLI 1.4.323 includes the image paths, hashes, dimensions and alt text in its local release entry. It omits the screenshot captions from that output. Check the published page against the captions above.

The [gallery renderer](../scripts/gallery.mjs) runs the actual sidebar against fixed sample data in Chromium. It does not connect to Orca. Follow [Build and verify](../README.md#build-and-verify) to regenerate the images with `make gallery`. Review every image for legibility and private data. The local runtime carries only the icon.

## Before publishing

The [community directory](https://orca.dev/plugins/add) excludes native executables, archives and symlinks from the tagged Git tree. Our [delivery workflow](collectors.md) keeps executables in separate GitHub Releases. Orca’s public rules do not explicitly approve downloading a collector at runtime. Verify eligibility with Orca before listing.

- [ ] Confirm the separate collector distribution with Orca and test Apple Developer ID signing and notarization for the public release.
- [x] Declare `Apache-2.0` in the plugin manifest and package the license, contributor credit and third-party notices.
- [x] Link the manifest to [KMerdan/orca-project-resources](https://github.com/KMerdan/orca-project-resources). Orca derives the publisher from the repository owner under the [current manifest rules](https://github.com/stablyai/orca/blob/main/docs/reference/plugin-manifest.md).
- [ ] Check the plugin ID for conflicts.
- [ ] Check the [listing policy](https://github.com/stablyai/orca/blob/main/docs/reference/plugin-listing-policy.md), permissions, documentation, gallery and every file in the release. Review a clean checkout for generated files and private data.
- [ ] Run the [build checks](../README.md#build-and-verify). On the clean, committed candidate run `orca plugin validate . --json`, `orca plugin inspect . --json` and `orca plugin release-entry . --json`. The last command reads committed HEAD only. Run Orca’s directory validator against the same checkout as described in the [publication steps](https://orca.dev/plugins/add).
- [ ] Test a fresh Git install, the first measurement with the sidebar closed, both languages, MCP assignment, upgrades, disabling and removal in a separate Orca profile. Update the installation instructions to match the verified flow.
- [ ] When approved for publication, use a public GitHub repository with the manifest at its root, add the `orca-plugin` topic and push a `vX.Y.Z` tag matching the manifest version. Verify the page at `https://orca.dev/plugins/<owner>/<repo>`. The directory reads the images from the tagged files.
