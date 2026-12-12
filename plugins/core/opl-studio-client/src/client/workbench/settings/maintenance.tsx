import { ChevronDown } from "lucide-react";

import type { NativeAppUpdateResult } from "../../bridge/oplBridge";
import type { ManagedUpdateComponentRef, ManagedRuntimeDependencyRef, ManagedPackageStateRef } from "../workbenchModel";

import type { WorkbenchSettings } from "../settingsModel";
import type { SettingsActionFeedback } from "./types";

import { type SettingsExecutableIntent, type SettingsActionRequest, type SettingsHostActionIntent } from "../settingsActions";

import { SettingRow, SettingsGroup, StatusValue } from "./primitives";
import { SettingsIntentButton } from "./actions";

export function formatUpdateChannel(value: string | undefined, locale: WorkbenchSettings["locale"]): string {
  if (!value) return locale === "zh" ? "默认" : "Default";
  const normalized = value.toLowerCase();
  if (normalized === "stable") return locale === "zh" ? "稳定版" : "Stable";
  if (normalized === "preview" || normalized === "beta") return locale === "zh" ? "预览版" : "Preview";
  return locale === "zh" ? "自定义" : "Custom";
}

export function formatUpdatePolicy(value: string | undefined, eligible: boolean | null | undefined, locale: WorkbenchSettings["locale"]): string {
  const normalized = value?.toLowerCase();
  if (normalized && ["silent_managed", "silent_background", "controlled_apply", "eligible_native_packages", "projection_only", "automatic", "auto", "enabled"].includes(normalized)) {
    return locale === "zh" ? "自动（静默）" : "Automatic (silent)";
  }
  if (normalized === "native_host") {
    return locale === "zh" ? "由 App 更新器管理" : "Managed by the App updater";
  }
  if (normalized === "detect_only_guidance") {
    return locale === "zh" ? "仅检测并提示" : "Detection and guidance only";
  }
  if (normalized && ["manual", "explicit", "disabled", "prompt_only"].includes(normalized)) {
    return locale === "zh" ? "手动" : "Manual";
  }
  if (eligible === true) return locale === "zh" ? "自动（静默）" : "Automatic (silent)";
  if (eligible === false) return locale === "zh" ? "待处理" : "Needs attention";
  return locale === "zh" ? "待确认" : "Not available";
}

export function isDefaultSilentManagedComponent(component: ManagedUpdateComponentRef | undefined): boolean {
  if (!component || component.componentId === "opl_app") return false;
  return ["silent_managed", "silent_background", "controlled_apply", "eligible_native_packages", "projection_only"].includes(component.autoApplyMode?.toLowerCase() ?? "");
}

export function managedDependencyLabel(dependencyId: string, locale: WorkbenchSettings["locale"]): string {
  const labels: Record<string, [string, string]> = {
    "codex-cli": ["Codex CLI", "Codex CLI"],
    "agy-cli": ["Antigravity (AGY) CLI", "Antigravity (AGY) CLI"],
    "officecli": ["OfficeCLI", "OfficeCLI"],
    "mineru-open-api": ["MinerU 文档解析", "MinerU Document Parser"],
    "playwright-mcp": ["Playwright 浏览器自动化", "Playwright MCP"],
    "bun": ["Bun 运行时", "Bun Runtime"],
    "uv": ["uv Python 包与工具链", "uv Python Toolchain"],
    "python": ["Python 科学运行环境", "Python Runtime"],
    "node": ["Node.js 独立运行时", "Node.js Runtime"],
    "go": ["Go 工具链", "Go Toolchain"],
    "zstd": ["Zstandard 高速压缩", "Zstandard (zstd)"],
    "rg": ["ripgrep (rg) 文本检索", "ripgrep (rg)"],
    "fd": ["fd 高速文件查找", "fd File Finder"],
    "jq": ["jq JSON 处理工具", "jq JSON Processor"],
    "rtk": ["rtk 运行工具包", "rtk Runtime Toolkit"],
    "xberg": ["xberg Office 提取引擎", "xberg Extraction Engine"],
    "typst": ["Typst 学术排版引擎", "Typst Typesetting Engine"],
    "gh-stack": ["gh-stack", "gh-stack"],
    "ffmpeg": ["FFmpeg 音视频处理", "FFmpeg Media Engine"],
    "gh": ["GitHub CLI (gh)", "GitHub CLI (gh)"],
    "git": ["Git 版本控制", "Git"],
    "docker": ["Docker / OrbStack 容器引擎", "Docker Container Engine"]
  };
  return labels[dependencyId]?.[locale === "zh" ? 0 : 1] ?? dependencyId;
}

export function managedDependencySummary(dependency: ManagedRuntimeDependencyRef, locale: WorkbenchSettings["locale"]): string {
  const zh = locale === "zh";
  const policy = managedDependencyPolicyLabel(dependency.updateMode, dependency.updatePolicy, locale);
  const roleNotes: Record<string, [string, string]> = {
    "codex-cli": ["核心 AI 执行引擎", "Core AI execution engine"],
    "agy-cli": ["Gemini 原生 AI 执行引擎", "Gemini native AI execution engine"],
    "officecli": ["Word / Excel / PPT 原生读写组件", "Native Office read/write CLI"],
    "xberg": ["Office 与 PDF 高速文本提取组件", "Fast Office & PDF extraction engine"],
    "mineru-open-api": ["复杂 PDF 与学术文献版面解析", "Academic PDF layout extraction"],
    "playwright-mcp": ["网页交互与自动化浏览器协议服务", "Browser automation MCP server"],
    "typst": ["现代矢量与学术文档极速编译排版", "Fast academic document typesetting"],
    "uv": ["隔离 Python 虚拟环境与 CLI 工具管理", "Isolated Python environment & tool manager"],
    "ffmpeg": ["本机多媒体编解码与剪辑流水线工具", "Local multimedia transcoding & editing CLI"],
    "gh": ["本机 GitHub 仓库与软件源鉴权工具", "Local GitHub CLI & registry auth helper"],
    "git": ["本机源码版本管理与增量同步工具", "Local Git version control"],
    "docker": ["本机容器化运行与沙箱隔离环境", "Local container runtime"]
  };
  const role = roleNotes[dependency.dependencyId]?.[zh ? 0 : 1];
  if (role) return `${role} · ${policy}`;
  if (dependency.updatePolicy === "updated_with_opl_base_framework_generation") {
    return zh ? `随 OPL 基座更新 · ${policy}` : `Maintained with OPL Base · ${policy}`;
  }
  return policy;
}

export function managedDependencyMissingPackages(value: ManagedRuntimeDependencyRef["version"] | undefined): string[] {
  if (!value || typeof value === "string") return [];
  return Object.entries(value).filter(([, item]) => !item).map(([key]) => key);
}

export function managedDependencyPolicyLabel(updateMode: string | undefined, updatePolicy: string | undefined, locale: WorkbenchSettings["locale"]): string {
  const zh = locale === "zh";
  // Execution mode is authoritative; policy may also describe no direct overwrite.
  if (updateMode === "explicit_owner_delegated") return zh
    ? "确认后由原安装器更新" : "Update through the original installer after confirmation";
  if (updateMode === "silent_managed") return zh
    ? "由 OPL 托管自动更新" : "Automatically updated by OPL";
  if (updateMode === "detect_only_guidance") return zh
    ? "仅检测并提示，不自动接管维护" : "Detection and guidance only; maintenance is not adopted automatically";
  if (updateMode === "manual" || updateMode === "explicit") return zh ? "手动更新" : "Manual update";
  return zh ? "维护方式待确认" : "Maintenance policy not confirmed";
}

export function managedPackageUpdateLabel(packageState: Pick<ManagedPackageStateRef, "updateMode" | "autoApplyEligible" | "backgroundUpdateReason">, locale: WorkbenchSettings["locale"]): string {
  const zh = locale === "zh";
  const reasons: Record<string, [string, string]> = {
    external_package_explicit_update_only: ["按来源策略手动更新", "Manual update required by source policy"],
    local_or_user_managed_source: ["本地或用户管理的来源：不自动覆盖", "Local or user-managed source: no automatic overwrite"],
    user_disabled_package: ["已停用：暂停自动更新", "Disabled: automatic updates paused"],
    native_carrier_attention_required: ["安装状态需修复：暂不能自动更新", "Installation needs repair: automatic updates temporarily unavailable"],
    package_not_installed: ["尚未安装", "Not installed"]
  };
  const reason = packageState.backgroundUpdateReason && reasons[packageState.backgroundUpdateReason];
  if (reason) return reason[zh ? 0 : 1];
  return managedDependencyPolicyLabel(packageState.updateMode, undefined, locale);
}

export function managedDependencyVersion(value: ManagedRuntimeDependencyRef["version"] | undefined, locale?: WorkbenchSettings["locale"]): string {
  if (!value) return "--";
  if (typeof value === "string") return value;
  const entries = Object.entries(value).filter(([, item]) => item || locale);
  return entries.length ? entries.map(([key, item]) => `${key} ${item ?? (locale === "zh" ? "缺失" : "missing")}`).join(", ") : "--";
}

/** A compact version for catalog rows; details retain the complete owner readback. */
export function managedDependencyVersionSummary(value: ManagedRuntimeDependencyRef["version"] | undefined): string {
  if (!value) return "—";
  if (typeof value !== "string") {
    const versions = [...new Set(Object.values(value).filter((item): item is string => Boolean(item)))];
    return versions.length === 1 ? managedDependencyVersionSummary(versions[0]) : managedDependencyVersion(value);
  }
  const firstLine = value.trim().split(/\r?\n/, 1)[0];
  return firstLine.match(/(?:^|\b)v?(\d+\.\d+(?:\.\d+)?(?:[-+][0-9A-Za-z.-]+)?)/)?.[1] || firstLine || "—";
}

/** Summarize native desktop updater errors without leaking HTTP headers or local stack traces. */
export function formatNativeUpdateError(rawMessage: string | undefined, locale: WorkbenchSettings["locale"]): string {
  const zh = locale === "zh";
  const raw = rawMessage?.trim();
  if (!raw) {
    return zh ? "无法连接桌面更新源，请检查网络后重试。" : "Could not reach the desktop update feed. Check your network and try again.";
  }
  const technical = /HttpError:|Headers:\s*\{|\b404\b|latest(?:-mac)?\.yml|Cannot find latest|\n\s*at\s+|\/Users\/|ETIMEDOUT|ENOTFOUND|ECONNREFUSED|ERR_INTERNET_DISCONNECTED|net::/i.test(raw);
  if (/latest(?:-mac)?\.yml|Cannot find latest|\bHttpError:\s*404\b|\b404\b/i.test(raw)) {
    return zh ? "当前通道暂未发布匹配的桌面更新清单，稍后将自动重试。" : "Desktop update manifest for this channel is not available yet; will retry later.";
  }
  if (/ETIMEDOUT|timed?\s*out/i.test(raw)) {
    return zh ? "连接桌面更新源超时，请检查网络后重试。" : "Timed out reaching the desktop update feed. Check your network and try again.";
  }
  if (/HttpError:|Headers:\s*\{|ENOTFOUND|ECONNREFUSED|ERR_INTERNET_DISCONNECTED|net::/i.test(raw)) {
    return zh ? "无法连接桌面更新源，请检查网络后重试。" : "Could not reach the desktop update feed. Check your network and try again.";
  }
  if (!technical) return raw;
  const cleaned = raw
    .replace(/Headers:\s*\{[\s\S]*/i, "")
    .replace(/\n\s*at\s+[\s\S]*/, "")
    .replace(/\/Users\/[^/\s"']+/g, "~")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) {
    return zh ? "无法连接桌面更新源，请检查网络后重试。" : "Could not reach the desktop update feed. Check your network and try again.";
  }
  return cleaned.length > 140 ? `${cleaned.slice(0, 139)}…` : cleaned;
}

export function ManagedUpdateGroup({
  component,
  nativeUpdate,
  fallbackLabel,
  actions,
  locale,
  busyKey,
  onAction,
  onHostAction,
  unavailableActionLabel,
  isDockerWebUi = false
}: {
  component?: ManagedUpdateComponentRef;
  nativeUpdate?: NativeAppUpdateResult | null;
  fallbackLabel: string;
  actions: SettingsExecutableIntent[];
  locale: WorkbenchSettings["locale"];
  busyKey: string | null;
  onAction: (request: SettingsActionRequest) => void;
  onHostAction?: (intent: SettingsHostActionIntent) => void;
  unavailableActionLabel?: string;
  isDockerWebUi?: boolean;
}) {
  const unpackagedPreview = nativeUpdate?.reasonCode === "desktop_updater_requires_packaged_app";
  const version = unpackagedPreview ? (locale === "zh" ? "未发布" : "Unreleased") : nativeUpdate?.currentVersion
    ? !nativeUpdate.shellEquivalentSkipped && nativeUpdate.targetVersion && nativeUpdate.targetVersion !== nativeUpdate.currentVersion
      ? `${nativeUpdate.currentVersion} -> ${nativeUpdate.targetVersion}`
      : nativeUpdate.currentVersion
    : component?.installedVersion
    ? component.latestVersion && component.latestVersion !== component.installedVersion
      ? `${component.installedVersion} -> ${component.latestVersion}`
      : component.installedVersion
    : component?.latestVersion ?? "--";
  const autoPolicy = nativeUpdate
    ? nativeUpdate.supported
      ? nativeUpdate.shellEquivalentSkipped
        ? (locale === "zh" ? "桌面壳层已与最新构建一致（已免下载整包）；日常功能与界面通过插件和底座独立热更新。" : "Desktop shell matches the latest release (full download skipped); features and UI update independently via plugins and OPL Base.")
        : nativeUpdate.automatic === true
          ? (locale === "zh" ? "日常功能通过插件与底座独立热更新；仅当桌面壳层变更时后台差分下载，退出或重启时安装。" : "Features update via plugins and OPL Base; desktop shell downloads differentially only when changed and installs on quit or restart.")
          : (locale === "zh" ? "日常功能通过插件与底座独立热更新；桌面壳层手动检查下载后重启安装。" : "Features update via plugins and OPL Base; check and download shell updates manually, then restart to install.")
      : (locale === "zh" ? "插件、扩展与运行组件仍会在后台自动更新。" : "Plugins, extensions, and runtime components still update automatically.")
    : component?.componentId === "opl_base"
      ? (locale === "zh" ? "仅显示当前版本" : "Current version only")
      : formatUpdatePolicy(component?.autoApplyMode, component?.autoApplyEligible, locale);
  const nativeUpdateSource = nativeUpdate?.supported
    ? (locale === "zh" ? "已配置" : "Configured")
    : nativeUpdate?.buildKind === "local-development"
      ? (locale === "zh" ? "本地开发版不接收公开自动更新" : "Local development builds do not receive public updates")
    : nativeUpdate?.reasonCode === "desktop_updater_requires_packaged_app"
      ? (locale === "zh" ? "开发预览包不启用自动更新" : "Automatic updates are disabled in a development preview")
      : nativeUpdate?.reasonCode === "desktop_update_config_unavailable"
        ? (locale === "zh" ? "当前安装包缺少更新源配置" : "The installed package has no update source configuration")
        : nativeUpdate?.reasonCode
          ? isDockerWebUi
            ? (locale === "zh" ? "当前应用镜像由云端控制台统一升级" : "Container image upgrades are managed by the cloud console")
            : (locale === "zh" ? "当前运行方式不支持安装包自更新" : "App shell self-updates are not enabled in this runner")
          : undefined;
  const downloadPercent = nativeUpdate?.state === "downloading" && typeof nativeUpdate.progressPercent === "number" && Number.isFinite(nativeUpdate.progressPercent)
    ? Math.max(0, Math.min(100, Math.round(nativeUpdate.progressPercent)))
    : null;
  const explicitPackageUpdate = component?.packageStates?.some((packageState) =>
    ["update_available", "staged", "needs_restart", "needs_reload", "failed_with_repair", "skipped_manual_required"].includes(packageState.state.toLowerCase())
  ) ?? false;
  const renderableActions = actions.filter((intent) => {
    const isManagedApply = intent.transport !== "app_action" && "operation" in intent && intent.operation === "apply";
    return nativeUpdate?.supported !== false && intent.availability === "ready"
      && (intent.transport === "app_action" || Boolean(onHostAction))
      && !(isDefaultSilentManagedComponent(component) && isManagedApply && component?.state !== "failed_with_repair" && !explicitPackageUpdate);
  });
  return (
    <SettingsGroup title={fallbackLabel}>
      <SettingRow label={locale === "zh" ? "状态" : "Status"}>
        <span className="runtime-setting-control">
          <StatusValue status={unpackagedPreview ? "development_preview" : nativeUpdate?.buildKind === "local-development" ? "local_development" : nativeUpdate?.state === "not_available" ? "current" : nativeUpdate?.state ?? component?.state} locale={locale} />
          {downloadPercent !== null ? <span>{downloadPercent}%</span> : null}
          {renderableActions.length
            ? renderableActions.map((intent) => <SettingsIntentButton key={intent.key} intent={intent} locale={locale} busyKey={busyKey} onAction={onAction} onHostAction={onHostAction} />)
            : null}
        </span>
      </SettingRow>
      {nativeUpdate?.state === "error" ? <SettingRow label={locale === "zh" ? "失败原因" : "Failure reason"}><span role="alert">{formatNativeUpdateError(nativeUpdate.message, locale)}</span></SettingRow> : null}
      {version !== "--" ? <SettingRow label={locale === "zh" ? "版本" : "Version"}><span>{version}</span></SettingRow> : null}
      {component?.currentness && component.currentness !== component.state && component.currentness !== "unknown" ? <SettingRow label={locale === "zh" ? "当前状态" : "Currentness"}><StatusValue status={component.currentness} locale={locale} /></SettingRow> : null}
      {nativeUpdate ? <SettingRow label={locale === "zh" ? "更新源" : "Update source"}><span>{nativeUpdateSource ?? "--"}</span></SettingRow> : null}
      <SettingRow label={nativeUpdate ? (locale === "zh" ? "更新方式" : "Update behavior") : (locale === "zh" ? "默认更新策略" : "Default update policy")}><span>{autoPolicy}</span></SettingRow>
      {component?.runtimeDependencies?.length ? <details className="settings-advanced-actions" data-testid="managed-runtime-dependencies">
        <summary>{locale === "zh" ? `内部运行依赖 ${component.runtimeDependencies.length} 项` : `${component.runtimeDependencies.length} internal runtime dependencies`}<ChevronDown aria-hidden="true" size={14} /></summary>
        <div>{component.runtimeDependencies.map((dependency) => <SettingRow key={dependency.dependencyId} label={managedDependencyLabel(dependency.dependencyId, locale)} detail={[managedDependencyVersion(dependency.version), managedDependencyPolicyLabel(dependency.updateMode, dependency.updatePolicy, locale)].filter(Boolean).join(" · ")}><StatusValue status={dependency.currentness || dependency.status} locale={locale} /></SettingRow>)}</div>
      </details> : null}
      {component?.packageStates?.length ? <details className="settings-advanced-actions" data-testid="managed-package-states">
        <summary>{locale === "zh" ? `已安装 Agent 与能力包 ${component.packageStates.length} 项` : `${component.packageStates.length} installed Agents and capability packages`}<ChevronDown aria-hidden="true" size={14} /></summary>
        <div>{component.packageStates.map((packageState) => <SettingRow key={packageState.packageId} label={packageState.label} detail={[packageState.packageVersion, managedPackageUpdateLabel(packageState, locale)].filter(Boolean).join(" · ")}><StatusValue status={packageState.state || packageState.carrierStatus || "unknown"} locale={locale} /></SettingRow>)}</div>
      </details> : null}
    </SettingsGroup>
  );
}

/** Translate native app / DSH plugin host update and restart outcomes into accurate user feedback. */
export function nativeAppUpdateFeedback(
  result: NativeAppUpdateResult,
  operation: SettingsHostActionIntent["operation"],
  locale: WorkbenchSettings["locale"]
): SettingsActionFeedback {
  const zh = locale === "zh";
  if (result.state === "error") {
    return {
      tone: "attention",
      message: formatNativeUpdateError(result.message, locale)
    };
  }
  if (result.accepted === false) {
    if (result.reasonCode === "app_server_busy") {
      return { tone: "attention", message: zh ? "当前仍有任务正在运行，请等待任务完成后再重启应用。" : "A task is still running. Wait for it to finish before restarting the app." };
    }
    if (result.reasonCode === "downloaded_update_required") {
      return { tone: "attention", message: zh ? "当前没有待安装的应用更新。" : "No downloaded app update is waiting to install." };
    }
    if (result.reasonCode === "desktop_restart_preparation_failed" || result.errorCode === "desktop_restart_preparation_failed") {
      return { tone: "attention", message: zh ? "重启前准备未完成，请手动重启应用以使更新生效。" : "Restart preparation failed. Restart the app manually to apply the updates." };
    }
    return {
      tone: "attention",
      message: result.message || (zh ? "当前操作未能执行，请检查更新状态后重试。" : "The operation could not be completed. Check update status and try again.")
    };
  }
  if (!result.supported) {
    if (operation === "restart" && result.accepted === true) {
      return { tone: "success", message: zh ? "正在重启应用以使更新生效…" : "Restarting the app to apply updates…" };
    }
    if (result.buildKind === "local-development") {
      return { tone: "neutral", message: zh ? "本地开发版不接收公开安装包自动更新。" : "Local development builds do not receive public installer updates." };
    }
    if (result.reasonCode === "desktop_updater_requires_packaged_app") {
      return { tone: "neutral", message: zh ? "开发预览环境不支持桌面安装包自更新。" : "Desktop installer self-updates are unavailable in a development preview." };
    }
    return {
      tone: "attention",
      message: result.message || (zh ? "当前运行环境不支持安装包自更新。" : "Installer self-updates are unavailable in this runtime.")
    };
  }
  if (operation === "restart" || result.state === "restart_scheduled") {
    return { tone: "success", message: zh ? "正在重启应用以使更新生效…" : "Restarting the app to apply updates…" };
  }
  if (result.state === "downloaded") {
    return {
      tone: "success",
      message: result.targetVersion
        ? (zh ? `新版本 ${result.targetVersion} 已下载完成，重启应用即可安装。` : `Version ${result.targetVersion} is downloaded. Restart the app to install it.`)
        : (zh ? "更新已下载完成，重启应用即可安装。" : "Update downloaded. Restart the app to install it.")
    };
  }
  if (result.state === "downloading") {
    return {
      tone: "neutral",
      message: result.targetVersion
        ? (zh ? `正在下载新版本 ${result.targetVersion}…` : `Downloading version ${result.targetVersion}…`)
        : (zh ? "正在下载应用更新…" : "Downloading app update…")
    };
  }
  if (result.state === "available") {
    return {
      tone: "neutral",
      message: result.targetVersion
        ? (zh ? `发现新版本 ${result.targetVersion}，可在更新页下载安装。` : `Version ${result.targetVersion} is available to download and install.`)
        : (zh ? "发现可用更新，可在更新页下载安装。" : "An update is available to download and install.")
    };
  }
  if (result.state === "not_available") {
    if (result.shellEquivalentSkipped) {
      return {
        tone: "success",
        message: result.currentVersion
          ? (zh ? `桌面壳层已是最新（${result.currentVersion}，已跳过首装基线整包下载）；插件与底座独立热更新。` : `Desktop shell is up to date (${result.currentVersion}; baseline installer download skipped). Plugins and OPL Base update independently.`)
          : (zh ? "桌面壳层已是最新（已跳过首装基线整包下载）；插件与底座独立热更新。" : "Desktop shell is up to date (baseline installer download skipped). Plugins and OPL Base update independently.")
      };
    }
    return {
      tone: "success",
      message: result.currentVersion
        ? (zh ? `当前已是最新版本（${result.currentVersion}）。` : `You are up to date (${result.currentVersion}).`)
        : (zh ? "当前已是最新版本。" : "You are up to date.")
    };
  }
  if (result.state === "checking") {
    return { tone: "neutral", message: zh ? "正在检查更新…" : "Checking for updates…" };
  }
  return { tone: "neutral", message: zh ? "已刷新更新状态。" : "Update status refreshed." };
}
