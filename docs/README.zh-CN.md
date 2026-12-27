# Project Resources for Orca 简体中文指南

[日本語](README.ja.md) · [English](README.en.md) · **简体中文** · [返回仓库首页](../README.md) · [Orca 插件目录](https://orca.dev/plugins/kmerdan/orca-project-resources)

Mac 变慢时，在 Orca 侧边栏就能看到当前会话里哪些进程占用了 CPU 和内存。准备清理磁盘时，可以先看项目目录里的依赖和构建产物，再查哪些缓存还被其他工作区使用。

[安装](#安装) · [查看进程](#查看进程) · [磁盘与缓存](#磁盘与缓存) · [让智能体查询](#让智能体查询) · [隐私与权限](#隐私与权限) · [构建与验证](#构建与验证)

![Orca 侧边栏按进程类型显示内存占用，同时展示 CPU 变化和工作区存储空间。](../images/cover.png)

本文使用简体中文。插件界面支持英语和日语，默认使用英语。下文保留英文菜单名，方便在界面中查找。所有截图均使用示例数据。

## 安装

适用于运行 macOS 13 及以上版本的 Apple 芯片或 Intel 芯片 Mac。请使用 Orca Desktop 1.4.323 或更高版本，并在已安装 Orca CLI 的终端中运行以下命令。

```sh
orca plugin install KMerdan/orca-project-resources@v0.8.1 --environment local --json
```

核对 Orca 显示的发布者和[权限](#隐私与权限)。如同意授权，请执行 Orca 提示的确认命令。如果已经安装本地开发版，请先停用它。两个版本无法同时使用同一个本地智能体通信套接字。

1. 在 Orca 中选择一个本地工作区。状态栏的 **Disk** 会自动显示磁盘占用。
2. 在右侧边栏打开 **Session Resources**。从第二次采样开始，面板会显示 CPU 使用率和磁盘读写速度。
3. 如需日语界面，选择 **… → Language → 日本語**。[查看日语界面](../images/japanese.png)。插件会记住你的选择。

### 首次运行

插件会从 [GitHub Releases v0.8.1](https://github.com/KMerdan/orca-project-resources/releases/tag/v0.8.1) 下载适配这台 Mac 的 Rust 采集器。它会核对文件大小、CPU 架构、[插件内固定的 SHA-256](../native/collector.json) 和代码签名，然后将采集器保存在 `~/Library/Caches/project-resources/`。之后可离线使用，无需安装 Rust 或 Xcode。

v0.8.1 的采集器使用 macOS 临时签名（ad hoc），尚未使用 Apple Developer ID 签名，也未经过 Apple 公证。如果 macOS 阻止运行，请保留系统保护设置，按[本地构建说明](#构建与验证)操作。

## 查看进程

先看图表上方的标签。点击标签可查看统计范围和判断依据。

| 标签 | 统计范围 |
| --- | --- |
| **Terminal session** | 当前工作区中，可归属于这个终端会话的进程树。 |
| **Shared workspace** | 当前工作区内的进程，可能包含其他会话。例如，原生聊天没有独立进程时，插件会显示工作区合计。 |

如果未选择本地工作区、无法确认工作区，或正在使用远程工作区，面板不会显示使用量。

切换到 **By type**，按 **Memory** 或 **CPU** 排序，再展开分组查看具体进程。下图中，智能体占用 812 MiB，三个 MCP 服务器合计占用 344 MiB。要查找正在监听端口的开发服务器，可以打开 **TCP ports**。

![当前终端会话有 9 个进程，内存合计 1.8 GiB。展开 MCP 分组后，可以看到每个服务器的占用。](../images/session.png)

<details>
<summary>查看 CPU 峰值，追踪进程与工作区的关系</summary>

点击指标可以查看最近约一分钟的趋势、峰值和平均值。选择进程可查看当时的资源占用。虚线表示插件根据祖先进程推断出它与工作区的关系。按 Esc 返回。

![左侧显示最近一分钟的 CPU 使用率，右侧显示 esbuild 的资源占用和归属依据。](../images/activity.png)

面板打开时大约每 2 秒更新一次。CPU 使用率达到 100% 表示占满一个核心。内存用量是当前统计范围内各进程内存占用的合计。

</details>

## 磁盘与缓存

即使进程标签显示 **Terminal session**，磁盘与缓存仍按整个工作区统计。下图中，工作区占用 13 GiB，其中依赖占 7.5 GiB。外部缓存共 10 GiB，已经包含其他工作区也在使用的 4 GiB。

![从左到右依次为工作区目录的容量分布、外部缓存的共享部分，以及 Docker 构建缓存的使用情况。](../images/storage.png)

| 入口 | 可以查什么 |
| --- | --- |
| **On disk** | 查看依赖、构建产物、本地缓存、Git 数据和其他文件。点击矩形可在表格中定位对应类别。 |
| **External cache** | 查看工作区目录之外的依赖包、模型和工具缓存，确认其中有多少与其他工作区共享。 |
| **Docker → Read Docker** | 按需查询正在运行的本地 Docker 引擎，查看相关镜像、容器、卷和构建缓存，确认使用状态及共享情况。 |

**请分开看这三组数字。** APFS 克隆、硬链接、共享缓存和 Docker 层可能重复计入。直接相加或只看 APFS 独占空间，都无法准确预测删除后能释放多少容量。插件没有删除文件、清理 Docker 或停止进程的功能。

## 让智能体查询

在 Orca 的 **Settings → MCP servers → From plugins** 中，为需要使用的智能体和工作区启用 `project-resources`，然后可以这样提问。

> 请用 Project Resources 的已有数据，按依赖、构建产物和本地缓存的合计占用，从大到小列出已测量的工作区。找出占用最大的工作区，检查哪些缓存还被其他项目使用，以及哪些数据已经过期。保留所有文件。

MCP 工具 `get_disk_cleanup_context` 和 CLI 读取侧边栏已有的测量结果，查询时不会重新扫描磁盘。如果你克隆了这个仓库，可以在仓库根目录运行以下命令。`cleanup` 只返回报告。

```sh
sh skills/project-resources/scripts/project-resources cleanup --workspace "$PWD" --json
sh skills/project-resources/scripts/project-resources cleanup --all --json
```

把 `"$PWD"` 换成已在 Orca 注册的工作区绝对路径，就能查询其他项目。`--all` 最多列出 20 个已测量的工作区，同时报告还有多少工作区缺少数据。要获取首次测量结果，请先在 Orca 中选中该工作区。

可选的[智能体技能](../skills/project-resources/SKILL.md)会提醒智能体在回答磁盘清理问题时优先查看已有数据。请按[智能体指南（英文）](agents.md)单独安装。

## 隐私与权限

- **运行权限**　Orca 以当前 macOS 用户的权限运行插件。插件申请 `workspace:read`、`agent:read` 和 `settings:own`，用于读取项目、工作区、终端和智能体状态，以及管理自身设置。
- **读取范围**　插件读取进程元数据，并检查部分锁文件、配置、源码片段、索引和清单来判断缓存归属。它不会读取聊天记录、终端输出、进程环境变量或模型权重。
- **网络请求**　找不到匹配的本地采集器时，插件才会从 GitHub 下载对应文件。请求中不含工作区路径、进程名或测量结果。清除缓存或更新到需要其他采集器的版本后，可能需要重新下载。
- **后台测量**　默认情况下，即使关闭侧边栏，插件也会测量当前本地工作区。磁盘约每 5 分钟更新一次，外部缓存约每 15 分钟更新一次。扫描较慢时，间隔会延长。**Disk** 旁的 `~` 表示结果较旧或不完整。用 **Refresh** 提前刷新，用 **Cancel** 取消本次扫描。也可以选择 **Background measurements → Sidebar only**，或在面板中暂停采样。Docker 只在手动请求时查询。
- **智能体共享**　**Share disk snapshots with local agents** 默认开启。同一 macOS 用户下的其他进程也能通过本地套接字查询路径和占用情况。智能体可能将结果发送给模型。关闭此设置会断开 MCP 和 CLI 连接。退出 Orca 或停用插件会清空内存中的测量结果。
- **导出**　使用 **… → Export JSON with workspace path** 导出的文件可能包含工作区路径、模型名和容器名。分享前请检查文件内容。

<details>
<summary>手动关联资源与测量限制</summary>

项目列表来自 Orca。下面的 JSON 设置仅用于关联已注册的项目。

| 设置 | 示例 |
| --- | --- |
| Extra paths | `{"~/Builds/product":"~/Code/product"}` 将外部目录计入项目汇总。侧边栏仍然只扫描当前工作区目录。 |
| Model links | `{"~/.cache/huggingface/hub#team%2Fmodel":["/Users/me/Code/product"]}` 使用缓存位置和经过 URL 编码的模型 ID。 |
| Docker links | `{"build:example-id":["/Users/me/Code/product"]}` 使用类型前缀与完整资源 ID，也支持镜像、卷和容器。 |

磁盘扫描会跳过其他卷、符号链接和已单独注册的嵌套工作区。缓存关联只说明项目可能使用该缓存。没有匹配记录也可能是证据不足。Docker 关联可以来自 Compose 路径、挂载、资源引用、构建上下文和手动设置。

导出的 JSON 不含进程列表。在第 4 版数据格式中，`workspace.cache` 记录外部缓存，`workspace.disk.groups[4]` 记录本地缓存。

</details>

## 构建与验证

如需在本地构建自带采集器的插件，请在 Mac 上准备 Xcode Command Line Tools、Rust 1.88 或更高版本、Node.js 24 和 Orca CLI。在仓库根目录运行以下命令。

```sh
make package
orca plugin install "$PWD/dist/project-resources" --environment local --json
```

这种安装方式直接使用本地构建的采集器。`dist/` 中也会生成匹配当前 CPU 架构的压缩包。可运行 `(cd dist && shasum -a 256 -c SHA256SUMS)` 校验。除非指定 `CARGO_TARGET_DIR`，否则 Cargo 会使用临时构建目录。

开发测试需要 Playwright 的 Chromium，或通过 `CHROME_PATH` 指定本地 Chrome 可执行文件。

```sh
npm ci --ignore-scripts --no-audit --no-fund
make types
make lint typecheck check
node scripts/panel-check.mjs
make gallery
```

[采集器发布流程](collectors.md) · [验证记录](verification.md) · [架构设计](architecture.md) · [市场上架资料](marketplace.md)

## 许可证

Copyright 2026 Project Resources contributors

Project Resources 采用 [Apache License 2.0](../LICENSE)（`Apache-2.0`）。贡献者和第三方代码署名见 [NOTICE](../NOTICE)。[Worktree Load](../third_party/Worktree-Load.LICENSE) 和 [Rust 依赖项](../third_party/Rust.LICENSES) 保留各自的许可证。
