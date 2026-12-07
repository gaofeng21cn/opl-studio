<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/branding/opl-studio-dark.webp" />
    <source media="(prefers-color-scheme: light)" srcset="assets/branding/opl-studio.webp" />
    <img src="assets/branding/opl-studio.webp" alt="OPL Studio 标志" width="128" decoding="async" loading="lazy" />
  </picture>
</p>

<p align="center">
  <a href="./README.md">English</a> | <a href="./README.zh-CN.md"><strong>中文</strong></a>
</p>

<h1 align="center">OPL Studio</h1>

<p align="center"><strong>One Person Lab 的第一方 Codex 原生应用宿主</strong></p>
<p align="center">基于 DeepSeek Harness / Cordis 构建，在同一工作台中统一承载持久化 Codex 对话、OPL Packages、项目进度、文件与结果以及运行管理，覆盖桌面端与 WebUI。</p>

<p align="center">
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-blue.svg" alt="Apache-2.0 许可证" /></a>
  <a href="./package.json"><img src="https://img.shields.io/badge/node-%5E24.22.3%20%7C%20%3E%3D26.13.1-339933.svg" alt="Node.js 版本要求" /></a>
  <a href="./packages/dsh-adapters/deepseekHarnessSourceManifest.json"><img src="https://img.shields.io/badge/DSH-v0.2.3--alpha.2-4D6BFE.svg" alt="固定 DSH 版本组" /></a>
  <a href="./docs/architecture.md"><img src="https://img.shields.io/badge/carriers-Desktop%20%C2%B7%20WebUI%20%C2%B7%20Docker-0f172a.svg" alt="支持载体" /></a>
</p>

<p align="center">
  <a href="https://github.com/gaofeng21cn/one-person-lab-app/releases/latest"><strong>下载 One Person Lab</strong></a>
  · <a href="./docs/README.md">文档导航</a>
  · <a href="./docs/architecture.md">架构说明</a>
  · <a href="./docs/verification.md">验证边界</a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/branding/opl-studio-overview-dark.webp" />
    <source media="(prefers-color-scheme: light)" srcset="assets/branding/opl-studio-overview.webp" />
    <img src="assets/branding/opl-studio-overview.webp" alt="OPL Studio 架构总览" width="100%" decoding="async" loading="lazy" />
  </picture>
</p>

<!--
Owner: `one-person-lab-app`
Purpose: `public_native_product_entry`
State: `active_studio_implementation`
Machine boundary: Human-readable Studio entry. App product and adoption truth stays in one-person-lab-app contracts; runtime and Package truth stays in OPL Framework; domain truth stays with domain owners. A public Preview does not by itself adopt Studio as the Stable App shell or establish production readiness.
-->

## 项目定位

OPL Studio 是 **One Person Lab** 当前的第一方应用宿主。它将持久化 Codex App Server 后端、OPL App 产品模型、由 OPL Framework 管理的运行时与软件包投影，以及跨 Electron 桌面端、独立 WebUI 与 Docker 载体的共用 React 渲染器整合在同一工作台中。

Studio 基于固定版本的 DeepSeek Harness（DSH）`v0.2.3-alpha.2` 应用骨架与配套 GUI 源码构建。DSH 提供 Cordis 应用宿主、插件生命周期、布局系统、基础 UI 组件和交互底座；OPL 提供产品身份、Codex 集成、Framework 桥接层、产品策略以及第一方插件。

本仓库不是第二套 OPL Framework，整体产品边界保持如下：

```text
OPL Base        运行时与软件包的权威来源
OPL App         产品、界面合同、采用与发布的权威来源
OPL Studio      应用宿主、Codex 后端、渲染器与插件宿主
OPL Packages    专业智能体、技能、工具、插件与工作流
OPL Cloud       可选的在线工作区与托管服务
```

## 快速开始

### 想直接使用 One Person Lab？

请直接安装 **[One Person Lab App](https://github.com/gaofeng21cn/one-person-lab-app/releases/latest)** —— Studio 已内置其中。

macOS Stable 已采用 Studio，保留 `cn.onepersonlab.opl` 身份标识、`One Person Lab.app` 安装路径与 App 更新源；Windows 和 Linux 桌面版资产也通过同一 App 发布标签分发。平台选择与可信校验请参考 [App 安装指南](https://github.com/gaofeng21cn/one-person-lab-app/blob/main/docs/delivery/install/README.zh-CN.md)。

官方 Stable macOS arm64 命令行安装器会随工作台安装 [OPL Fleet Bridge](https://github.com/gaofeng21cn/opl-fleet-bridge)，为 OPL Link 手机远控提供电脑端宿主。

桌面更新器识别 App 的 `v1.0.0` SemVer 纪元，将其视为比历史 `26.*` 日历版本更新。每周发布流程将通过验收的 Canary 快照以同一摘要晋升为 Stable。桌面稳定版验收包含净室虚拟机首跑与七域 UI Walkthrough。[App 发布 SOP](https://github.com/gaofeng21cn/one-person-lab-app/blob/main/docs/delivery/release/stable-release-sop.md)

| 安装包 | 适用场景 | 载荷说明 |
| --- | --- | --- |
| **Standard** | 版本升级，或联网环境首次安装 | 体积更小；托管安装自动准备 OPL Base 与 Official Profile |
| **Full** | macOS arm64 首次安装 | 内置同一 Official Profile 的离线 runtime 与 Package seeds，减少首次启动下载 |

> **说明：** Standard 与 Full 是同一版本的两种载荷规格，并非不同产品或更新通道。OPL Studio 独立桌面版已停止发布（详见[桌面分发](./docs/delivery/desktop-distribution.md)）。

### 开发者与自托管

需要 Node.js `^24.22.3 || >=26.13.1`（见 `package.json#engines.node`；源码 CI 与 Docker 载体均使用 Node.js 26）。

1. **安装依赖：**

   ```bash
   npm ci
   ```

2. **启动本地载体：**

   ```bash
   # Electron 桌面端
   npm run dev:desktop

   # 独立 WebUI（默认地址 http://127.0.0.1:4178）
   npm run dev

   # 本地 Docker 候选镜像（默认地址 http://127.0.0.1:4178）
   npm run build:docker && docker compose up --no-build
   ```

3. **运行仓库源码验证：**

   ```bash
   npm test
   ```

> 直接运行本地桌面端或 WebUI 时，若 `PATH` 中未包含 `codex` 与 `opl`，请显式设置 `OPL_CODEX_BIN` 和 `OPL_APP_OPL_BIN`。如需由 App 管理预览版启动与环境注入，请在相邻的 `one-person-lab-app` 仓库执行 `npm run gui -- --shell opl-studio`。

## 核心能力

- **持久化 Codex 对话：** 直接基于 Codex App Server 规范线程接口保存对话线程、执行轮次、审批、流式事件与历史记录，不另建本地对话存储。
- **动态发现能力：** 根据 App 与 Framework 投影动态发现 OPL 智能体与专业能力，不维护写死的软件包品牌名单。
- **按需任务详情面板：** 在可按需展开的详情面板中集中查看项目进度、输入文件与交付结果，以及当前智能体与能力目录。
- **App 托管控制台：** 统一承载设置中心、Gateway 账号配置、模型与推理强度选择、权限控制、运行状态与更新状态。
- **按网关权限发现模型。** 配置网关后，Studio 探测上游网关可用模型与 Codex 目录的交集。Codex 无可用访问权限且 AGY 有可用模型时，Auto 回退至 Gemini。
- **本机回环 MCP 工具桥：** 通过经过认证的有状态本机回环 MCP 桥接，将 DSH 原生工具插件安全暴露给 Codex。
- **多载体一致体验：** Electron 桌面端、独立 Node.js WebUI 与 Docker WebUI 共用同一套 React 渲染器与宿主合同。

## 架构与权威边界

```text
Electron / WebUI 渲染器
        |
        v
OPL Studio DSH/Cordis 应用宿主
        |-- opl-codex-native ------> 持久化 Codex App Server
        |-- opl-dsh-tool-mcp ------> DSH 工具插件
        |-- opl-framework-bridge --> OPL App 状态与操作合同
        `-- opl-web-routes --------> HTTP/SSE WebUI 传输层
                                         |
                                         v
                                OPL Framework 宿主
                              运行时与软件包的权威来源
```

Studio 主 profile `opl-studio` 不加载 `dsh-base`。普通对话保持 Codex 所有权；协作会话使用官方 DSH Session、AgentLoop、Subagent 与 Team 服务承载协作状态，并通过 OPL 插件将各成员绑定到同一个 Codex App Server 中的持续线程。Superagent 作为可选独立 profile 运行，单独配置模型、凭证、Source、Policy 与 Ticket。

`opl-codex-native` 是 Studio 内持久化 Codex App Server 的唯一负责人；`opl-framework-bridge` 仅消费 App 与 Framework 公开的状态、操作、认证和通道回调合同。

| 事项 | 权威来源 |
| --- | --- |
| 产品行为、模型策略、GUI ABI、采用与发布 | [`one-person-lab-app`](https://github.com/gaofeng21cn/one-person-lab-app) 的合同与工作流 |
| Studio 宿主、DSH 配置、渲染器、插件生命周期与 Codex 集成 | 本仓库 |
| 运行时与软件包关系图 | [`one-person-lab`](https://github.com/gaofeng21cn/one-person-lab) / OPL Framework |
| 线程标识、历史记录、审批与执行轮次 | 由 `opl-codex-native` 管理的 Codex App Server |
| 专业质量、产物与交付决策 | 对应的 OPL 软件包或领域负责人 |

完整边界详见[实现与权威架构](./docs/architecture.md)。

<details>
<summary>开发者进阶、DSH 上游维护与打包分发参考</summary>

### 无界面服务、OCI 与已退休的独立 Preview

- **独立 Node.js 宿主：** 构建并运行本地无界面服务：
  ```bash
  npm run build:webui
  npm run start:headless
  ```
  亦提供面向当前用户的 macOS/Linux 系统服务管理命令（`npm run headless:install`、`status`、`start`、`stop`、`restart`、`update`、`rollback`、`uninstall`）。
- **OCI 与 Cloud 安全边界：** 本地 Docker 载体默认仅绑定回环地址（`127.0.0.1:${OPL_APP_PORT:-4178}`）。Cloud 部署遵循 [OCI 分发](./docs/oci-distribution.md) 中的密码认证、签名会话与 CSRF 保护边界，TLS 终结与租户隔离由 Cloud 负责。
- **已退休的 Studio Preview：** OPL Studio 独立桌面版（`cn.onepersonlab.opl.studio.preview`）已停止发布，最终 Preview 更新源仅作为既有安装迁入 [One Person Lab App](https://github.com/gaofeng21cn/one-person-lab-app/releases/latest) 的过渡桥梁。详见[桌面端分发](./docs/delivery/desktop-distribution.md)。

### App 管理的预览启动

在相邻的 `one-person-lab-app` 仓库执行以下命令，可注入完整的产品配置与外部运行时环境：

```bash
npm run gui -- --shell opl-studio
npm run gui -- --shell opl-studio --rebuild
npm run gui -- --shell opl-studio --allow-actions
```

直接打开本地构建产物适合开发调试，但不等同于 App 管理的启动或发布验收路径。

### DSH 上游维护（固定 `v0.2.3-alpha.2` 版本组）

DSH 源码版本、依赖版本组、纳入仓库的 GUI 源码目录及文件清单统一固定在 [`deepseekHarnessSourceManifest.json`](./packages/dsh-adapters/deepseekHarnessSourceManifest.json) 中，通过可审计的显式重放追随上游，而非维护隐式分叉。

1. 读取当前绑定状态并基于干净的上游源码生成只读升级计划：
   ```bash
   npm run dsh:status
   npm run dsh:preflight -- --source /absolute/path/to/clean/deepseek-harness
   ```
   预检会核对各版本组包及独立版本的 Cordis 包；如缺失对应包或 GUI 目录将中止操作。
2. 同步更新清单、`opl-studio` profile、精确依赖版本组和 lockfile 后执行重放与验证：
   ```bash
   npm run dsh:replay -- --source /absolute/path/to/clean/deepseek-harness
   ```
   重放会校验上游字节一致性、构建 OPL 插件、通过官方 DSH API 生成并验证桌面/Web profile schema、执行原生插件清单与生命周期测试、验证 Client Cordis 组合与 Settings 生命周期、构建 WebUI，并运行渲染器深链、类型、宿主、无界面和候选门禁测试。该命令绝不会安装或发布 App。
3. 仅验证适配器改动（无需重新同步 vendor 源码）时，可运行：
   ```bash
   npm run dsh:verify -- --source /absolute/path/to/clean/deepseek-harness
   ```
   每次升级需复查扩展点并清理已被上游原生能力覆盖的适配器。

### 源码验证与本地候选打包

- **源码门禁（`npm test`）：** 执行 `test:source`（涵盖归属检查、静态类型检查、Node/Bun 测试套件与 `validate:candidate`），不会构建或认证公开发布版。
- **三载体候选证据：** 在已提交且 Git 工作区干净的 Studio 检出目录运行：
  ```bash
  OPL_APP_REPO_ROOT=/absolute/path/to/one-person-lab-app npm run package
  ```
  可生成 Electron、独立 WebUI 与 Docker 的本地候选证据。签名、公证、公开发布、纯净虚拟机验收与正式 App 采用仍由 App 负责人管理。解读测试或打包结果前，请先阅读[验证与证据边界](./docs/verification.md)。

</details>

## 文档导航

- [文档与负责人导航](./docs/README.md)
- [实现与权威架构](./docs/architecture.md)
- [当前状态与剩余缺口](./docs/active/current-state-vs-ideal-gap.md)
- [验证与证据边界](./docs/verification.md)
- [桌面端分发](./docs/delivery/desktop-distribution.md)
- [OCI 分发](./docs/oci-distribution.md)
- [历史候选基线](./docs/history/README.md)

## 许可证

OPL Studio 使用 [Apache License 2.0](./LICENSE)。随仓库引入和运行时使用的第三方组件保留各自许可证与声明，详见 [`THIRD_PARTY_NOTICES.md`](./THIRD_PARTY_NOTICES.md)。
