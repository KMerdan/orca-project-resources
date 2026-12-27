# Disk cleanup with Project Resources

Use the latest measurements already collected by the plugin. The sidebar, CLI and agent see the same workspace observations. A query cannot request a scan, launch Docker, stop a process or remove a file.

```mermaid
flowchart LR
  A[Local Orca workspaces] --> B[Orca worker]
  B --> C[Low priority Rust scan]
  C --> D[Verified snapshots in memory]
  D --> E[Session Resources sidebar]
  D --> F[Read-only summary]
  F --> G[CLI]
  F --> H[MCP tool]
  I[Optional cleanup skill] -.-> H
  I -.-> G
```

## Connect an agent

1. Enable Project Resources on the Mac running Orca Desktop. Check the **Disk** indicator in the status bar. The worker starts with the plugin and measures the focused local workspace after it settles. **~** indicates an old or partial reading.
2. In **Settings → MCP servers → From plugins**, select the agents and workspaces that should use **project-resources**. A server with the same name can cause Orca to append a number. Search by the tool name `get_disk_cleanup_context`.
3. Optionally install the entire [project-resources skill folder](../skills/project-resources) with the agent's skill manager, preserving the executable in `scripts`. Orca currently reserves the [skills field](https://github.com/stablyai/orca/blob/main/docs/reference/plugin-manifest.md). The plugin leaves global skill directories alone.

The skill asks the agent to start with this tool for disk cleanup questions. Tool selection depends on the agent. The plugin does not read or rewrite user prompts.

## Query

| Scope | MCP arguments | CLI in the unpacked plugin |
| --- | --- | --- |
| One workspace | `{"workspace":"/Users/me/Code/product"}` | `bin/project-resources cleanup --workspace "/Users/me/Code/product" --json` |
| Measured projects | `{"workspace":"all"}` | `bin/project-resources cleanup --all --json` |

Run the examples from the built `dist/project-resources` directory. In the source checkout, the same client is at [skills/project-resources/scripts/project-resources](../skills/project-resources/scripts/project-resources).

The CLI defaults to the physical working directory. The worker matches the deepest registered local root by path segments, without opening the supplied path. Use an absolute path. A nested checkout with no measurement stays unmeasured. A workspace query describes storage shared across that checkout's sessions.

## Read a result

- Schema 1 uses bytes and Unix milliseconds for `at` and `asOf`. `homeVolumeAvailableBytes` comes from a single filesystem statistics call at query time. It may be null or refer to a different volume from the project.
- The overview reports indexed, measured, stale, partial and missing counts, with up to 20 measured roots sorted by private bytes in dependencies, build outputs and local cache. Every row is a review candidate. Hard links, shared allocations, clones, active files and rebuild costs prevent a reliable savings estimate.
- For one checkout, `disk` contains category totals and up to eight relative directories. `externalCache` groups verified references by store. Its shared bytes are a subset. `docker` reflects the last manual read and may contain overlapping layers. Keep the three measures separate.
- `fresh` means less than 5 minutes for disk or 15 minutes for linked caches and Docker. Older results become `stale`, and results at least 24 hours old are omitted. `partial` is independent of age. A fresh measurement can be incomplete.
- `warming` means the worker has no index yet. `unregistered` means the supplied path did not match a known local Orca root. `missing` means there is no usable measurement. An incomplete host index is marked `partial`. Focus the intended workspace and open **Session Resources** to refresh only that checkout if needed.
- The CLI exits 1 with `offline` when it cannot reach the worker. Check that Orca is running and **Share disk snapshots with local agents** is on. Exit 2 indicates a usage error.

## Access and overhead

By default the background queue measures the active local workspace. The worker keeps up to eight full sidebar snapshots and up to 256 compact agent summaries, each pool bounded to 2 MiB of serialized data. Changing the catalog can invalidate measurements. Even with the sidebar closed, measurements remain available until invalidated, evicted or the worker stops. A new worker starts empty.

The [MCP contribution](https://github.com/stablyai/orca/blob/main/docs/reference/plugin-authoring.md#mcp-servers) uses macOS `nc` to carry stdio messages to the worker. The MCP transport uses no TCP listener, system service or second scanner. A Git install [downloads the collector](collectors.md) on first measurement. Agent queries never start a download. The socket lives under `~/Library/Caches/project-resources` in a directory private to the account. A second live listener is refused. The CLI is a small shell client for the same endpoint.

**Access is account-wide.** Orca's MCP assignment controls which agents get the tool automatically. Other processes running as the same macOS user can query the socket directly, including the overview. Results may include paths, store names and usage estimates. The API omits terminal content, process lists, Docker names, model identifiers and file contents. An agent can include tool results in its own model context. Turn off **Share disk snapshots with local agents** to close existing clients and disable both transports. **Sidebar only** independently turns off background collection.

For distribution constraints and the pre-release checklist, see [Marketplace materials](marketplace.md).
