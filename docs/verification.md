# Project Resources verification

## v0.8.1 · Japanese marketplace edition

The [collector build](https://github.com/KMerdan/orca-project-resources/actions/runs/52123091948) produced both macOS executables. The Intel collector ran natively on GitHub. GitHub cross-compiled the ARM collector using the macOS SDK. On Apple silicon, the downloaded ARM artifact passed both the first measurement and offline restart tests in an isolated worker with a simulated Orca host. Both files passed the architecture, macOS 13 deployment target and code signature checks.

Five Rust tests and 54 plugin tests passed locally. The checks covered the archive, CLI, MCP and both sidebar languages in light and dark themes. The [gallery](marketplace.md#gallery) uses sample data. For the publication and public download checks, see [GitHub Actions](https://github.com/KMerdan/orca-project-resources/actions/workflows/publish.yml).

## v0.8.0 · Verification history

Local build on 2026-12-27 JST, Apple Silicon, Orca CLI 1.4.323. [Previous installed release](verification-v0.7.0.md).

## Versioned GitHub release

The [v0.8.0 workflow](../.github/workflows/publish.yml) checks the plugin version and native sources, stages only files matching the approved hashes, then verifies the public assets. Local checks rejected a mismatched version tag, a modified executable and an inconsistent plugin manifest. The installer test confirmed the version-specific URL and offline reuse with a local fixture.

## Earlier GitHub collector prerelease

The [build](https://github.com/KMerdan/orca-project-resources/actions/runs/52112790113) produced [two macOS 13+ executables](https://github.com/KMerdan/orca-project-resources/releases/tag/collector-fd09bc160c136bad09f1fe6866474788959cae88). The [publish workflow](https://github.com/KMerdan/orca-project-resources/actions/runs/52113201630) fetched both public files, compared their bytes with the CI artifacts and [pinned the digests](https://github.com/KMerdan/orca-project-resources/commit/a26b8b7bb5d69c24af2b38aebbb5e6f80c1349ba).

| Host used for the installation test | Bytes downloaded | First measurement | Restart with downloads blocked |
| --- | ---: | --- | --- |
| Apple silicon Mac, clean public clone | 435,952 | Passed | Passed |
| Intel Mac, GitHub Actions | 459,040 | Passed | Passed |

GitHub built the ARM file on Intel using the Apple SDK. The exact ARM artifact passed the installer, 53 plugin tests and the package and agent checks on Apple silicon before publication. The Intel file ran natively in CI. Both files passed the CPU, signature and deployment target checks. They have ad hoc signatures and no Apple notarization.

The [delivery test](../scripts/check-delivery.mjs) started the source worker with an isolated home, a simulated Orca host and no bundled collector. The worker selected just one asset and collected disk data with the sidebar closed. The test checked the live reading and the cached digest. A second process repeated the measurements without a download. A clean clone also passed Orca CLI validation, inspection, panel checks and release entry generation. A full Git installation in Orca Desktop remains on the [marketplace checklist](marketplace.md#before-publishing).

## Agent access

The archive test extracts the release into a temporary home and starts the packaged worker with a simulated Orca host. The native probe, the shell client and the MCP command in the manifest are real.

- The worker measured the selected checkout without a panel request. It ran one disk scan, populated the external cache snapshot and started no live process sampler. A second registered workspace remained unmeasured.
- Two CLI and two MCP queries ran concurrently. The results agreed on the original measurement time. The test recorded no additional native probe launches. Further lookups of missing and unregistered workspaces started no scan either.
- The sidebar restored the same disk and cache readings. A fresh panel measurement updated the CLI. Removing the workspace invalidated the data. Turning off sharing and deactivating the worker disconnected the CLI.
- Unit coverage includes partial, stale, expired and nested results, privacy of summaries, invalid methods and requests, socket conflicts, private directory permissions and refusal to replace an ordinary file.

## Other checks

Five Rust tests and 54 Orca CLI tests passed. TypeScript, Rust formatting and Clippy, plugin validation, archive file and executable checks, and checksums passed. The packaged skill passed the skill validator. Chromium exercised English and Japanese, light and dark themes, 260–600 pixel panels, pause, cancellation, refresh, navigation, shared workspace scope and late results.

The installed build of `project-resources-0.8.0-darwin-arm64.tar.gz` contained 34 runtime files. The current local package includes the [plugin icon](../images/icon.png), [LICENSE](../LICENSE), [NOTICE](../NOTICE) and collector installer module, bringing the total to 38.

## Repository and gallery

A temporary Git checkout containing only source files, documentation and images passed Orca’s validation, inspection and release entry checks. The release entry included the icon, cover and four screenshots. Repeating the Chromium capture on the same Mac produced identical PNG checksums. A clean `make package` with no `node_modules` or prebuilt collector included only the icon from the gallery.

The extracted plugin manifest declares `Apache-2.0`. The archive test compared the license, contributor notice and both third-party notices with the source files. All four matched byte for byte.

The [local package](../README.md#build-and-verify) includes its native executable. The Git installation uses a [pinned download](collectors.md). The [publication checklist](marketplace.md#before-publishing) covers the remaining Orca checks.

## Earlier local folder installation

Orca Desktop updated the existing local folder installation from 0.7.0 to 0.8.0. The installed content hash matched the inspected release. The worker was running with zero restarts and no pending reconsent. Orca listed the plugin-provided MCP server. The socket directory had mode 0700.

The installed CLI and the manifest's stdio command returned the same fresh disk measurement and a fresh external cache reading. The tool reported no new scan. The initial overview covered one measured checkout out of 21 indexed, and Docker was unmeasured. These counts describe the test only.

The optional skill was left unregistered. This checks the MCP transport directly. Automatic tool selection in a new agent session remains untested.
