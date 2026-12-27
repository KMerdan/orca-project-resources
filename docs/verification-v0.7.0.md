# Project Resources 0.7.0 verification

Tested on 2026-12-27 JST in Orca 1.4.323 on Apple Silicon. [Previous verification](verification-v0.6.1.md).

## Installed release

The local folder update from 0.6.1 kept the existing approval and Japanese preference. The installed content hash matched the inspected folder. Orca reported the plugin running with no reconsent required and no worker restarts.

The right sidebar showed the shared-workspace scope, memory, CPU, I/O, automatic disk measurement and an empty external-link result. Tested the group switch, the MCP group and a real process detail, the back control, and linked selection of a disk tile and table row. Returned to the overview. Live checks did not initiate Docker access or file export.

## Independent verification

- 5 Rust tests and 42 Orca CLI tests passed, including grouping, incomplete totals, disk area, shared cache subsets and gaps in trend data. Formatting, Clippy, TypeScript, both manifest checks, the executable signature and archive checks passed.
- Chromium with a local test bridge covered English and Japanese, light and dark, 260 to 600 CSS pixels, sorting, drill-downs, keyboard return, snapshot reuse, automatic scan timing, aborts, pause, workspace changes, late results, ports, export and Docker fixtures. The 5- and 15-minute cadence checks used a simulated clock.
- The overview, process groups, process detail, disk, external cache, Japanese and Docker previews used sample data. No new runtime dependencies or permissions were introduced.

## Release

The Apple silicon archive `project-resources-0.7.0-darwin-arm64.tar.gz` contains 25 runtime files, 621,594 bytes unpacked and 271,418 bytes compressed. Run `shasum -a 256 -c SHA256SUMS` in `dist` to verify the files.
