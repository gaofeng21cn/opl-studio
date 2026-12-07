<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/branding/opl-studio-dark.webp" />
    <source media="(prefers-color-scheme: light)" srcset="assets/branding/opl-studio.webp" />
    <img src="assets/branding/opl-studio.webp" alt="OPL Studio logo" width="128" decoding="async" />
  </picture>
</p>

<p align="center">
  <a href="./README.md"><strong>English</strong></a> | <a href="./README.zh-CN.md">中文</a>
</p>

<h1 align="center">OPL Studio</h1>

<p align="center"><strong>The first-party, Codex-native Application Host for One Person Lab</strong></p>
<p align="center">A DeepSeek Harness / Cordis workbench uniting persistent Codex conversations, OPL Packages, project progress, files &amp; results, and runtime controls across Desktop and WebUI.</p>

<p align="center">
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-blue.svg" alt="Apache-2.0 License" /></a>
  <a href="./package.json"><img src="https://img.shields.io/badge/node-%5E24.22.3%20%7C%20%3E%3D26.13.1-339933.svg" alt="Node.js Engine" /></a>
  <a href="./packages/dsh-adapters/deepseekHarnessSourceManifest.json"><img src="https://img.shields.io/badge/DSH-v0.2.3--alpha.2-4D6BFE.svg" alt="Pinned DSH Cohort" /></a>
  <a href="./docs/architecture.md"><img src="https://img.shields.io/badge/carriers-Desktop%20%C2%B7%20WebUI%20%C2%B7%20Docker-0f172a.svg" alt="Supported Carriers" /></a>
</p>

<p align="center">
  <a href="https://github.com/gaofeng21cn/one-person-lab-app/releases/latest"><strong>Download One Person Lab</strong></a>
  · <a href="./docs/README.md">Documentation</a>
  · <a href="./docs/architecture.md">Architecture</a>
  · <a href="./docs/verification.md">Verification</a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/branding/opl-studio-overview-dark.webp" />
    <source media="(prefers-color-scheme: light)" srcset="assets/branding/opl-studio-overview.webp" />
    <img src="assets/branding/opl-studio-overview.webp" alt="OPL Studio architecture overview" width="100%" decoding="async" loading="lazy" />
  </picture>
</p>

<!--
Owner: `one-person-lab-app`
Purpose: `public_native_product_entry`
State: `active_studio_implementation`
Machine boundary: Human-readable Studio entry. App product and adoption truth stays in one-person-lab-app contracts; runtime and Package truth stays in OPL Framework; domain truth stays with domain owners. A public Preview does not by itself adopt Studio as the Stable App shell or establish production readiness.
-->

## Overview

OPL Studio is the current first-party Application Host for **One Person Lab**. It combines a persistent Codex App Server backend, the OPL App product model, Framework-owned runtime and Package projections, and one shared React renderer across Electron Desktop, standalone WebUI, and Docker carriers.

Studio builds on a pinned DeepSeek Harness (DSH) `v0.2.3-alpha.2` application skeleton and GUI source cohort. DSH provides the Cordis application host, plugin lifecycle, layout system, UI primitives, and interaction foundations; OPL provides the product identity, Codex integration, Framework bridge, product policy, and first-party plugins.

This repository is not a second OPL Framework implementation:

```text
OPL Base        runtime and Package authority
OPL App         product, GUI contract, adoption, and release authority
OPL Studio      Application Host, Codex backend, renderer, and plugin host
OPL Packages    specialized Agents, Skills, Tools, Plugins, and Workflows
OPL Cloud       optional online workspaces and hosted services
```

## Get Started

### Looking to use One Person Lab?

Install **[One Person Lab App](https://github.com/gaofeng21cn/one-person-lab-app/releases/latest)** directly — OPL Studio is already built in.

macOS Stable runs Studio with the `cn.onepersonlab.opl` identity, `One Person Lab.app` bundle, and App update feed; Windows and Linux Desktop assets publish under the same App release tags. See the [App installation guide](https://github.com/gaofeng21cn/one-person-lab-app/blob/main/docs/delivery/install/README.md) for platform selection and trusted verification.

The official Stable macOS arm64 shell installer also installs [OPL Fleet Bridge](https://github.com/gaofeng21cn/opl-fleet-bridge) alongside the workbench, providing the computer-side host for OPL Link remote control.

The desktop updater recognizes the App’s `v1.0.0` SemVer epoch and treats it as newer than legacy `26.*` calendar builds. The weekly release train promotes the qualified Canary snapshot to Stable with the same digest. Stable desktop qualification includes a clean-VM first run and a seven-surface UI Walkthrough. [App release SOP](https://github.com/gaofeng21cn/one-person-lab-app/blob/main/docs/delivery/release/stable-release-sop.md)

| Package | Intended use | Payload |
| --- | --- | --- |
| **Standard** | Upgrades or connected first installs | Smaller bundle; managed setup prepares OPL Base and the Official Profile |
| **Full** | First-time macOS arm64 installs | Includes offline runtime and Package seeds for the Official Profile, reducing first-launch downloads |

> **Note:** Standard and Full are two payload densities of the same version, not separate channels. Standalone OPL Studio desktop releases are retired (see [Desktop distribution](./docs/delivery/desktop-distribution.md)).

### Developers & Self-Hosting

Requires Node.js `^24.22.3 || >=26.13.1` (`package.json#engines.node`; source CI and the Docker carrier run Node.js 26).

1. **Install dependencies:**

   ```bash
   npm ci
   ```

2. **Start a local carrier:**

   ```bash
   # Electron Desktop
   npm run dev:desktop

   # Standalone WebUI (http://127.0.0.1:4178)
   npm run dev

   # Local Docker candidate (http://127.0.0.1:4178)
   npm run build:docker && docker compose up --no-build
   ```

3. **Run repository source verification:**

   ```bash
   npm test
   ```

> For direct local Desktop or WebUI runs, set `OPL_CODEX_BIN` and `OPL_APP_OPL_BIN` if `codex` and `opl` are not on `PATH`. For App-managed Preview launches, run `npm run gui -- --shell opl-studio` from the sibling `one-person-lab-app` checkout.

## Core Capabilities

- **Persistent Codex threads:** Threads, turns, approvals, streaming events, and history backed by canonical Codex App Server thread APIs — no copied conversation store.
- **Dynamic capability discovery:** Surfaces OPL Agents and capabilities directly from App and Framework projections without a hard-coded Package roster.
- **On-demand task inspector:** Inspect project progress, input files & deliverable results, and active Agents & capabilities in one collapsible panel.
- **App-owned controls:** Unified Settings, Gateway account configuration, model & reasoning selection, permission controls, runtime status, and update status.
- **Gateway-aware model discovery:** Studio probes the upstream gateway for the intersection with the Codex catalog when gateway access is configured. Auto falls back to Gemini when Codex has no usable access and AGY models are available.
- **Loopback DSH tool bridge:** Exposes DSH-native tool plugins to Codex through an authenticated stateful loopback MCP bridge.
- **One renderer across carriers:** Shared React UI and Host contract across Electron Desktop, standalone Node WebUI, and Docker WebUI.

## Architecture

```text
Electron / WebUI renderer
        |
        v
OPL Studio DSH/Cordis Application Host
        |-- opl-codex-native ------> persistent Codex App Server
        |-- opl-dsh-tool-mcp ------> DSH tool plugins
        |-- opl-framework-bridge --> OPL App state/action contracts
        `-- opl-web-routes --------> HTTP/SSE WebUI transport
                                         |
                                         v
                                OPL Framework Host
                           runtime and Package authority
```

Studio runs the `opl-studio` profile without `dsh-base`. Ordinary conversations remain owned by Codex; official DSH Session, AgentLoop, Subagent, and Team services own collaboration state while OPL plugins bind each member to a continuing thread in the same Codex App Server. Superagent runs as an optional independent profile with its own model, credentials, Sources, Policy, and Tickets.

`opl-codex-native` is the single owner of the persistent Codex App Server inside Studio, while `opl-framework-bridge` consumes only public App/Framework state, action, authentication, and channel callback contracts.

| Concern | Authority |
| --- | --- |
| Product behavior, model policy, GUI ABI, adoption, and release | [`one-person-lab-app`](https://github.com/gaofeng21cn/one-person-lab-app) contracts and workflows |
| Studio Host, DSH profile, renderer, plugin lifecycle, and Codex integration | This repository |
| Runtime and Package graph | [`one-person-lab`](https://github.com/gaofeng21cn/one-person-lab) / OPL Framework |
| Thread identity, history, approvals, and turns | Codex App Server through `opl-codex-native` |
| Professional quality, artifacts, and delivery decisions | The corresponding OPL Package / domain owner |

See [Implementation and authority architecture](./docs/architecture.md) for the complete boundary.

<details>
<summary>Developer, DSH Upstream &amp; Packaging Reference</summary>

### Headless, OCI & Retired Desktop Preview Carriers

- **Standalone Node Host:** Build and launch locally with:
  ```bash
  npm run build:webui
  npm run start:headless
  ```
  Managed user-level service scripts (`npm run headless:install`, `status`, `start`, `stop`, `restart`, `update`, `rollback`, `uninstall`) are also available for macOS/Linux.
- **OCI & Cloud Boundary:** Local Docker routes bind to loopback (`127.0.0.1:${OPL_APP_PORT:-4178}`). Cloud deployments use password authentication, signed sessions, and CSRF protection described in [OCI distribution](./docs/oci-distribution.md), while TLS termination and tenant isolation remain Cloud owner responsibilities.
- **Retired Desktop Preview Feed:** Standalone OPL Studio desktop releases (`cn.onepersonlab.opl.studio.preview`) are retired; the final Preview feed remains solely as a migration bridge to [One Person Lab App](https://github.com/gaofeng21cn/one-person-lab-app/releases/latest). See [Desktop distribution](./docs/delivery/desktop-distribution.md).

### App-Managed Preview Launches

From the sibling `one-person-lab-app` repository, launch Studio with full App profile and runtime environment injection:

```bash
npm run gui -- --shell opl-studio
npm run gui -- --shell opl-studio --rebuild
npm run gui -- --shell opl-studio --allow-actions
```

Directly opening a locally built bundle is useful for iteration, but it is not equivalent to the App-owned launch or release qualification path.

### DSH Upstream Maintenance (Pinned `v0.2.3-alpha.2`)

The DSH source ref, package cohort, vendored GUI roots, and file inventory are pinned in [`deepseekHarnessSourceManifest.json`](./packages/dsh-adapters/deepseekHarnessSourceManifest.json) so upstream alignment stays explicit and replayable rather than an untracked fork.

1. Inspect the current binding and produce a no-write upgrade plan from a clean upstream checkout:
   ```bash
   npm run dsh:status
   npm run dsh:preflight -- --source /absolute/path/to/clean/deepseek-harness
   ```
   Preflight reads each cohort package version (including independently versioned Cordis packages) and stops if packages or GUI roots are missing.
2. After updating the manifest, Studio profile, exact dependency cohort, and lockfile together, replay and validate:
   ```bash
   npm run dsh:replay -- --source /absolute/path/to/clean/deepseek-harness
   ```
   Replay checks upstream byte parity, builds OPL plugins, generates and validates Desktop/Web profile schemas through official DSH APIs, boots packed plugins through native DSH inventory/lifecycle tests, verifies Client Cordis composition and Settings lifecycle, builds WebUI, and runs renderer deep-link, type, Host, headless, and candidate gates. It never installs or publishes the App.
3. To verify adapter edits without regenerating vendor sources:
   ```bash
   npm run dsh:verify -- --source /absolute/path/to/clean/deepseek-harness
   ```
   Remove adapters superseded by official DSH capabilities on every upgrade.

### Verification & Local Candidate Packaging

- **Source gate (`npm test`):** Runs `test:source` (`test:ownership`, `typecheck`, `test:node-suite`, `test:bun-suites`, and `validate:candidate`). It does not build or certify a public Release.
- **Three-carrier candidate evidence:** From a committed, tracked-clean Studio checkout:
  ```bash
  OPL_APP_REPO_ROOT=/absolute/path/to/one-person-lab-app npm run package
  ```
  Produces local Electron, standalone WebUI, and Docker candidate evidence. Signing, notarization, publication, clean-VM qualification, and Stable App adoption remain App-owned release operations. Read [Verification and evidence boundaries](./docs/verification.md) before interpreting any test or package result.

</details>

## Documentation

- [Documentation and owner map](./docs/README.md)
- [Implementation and authority architecture](./docs/architecture.md)
- [Current state and remaining gaps](./docs/active/current-state-vs-ideal-gap.md)
- [Verification and evidence boundaries](./docs/verification.md)
- [Desktop distribution](./docs/delivery/desktop-distribution.md)
- [OCI distribution](./docs/oci-distribution.md)
- [Historical candidate baseline](./docs/history/README.md)

## License

OPL Studio is licensed under the [Apache License 2.0](./LICENSE). Vendored and runtime third-party components retain their own licenses and notices in [`THIRD_PARTY_NOTICES.md`](./THIRD_PARTY_NOTICES.md).
