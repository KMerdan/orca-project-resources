# macOS collector delivery

[Install the plugin](../README.md#install) · [Builds](https://github.com/KMerdan/orca-project-resources/actions/workflows/collectors.yml) · [Prereleases](https://github.com/KMerdan/orca-project-resources/releases)

## What the plugin installs

The Orca worker requests a collector on the first measurement of a local workspace. The background disk measurement works even with the sidebar closed. The installer runs in the worker. It adds no login item, separate update service or listening network port.

| Mac running macOS 13 or later | Release asset |
| --- | --- |
| Apple silicon, including Orca running under Rosetta | `project-resources-probe-darwin-arm64` |
| Intel | `project-resources-probe-darwin-x64` |

The collector uses macOS process and filesystem APIs. Other operating systems and older versions of macOS show an unsupported status before any download.

The plugin commit fixes the source revision, file sizes and SHA-256 digests in [native/collector.json](../native/collector.json). The [installer](../src/collector.ts) checks for the selected digest in `~/Library/Caches/project-resources/` first. On a cache miss it requests just that executable from the corresponding GitHub prerelease over HTTPS. It never queries a moving `latest` release.

The worker checks the size, CPU, file type, digest and macOS code signature before installing the file. It refuses to overwrite an existing file. It checks the digest again before use. Concurrent requests share one download. A failed download has a one-minute retry delay. Disabling the plugin cancels a pending download.

**Preview limitation.** The binaries have ad hoc signatures. They have no Apple Developer ID signature or notarization. The trusted digest comes from the plugin source you approve. Leave system protections enabled if execution is blocked. A [local build](../README.md#build-and-verify) includes a collector and skips the download.

## How to publish a collector prerelease

1. Check the [Build collectors workflow](../.github/workflows/collectors.yml) on the exact `main` commit to promote. The normal matrix runs Rust tests, builds for each native CPU, checks the deployment target and signature, and exercises the installer, background worker, CLI and MCP. An assembly job verifies the Mach-O headers and writes the release index and checksums. The combined `collectors` artifact expires after seven days.
2. After a successful build, run `gh workflow run publish.yml --ref main`. The [publish workflow](../.github/workflows/publish.yml) accepts successful main-branch pushes and manual builds from this repository. It recomputes the hashes, publishes the original bytes under `collector-<full source commit>`, downloads both public files and compares them before committing the verified index.
3. Check the installation jobs in the publish run. From the updated checkout, run `node scripts/check-delivery.mjs` on a Mac to repeat the public download and offline restart. The test starts two separate workers with an isolated home, a simulated Orca host and the actual collector. The second worker fails the test on any download attempt. To exercise the same path offline with your own binary, run `make all` and `node scripts/check-delivery.mjs --fixture`.

The collector release does not create a plugin version tag or submit the plugin to the [Orca marketplace](marketplace.md). Keep old assets available for plugin commits that still reference them. To roll back a collector, restore the previous verified index in a new plugin commit.

### If Apple silicon runners are unavailable

An optional build uses an Intel runner and the Apple SDK to cross-compile the ARM binary. The compiler checks the process socket layout against the target headers. Native Intel tests still run in CI. Test the downloaded artifact on Apple silicon before promotion.

```sh
gh workflow run collectors.yml --ref main -f cross_arm=true
# On Apple silicon, check out the commit used by the successful build.
# Set RUN_ID to the numeric ID from the GitHub Actions run URL.
gh run download "$RUN_ID" --name collectors --dir ".build/collectors-$RUN_ID"
node scripts/check-delivery.mjs --artifact ".build/collectors-$RUN_ID"
# Set TESTED_SHA256 to the digest printed by the successful test.
gh workflow run publish.yml --ref main -f tested_arm64="$TESTED_SHA256"
```

Publication checks the supplied digest against the exact ARM file. GitHub then tests the public installation on Intel. Pull the new pin with `git pull --ff-only` and repeat `node scripts/check-delivery.mjs` on Apple silicon.
