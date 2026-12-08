import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { settingsEntriesForNativeAppSurface } from "./contributionProjection";
import { latestPackageOperations, packageStagePresentation, type PackageOperation } from "../workbench/packageOperations";
import { dshPluginFailureMessage, restartOutcomeMessage } from "../workbench/OplSoftwareUpdates";
import { softwareCanStart } from "../workbench/softwareExperience";
import { SoftwareArtwork } from "../workbench/SoftwareArtwork";
import { managedDependencyLabel, managedDependencyMissingPackages, managedDependencySummary, managedDependencyVersion, managedDependencyVersionSummary } from "../workbench/settings/maintenance";
import type { ManagedUpdateProjection } from "../workbench/workbenchModel";
import { Button, Checkbox, Input, Modal, SegmentedTabs, StateDot, Switch, Tag } from "@deepseek-ai/dsh-client-ui-primitives/client";
import { PluginManagerOwnerPage, type PluginManagerOwnerItem, type PluginManagerOwnerTab, type PluginManagerOwnerPageProps } from "@opl-vendor/dsh-plugin-manager-page";
import {
  createNavigationStore,
  createPluginHeaderRef
} from "@gaofeng21cn/opl-dsh-adapters/dsh-shell";
import {
  pluginManagerEn as en,
  pluginManagerZh as zh,
  type PluginManagerLocaleKey
} from "@gaofeng21cn/opl-dsh-adapters/dsh-locales";
import type { AgentPackageLifecycleRef, PackageLifecycleActionRef, WorkbenchModel } from "../workbench/workbenchModel";
import type { WorkbenchSettings } from "../workbench/settingsModel";
import type { CodexCapabilityCatalog, CodexSkillCapability } from "../bridge/oplBridge";
import type {
  BillionContextPreference,
  DshPluginCatalogEntry,
  DshPluginCatalogProjection,
  DshPluginManageRequest,
  SoftwareProductType
} from "@gaofeng21cn/opl-host-contracts";
import type { SettingsDestinationId } from "../workbench/settings/types";
import { actionPayloadComplete, type SettingsActionRequest } from "../workbench/settingsActions";
import type { ResourceSettingsFocus, SettingsPanelProps } from "../workbench/settings/types";
import { knowledgeLibraryLabel } from "../workbench/knowledgeSources";
import { catalogDisplayName } from "../workbench/SoftwareCatalogMetadata";
import {
  catalogInstalledVersion,
  catalogManagerLabel,
  catalogStateLabel,
  catalogTypeLabel,
  dshIntentCategory,
  formatSoftwareBytes,
  formatSoftwareTimestamp,
  intentCategoryLabel,
  packageCatalogScope,
  packageCatalogState,
  packageCatalogStatusLabel,
  packageDownloadAuthorizationRequired,
  packageIntentCategory,
  packagePermissionsSummary,
  parseSoftwareTimestampMs,
  runtimeDependencyStatus,
  softwareCatalogPackages,
  softwareStateSortRank,
  visibleSoftwareTypes,
  type SoftwareCatalogScope,
  type SoftwareCatalogSortMode,
  type SoftwareCatalogState
} from "../workbench/softwareCatalog";
import { formatStatus } from "../workbench/settings/presentation";
import { agentAvailabilityDetail, agentPackageUpdateStatus, isAgentCatalogPackage, localizedPackageDescription, packageAccessStatusLabel, packageInstallAllowed, packageActionLabel, packagePresentLocally, packageAccessNeedsAttention, agentPackageNeedsAttention, packageDevelopmentLinked } from "../workbench/settings/packages";

export type DshPluginManagerOwnerProps = {
  kind?: "agents" | "all";
  managedUpdate?: ManagedUpdateProjection | null;
  model: WorkbenchModel;
  settings: WorkbenchSettings;
  actionBusyKey: string | null;
  onAction(request: SettingsActionRequest): void;
  manifestInstallAction?: SettingsPanelProps["manifestInstallAction"];
  contributedTabs?: readonly PluginManagerOwnerTab[];
  selectedTab?: string;
  onTabChange?: (tab: string) => void;
  pageTitle?: string;
  pageIntro?: string;
  onRefresh?: () => void;
  stateStatus?: "loading" | "ready" | "error";
  headerStatus?: ReactNode;
  packageOperations?: PackageOperation[];
  operationsReadError?: boolean;
  capabilityCatalog?: CodexCapabilityCatalog;
  capabilityStatus?: "idle" | "loading" | "ready" | "error";
  capabilityError?: string;
  onRefreshCapabilities?: () => void;
  onUseSoftware?: (packageId: string) => void;
  onConfigureSoftware?: (packageId: string) => void;
  focus?: { packageId: string; revision: number; openDetail?: boolean };
  onOpenSettings?: (destination: SettingsDestinationId, focus?: ResourceSettingsFocus) => void;
  statusFilter?: string;
  onStatusFilterChange?: (status: string) => void;
  onDshRestartRequired?: () => void;
  onDshPluginActivityChange?: (catalog: DshPluginCatalogProjection) => void;
  dshCatalogRevision?: number;
};

const noop = () => {};

export function formatDshCatalogError(raw: string, isZh: boolean): string {
  const cleaned = raw
    .replace(/^Error invoking remote method '[^']+':\s*/i, "")
    .replace(/^Error:\s*/i, "")
    .trim();
  if (!cleaned) return isZh ? "扩展操作未完成，请稍后重试。" : "Extension action did not complete. Try again.";
  if (/^[a-z0-9_]+$/.test(cleaned)) {
    if (cleaned === "invalid_package_name") {
      return isZh
        ? "包名格式无效，请输入有效的公开 npm 包名（例如 @scope/extension-pkg）。"
        : "Invalid package name. Enter a valid public npm package name (for example @scope/extension-pkg).";
    }
    if (cleaned === "package_not_found" || cleaned === "not_found") {
      return isZh
        ? "未在 npm 软件源中找到该扩展包，请核对包名拼写后重试。"
        : "Package not found in the npm registry. Check the package name and try again.";
    }
    if (cleaned === "app_server_busy") {
      return isZh
        ? "当前仍有任务正在运行，请等待任务完成后再执行此操作。"
        : "A task is currently running. Wait for it to finish before retrying.";
    }
    return dshPluginFailureMessage(cleaned, isZh);
  }
  if (/E404|404 Not Found|Not found in registry/i.test(cleaned)) {
    return isZh
      ? "未在 npm 软件源中找到该扩展包，请核对包名拼写与公开访问权限。"
      : "Package was not found in the npm registry. Check the package name and public visibility.";
  }
  if (/ENOSPC|No space left on device/i.test(cleaned)) {
    return isZh
      ? "本机磁盘可用空间不足，无法安装扩展。请清理磁盘空间后重试。"
      : "Not enough free disk space on this device to install the extension.";
  }
  if (/ETIMEDOUT|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|fetch failed/i.test(cleaned)) {
    return isZh
      ? "连接扩展软件源超时，请检查当前网络或代理配置后重试。"
      : "Timed out connecting to the extension registry. Check your network or proxy settings.";
  }
  return cleaned;
}

function isPluginSkill(skill: CodexSkillCapability): boolean {
  return skill.scope === "plugin" || /(?:^|\/)plugins\/(?:cache|marketplaces)\//.test(skill.path.replaceAll("\\", "/"));
}

function CatalogRowFacts({
  type,
  installedVersion,
  availableVersion,
  downloadBytes,
  unpackedBytes,
  updatedAt,
  localBadge,
  state,
  locale
}: {
  type: string;
  installedVersion?: string;
  availableVersion?: string;
  downloadBytes?: number | null;
  unpackedBytes?: number | null;
  updatedAt?: string | null;
  localBadge?: string;
  state: SoftwareCatalogState;
  locale: "zh" | "en";
}) {
  const zh = locale === "zh";
  const hasInstalled = Boolean(installedVersion && installedVersion !== "—");
  const hasAvailable = Boolean(availableVersion && availableVersion !== "—");
  const showAvailable = hasAvailable && (!hasInstalled || availableVersion !== installedVersion);
  const sizeLabel = formatSoftwareBytes(downloadBytes ?? unpackedBytes);
  const updatedLabel = formatSoftwareTimestamp(updatedAt, locale);
  return <span className="opl-catalog-row-facts" data-testid="opl-package-version-summary">
    <span className="opl-catalog-cell-type" data-label={zh ? "类型" : "Type"}>{type}</span>
    {hasInstalled ? <span className="opl-catalog-cell-version" data-label={zh ? "当前版本" : "In use"}>{installedVersion}</span> : null}
    {showAvailable ? <span className="opl-catalog-cell-version" data-tone={state === "update_available" ? "update" : undefined} data-label={zh ? "可用版本" : "Available"}>{availableVersion}</span> : null}
    {sizeLabel ? <span className="opl-catalog-cell-meta" data-label={zh ? "大小" : "Size"}>{sizeLabel}</span> : null}
    {updatedLabel ? <span className="opl-catalog-cell-meta" data-label={zh ? "更新" : "Updated"}>{updatedLabel}</span> : null}
    {localBadge ? <span className="opl-catalog-cell-badge">{localBadge}</span> : null}
  </span>;
}

function CatalogState({ state, locale, label }: { state: SoftwareCatalogState; locale: "zh" | "en"; label?: string }) {
  const dotState = state === "installed" ? "done" : (state === "attention" || state === "update_available") ? "warning" : "idle";
  return <span className="opl-catalog-state" data-state={state} data-label={locale === "zh" ? "状态" : "Status"}><StateDot state={dotState} />{label ?? catalogStateLabel(state, locale)}</span>;
}

type SortableOwnerEntry = {
  item: PluginManagerOwnerItem;
  state: SoftwareCatalogState;
  updatedMs: number;
};

/** The Package owner supplies every fact and command; the DSH page supplies presentation and navigation. */
export function DshPluginManagerOwner(props: DshPluginManagerOwnerProps) {
  const { model, settings, onAction, actionBusyKey, kind = "agents" } = props;
  const locale = settings.locale, isZh = locale === "zh", busy = actionBusyKey !== null;
  const [query, setQuery] = useState("");
  const [scope, setScope] = useState<SoftwareCatalogScope>("all");
  const [typeFilter, setTypeFilter] = useState("all");
  const [sortMode, setSortMode] = useState<SoftwareCatalogSortMode>("recommended");
  const [localStatusFilter, setLocalStatusFilter] = useState("all");
  const statusFilter = props.statusFilter ?? localStatusFilter;
  const setStatusFilter = (next: string) => { setLocalStatusFilter(next); props.onStatusFilterChange?.(next); };
  const [installOpen, setInstallOpen] = useState(false);
  const [manifestUrl, setManifestUrl] = useState("");
  const [trustTier, setTrustTier] = useState("third_party_unverified");
  const [openPluginModalOpen, setOpenPluginModalOpen] = useState(false);
  const [openPluginPackageName, setOpenPluginPackageName] = useState("");
  const [dshPendingConfirm, setDshPendingConfirm] = useState<{
    entry: DshPluginCatalogEntry;
    operation: "install" | "update" | "remove";
  } | null>(null);
  const navigation = useMemo(() => createNavigationStore().create(), []);
  const useStore = useMemo<PluginManagerOwnerPageProps["useStore"]>(
    () => (selector) => selector(useSyncExternalStore(navigation.subscribe, navigation.getSnapshot, navigation.getSnapshot)),
    [navigation]
  );
  const modelRef = useRef(model);
  modelRef.current = model;
  useEffect(() => {
    if (props.focus) {
      const focusId = props.focus.packageId;
      const matchedDsh = dshEntriesRef.current.find(entry => entry.pluginId === focusId || entry.packageName === focusId);
      if (matchedDsh) {
        setScope((matchedDsh.tier === "core_runtime" || dshIntentCategory(matchedDsh.intentCategory) === "dependency") ? "components" : "all");
        setQuery(props.focus.openDetail ? "" : focusId);
        setTypeFilter("all");
        setStatusFilter("all");
        navigation.actions.setView(props.focus.openDetail ? { kind: "item", id: matchedDsh.pluginId } : { kind: "list" });
        return;
      }
      const matched = modelRef.current.packageLifecycle.find(item => item.packageId === focusId);
      setScope(matched && packageCatalogScope(matched) === "components" ? "components" : "all");
      setQuery(props.focus.openDetail ? "" : focusId);
      setTypeFilter("all");
      setStatusFilter("all");
      if (props.focus.openDetail) {
        navigation.actions.setView({ kind: "item", id: focusId });
      }
    }
  }, [props.focus, navigation]);
  const dshBridge = typeof window !== "undefined" ? window.oplStudio : undefined;
  const [dshCatalog, setDshCatalog] = useState<DshPluginCatalogProjection | null>(null);
  const [dshBusyId, setDshBusyId] = useState<string | null>(null);
  const [dshRestartingId, setDshRestartingId] = useState<string | null>(null);
  const [dshError, setDshError] = useState("");
  const [localDshReloadNonce, setLocalDshReloadNonce] = useState(0);
  const dshEntriesRef = useRef<DshPluginCatalogEntry[]>([]);

  const synthesizeBillionContextCatalog = (bc: BillionContextPreference): DshPluginCatalogProjection => ({
    schema: "opl_dsh_plugin_catalog.v1",
    checkedAt: new Date().toISOString(),
    restartRequired: Boolean(bc.pendingOperation) || bc.active !== bc.enabled,
    activity: [],
    entries: [{
      pluginId: "billion-context",
      packageName: "billion-context",
      tier: "external_plugin",
      origin: "external",
      intentCategory: "extension",
      canToggle: true,
      canInstall: true,
      canUninstall: true,
      approximateDownloadBytes: 245_760,
      approximateUnpackedBytes: 696_320,
      settingsDestination: "models",
      upstreamUrl: "https://github.com/ranxianglei/billion-context",
      labelI18n: { zh: "Billion Context", en: "Billion Context" },
      descriptionI18n: { zh: "通过本机代理压缩 Codex 长对话。", en: "Compress long Codex conversations through a local proxy." },
      permissionsI18n: {
        zh: ["作为本机 Codex 启动包装代理运行", "从 npm 安装且全程禁用生命周期脚本"],
        en: ["Runs as a local Codex launch wrapper proxy", "Installed from npm with lifecycle scripts disabled"]
      },
      installed: bc.installed,
      enabled: bc.enabled,
      active: bc.active,
      version: bc.version ?? null,
      activeVersion: bc.activeVersion ?? null,
      availableVersion: bc.availableVersion ?? null,
      updateAvailable: Boolean(bc.updateAvailable),
      startupFailed: Boolean(bc.startupFailed),
      pendingRestart: Boolean(bc.pendingOperation) || bc.active !== bc.enabled,
      pendingOperation: bc.pendingOperation ?? null,
      pendingVersion: bc.pendingVersion ?? null
    }]
  });

  useEffect(() => {
    if (kind !== "all" || (props.selectedTab ?? "installed") !== "installed") return;
    let mounted = true;
    const loader = dshBridge?.readDshPluginCatalog
      ? dshBridge.readDshPluginCatalog()
      : dshBridge?.readBillionContext
        ? dshBridge.readBillionContext().then(synthesizeBillionContextCatalog)
        : undefined;
    if (!loader) return;
    void loader.then(catalog => {
      if (!mounted) return;
      dshEntriesRef.current = catalog.entries;
      setDshCatalog(catalog);
      setDshError("");
      props.onDshPluginActivityChange?.(catalog);
      if (catalog.restartRequired) props.onDshRestartRequired?.();
    }, error => {
      if (mounted) setDshError(formatDshCatalogError(error instanceof Error ? error.message : String(error), isZh));
    });
    return () => { mounted = false; };
  }, [dshBridge, isZh, kind, props.selectedTab, props.dshCatalogRevision, localDshReloadNonce]);

  async function runDshPluginAction(pluginId: string, operation: DshPluginManageRequest["operation"], packageName?: string): Promise<boolean> {
    setDshBusyId(pluginId);
    setDshError("");
    try {
      let nextCatalog: DshPluginCatalogProjection | undefined;
      if (dshBridge?.manageDshPlugin) {
        nextCatalog = await dshBridge.manageDshPlugin({ pluginId, ...(packageName ? { packageName } : {}), operation });
      } else if (pluginId === "billion-context") {
        const bc = operation === "enable" || operation === "disable"
          ? await dshBridge?.setBillionContext?.({ enabled: operation === "enable" })
          : dshBridge?.manageBillionContext
            ? await dshBridge.manageBillionContext({ operation })
            : undefined;
        if (bc) nextCatalog = synthesizeBillionContextCatalog(bc);
      }
      if (nextCatalog) {
        dshEntriesRef.current = nextCatalog.entries;
        setDshCatalog(nextCatalog);
        props.onDshPluginActivityChange?.(nextCatalog);
        if (nextCatalog.restartRequired) props.onDshRestartRequired?.();
      }
      return true;
    } catch (error) {
      setDshError(formatDshCatalogError(error instanceof Error ? error.message : String(error), isZh));
      return false;
    } finally {
      setDshBusyId(null);
    }
  }

  async function restartForDshPlugin(pluginId: string) {
    if (!dshBridge?.restartNativeApp || dshRestartingId) return;
    setDshRestartingId(pluginId);
    setDshError("");
    try {
      const outcome = await dshBridge.restartNativeApp();
      if (outcome && outcome.accepted === false) {
        setDshError(restartOutcomeMessage(outcome, isZh));
      }
    } catch (error) {
      setDshError(formatDshCatalogError(error instanceof Error ? error.message : String(error), isZh));
    } finally {
      setDshRestartingId(null);
    }
  }

  useEffect(() => {
    if (scope === "external" && props.capabilityStatus === "idle") props.onRefreshCapabilities?.();
  }, [scope, props.capabilityStatus, props.onRefreshCapabilities]);
  const packages = softwareCatalogPackages(model, scope).filter(item => kind === "all" || isAgentCatalogPackage(item));
  const matchesState = (state: SoftwareCatalogState) => statusFilter === "all" || (statusFilter === "installed" ? ["installed", "update_available", "attention"].includes(state) : state === statusFilter);
  const visible = packages.filter(item => matchesState(packageCatalogState(item))
    && (typeFilter === "all" || packageIntentCategory(item) === typeFilter)
    && (!query.trim() || `${item.searchMetadata.query} ${item.displayNameI18n[locale] ?? ""}`.toLowerCase().includes(query.trim().toLowerCase())));
  const packageById = useMemo(() => new Map(model.packageLifecycle.map(pkg => [pkg.packageId, pkg])), [model.packageLifecycle]);
  const linkedSupplementalPackagesFor = (item: AgentPackageLifecycleRef): AgentPackageLifecycleRef[] => {
    if (item.installed !== true || !item.dependencies.length) return [];
    const seen = new Set<string>();
    return item.dependencies.flatMap(dep => {
      if (seen.has(dep.packageId)) return [];
      seen.add(dep.packageId);
      const target = packageById.get(dep.packageId);
      return target && target.installed === true && target.supplementalProfiles?.length ? [target] : [];
    });
  };
  const supplementalActionLabel = (item: AgentPackageLifecycleRef, action: PackageLifecycleActionRef): string => {
    if (action.kind === "install_supplemental") {
      const profileId = typeof action.payload.profile_id === "string" ? action.payload.profile_id : undefined;
      const profile = item.supplementalProfiles?.find(p => p.profileId === profileId) ?? item.supplementalProfiles?.[0];
      const sizeLabel = formatSoftwareBytes(profile?.approximateDownloadBytes);
      return sizeLabel
        ? (isZh ? `下载离线加速包 (${sizeLabel})` : `Install offline pack (${sizeLabel})`)
        : packageActionLabel(action, locale);
    }
    if (action.kind === "uninstall_supplemental") {
      return isZh ? "仅卸载离线包" : "Remove offline pack";
    }
    return action.kind === "install" ? (isZh ? "安装" : "Install") : packageActionLabel(action, locale);
  };
  const run = (item: AgentPackageLifecycleRef, action: PackageLifecycleActionRef, payload = action.payload, key = `${item.packageId}:${action.actionId}`) => onAction({ key, actionId: action.actionId, label: `${packageActionLabel(action, locale)} ${catalogDisplayName(item.label, item.displayNameI18n, locale)}`, payload, confirmationRequired: action.confirmationRequired, dryRunSupported: action.dryRunSupported });
  const activeOperations = latestPackageOperations(props.packageOperations ?? []).filter(operation => operation.status === 'running');
  const operationFor = (item: AgentPackageLifecycleRef) => activeOperations.find(operation => operation.package_id === item.packageId || operation.active_package_id === item.packageId);
  const actionsFor = (item: AgentPackageLifecycleRef) => item.actions.filter(action => (item.catalogScope === "software" || (item.catalogScope === "dependency" && ["install", "install_supplemental", "uninstall_supplemental"].includes(action.kind))) && action.actionId !== "package_app_set_enabled" && action.kind !== "preferences" && action.status === "available" && actionPayloadComplete(action.payload, action.requiredPayloadFields) && (action.kind !== "install" || packageInstallAllowed(item)) && (action.kind !== "update" || item.currentness === "update_available") && (!["update", "repair"].includes(action.kind) || !packageAccessNeedsAttention(item)));
  const settingsDestinationsFor = (item: AgentPackageLifecycleRef) => item.appEnabled && props.onOpenSettings
    ? (["resources", "services"] as const).filter(destination => settingsEntriesForNativeAppSurface(model.uiContributions.entries.filter(entry => entry.packageId === item.packageId), destination, settings.developerDetails).length > 0)
    : [];
  const configureAction = (item: AgentPackageLifecycleRef) => {
    const destination = settingsDestinationsFor(item)[0];
    if (!destination || !props.onOpenSettings || operationFor(item)) return null;
    return <Button size="sm" variant="outline" disabled={busy} onClick={() => props.onOpenSettings?.(destination, destination === "resources" ? { section: "remote", packageId: item.packageId } : undefined)}>{isZh ? "配置" : "Configure"}</Button>;
  };
  const manageSourcesAction = (installed = false) => props.onTabChange
    ? <Button size="sm" variant="outline" onClick={() => props.onTabChange?.("sources")}>{installed ? (isZh ? "检查软件源" : "Check source") : (isZh ? "管理软件源" : "Manage sources")}</Button>
    : null;
  const signInToOplAction = (item: AgentPackageLifecycleRef) => {
    if (!props.onOpenSettings) return null;
    const accessStatus = item.access?.status;
    const isOplAuth = item.access?.providerId === "opl_cloud" || (item.catalogOrigin === "opl" && item.access?.providerId !== "github" && item.access?.providerId !== "github_packages");
    if (!isOplAuth || (accessStatus !== "signed_out" && accessStatus !== "expired")) return null;
    return <Button size="sm" variant="primary" disabled={busy} onClick={() => props.onOpenSettings?.("account")}>{isZh ? "登录 OPL 账号" : "Sign in to OPL"}</Button>;
  };
  const buttons = (item: AgentPackageLifecycleRef, all = false) => {
    if (operationFor(item)) return <Button size="sm" variant="outline" disabled>{isZh ? '进行中' : 'In progress'}</Button>;
    if (!all && (packageAccessNeedsAttention(item) || (!packagePresentLocally(item) && packageDownloadAuthorizationRequired(item)))) {
      const signInBtn = signInToOplAction(item);
      const sourcesBtn = manageSourcesAction(packagePresentLocally(item));
      return signInBtn ? <>{signInBtn}{sourcesBtn}</> : sourcesBtn;
    }
    const actions = actionsFor(item);
    const sourceActions = actions.filter(action => action.kind !== "install_supplemental" && action.kind !== "uninstall_supplemental");
    const primaryKind = item.installed === false ? "install"
      : packageCatalogState(item) === "update_available" ? "update"
        : agentPackageNeedsAttention(item) ? "repair"
          : (!softwareCanStart(item) && actions.some(action => action.kind === "install_supplemental")) ? "install_supplemental"
            : undefined;
    const primary = primaryKind ? actions.find(action => action.kind === primaryKind) : undefined;
    if (!all && !primary && packagePresentLocally(item) && !(props.onUseSoftware && softwareCanStart(item))) {
      const quickConfigure = configureAction(item);
      if (quickConfigure) return quickConfigure;
      return <Button size="sm" variant="ghost" disabled={busy} onClick={() => navigation.actions.setView({ kind: "item", id: item.packageId })}>{isZh ? "查看详情" : "Details"}</Button>;
    }
    return (all ? sourceActions : primary ? [primary] : []).map(action => {
      const actionKey = typeof action.payload.profile_id === "string" ? `${action.actionId}:${action.payload.profile_id}` : action.actionId;
      const outline = action.kind === "uninstall" || action.kind === "uninstall_supplemental" || action.kind === "install_supplemental" || softwareCanStart(item);
      return <Button key={actionKey} size="sm" variant={outline ? "outline" : "primary"} disabled={busy} onClick={() => run(item, action, action.payload, `${item.packageId}:${actionKey}`)}>{supplementalActionLabel(item, action)}</Button>;
    });
  };
  const useAction = (item: AgentPackageLifecycleRef) => props.onUseSoftware && softwareCanStart(item) && !operationFor(item)
    ? <Button size="sm" variant="primary" disabled={busy} onClick={() => props.onUseSoftware?.(item.packageId)}>{isZh ? "开始使用" : "Start using"}</Button> : null;
  const toggle = (item: AgentPackageLifecycleRef) => {
    if (item.installed !== true || item.catalogScope !== "software") return null;
    const action = item.actions.find(action => action.actionId === "package_app_set_enabled" && action.status === "available");
    const name = catalogDisplayName(item.label, item.displayNameI18n, locale);
    return <Switch checked={item.appEnabled} disabled={!action || busy || Boolean(operationFor(item))} label={isZh ? `在 OPL App 中启用 ${name}` : `Enable ${name} in OPL App`} onChange={enabled => { if (action) run(item, action, { ...action.payload, package_id: item.packageId, enabled }, `app:${item.packageId}:enabled`); }} />;
  };
  const shortcutOrder = model.packageLifecycle.flatMap(item => item.homeShortcuts.map(shortcut => ({ packageId: item.packageId, ...shortcut }))).sort((a, b) => a.sortOrder - b.sortOrder || a.shortcutId.localeCompare(b.shortcutId));
  const shortcuts = (item: AgentPackageLifecycleRef) => {
    const action = item.actions.find(action => action.kind === "preferences" && action.status === "available");
    if (!item.appEnabled || !item.homeShortcuts.length) return null;
    return <section className="opl-dsh-owner-section"><h4>{isZh ? "新任务入口" : "New Task entries"}</h4>{item.homeShortcuts.map(shortcut => {
      const index = shortcutOrder.findIndex(entry => entry.packageId === item.packageId && entry.shortcutId === shortcut.shortcutId), prev = shortcutOrder[index - 1], next = shortcutOrder[index + 1];
      const submit = (visible: boolean, sortOrder: number) => { if (action) run(item, action, { ...action.payload, shortcut_id: shortcut.shortcutId, visible, sort_order: sortOrder }, `home:${item.packageId}:${shortcut.shortcutId}:preferences`); };
      return <div key={shortcut.shortcutId} className="opl-dsh-owner-shortcut"><Checkbox checked={shortcut.visible} disabled={!action || busy || Boolean(operationFor(item))} label={isZh ? "在新任务中显示" : "Show in New Task"} onChange={value => submit(value, shortcut.sortOrder)} /><Button size="sm" disabled={!action || !prev || busy} onClick={() => prev && submit(shortcut.visible, prev.sortOrder - 1)}>{isZh ? "向前移动" : "Move earlier"}</Button><Button size="sm" disabled={!action || !next || busy} onClick={() => next && submit(shortcut.visible, next.sortOrder + 1)}>{isZh ? "向后移动" : "Move later"}</Button></div>;
    })}</section>;
  };
  const supplementalSection = (item: AgentPackageLifecycleRef) => {
    const linkedOwners = linkedSupplementalPackagesFor(item);
    const targets: Array<{ owner: AgentPackageLifecycleRef; linked: boolean }> = [
      ...(item.installed === true && item.supplementalProfiles?.length ? [{ owner: item, linked: false }] : []),
      ...linkedOwners.map(owner => ({ owner, linked: true }))
    ];
    if (!targets.length) return null;
    const allProfiles = targets.flatMap(t => t.owner.supplementalProfiles ?? []);
    const hasPending = allProfiles.some(p => !p.installed);
    return <section className="opl-dsh-owner-section" data-testid="opl-package-supplemental-packs">
      <h4>{isZh ? "离线增量加速包" : "Offline accelerator pack"}</h4>
      <p>{hasPending
        ? (isZh
          ? "默认安装轻量目录包，运行时按精确版本从云端自动抓取所需单件资源；加装离线加速包可将活跃资源预置到本机，免除联网等待并显著提升制作效率。"
          : "A lightweight catalog core is installed by default and fetches individual assets on demand; install the offline accelerator pack to preload active assets locally for zero-wait production.")
        : (isZh
          ? "离线加速包已就绪，活跃资源直接从本机高速读取（零联网等待）；如需释放磁盘空间，可随时单独卸载离线包并保留轻量目录包。"
          : "Offline accelerator pack is ready for local zero-wait production; you can remove the offline pack at any time while keeping the lightweight catalog core.")}</p>
      {targets.flatMap(({ owner, linked }) => {
        const ownerActions = actionsFor(owner);
        const ownerBusy = busy || Boolean(operationFor(owner));
        const ownerName = catalogDisplayName(owner.label, owner.displayNameI18n, locale);
        return (owner.supplementalProfiles ?? []).map(profile => {
          const profileTitle = profile.labelI18n[locale] || profile.labelI18n.en || profile.labelI18n.zh || profile.profileId;
          const profileSummary = profile.summaryI18n[locale] || profile.summaryI18n.en || profile.summaryI18n.zh || "";
          const installAct = ownerActions.find(a => a.kind === "install_supplemental" && a.payload.profile_id === profile.profileId);
          const uninstallAct = ownerActions.find(a => a.kind === "uninstall_supplemental" && a.payload.profile_id === profile.profileId);
          const dlSize = formatSoftwareBytes(profile.approximateDownloadBytes);
          const unpackedSize = formatSoftwareBytes(profile.approximateUnpackedBytes);
          const installedSize = formatSoftwareBytes(profile.installedBytes ?? profile.approximateDownloadBytes);
          return <div key={`${owner.packageId}:${profile.profileId}`} className="opl-software-installation" data-supplemental-profile={`${owner.packageId}:${profile.profileId}`}>
            <div className="opl-software-installation-heading">
              <strong>{profileTitle}</strong>
              <span>{profile.installed
                ? (isZh ? "已加装 · 本机直读" : "Installed · Local read")
                : (isZh ? "未加装 · 按需单件抓取" : "Not installed · On-demand fetch")}</span>
            </div>
            {profileSummary ? <p>{profileSummary}</p> : null}
            <dl>
              {linked ? <div><dt>{isZh ? "提供组件" : "Provided by"}</dt><dd>{ownerName} (<code>{owner.packageId}</code>)</dd></div> : null}
              {profile.installed ? (
                installedSize ? <div><dt>{isZh ? "本机已预置" : "Local size"}</dt><dd>{installedSize}{profile.fileCount ? ` · ${profile.fileCount} ${isZh ? "个运行时文件" : "runtime files"}` : ""}</dd></div> : null
              ) : <>
                {dlSize ? <div><dt>{isZh ? "增量包下载" : "Pack download"}</dt><dd>{dlSize}</dd></div> : null}
                {unpackedSize ? <div><dt>{isZh ? "本地展开约" : "Unpacked size"}</dt><dd>{unpackedSize}</dd></div> : null}
              </>}
            </dl>
            <div className="opl-software-installation-actions">
              {!profile.installed && installAct ? <Button size="sm" variant="primary" disabled={ownerBusy} onClick={() => run(owner, installAct, installAct.payload, `${owner.packageId}:${installAct.actionId}:${profile.profileId}`)}>{supplementalActionLabel(owner, installAct)}</Button> : null}
              {profile.installed && uninstallAct ? <Button size="sm" variant="outline" disabled={ownerBusy} onClick={() => run(owner, uninstallAct, uninstallAct.payload, `${owner.packageId}:${uninstallAct.actionId}:${profile.profileId}`)}>{isZh ? "仅卸载离线包（保留目录包）" : "Remove offline pack (keep catalog)"}</Button> : null}
            </div>
          </div>;
        });
      })}
    </section>;
  };
  const packageSortableEntry = (item: AgentPackageLifecycleRef): SortableOwnerEntry => {
    const update = agentPackageUpdateStatus(item), state = packageCatalogState(item), name = catalogDisplayName(item.label, item.displayNameI18n, locale);
    const development = packageDevelopmentLinked(item);
    const currentVersion = catalogInstalledVersion(item, locale);
    const installAuthorizationRequired = !packagePresentLocally(item) && packageDownloadAuthorizationRequired(item);
    const missingInstallSource = !installAuthorizationRequired && state === "not_installed" && item.installabilityReason === "package_install_source_unavailable";
    const availableVersion = missingInstallSource ? undefined : item.availableVersion;
    const typeLabel = catalogTypeLabel(packageIntentCategory(item), locale);
    const timestamp = item.updatedAt ?? item.publishedAt ?? item.installedAt;
    const localOnlyCli = item.installed === false && Boolean(item.localInstallations?.some(inst => inst.mode === "installed"));
    const linkedSupplemental = linkedSupplementalPackagesFor(item);
    const linkedSupplementalPending = linkedSupplemental.some(pkg => pkg.supplementalProfiles?.some(p => !p.installed));
    const localBadge = localOnlyCli
      ? (isZh ? `本机 ${catalogManagerLabel(item.localInstallations?.[0]?.manager, locale)}` : `Local ${catalogManagerLabel(item.localInstallations?.[0]?.manager, locale)}`)
      : linkedSupplemental.length > 0
        ? (linkedSupplementalPending ? (isZh ? "可加装离线加速包" : "Offline pack available") : (isZh ? "离线加速包已就绪" : "Offline pack ready"))
        : undefined;
    const downloadSizeLabel = formatSoftwareBytes(item.downloadBytes);
    const unpackedSizeLabel = formatSoftwareBytes((item.unpackedBytes ?? 0) + (item.supplementalInstalledBytes ?? 0) || undefined);
    const formattedDate = formatSoftwareTimestamp(timestamp, locale);
    const tags = <>{development ? <Tag tone="quiet">{isZh ? "开发版" : "Development"}</Tag> : null}<CatalogRowFacts type={typeLabel} installedVersion={currentVersion} availableVersion={availableVersion} downloadBytes={item.downloadBytes} unpackedBytes={item.unpackedBytes} updatedAt={timestamp} localBadge={localBadge} state={state} locale={locale} /></>;
    const rowConfigure = !softwareCanStart(item) && state === "update_available" ? configureAction(item) : null;
    const ownerItem: PluginManagerOwnerItem = {
      id: item.packageId,
      title: name,
      icon: <SoftwareArtwork identity={item.packageId} label={name} kind={item.softwareType} iconUrl={item.iconUrl} privateAsset={item.access?.visibility === "authorized_only"} />,
      description: <span className="opl-catalog-row-description">{localizedPackageDescription(item, locale)}</span>,
      tags,
      status: <CatalogState state={operationFor(item) ? 'unknown' : state} locale={locale} label={operationFor(item)
        ? props.operationsReadError ? (isZh ? '进度待确认' : 'Progress unavailable') : packageStagePresentation(operationFor(item)!, locale).label : packageCatalogStatusLabel(item, locale)} />,
      actions: <span className="opl-catalog-row-actions">{props.onUseSoftware && softwareCanStart(item) && !operationFor(item) ? <>{useAction(item)}{state === "update_available" ? buttons(item) : null}</> : rowConfigure ? <>{rowConfigure}{buttons(item)}</> : buttons(item)}</span>,
      detailActions: <>{useAction(item)}{toggle(item)}{installAuthorizationRequired ? <>{signInToOplAction(item)}{manageSourcesAction()}</> : null}</>,
      detail: <>
        <section className="opl-dsh-owner-section"><h4>{isZh ? "版本与包体信息" : "Version & package facts"}</h4>
          <dl>
            <div><dt>{isZh ? "软件 ID" : "Software ID"}</dt><dd><code>{item.packageId}</code></dd></div>
            <div><dt>{isZh ? "类型" : "Type"}</dt><dd>{typeLabel}</dd></div>
            <div><dt>{isZh ? "当前版本" : "Current version"}</dt><dd>{currentVersion}{development ? ` · ${isZh ? "开发版" : "Development"}` : ""}</dd></div>
            <div><dt>{isZh ? "可用版本" : "Available version"}</dt><dd>{availableVersion ?? "—"}</dd></div>
            <div><dt>{isZh ? "更新状态" : "Update status"}</dt><dd>{formatStatus(update, locale)}</dd></div>
            {downloadSizeLabel ? <div><dt>{isZh ? "下载体积" : "Download size"}</dt><dd>{downloadSizeLabel}</dd></div> : null}
            {unpackedSizeLabel ? <div><dt>{isZh ? "展开占用" : "Unpacked size"}</dt><dd>{unpackedSizeLabel}</dd></div> : null}
            {formattedDate ? <div><dt>{isZh ? "发布 / 更新时间" : "Published / Updated"}</dt><dd>{formattedDate}</dd></div> : null}
          </dl>
          {item.localInstallations?.length ? <div className="opl-software-installation">
            <div className="opl-software-installation-heading">
              <strong>{isZh ? "本机已检测到的安装实例" : "Detected local installations"}</strong>
              <span>{item.installed === true ? (isZh ? "已接入 OPL App" : "Connected to OPL App") : (isZh ? "本机独立 CLI（可一键接入 OPL App）" : "Standalone local CLI")}</span>
            </div>
            <dl>
              {item.localInstallations.map(inst => <div key={inst.installationId}>
                <dt>{catalogManagerLabel(inst.manager, locale)}</dt>
                <dd>{inst.version ? `v${inst.version} · ` : ""}<code>{inst.locationRef}</code></dd>
              </div>)}
            </dl>
          </div> : null}
          {missingInstallSource ? <p>{isZh
            ? "软件源暂未提供可验证的安装文件。"
            : "The software source has not provided verified installation files."}</p> : null}
          {!availableVersion && !missingInstallSource && !installAuthorizationRequired ? <p>{item.catalogOrigin === "external" && item.catalogSource?.manager === "codex_plugin_manager" ? (isZh ? "此扩展由 Codex 维护；平台未提供单独的可用版本。" : "Codex maintains this extension and has not provided a separate available version.") : (isZh ? "软件源尚未提供可验证的安装目标，可在软件源中检查。" : "The source has not provided a verified installation target. Check its software source.")}</p> : null}
          {item.catalogScope === "dependency" && !missingInstallSource && !installAuthorizationRequired ? <p>{isZh ? "此组件作为软件依赖管理。" : "This component is managed as a software dependency."}</p> : null}
          {installAuthorizationRequired ? <p data-testid="opl-package-access-gate">{isZh ? "登录具有安装授权的 OPL 账号或连接对应软件源后即可一键安装。" : "Sign in to an entitled OPL account or connect a source account with installation access to install this software."}</p> : null}
          {item.access?.visibility === "authorized_only" && packageAccessNeedsAttention(item) ? <p data-testid="opl-package-access-gate">{item.access.status === "signed_out" ? (isZh ? "登录软件源账号以检查和获取更新。" : "Connect the source account to check for updates.") : item.access.reason ?? packageAccessStatusLabel(item.access, locale)}</p> : null}
          {item.requiredByPackageIds?.length ? <p>{isZh ? `此能力仍被 ${item.requiredByPackageIds.join("、")} 使用；卸载或停用前请先处理这些依赖。` : `Required by ${item.requiredByPackageIds.join(", ")}; resolve dependents before uninstalling or disabling it.`}</p> : null}
        </section>
        {supplementalSection(item)}
        <section className="opl-dsh-owner-section"><h4>{isZh ? "软件来源" : "Software source"}</h4><dl><div><dt>{isZh ? "维护者" : "Publisher"}</dt><dd>{item.publisher}</dd></div><div><dt>{isZh ? "软件源" : "Source"}</dt><dd>{item.catalogSource?.marketplaceId ?? (item.catalogOrigin === "opl" ? "OPL" : "—")}{item.catalogSource?.delivery === "host_bundled" ? (isZh ? " · Codex 随附" : " · Bundled with Codex") : ""}</dd></div><div><dt>{isZh ? "安装器" : "Managed by"}</dt><dd>{catalogManagerLabel(item.catalogSource?.manager, locale)}</dd></div></dl>{installAuthorizationRequired ? null : buttons(item, true)}</section>
        {item.catalogScope !== "dependency" ? <section className="opl-dsh-owner-section"><h4>{isZh ? "资料与账户授权" : "Libraries & account access"}</h4>
          {model.applicationManagement?.sharedResources.filter(resource => resource.resourceKind === "connection" && resource.consumerPackageIds.includes(item.packageId)).map(resource => <p key={resource.resourceId}>{resource.labelI18n?.[locale] ?? resource.label}</p>)}
          {model.knowledgeSources?.entries.filter(source => source.connected !== false && source.consumerPackageIds.includes(item.packageId)).map(source => <p key={source.resourceId}>{model.knowledgeSources ? knowledgeLibraryLabel(source, model.knowledgeSources, locale) : source.label} · {model.knowledgeSources?.consumers.some(consumer => consumer.packageId === item.packageId && source.writeDomainIds.includes(consumer.domainId)) ? (isZh ? "可提议修改" : "Can propose changes") : (isZh ? "只读" : "Read only")}</p>)}
          <p>{isZh ? "复用已有资料库与账户，并为此软件单独授权。" : "Reuse existing libraries and accounts with access granted to this software."}</p>
          {props.onConfigureSoftware ? <Button size="sm" variant="outline" onClick={() => props.onConfigureSoftware?.(item.packageId)}>{isZh ? "去资料与连接设置" : "Open resource settings"}</Button> : null}
        </section> : null}
        <section className="opl-dsh-owner-section"><h4>{isZh ? "权限与运行方式" : "Permissions & runtime"}</h4>
          <ul>{packagePermissionsSummary(item, model, locale).map(line => <li key={line}>{line}</li>)}</ul>
        </section>
        {shortcuts(item)}
        {item.appEnabled && props.onOpenSettings ? (["models", "resources", "workspace", "capabilities", "services", "preferences"] as const).filter(destination => settingsEntriesForNativeAppSurface(model.uiContributions.entries.filter(entry => entry.packageId === item.packageId), destination, settings.developerDetails).length > 0).map(destination => <section key={destination} className="opl-dsh-owner-section"><Button size="sm" variant="outline" onClick={() => props.onOpenSettings?.(destination, { packageId: item.packageId, ...(destination === "resources" ? { section: "remote" } : {}) })}>{destination === 'resources' ? (isZh ? '配置远程连接' : 'Configure remote connection') : destination === 'services' ? (isZh ? '打开服务状态' : 'Open service status') : (isZh ? '配置扩展参数' : 'Configure extension')}</Button></section>) : null}
        {settings.developerDetails ? <section className="opl-dsh-owner-section"><h4>{isZh ? "技术详情" : "Technical details"}</h4><p>{agentAvailabilityDetail(item, locale)}</p><dl>{item.details.map(detail => <div key={detail.label}><dt>{detail.label}</dt><dd>{detail.value}</dd></div>)}</dl></section> : null}
      </>,
    };
    return {
      item: ownerItem,
      state,
      updatedMs: parseSoftwareTimestampMs(timestamp)
    };
  };

  // A plugin's exported skills belong to its package. Only independent Skill files are listed here.
  const looseSkills = scope === "external" && kind === "all" ? (props.capabilityCatalog?.skills ?? []).filter(skill => !isPluginSkill(skill)) : [];
  const skillSortableEntry = (skill: CodexSkillCapability): SortableOwnerEntry => ({
    state: "installed",
    updatedMs: 0,
    item: {
      id: `codex-skill:${skill.path || skill.name}`, title: skill.name, icon: <SoftwareArtwork identity={skill.path || skill.name} label={skill.name} kind="skill" />,
      description: <span className="opl-catalog-row-description">{skill.description}</span>,
      tags: <Tag tone="quiet">Skill</Tag>,
      status: <CatalogState state="installed" locale={locale} />,
      actions: <span className="opl-catalog-row-actions" />,
      detail: <section className="opl-dsh-owner-section"><h4>{isZh ? "Codex Skill" : "Codex Skill"}</h4><p>{isZh ? "独立技能由 Codex 读取，不使用 OPL 软件发布版本。" : "Codex reads this independent skill. It does not use OPL software release versions."}</p><dl><div><dt>{isZh ? "安装器" : "Manager"}</dt><dd>Codex</dd></div><div><dt>{isZh ? "使用范围" : "Scope"}</dt><dd>{skill.scope}</dd></div><div><dt>{isZh ? "启用状态" : "Enabled"}</dt><dd>{skill.enabled ? (isZh ? "已启用" : "Enabled") : (isZh ? "已停用" : "Disabled")}</dd></div><div><dt>{isZh ? "文件位置" : "File location"}</dt><dd><code>{skill.path}</code></dd></div></dl>{props.onOpenSettings ? <Button variant="outline" size="sm" onClick={() => props.onOpenSettings?.("capabilities")}>{isZh ? "打开 Codex 能力设置" : "Open Codex capability settings"}</Button> : null}</section>
    }
  });
  const skillItems = looseSkills.filter(skill => (typeFilter === "all" || typeFilter === "skill") && matchesState("installed") && (!query.trim() || `${skill.name} ${skill.description}`.toLowerCase().includes(query.trim().toLowerCase()))).map(skillSortableEntry);
  const runtimeItems: SortableOwnerEntry[] = [];
  const systemTools: SortableOwnerEntry[] = [];
  if (scope === "components" && kind === "all") {
    for (const component of props.managedUpdate?.components ?? []) {
      for (const dependency of component.runtimeDependencies ?? []) {
        const systemTool = dependency.dependencyKind === "external_cli" || dependency.dependencyKind === "host_cli";
        if (systemTool && dependency.installed !== true) continue;
        const name = managedDependencyLabel(dependency.dependencyId, locale);
        if (query.trim() && !`${name} ${dependency.dependencyId} ${component.label}`.toLowerCase().includes(query.trim().toLowerCase())) continue;
        const { state, label } = runtimeDependencyStatus(dependency, locale);
        if (!matchesState(state)) continue;
        const type = systemTool ? (isZh ? "本机工具" : "Local tool") : (isZh ? "内置组件" : "Built-in runtime");
        const installedVersion = managedDependencyVersionSummary(dependency.version);
        const availableVersion = managedDependencyVersionSummary(dependency.latestVersion);
        const summary = managedDependencySummary(dependency, locale);
        const missingPackages = managedDependencyMissingPackages(dependency.version);
        const row: PluginManagerOwnerItem = {
          id: `runtime:${component.componentId}:${dependency.dependencyId}`, title: name,
          icon: <SoftwareArtwork identity={dependency.dependencyId} label={name} kind="runtime" />,
          description: <span className="opl-catalog-row-description">{summary}</span>,
          tags: <CatalogRowFacts type={type} installedVersion={installedVersion} availableVersion={availableVersion} state={state} locale={locale} />,
          status: <CatalogState state={state} locale={locale} label={label} />,
          actions: props.onTabChange && ["attention", "update_available", "not_installed"].includes(state)
            ? <Button size="sm" variant="outline" onClick={() => props.onTabChange?.("updates")}>{isZh ? "查看更新与维护" : "View updates and maintenance"}</Button> : null,
          detail: <section className="opl-dsh-owner-section"><h4>{type}</h4><dl>
            {!systemTool ? <div><dt>{isZh ? "所属组件" : "Parent component"}</dt><dd>{component.label}</dd></div> : null}
            <div><dt>{isZh ? "维护方" : "Maintained by"}</dt><dd>{catalogManagerLabel(dependency.ownership ?? component.lifecycleOwner, locale)}</dd></div>
            <div><dt>{isZh ? "当前版本" : "In use"}</dt><dd>{managedDependencyVersion(dependency.version, locale)}</dd></div>
            <div><dt>{isZh ? "状态" : "Status"}</dt><dd>{label ?? catalogStateLabel(state, locale)}</dd></div>
            {missingPackages.length ? <div><dt>{isZh ? "缺失子包" : "Missing packages"}</dt><dd><code>{missingPackages.join(", ")}</code></dd></div> : null}
            {dependency.binaryPath ? <div><dt>{isZh ? "安装位置" : "Location"}</dt><dd><code>{dependency.binaryPath}</code></dd></div> : null}
          </dl>{dependency.note ? <p>{dependency.note}</p> : null}<p>{summary}</p>
          </section>
        };
        (systemTool ? systemTools : runtimeItems).push({ item: row, state, updatedMs: 0 });
      }
    }
  }

  const sortEntries = (entries: SortableOwnerEntry[]): PluginManagerOwnerItem[] => {
    const collatorLocale = isZh ? "zh-CN" : "en";
    return [...entries]
      .sort((a, b) => {
        if (sortMode === "recommended") {
          const rankDiff = softwareStateSortRank(a.state) - softwareStateSortRank(b.state);
          if (rankDiff !== 0) return rankDiff;
          if (b.updatedMs !== a.updatedMs) return b.updatedMs - a.updatedMs;
        } else if (sortMode === "updated") {
          if (b.updatedMs !== a.updatedMs) return b.updatedMs - a.updatedMs;
          const rankDiff = softwareStateSortRank(a.state) - softwareStateSortRank(b.state);
          if (rankDiff !== 0) return rankDiff;
        }
        return a.item.title.localeCompare(b.item.title, collatorLocale);
      })
      .map(entry => entry.item);
  };

  const dshEntryState = (entry: DshPluginCatalogEntry): SoftwareCatalogState => {
    if (entry.startupFailed || entry.pendingRestart || entry.pendingOperation) return "attention";
    if (entry.updateAvailable) return "update_available";
    return entry.installed ? "installed" : "not_installed";
  };

  const dshEntryPermissions = (entry: DshPluginCatalogEntry): readonly string[] => {
    const lines = entry.permissionsI18n?.[locale];
    return Array.isArray(lines) ? lines : [];
  };

  const dshPluginSortableEntry = (entry: DshPluginCatalogEntry): SortableOwnerEntry => {
    const state = dshEntryState(entry);
    const title = entry.labelI18n?.[locale] ?? entry.pluginId;
    const description = entry.descriptionI18n?.[locale] ?? "";
    const permissions = dshEntryPermissions(entry);
    const entryBusy = busy || dshBusyId === entry.pluginId;
    const restarting = dshRestartingId === entry.pluginId;
    const canManage = Boolean(dshBridge?.manageDshPlugin || (entry.pluginId === "billion-context" && dshBridge?.manageBillionContext));
    const canToggle = entry.canToggle && Boolean(dshBridge?.manageDshPlugin || (entry.pluginId === "billion-context" && dshBridge?.setBillionContext));
    const pendingRestart = entry.pendingRestart || Boolean(entry.pendingOperation);
    const category = dshIntentCategory(entry.intentCategory);
    const typeLabel = catalogTypeLabel(category, locale);
    const statusLabel = entry.startupFailed
      ? (isZh ? "启动异常" : "Startup issue")
      : pendingRestart
        ? (isZh ? "待重启生效" : "Restart required")
        : entry.installed && !entry.enabled && !entry.updateAvailable
          ? (isZh ? "已停用" : "Disabled")
          : undefined;
    const downloadSizeLabel = formatSoftwareBytes(entry.approximateDownloadBytes);
    const unpackedSizeLabel = formatSoftwareBytes(entry.approximateUnpackedBytes);
    const formattedDate = formatSoftwareTimestamp(entry.updatedAt, locale);

    const rowAction = entry.tier === "core_runtime"
      ? (entry.updateAvailable && props.onTabChange
        ? <Button size="sm" variant="primary" onClick={() => props.onTabChange?.("updates")}>{isZh ? "去更新" : "Update"}</Button>
        : <Button size="sm" variant="ghost" onClick={() => navigation.actions.setView({ kind: "item", id: entry.pluginId })}>{isZh ? "查看详情" : "Details"}</Button>)
      : !entry.installed && entry.canInstall && canManage
        ? <Button size="sm" variant="primary" disabled={entryBusy} onClick={() => setDshPendingConfirm({ entry, operation: "install" })}>{entryBusy ? (isZh ? "安装中…" : "Installing…") : (isZh ? "安装" : "Install")}</Button>
        : pendingRestart && dshBridge?.restartNativeApp
          ? <Button size="sm" variant="primary" disabled={entryBusy || restarting} onClick={() => void restartForDshPlugin(entry.pluginId)}>{restarting ? (isZh ? "正在重启…" : "Restarting…") : (isZh ? "重启应用生效" : "Restart to apply")}</Button>
          : entry.updateAvailable && canManage
            ? <Button size="sm" variant="primary" disabled={entryBusy} onClick={() => setDshPendingConfirm({ entry, operation: "update" })}>{entryBusy ? (isZh ? "更新中…" : "Updating…") : (isZh ? "更新" : "Update")}</Button>
            : entry.enabled && entry.settingsDestination && props.onOpenSettings
              ? <Button size="sm" variant="outline" disabled={entryBusy} onClick={() => props.onOpenSettings?.(entry.settingsDestination!, { packageId: entry.pluginId, ...(category === "channel" && entry.settingsDestination === "resources" ? { section: "remote" } : {}) })}>{isZh ? "配置" : "Configure"}</Button>
              : !entry.enabled && canToggle
                ? <Button size="sm" variant="outline" disabled={entryBusy} onClick={() => void runDshPluginAction(entry.pluginId, "enable", entry.packageName)}>{isZh ? "启用" : "Enable"}</Button>
                : <Button size="sm" variant="ghost" disabled={entryBusy} onClick={() => navigation.actions.setView({ kind: "item", id: entry.pluginId })}>{isZh ? "查看详情" : "Details"}</Button>;

    const restartNoteForMutate = Boolean(entry.requiresRestartOnMutate ?? (entry.active && entry.tier === "external_plugin"));
    const ownerItem: PluginManagerOwnerItem = {
      id: entry.pluginId,
      title,
      icon: <SoftwareArtwork identity={entry.pluginId} label={title} kind={category} />,
      description: <span className="opl-catalog-row-description">{description}</span>,
      tags: <CatalogRowFacts type={typeLabel} installedVersion={entry.version ?? undefined} availableVersion={entry.pendingVersion ?? entry.availableVersion ?? (entry.installed ? entry.version ?? undefined : undefined)} downloadBytes={entry.approximateDownloadBytes} unpackedBytes={entry.approximateUnpackedBytes} updatedAt={entry.updatedAt} state={state} locale={locale} />,
      status: <CatalogState state={state} locale={locale} label={statusLabel} />,
      actions: <span className="opl-catalog-row-actions">{rowAction}</span>,
      detailActions: entry.installed && canToggle
        ? <Switch checked={entry.enabled} disabled={entryBusy} label={isZh ? `在 OPL App 中启用 ${title}` : `Enable ${title} in OPL App`} onChange={next => void runDshPluginAction(entry.pluginId, next ? "enable" : "disable", entry.packageName)} />
        : undefined,
      detail: <>
        <section className="opl-dsh-owner-section">
          <h4>{title}</h4>
          <p>{description}{entry.upstreamUrl ? <> <a href={entry.upstreamUrl} target="_blank" rel="noreferrer">{isZh ? "上游项目" : "Upstream project"}</a></> : null}</p>
          {dshError && <p role="alert">{dshError}</p>}
          <dl>
            <div><dt>{isZh ? "插件 ID" : "Plugin ID"}</dt><dd><code>{entry.pluginId}</code></dd></div>
            <div><dt>{isZh ? "包名" : "Package"}</dt><dd><code>{entry.packageName}</code></dd></div>
            <div><dt>{isZh ? "来源" : "Source"}</dt><dd>{entry.sourceLabel ?? (entry.origin === "opl" ? "OPL" : "npm")}</dd></div>
            <div><dt>{isZh ? "安装方式" : "Installation method"}</dt><dd>{entry.tier === "external_plugin" ? "DSH / npm" : (isZh ? "内置 DSH 插件" : "Built-in DSH plugin")}</dd></div>
            <div><dt>{isZh ? "当前版本" : "Current version"}</dt><dd>{entry.version ?? "—"}</dd></div>
            {entry.activeVersion ? <div><dt>{isZh ? "运行版本" : "Running version"}</dt><dd>{entry.activeVersion}</dd></div> : null}
            <div><dt>{isZh ? "可用版本" : "Available version"}</dt><dd>{entry.availableVersion ?? (entry.installed ? (entry.version ?? "—") : "—")}</dd></div>
            {downloadSizeLabel ? <div><dt>{isZh ? "下载体积" : "Download size"}</dt><dd>{downloadSizeLabel}</dd></div> : null}
            {unpackedSizeLabel ? <div><dt>{isZh ? "展开占用" : "Unpacked size"}</dt><dd>{unpackedSizeLabel}</dd></div> : null}
            {formattedDate ? <div><dt>{isZh ? "更新时间" : "Updated"}</dt><dd>{formattedDate}</dd></div> : null}
          </dl>
          {pendingRestart ? <div className="opl-software-continuation">
            <p role="status">{entry.pendingOperation === "update"
              ? (isZh ? `已暂存更新至 ${entry.pendingVersion}，重启应用即可一步完成升级。` : `Update to ${entry.pendingVersion} is staged and applies in a single restart.`)
              : entry.pendingOperation === "remove"
                ? (isZh ? "已暂存卸载请求，重启应用后自动完成清理。" : "Removal is staged and completes automatically after restart.")
                : (isZh ? "状态变更已保存，重启应用后生效。" : "Changes are saved and apply after restarting the app.")}</p>
            {typeof dshBridge?.restartNativeApp === "function" ? <Button size="sm" variant="primary" disabled={entryBusy || restarting} onClick={() => void restartForDshPlugin(entry.pluginId)}>{restarting ? (isZh ? "正在重启…" : "Restarting…") : (isZh ? "立即重启应用" : "Restart app now")}</Button> : null}
            {entry.pendingOperation && entry.canCancelPending !== false && canManage ? <Button size="sm" variant="outline" disabled={entryBusy} onClick={() => void runDshPluginAction(entry.pluginId, "cancel_pending", entry.packageName)}>{isZh ? "取消待生效变更" : "Cancel staged change"}</Button> : null}
          </div> : null}
          {entry.installed && entry.tier !== "core_runtime" ? <div className="opl-dsh-plugin-actions">
            {canToggle ? <Button size="sm" disabled={entryBusy} onClick={() => void runDshPluginAction(entry.pluginId, entry.enabled ? "disable" : "enable", entry.packageName)}>{entry.enabled ? (isZh ? "停用" : "Disable") : (isZh ? "启用" : "Enable")}</Button> : null}
            {canManage ? <Button size="sm" variant="outline" disabled={entryBusy} onClick={() => void runDshPluginAction(entry.pluginId, "check", entry.packageName)}>{isZh ? "检查更新" : "Check for updates"}</Button> : null}
            {entry.updateAvailable && canManage ? <Button size="sm" variant="primary" disabled={entryBusy} onClick={() => setDshPendingConfirm({ entry, operation: "update" })}>{restartNoteForMutate ? (isZh ? "更新（重启后生效）" : "Update (applies on restart)") : (isZh ? "更新" : "Update")}</Button> : null}
            {entry.canUninstall && canManage ? <Button size="sm" variant="outline" disabled={entryBusy} onClick={() => setDshPendingConfirm({ entry, operation: "remove" })}>{restartNoteForMutate ? (isZh ? "卸载（重启后生效）" : "Uninstall (applies on restart)") : (isZh ? "卸载" : "Uninstall")}</Button> : null}
            {entry.enabled && entry.settingsDestination && props.onOpenSettings ? <Button size="sm" variant="outline" disabled={entryBusy} onClick={() => props.onOpenSettings?.(entry.settingsDestination!, { packageId: entry.pluginId, ...(category === "channel" && entry.settingsDestination === "resources" ? { section: "remote" } : {}) })}>{isZh ? "打开设置" : "Open settings"}</Button> : null}
          </div> : !entry.installed && entry.canInstall && canManage ? <Button size="sm" variant="primary" disabled={entryBusy} onClick={() => setDshPendingConfirm({ entry, operation: "install" })}>{entryBusy ? (isZh ? "安装中…" : "Installing…") : (isZh ? "安装" : "Install")}</Button> : null}
        </section>
        {permissions.length ? <section className="opl-dsh-owner-section"><h4>{isZh ? "权限与运行方式" : "Permissions & runtime"}</h4>
          <ul>{permissions.map(line => <li key={line}>{line}</li>)}</ul>
        </section> : null}
      </>
    };
    return {
      item: ownerItem,
      state,
      updatedMs: parseSoftwareTimestampMs(entry.updatedAt)
    };
  };

  const dshCatalogEntries = kind === "all" ? (dshCatalog?.entries ?? []) : [];
  const dshMatches = (entry: DshPluginCatalogEntry) => {
    const state = dshEntryState(entry);
    if (!matchesState(state)) return false;
    const text = `${entry.pluginId} ${entry.packageName} ${entry.labelI18n?.zh ?? ""} ${entry.labelI18n?.en ?? ""} ${entry.descriptionI18n?.zh ?? ""} ${entry.descriptionI18n?.en ?? ""}`.toLowerCase();
    return !query.trim() || text.includes(query.trim().toLowerCase());
  };
  const visibleOptionalAndExternalDsh = dshCatalogEntries
    .filter(entry => entry.tier !== "core_runtime" && dshIntentCategory(entry.intentCategory) !== "dependency")
    .filter(entry => scope === "all" || scope === entry.origin)
    .filter(entry => typeFilter === "all" || dshIntentCategory(entry.intentCategory) === typeFilter)
    .filter(dshMatches);
  const visibleCoreRuntimeDsh = scope === "components"
    ? dshCatalogEntries.filter(entry => (entry.tier === "core_runtime" || dshIntentCategory(entry.intentCategory) === "dependency") && dshMatches(entry)).map(dshPluginSortableEntry)
    : [];
  const softwareItems: Array<{ category: SoftwareProductType; entry: SortableOwnerEntry }> = [
    ...(scope === "components" ? [] : visible.map(pkg => ({ category: packageIntentCategory(pkg), entry: packageSortableEntry(pkg) }))),
    ...visibleOptionalAndExternalDsh.map(plugin => ({ category: dshIntentCategory(plugin.intentCategory), entry: dshPluginSortableEntry(plugin) }))
  ];
  const makeGroup = (id: string, baseLabel: string, entries: SortableOwnerEntry[]) => {
    const items = sortEntries(entries);
    return {
      id,
      label: items.length > 0 ? `${baseLabel} · ${items.length}` : baseLabel,
      items
    };
  };
  const groups = scope === "components"
    ? [
        makeGroup("runtime-components", isZh ? "软件运行组件" : "Software runtime dependencies", [...visible.map(packageSortableEntry), ...runtimeItems]),
        makeGroup("dsh-core-runtime", isZh ? "OPL 内置运行组件" : "OPL built-in runtime", visibleCoreRuntimeDsh),
        makeGroup("system-tools", isZh ? "本机已检测的外部工具" : "Detected local tools", systemTools)
      ]
    : [
        ...visibleSoftwareTypes.map(category => makeGroup(
          category,
          intentCategoryLabel(category, locale),
          softwareItems.filter(candidate => candidate.category === category).map(candidate => candidate.entry)
        )),
        makeGroup("independent-skills", isZh ? "独立技能" : "Independent skills", skillItems)
      ];
  const visibleGroups = groups.filter(group => group.items.length > 0);
  const dict = isZh ? zh : en;
  const translate = ((key: PluginManagerLocaleKey | "back", values?: Record<string, string>) => (key === "crumbRoot" ? isZh ? "软件目录" : "Software catalog" : key === "backToList" || key === "back" ? isZh ? "返回软件目录" : "Back to software catalog" : dict[key as PluginManagerLocaleKey]).replace(/\{([^}]+)\}/g, (_, value: string) => values?.[value] ?? `{${value}}`)) as PluginManagerOwnerPageProps["t"];
  const manifestEnabled = Boolean(props.manifestInstallAction?.dryRunSupported && props.manifestInstallAction.confirmationRequired && props.manifestInstallAction.payloadFields.includes("manifest_url") && props.manifestInstallAction.payloadFields.includes("trust_tier"));
  const openNpmPluginSupported = Boolean(dshBridge?.manageDshPlugin);
  const changeScope = (value: string) => { setScope(value as SoftwareCatalogScope); setTypeFilter("all"); setStatusFilter("all"); };
  const scopeNote = scope === "all" || scope === "opl" ? null
    : scope === "external" ? (isZh ? "第三方扩展与软件沿用同一目录、权限预检与更新流程。" : "Third-party extensions and software share the same catalog, permissions review, and update flow.")
      : (isZh ? "底层运行组件随 OPL 基座或原安装器自动维护，无需手动单独安装。" : "Runtime dependencies are maintained with OPL Base or their original installers; no manual setup required.");
  const filters = <search className="opl-catalog-controls" aria-label={isZh ? "软件目录筛选" : "Filter software catalog"}>
    {dshError && !openPluginModalOpen ? <div className="opl-catalog-error-banner" data-testid="opl-dsh-catalog-error" role="alert">
      <span>{dshError}</span>
      <div className="opl-catalog-row-actions">
        <Button size="sm" variant="outline" disabled={dshBusyId !== null} onClick={() => { setDshError(""); setLocalDshReloadNonce(n => n + 1); props.onRefresh?.(); }}>{isZh ? "重新检查" : "Retry"}</Button>
        <Button size="sm" variant="ghost" onClick={() => setDshError("")}>{isZh ? "关闭" : "Dismiss"}</Button>
      </div>
    </div> : null}
    <div className="opl-catalog-scope"><div className="opl-catalog-scope-options" role="group" aria-label={isZh ? "软件来源" : "Software origin"}>{[{ value: "all", label: isZh ? "全部软件" : "All software" }, { value: "opl", label: isZh ? "OPL 软件" : "OPL software" }, { value: "external", label: isZh ? "其他来源" : "Other sources" }, { value: "components", label: isZh ? "运行组件" : "Runtime components" }].map(option => <Button key={option.value} id={`opl-catalog-scope-${option.value}`} size="sm" variant="outline" aria-pressed={scope === option.value} onClick={() => changeScope(option.value)}>{option.label}</Button>)}</div>{scopeNote ? <p>{scopeNote}</p> : null}</div>
    <div className="opl-dsh-owner-filters"><Input type="search" aria-label={isZh ? "搜索软件、名称或来源" : "Search software, name or source"} value={query} placeholder={isZh ? "搜索软件、插件或关键词…" : "Search software, plugins, or keywords…"} onChange={event => setQuery(event.target.value)} />
      {scope !== "components" ? <select aria-label={isZh ? "按类型筛选" : "Filter by type"} value={typeFilter} onChange={event => setTypeFilter(event.currentTarget.value)}><option value="all">{isZh ? "全部类型" : "All types"}</option>{visibleSoftwareTypes.map(category => <option key={category} value={category}>{intentCategoryLabel(category, locale)}</option>)}{scope === "external" ? <option value="skill">{isZh ? "独立技能" : "Independent Skills"}</option> : null}</select> : null}
      <select aria-label={isZh ? "按状态筛选" : "Filter by status"} value={statusFilter} onChange={event => setStatusFilter(event.currentTarget.value)}><option value="all">{isZh ? "全部状态" : "All statuses"}</option>{(["installed", "update_available", "not_installed", "attention", "unknown"] as const).map(state => <option key={state} value={state}>{catalogStateLabel(state, locale)}</option>)}</select>
      <select aria-label={isZh ? "排序方式" : "Sort order"} data-testid="opl-catalog-sort" value={sortMode} onChange={event => setSortMode(event.currentTarget.value as SoftwareCatalogSortMode)}>
        <option value="recommended">{isZh ? "智能排序" : "Recommended"}</option>
        <option value="updated">{isZh ? "最近更新" : "Recently updated"}</option>
        <option value="name">{isZh ? "名称 A–Z" : "Name A–Z"}</option>
      </select>
    </div>
    {scope === "external" ? <div className="opl-catalog-external-status"><span>{props.capabilityStatus === "loading" ? (isZh ? "正在读取独立技能…" : "Reading independent Skills…") : props.capabilityStatus === "error" ? (props.capabilityError || (isZh ? "读取失败，请重试。" : "Could not load external extensions. Try again.")) : props.capabilityStatus === "ready" ? (isZh ? `已读取 ${softwareItems.length} 项第三方扩展与软件 · ${looseSkills.length} 项独立技能` : `${softwareItems.length} third-party items · ${looseSkills.length} independent Skills`) : (isZh ? "按需安装或检查第三方扩展。" : "Install or inspect third-party extensions on demand.")}</span>{props.onRefreshCapabilities ? <Button size="sm" variant="outline" disabled={props.capabilityStatus === "loading"} onClick={props.onRefreshCapabilities}>{isZh ? "刷新列表" : "Refresh"}</Button> : null}{openNpmPluginSupported ? <Button size="sm" variant="outline" data-testid="opl-open-dsh-install-trigger" disabled={busy || dshBusyId !== null} onClick={() => { setDshError(""); setOpenPluginModalOpen(true); }}>{isZh ? "按包名安装扩展…" : "Install extension by name…"}</Button> : null}<Button size="sm" variant="outline" disabled={busy} onClick={() => setInstallOpen(true)}>{isZh ? "从清单导入" : "Import manifest"}</Button></div> : null}
  </search>;
  const submitOpenNpmInstall = async () => {
    const pkg = openPluginPackageName.trim();
    if (!pkg || !openNpmPluginSupported || busy || dshBusyId !== null) return;
    const ok = await runDshPluginAction(pkg, "install", pkg);
    if (ok) {
      setOpenPluginModalOpen(false);
      setOpenPluginPackageName("");
    }
  };
  return <div className="opl-dsh-plugin-manager opl-software-center" data-testid="opl-settings-agent-catalog" data-catalog-scope={scope}>
    <PluginManagerOwnerPage t={translate} title={props.pageTitle ?? (isZh ? "软件目录" : "Software catalog")} intro={props.pageIntro ?? (isZh ? "按需安装、组合与更新软件和插件" : "Install, compose, and update software and plugins")} installedLabel={isZh ? "软件" : "Software"} groups={visibleGroups} tabs={props.contributedTabs} selectedTab={props.selectedTab} onTabChange={props.onTabChange} onRefresh={props.onRefresh}
      useStore={useStore} actions={navigation.actions} createHeaderRef={typeof ResizeObserver === "undefined" ? () => noop : createPluginHeaderRef} headerStatus={<>{props.headerStatus}{(props.selectedTab ?? "installed") === "installed" ? filters : null}</>}
      toolbar={<>{openNpmPluginSupported && scope !== "external" ? <Button variant="primary" size="sm" data-testid="opl-toolbar-open-dsh-install" disabled={busy || dshBusyId !== null} onClick={() => { setDshError(""); setOpenPluginModalOpen(true); }}>{isZh ? "按包名安装扩展…" : "Install extension…"}</Button> : null}{props.onTabChange ? <Button variant="outline" size="sm" onClick={() => props.onTabChange?.("sources")}>{isZh ? "管理软件源" : "Manage sources"}</Button> : null}{model.officialProfileRestore ? <Button variant="outline" size="sm" data-testid="settings-agents-restore-official-profile" disabled={busy} onClick={() => onAction({ key: "official-profile:restore", actionId: model.officialProfileRestore!.id, label: isZh ? "恢复官方组合" : "Restore official combination", payload: { intent: "explicit_restore" }, confirmationRequired: true, dryRunSupported: model.officialProfileRestore!.dryRunSupported })}>{isZh ? "恢复官方组合" : "Restore official combination"}</Button> : null}</>} empty={<p>{props.stateStatus === "loading" ? (isZh ? "正在读取软件目录…" : "Reading the software catalog…") : (isZh ? scope === "components" ? "当前没有单独列出的运行组件。" : "没有符合条件的软件。请调整筛选或刷新目录。" : scope === "components" ? "No runtime components are listed separately." : "No matching software. Adjust filters or refresh the catalog.")}</p>} />
    {dshPendingConfirm ? <Modal open onClose={() => setDshPendingConfirm(null)} closeLabel={isZh ? "关闭" : "Close"} title={
      dshPendingConfirm.operation === "install"
        ? (isZh ? `确认安装 ${dshPendingConfirm.entry.labelI18n?.[locale] ?? dshPendingConfirm.entry.pluginId}` : `Confirm install ${dshPendingConfirm.entry.labelI18n?.[locale] ?? dshPendingConfirm.entry.pluginId}`)
        : dshPendingConfirm.operation === "update"
          ? (isZh ? `确认更新 ${dshPendingConfirm.entry.labelI18n?.[locale] ?? dshPendingConfirm.entry.pluginId}` : `Confirm update ${dshPendingConfirm.entry.labelI18n?.[locale] ?? dshPendingConfirm.entry.pluginId}`)
          : (isZh ? `确认卸载 ${dshPendingConfirm.entry.labelI18n?.[locale] ?? dshPendingConfirm.entry.pluginId}` : `Confirm uninstall ${dshPendingConfirm.entry.labelI18n?.[locale] ?? dshPendingConfirm.entry.pluginId}`)
    } description={
      dshPendingConfirm.entry.requiresRestartOnMutate
        ? (isZh ? "操作完成后需要重启 OPL App 生效，安装期间不执行第三方脚本。" : "Takes effect after restarting OPL App; package lifecycle scripts are disabled.")
        : (isZh ? "操作由 OPL App 校验并写入插件配置目录，失败时自动回退。" : "Verified and staged by OPL App with automatic boot fallback on startup issues.")
    } footer={<><Button variant="outline" onClick={() => setDshPendingConfirm(null)}>{isZh ? "取消" : "Cancel"}</Button><Button variant="primary" data-testid="opl-dsh-confirm-submit" disabled={dshBusyId !== null} onClick={() => {
      const pending = dshPendingConfirm;
      setDshPendingConfirm(null);
      void runDshPluginAction(pending.entry.pluginId, pending.operation, pending.entry.packageName);
    }}>{dshPendingConfirm.operation === "install" ? (isZh ? "确认安装" : "Confirm install") : dshPendingConfirm.operation === "update" ? (isZh ? "确认更新" : "Confirm update") : (isZh ? "确认卸载" : "Confirm uninstall")}</Button></>}>
      <div data-testid="opl-dsh-confirm-modal">
        <dl>
          <div><dt>{isZh ? "包名" : "Package"}</dt><dd><code>{dshPendingConfirm.entry.packageName}</code></dd></div>
          <div><dt>{isZh ? "来源" : "Source"}</dt><dd>{dshPendingConfirm.entry.sourceLabel ?? (dshPendingConfirm.entry.origin === "opl" ? "OPL" : "npm")}</dd></div>
          {dshPendingConfirm.entry.availableVersion ? <div><dt>{isZh ? "目标版本" : "Target version"}</dt><dd>{dshPendingConfirm.entry.availableVersion}</dd></div> : null}
          {formatSoftwareBytes(dshPendingConfirm.entry.approximateDownloadBytes) ? <div><dt>{isZh ? "预计下载" : "Download size"}</dt><dd>{formatSoftwareBytes(dshPendingConfirm.entry.approximateDownloadBytes)}</dd></div> : null}
        </dl>
        {dshEntryPermissions(dshPendingConfirm.entry).length ? <><h4>{isZh ? "所需权限与运行说明" : "Permissions & runtime notes"}</h4><ul>{dshEntryPermissions(dshPendingConfirm.entry).map(line => <li key={line}>{line}</li>)}</ul></> : null}
      </div>
    </Modal> : null}
    {openPluginModalOpen ? <Modal open onClose={() => { if (!dshBusyId) { setOpenPluginModalOpen(false); setDshError(""); } }} closeLabel={isZh ? "关闭" : "Close"} title={isZh ? "按包名安装 npm 扩展" : "Install npm extension"} description={isZh ? "输入公开 npm 包名（例如 @scope/extension-pkg）。安装过程会自动校验兼容性与运行环境，并禁用第三方安装脚本。" : "Enter a public npm package name. OPL validates compatibility and installs safely with lifecycle scripts disabled."} footer={<><Button variant="outline" disabled={dshBusyId !== null} onClick={() => { setOpenPluginModalOpen(false); setDshError(""); }}>{isZh ? "取消" : "Cancel"}</Button><Button variant="primary" data-testid="opl-open-dsh-install-submit" disabled={!openPluginPackageName.trim() || !openNpmPluginSupported || busy || dshBusyId !== null} onClick={() => { void submitOpenNpmInstall(); }}>{dshBusyId !== null ? (isZh ? "正在校验并安装…" : "Verifying & installing…") : (isZh ? "校验并安装" : "Verify & install")}</Button></>}>
      <form data-testid="opl-open-dsh-install-modal" onSubmit={event => { event.preventDefault(); void submitOpenNpmInstall(); }}>
        <Input aria-label={isZh ? "npm 包名" : "npm package name"} disabled={dshBusyId !== null} placeholder="@scope/extension-pkg" value={openPluginPackageName} onChange={event => { setOpenPluginPackageName(event.target.value); if (dshError) setDshError(""); }} />
        {dshError ? <p role="alert">{dshError}</p> : null}
      </form>
    </Modal> : null}
    {installOpen ? <Modal open onClose={() => setInstallOpen(false)} title={isZh ? "添加软件" : "Add software"} closeLabel={isZh ? "关闭" : "Close"} description={isZh ? "提供软件清单，由软件包负责人检查后安装。" : "Provide a software manifest for its Package owner to verify and install."} footer={<><Button variant="outline" onClick={() => setInstallOpen(false)}>{isZh ? "取消" : "Cancel"}</Button><Button variant="primary" disabled={!manifestEnabled || !manifestUrl.trim() || busy} onClick={() => { if (props.manifestInstallAction) onAction({ key: "package:manifest-install", actionId: props.manifestInstallAction.actionId, label: isZh ? "从清单添加软件" : "Add software from manifest", payload: { manifest_url: manifestUrl.trim(), trust_tier: trustTier }, confirmationRequired: true, dryRunSupported: props.manifestInstallAction.dryRunSupported }); setInstallOpen(false); }}>{isZh ? "检查并安装" : "Check and install"}</Button></>}><Input aria-label={isZh ? "清单地址" : "Manifest URL"} value={manifestUrl} onChange={event => setManifestUrl(event.target.value)} /><SegmentedTabs size="sm" label={isZh ? "清单信任级别" : "Manifest trust"} value={trustTier} onChange={setTrustTier} items={[{ value: "third_party_unverified", label: isZh ? "尚未验证" : "Unverified", id: "opl-manifest-unverified", panelId: "opl-manifest-trust" }, { value: "third_party_verified", label: isZh ? "已验证" : "Verified", id: "opl-manifest-verified", panelId: "opl-manifest-trust" }]} />{!manifestEnabled ? <p>{isZh ? "当前 App 尚未提供清单安装通道。" : "Manifest installation is unavailable."}</p> : null}</Modal> : null}
  </div>;
}
