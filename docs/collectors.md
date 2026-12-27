# macOS collector delivery

[Install the plugin](../README.md#install) · [Builds](https://github.com/KMerdan/orca-project-resources/actions/workflows/collectors.yml) · [Releases](https://github.com/KMerdan/orca-project-resources/releases)

## What the plugin installs

The Orca worker requests a collector on the first measurement of a local workspace. The background disk measurement works even with the sidebar closed. The installer runs in the worker. It adds no login item, separate update service or listening network port.

| Mac running macOS 13 or later | Release asset |
| --- | --- |
| Apple silicon, including Orca running under Rosetta | `project-resources-probe-darwin-arm64` |
| Intel | `project-resources-probe-darwin-x64` |

The collector uses macOS process and filesystem APIs. Other operating systems and older versions of macOS show an unsupported status before any download.

The plugin commit fixes the version, source revision, file sizes and SHA-256 digests in [native/collector.json](../native/collector.json). The [installer](../src/collector.ts) checks for the selected digest in `~/Library/Caches/project-resources/` first. On a cache miss it requests just that executable from the GitHub Release matching the plugin’s version tag, for example `v0.8.0`. It refuses a collector record with a different version. It never queries a moving `latest` release.

The worker checks the size, CPU, file type, digest and macOS code signature before installing the file. It refuses to overwrite an existing file. It checks the digest again before use. Concurrent requests share one download. A failed download has a one-minute retry delay. Disabling the plugin cancels a pending download.

**macOS signing.** The binaries have ad hoc signatures. They have no Apple Developer ID signature or notarization. The trusted digest comes from the plugin source you approve. Leave system protections enabled if execution is blocked. A [local build](../README.md#build-and-verify) includes a collector and skips the download.

## How to publish a plugin version

1. Update the version in the Orca manifest, package metadata, Rust crate, MCP server and install examples. Prepare release notes in `docs/releases/vX.Y.Z.md` or use GitHub’s generated notes.
2. Push the candidate to `main`. The [build workflow](../.github/workflows/collectors.yml) tests both native architectures, checks the deployment target and signatures, and exercises the installer, background worker, CLI and MCP. It uploads the combined `collectors` artifact for seven days.
3. At that exact commit, download the successful build, review its digests and test it on a Mac. Set `RUN_ID` to the numeric build ID. If Apple silicon runners are unavailable, run `gh workflow run collectors.yml --ref main -f cross_arm=true` and complete the following test on Apple silicon. The cross-build uses the Apple SDK to check the target socket layout.

```sh
gh run download "$RUN_ID" --name collectors --dir ".build/collectors-$RUN_ID"
node scripts/check-delivery.mjs --artifact ".build/collectors-$RUN_ID"
```

4. Commit the verified `collector.json` as `native/collector.json` on `main`. Set `TAG` to the new version including the leading `v`. Check the exact files and Orca metadata before pushing the tag.

```sh
node scripts/stage-release.mjs "$TAG" ".build/collectors-$RUN_ID" ".build/release-$TAG"
orca plugin validate . --json
orca plugin release-entry . --json
git tag "$TAG"
git push origin "$TAG"
```

5. The [tag workflow](../.github/workflows/publish.yml) rebuilds both collectors on Intel with the macOS SDK. If the toolchain produces different bytes, the workflow looks for the original successful main build. The [staging script](../scripts/stage-release.mjs) rejects mismatched versions, changes to native sources since the pinned build and files that fail the size, architecture or SHA-256 checks. A failed check stops publication. The workflow publishes the GitHub Release, compares every public asset with its staged copy and exercises the public installation on Intel.
6. On Apple silicon, check out the published tag and run `node scripts/check-delivery.mjs`. The test starts two workers with an isolated home, a simulated Orca host and the actual collector. The second worker fails on any download attempt. For an offline test with a local build, run `make all` and `node scripts/check-delivery.mjs --fixture`.

Keep older release assets available for previous plugin versions. The [Orca marketplace checklist](marketplace.md#before-publishing) covers directory submission separately.
