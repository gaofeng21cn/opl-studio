# DSH 插件开发入口

OPL 自有 DSH 插件统一放在这里，每个目录都是标准 npm/DSH 插件包。官方和社区包
从固定 npm 依赖取得，需要适配时在这里建立自己的包并保留上游来源与许可证。
`core/` 承载运行底座，`extensions/` 承载效率扩展及其引擎，`channels/` 承载内置连接通道。
构建、发布与组合校验从三组目录发现标准 `package.json`，profile 按稳定的 npm 名称加载。

官方实现优先于 OPL 自研。新增、扩展或升级插件前先检查官方同类实现；官方能够覆盖
现有行为时，在同一改动中切换真实调用者、验证并删除旧实现。需要 OPL 数据或权限
适配时只保留薄适配层。暂不能替换的部分须说明具体差异，并在每次 DSH 升级时重审，
不因已经有自研代码而永久保留。相似名称不代表接口、功能与生命周期等价。

| 包 | 职责 |
| --- | --- |
| `opl-codex-native` | 持久 Codex App Server、会话与审批 |
| `opl-dsh-tool-mcp` | DSH 工具到 Codex 的认证 MCP 桥 |
| `opl-framework-bridge` | Framework 状态、动作、通道回调 |
| `opl-host-core` | Desktop/WebUI 共用应用服务 |
| `opl-web-routes` | 认证 HTTP/SSE 路由 |
| `opl-studio-client` | DSH 客户端中的 OPL 界面入口 |
| `opl-media-preview` | 官方文档槽位中的音视频片段预览 |

会话工作区、MCP 应用和素材空间通过同一个 DSH 文件地址打开官方
`@deepseek-ai/dsh-client-ui-sidebar-documentpreview`。DSH 客户端模块服务在打开对应
文件时加载 Excel、PDF 和 Markdown Frontmatter 分块。音视频片段由 `opl-media-preview`
注册到官方文档槽位。

设置「插件管理」和 Word / PowerPoint 预览可按需安装 LibreOffice Kit。Host 通过
官方 npm 的 SHA-512 校验下载，在 DSH Home 的 `extensions/libreoffice-kit` 管理引擎。
安装和启停即时生效。安装包仅携带 JS 调度库。Excel 与 CSV 预览使用 DSH 的工作簿渲染器。

`dsh-settings-search` 1.14.0 缺少本地搜索 feature-policy hook，既有 SHA-bound 兼容补丁
保留搜索、索引、快捷键与日志，关闭其独立模型与凭据路径。它作为普通 Vite 构建依赖
编入 `opl-studio-client`，不作为另一个 discovery row 或静态客户端加载器。

每个包用 `package.json` 声明名称、版本、描述、许可、DSH 兼容版本和 `exports`。
统一目录为 package.json、src/index.mjs 和生成的 lib/index.mjs；有客户端时增加
客户端源码入口与生成的 lib/client.js。第三方原始资产保存在包内 upstream/。
Host 入口导出 Cordis `apply` 与 `inject`；客户端声明 `dsh.client` 和 `./client`。
不要建立第二种 OPL 专用 DSH manifest。Host 插件启用关系继续由
[`cordis.yml`](../src/host/dsh/cordis.yml) 和
[`web.patch.yml`](../src/host/dsh/web.patch.yml) 按包名装载。官方 `clientModules` 从当前
启用包的 `dsh.client` 声明生成客户端 graph，由官方 `AppWebEntry` 装载与挂载。
Electron 只通过受限桥接读取同一 Host graph 的 index injections 和 `/plugins` 资源。

Host 实现在各包 `src/`。Workbench、客户端组合和 slots 归 `opl-studio-client`。
共享类型、协议、Host 工具和 DSH 文件预览通过 `packages/host-contracts`、
`packages/host-kit` 与 `packages/dsh-adapters` 的公开入口消费，并随调用插件编译。
Host Core 通过 Cordis 消费 Codex、Framework 和 MCP Apps 服务。原生 profile 更新服务
由 `host-kit` 持有，CLI 通过该服务提供更新并负责开发打包。
依赖方向以 App 的
[源码所有权合同](https://github.com/gaofeng21cn/one-person-lab-app/blob/main/contracts/app-plugin-composition-taxonomy.json)
及[插件组合说明](https://github.com/gaofeng21cn/one-person-lab-app/blob/main/docs/product/gui/plugin-composition-map.md)为准。
`npm run build:plugins` 把 Host 本地依赖打入各包 `lib/`，外部 npm 依赖由宿主提供。
客户端产物遵守 DSH ModuleLoader 格式。修改源码后用 `npm run build:plugins` 生成
载荷，再运行 `npm run test:dsh-plugins` 检查源码边界和仓库外启动。

所有插件统一从 `node_modules/<package-name>` 解析。源码开发使用本地 file 依赖；
Desktop 打包为真实文件，Docker 保留完整插件目录以满足本地依赖链接。可用性用
DSH inventory 和实际 Host 启动验证，不能只靠目录存在。独立包形态不代表当前已在
npm 发布。兼容 Host/Client 包（包括 `opl-studio-client`）可通过原生 profile 独立更新并在
重启后激活；Electron、DSH core/cohort 和小型 boot shell 仍由 App carrier 更新。
发布包名使用仓库 owner 的 `@gaofeng21cn` scope，并在 manifest 中绑定本仓 repository
及插件目录。改名后的载体基线安装完成后，显式 `update-source` 或 `update-registry`
会在新包就位后移除对应的旧 `@one-person-lab` profile override，并更新其 patch 包名，
保留无关配置；只读检查和主 profile 的普通启动不自动迁移。

`channels/opl-channel-weixin` 负责微信 iLink 登录和收发，通过 Studio 的 Codex 回调沿用会话绑定。
登录凭证和验证码挑战保存在当前进程，重启后重新扫码。兼容切换依赖 Framework 在加载前排除旧微信 provider。
由外部软件源分发的生态软件在 `opl-catalog` 维护目录投影，通过 `opl-framework-bridge`
聚合到同一个软件中心。

## 插件快更与本机验效流程（Agent 执行顺序）

1. **开发与构建校验**：改动 `plugins/*/*` 或共享 `packages/*` 后，运行 `npm run build:plugins` 与 `npm run test:dsh-plugins`。
2. **本机立即验效（需用户要求）**：运行 `npm run apply:local-plugins`（自动识别改动插件与 `packages/*` 传递依赖，覆盖本机原生 profile 并优雅重启 App；连续调试用 `npm run link:local-plugins`，回退已签名基线用 `npm run reset:local-plugins`）。纯前端三包（`opl-studio-client`、`opl-runtime-status`、`opl-flow-workbench`）切入 profile 覆写后支持 `renderer_reload`。
3. **PR 与线上快更**：提 PR 前运行 `npm run dsh:plugins:bump`（PR CI 通过 `check:dsh-plugin-bumps` 校验版本递增与 `package-lock.json` 一致）；合入 `main` 后跟进 `release-dsh-plugins.yml`（Track 1）与 `release-plugin-composition-test.yml`（Track 2）绿灯并回读 `dsh-plugins-latest`，不因纯插件改动触发重型 Stable 整包发版。

## MCP Apps

`opl-mcp-apps` owns the standard MCP Apps host service and client bridge. Its
Host entry injects `oplCodexNative`; its client entry provides `oplMcpAppsClient`
for the Studio composition. Cordis disposes bindings and the React view tears down
AppBridge sessions. Desktop, WebUI and Docker use this same npm package.

The pinned official DSH MCP client supplies tools/resources but no UI host. The
plugin therefore reuses the official ext-apps SDK and canonical Codex transport.
Revisit this gap on every upstream upgrade. Framework owns the host-neutral task
workbench resource; domain packages own research payloads and actions.

## DSH Host Plugin and Framework Package boundary

`opl-studio/plugins/` is the DSH Application Host source set. These standard npm/Cordis packages share the Studio profile, App/Shell release, and cross-plugin tests; they own Host services, Codex transport, client slots, MCP Apps hosting, collaboration, and Web routes.

A Framework Package is a separate delivery unit. Its owner descriptor, native carrier, and Framework projection own installation and callability. It may contribute Settings, Workspace, Task Detail, or an MCP App without becoming a DSH Host plugin. Codex Plugin Manager is one carrier, not a second DSH profile loader.

User entry points remain Software Center, Settings, App Workspace, Task Detail, and Runtime Maintenance. Repository, Package role, and carrier choices affect development and operations, not the user entry point.
