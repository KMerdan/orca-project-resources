# Project Resources 0.8.0 verification

Local build on 2026-12-27 JST, Apple Silicon, Orca CLI 1.4.323. [Previous installed release](verification-v0.7.0.md).

## Agent access

The archive test extracts the release into a temporary home and starts the packaged worker with a simulated Orca host. The native probe, the shell client and the MCP command in the manifest are real.

- The worker measured the selected checkout without a panel request. It ran one disk scan, populated the external cache snapshot and started no live process sampler. A second registered workspace remained unmeasured.
- Two CLI and two MCP queries ran concurrently. The results agreed on the original measurement time. The test recorded no additional native probe launches. Further lookups of missing and unregistered workspaces started no scan either.
- The sidebar restored the same disk and cache readings. A fresh panel measurement updated the CLI. Removing the workspace invalidated the data. Turning off sharing and deactivating the worker disconnected the CLI.
- Unit coverage includes partial, stale, expired and nested results, privacy of summaries, invalid methods and requests, socket conflicts, private directory permissions and refusal to replace an ordinary file.

## Other checks

Five Rust tests and 46 Orca CLI tests passed. TypeScript, Rust formatting and Clippy, plugin validation, archive file and executable checks, and checksums passed. The packaged skill passed the skill validator. Chromium exercised English and Japanese, light and dark themes, 260–600 pixel panels, pause, cancellation, refresh, navigation, shared workspace scope and late results.

The installed build of `project-resources-0.8.0-darwin-arm64.tar.gz` contained 34 runtime files. The subsequent local build adds the [plugin icon](../images/icon.png), [LICENSE](../LICENSE) and [NOTICE](../NOTICE), bringing the total to 37.

## Repository and gallery

A temporary Git checkout containing only source files, documentation and images passed Orca’s validation, inspection and release entry checks. The release entry included the icon, cover and four screenshots. Repeating the Chromium capture on the same Mac produced identical PNG checksums. A clean `make package` with no `node_modules` or prebuilt collector included only the icon from the gallery.

The extracted plugin manifest declares `Apache-2.0`. The archive test compared the license, contributor notice and both third-party notices with the source files. All four matched byte for byte.

This verifies the [local build](../README.md#install). The repository has no native executable for a direct Git install. See the [publication checklist](marketplace.md#before-publishing).

## Installed release

Orca Desktop updated the existing local folder installation from 0.7.0 to 0.8.0. The installed content hash matched the inspected release. The worker was running with zero restarts and no pending reconsent. Orca listed the plugin-provided MCP server. The socket directory had mode 0700.

The installed CLI and the manifest's stdio command returned the same fresh disk measurement and a fresh external cache reading. The tool reported no new scan. The initial overview covered one measured checkout out of 21 indexed, and Docker was unmeasured. These counts describe the test only.

The optional skill was left unregistered. This checks the MCP transport directly. Automatic tool selection in a new agent session remains untested.
