# Project Resources 0.6.1 verification

Tested on 2026-12-27 JST with Orca 1.4.323 on macOS 27.2.1, Apple Silicon. The installed plugin is a local release. It uses the same trusted worker and three capabilities as 0.5.0. Orca requested approval for the new Language setting in 0.6.0 and retained that approval for 0.6.1.

## Live checks

- Opened Session Resources in the installed Orca desktop app. The default was English. On 0.6.0, switching to Japanese translated the live panel. Closing and reopening the sidebar retained Japanese and restored the previous disk result. Switched back to English.
- On 0.6.1, verified that the English sidebar automatically populated Disk and Cache for the active local workspace. No scan button was pressed. The panel showed the shared-workspace fallback for native chat. The plugin log was empty and the worker reported zero restarts.
- The Cache tab now includes local files classified as cache by the disk walk and any verified linked external caches. The local component is labeled as included in Disk. JSON schema 4 keeps the two sources separate. Docker remains on demand.

## Independent checks

- Passed 5 Rust tests, 37 Orca CLI tests, formatting, Clippy, TypeScript, manifest validation, executable signature verification and an unpacked release smoke test. Fixture comparisons covered targeted versus full inventory, nested cache routing, skipped symlinks, direct and shared references, manual-only model mappings and workspace isolation.
- Chromium with a simulated Orca bridge verified automatic scans, no polling on tab changes, fresh snapshot reuse, a persisted language setting, changing language during a scan, scope switches, pause, cancellation, hidden frames, recovery after failure, stale responses, exports and Docker details. The harness uses a simulated clock for the 5-minute disk and 15-minute cache schedules. Layout checks covered 260–600 CSS pixels and light and dark themes.
- English and Japanese examples use sample data. The workspace used for the live check had no verified external cache links. These examples do not represent its resource usage.

## Release

The Apple silicon archive `project-resources-0.6.1-darwin-arm64.tar.gz` contains 22 runtime files, 584,612 bytes unpacked and 261,304 bytes compressed. The installed content hash matches the build.

- Orca content hash `fc5da774950fad046016290693d1426c7a4e66f139341b6ffb0ced2b73ea7f4b`
- Archive SHA-256 `b5847104aa45651f8c60439ee544ca236251e1eb45a8bf757d6c6a4d7fe16e14`

See the [build commands](../README.md#build-and-verify), locally generated `dist/SHA256SUMS` and [historical 0.5.0 benchmarks](verification-v0.5.md). The previous version scanned whole stores before filtering. Its historical timings are not measurements of automatic scans.
