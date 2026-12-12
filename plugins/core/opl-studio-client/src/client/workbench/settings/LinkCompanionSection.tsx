import { useEffect, useRef, useState } from "react";
import { QRCodeSVG } from "qrcode.react";
import { Switch } from "@deepseek-ai/dsh-client-ui-primitives/client";
import { Smartphone, RefreshCw, X } from "lucide-react";
import type { LinkDeviceReadback, LinkHarnessStatus, LinkPairing } from "../../bridge/oplBridge-types-platform-events";
import { SettingRow, SettingsGroup } from "./primitives";

interface UnifiedLinkHarnessRow {
  key: string;
  harnessIDs: string[];
  title: string;
  enabled: boolean;
  detail: string;
}

function harnessGroupKey(item: LinkHarnessStatus): string {
  if (item.id === "antigravity-cli" || item.id === "antigravity-desktop" || item.kind === "antigravity") {
    return "antigravity";
  }
  return item.id;
}

function displayLinkHarnesses(harnesses: LinkHarnessStatus[], zh: boolean, dockerWebui = false): UnifiedLinkHarnessRow[] {
  const order: string[] = [];
  const grouped = new Map<string, LinkHarnessStatus[]>();
  for (const item of harnesses) {
    const key = harnessGroupKey(item);
    if (dockerWebui && (key === "antigravity" || key === "dsh")) continue;
    if (!grouped.has(key)) {
      order.push(key);
      grouped.set(key, []);
    }
    grouped.get(key)!.push(item);
  }
  return order.flatMap(key => {
    const items = grouped.get(key);
    if (!items?.length) return [];
    const first = items[0];
    const enabledItems = items.filter(item => item.enabled !== false);
    const enabled = enabledItems.length > 0;
    const onlineItems = enabledItems.filter(item => item.online);
    const online = onlineItems.length > 0;
    const readOnly = online && onlineItems.every(item => item.mode === "readonly");
    const title = key === "codex"
      ? (dockerWebui ? (zh ? "云端对话助手" : "Cloud assistant") : "Codex")
      : key === "antigravity"
        ? "Antigravity"
        : key === "dsh"
          ? (zh ? "协作工作台" : "Collaboration Workbench")
          : first.name;
    let detail: string;
    if (!enabled) {
      detail = zh ? "已关闭，未向 OPL Link 开放" : "Turned off for OPL Link access";
    } else if (online) {
      detail = readOnly
        ? (zh ? "实时只读监控中" : "Live read-only monitoring")
        : (zh ? "在线，可远程继续对话" : "Online for remote actions");
    } else if (key === "antigravity") {
      detail = zh ? "未检测到 Antigravity 环境" : "Antigravity not detected on this device";
    } else {
      detail = first.statusDetail ?? (zh ? "未检测到本机运行环境" : "Not detected on this device");
    }
    return [{
      key,
      harnessIDs: items.map(item => item.id),
      title,
      enabled,
      detail,
    }];
  });
}

function needsRecovery(internet: LinkDeviceReadback["internet"]) {
  return internet?.enabled !== false && internet?.reasonCode !== "CONNECTION_REPLACED" && (internet?.status === "error" || internet?.status === "reconnecting");
}

export function LinkCompanionSection({ locale, dockerWebui = false, onOpenAccount }: { locale: "zh" | "en"; dockerWebui?: boolean; onOpenAccount?: () => void }) {
  const zh = locale === "zh";
  const studio = typeof window === "undefined" ? undefined : window.oplStudio;
  const bridge = studio?.linkCompanion;
  const [state, setState] = useState<LinkDeviceReadback | null>(null);
  const [pairing, setPairing] = useState<LinkPairing | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [clock, setClock] = useState(Date.now());
  const recoveryTimer = useRef<number | null>(null);
  const recoveryAttempt = useRef(0);
  const recoveryInFlight = useRef(false);
  const actionInFlight = useRef(false);
  const updateGeneration = useRef(0);
  const latestConnection = useRef<LinkDeviceReadback["internet"]>(undefined);
  const connection = state?.internet?.status;
  const connectionReplaced = state?.internet?.reasonCode === "CONNECTION_REPLACED";
  const remoteEnabled = state?.internet?.enabled ?? (connection !== undefined && connection !== "disabled" && connection !== "account_required");

  function updateState(next: LinkDeviceReadback) {
    latestConnection.current = next.internet;
    setState(next);
  }

  function updateStatus(next: NonNullable<LinkDeviceReadback["internet"]>) {
    latestConnection.current = next;
    setState(current => current ? { ...current, internet: next } : current);
  }

  async function refresh() { if (bridge) updateState(await bridge.readDevices()); }

  function clearRecoveryTimer() {
    if (recoveryTimer.current === null) return;
    window.clearTimeout(recoveryTimer.current);
    recoveryTimer.current = null;
  }

  function recoveryDelay() {
    return [3000, 10000, 30000][Math.min(recoveryAttempt.current, 2)] ?? 30000;
  }

  function scheduleRecovery(delay = 0) {
    if (!bridge || actionInFlight.current || !needsRecovery(latestConnection.current) || recoveryTimer.current !== null || recoveryInFlight.current) return;
    recoveryTimer.current = window.setTimeout(() => {
      recoveryTimer.current = null;
      if (actionInFlight.current || !needsRecovery(latestConnection.current)) return;
      if (typeof document !== "undefined" && document.visibilityState === "hidden") {
        scheduleRecovery(30000);
        return;
      }
      const generation = updateGeneration.current;
      recoveryInFlight.current = true;
      void bridge.reconnectInternet()
        .then((next) => {
          if (generation !== updateGeneration.current) return;
          updateStatus(next);
          if (next.status === "ready") {
            recoveryAttempt.current = 0;
            setError("");
          } else if (needsRecovery(next)) {
            recoveryAttempt.current = Math.min(recoveryAttempt.current + 1, 3);
          }
        })
        .catch(() => {
          if (generation === updateGeneration.current) recoveryAttempt.current = Math.min(recoveryAttempt.current + 1, 3);
        })
        .finally(() => {
          recoveryInFlight.current = false;
          scheduleRecovery(recoveryDelay());
        });
    }, delay);
  }

  useEffect(() => {
    let alive = true;
    async function read() {
      if (!bridge || actionInFlight.current) return;
      const generation = updateGeneration.current;
      try {
        const value = await bridge.readDevices();
        if (alive && generation === updateGeneration.current) updateState(value);
      } catch {
        if (alive && generation === updateGeneration.current) setError(zh ? "连接状态读取失败，请刷新。" : "Could not read connection status. Refresh to try again.");
      }
    }
    const onVisibilityChange = () => { if (document.visibilityState === "visible") void read(); };
    void read();
    const timer = window.setInterval(() => { void read(); }, 3000);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      alive = false;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [bridge, zh]);
  useEffect(() => {
    if (!bridge) return;
    if (!needsRecovery(latestConnection.current)) {
      recoveryAttempt.current = 0;
      clearRecoveryTimer();
      return;
    }
    scheduleRecovery(connection === "error" && recoveryAttempt.current === 0 ? 0 : recoveryDelay());
    return clearRecoveryTimer;
  }, [bridge, connection, connectionReplaced, remoteEnabled]);
  useEffect(() => () => { updateGeneration.current++; clearRecoveryTimer(); }, []);
  useEffect(() => { if (!pairing) return; const timer = window.setInterval(() => setClock(Date.now()), 1000); return () => window.clearInterval(timer); }, [pairing]);
  const expiresIn = pairing ? Math.max(0, Math.ceil((Date.parse(pairing.expiresAt) - clock) / 1000)) : 0;
  useEffect(() => { if (pairing && (expiresIn === 0 || !remoteEnabled)) setPairing(null); }, [pairing, expiresIn, remoteEnabled]);
  if (!bridge || state?.unavailable) return null;
  async function run(operation: () => Promise<void>) {
    if (actionInFlight.current) return;
    actionInFlight.current = true;
    updateGeneration.current++;
    clearRecoveryTimer();
    setBusy(true); setError("");
    try { await operation(); }
    catch (err) {
      const code = typeof err === "object" && err !== null && "code" in err ? String((err as { code?: unknown }).code ?? "") : "";
      if (code === "link_standalone_unavailable") {
        setError(zh ? "请安装 OPL Fleet Bridge 后重试。" : "Install OPL Fleet Bridge, then try again.");
      } else {
        setError(zh ? "操作未完成。请查看连接状态后重试。" : "Could not complete the action. Check the connection status and try again.");
      }
      await refresh().catch(() => {});
    } finally {
      actionInFlight.current = false;
      setBusy(false);
      scheduleRecovery(recoveryDelay());
    }
  }
  const standaloneActive = state?.hostMode === "standalone";
  const isAndroidHost = typeof window !== "undefined" && (
    Boolean((window as Window & { __OPL_ANDROID_HOST__?: boolean }).__OPL_ANDROID_HOST__) ||
    (typeof navigator !== "undefined" && /OPLAndroidHost\//i.test(navigator.userAgent))
  );
  const showBackgroundControls = Boolean(!dockerWebui && !isAndroidHost && state && (standaloneActive || state.standaloneAvailable || bridge.setBackgroundService));
  const statusText = connectionReplaced
    ? (zh ? "当前设备连接已被替换" : "This device’s connection was replaced")
    : connection
    ? ({ disabled: zh ? "跨设备访问已关闭" : "Remote access is off", account_required: zh ? "请先登录 OPL Cloud 账号" : "Sign in to your OPL Cloud account", connecting: zh ? "正在连接" : "Connecting", reconnecting: zh ? "正在自动恢复" : "Automatically recovering", ready: zh ? "跨设备访问已就绪" : "Remote access is ready", error: zh ? "正在自动恢复" : "Automatically recovering" })[connection]
    : (zh ? "正在读取连接状态" : "Reading connection status");
  const primaryDetail = dockerWebui
    ? (zh ? "登录同一个 OPL Cloud 账号，即可在手机、平板或网页版 OPL Link 中连接当前云端工作区。" : "Sign in to the same OPL Cloud account to connect to this cloud workspace from OPL Link across phone, tablet, or Web.")
    : standaloneActive
      ? (zh ? "登录同一个 OPL Cloud 账号，即可在手机、平板或网页版 OPL Link 中连接这台设备。当前由独立后台托管，退出 OPL App 后仍可保持在线。" : "Sign in to the same OPL Cloud account to connect to this device in OPL Link across phone, tablet, or Web. Managed by the standalone background host so remote access stays online after OPL App closes.")
      : (zh ? "登录同一个 OPL Cloud 账号，即可在手机、平板或网页版 OPL Link 中连接这台设备。设备需保持联网并运行 OPL App。" : "Sign in to the same OPL Cloud account to connect to this device in OPL Link across phone, tablet, or Web. Keep this device online with OPL App running.");
  const fleetBridge = state?.fleetBridge;
  const showFleetBridge = Boolean(!dockerWebui && !isAndroidHost && fleetBridge && (fleetBridge.installed || state?.desktopLinkManaged));
  const fleetBridgeStatus = !fleetBridge?.installed
    ? (zh ? "舰桥未安装" : "Fleet Bridge is missing")
    : !fleetBridge.fleetLinkEnabled
      ? (zh ? "跨设备远控插件已关闭" : "Remote access plugin is off")
      : !fleetBridge.running
        ? (zh ? "舰桥已退出" : "Fleet Bridge is stopped")
        : (zh ? "舰桥运行中" : "Fleet Bridge is running");
  return <><SettingsGroup title="OPL Link">
    {isAndroidHost ? (
      <p className="settings-inline-note">
        {zh
          ? "当前由 Android 宿主顶部「跨设备远控」面板统一管理配对二维码、设备上线与连接开关；以下保留可远程访问的工具与审批策略。"
          : "Pairing QR, online status, and remote access toggles are managed in the Android host control sheet above; remote AI harnesses and approval policy remain available below."}
      </p>
    ) : <>
    <SettingRow label={zh ? "在手机、平板或网页上继续（OPL Link）" : "Continue on phone, tablet, or Web (OPL Link)"} detail={showFleetBridge && !standaloneActive ? (zh ? "通过 OPL Fleet Bridge 开启此设备的跨设备远控。" : "Start remote access for this device with OPL Fleet Bridge.") : primaryDetail}>
      {remoteEnabled ? <button className="settings-action-button" type="button" disabled={busy} onClick={() => void run(async () => {
        setPairing(null);
        if (bridge.disableInternet) {
          updateStatus(await bridge.disableInternet());
          return;
        }
        const receipt = await studio?.executeAction?.({ actionId: "link_disable_internet", mode: "execute", dryRun: false, payload: { confirmed: true } });
        const next = await bridge.readDevices();
        updateState(next);
        if (receipt?.status !== "executed" || next.internet?.status !== "disabled") throw new Error("Remote access could not be turned off");
      })}>{zh ? "关闭跨设备访问" : "Turn off remote access"}</button> :
        <button className="settings-action-button" type="button" disabled={busy || !connection || (showFleetBridge && !standaloneActive)} onClick={() => void run(async () => {
          updateStatus(await bridge.enableInternet());
        })}><Smartphone size={14} aria-hidden="true" />{zh ? "开启跨设备访问" : "Enable remote access"}</button>}
    </SettingRow>
    <SettingRow label={zh ? "连接状态" : "Connection status"} detail={standaloneActive && state?.account?.signedIn && state.account.email ? (zh ? `已绑定账号：${state.account.email}` : `Account: ${state.account.email}`) : undefined}>
      <span
        className="settings-status"
        data-tone={connectionReplaced || connection === "account_required" || connection === "error" ? "attention" : connection === "ready" ? "ready" : "neutral"}
        role="status"
        aria-live="polite"
      ><span aria-hidden="true" />{statusText}</span>
      {connection === "account_required" && onOpenAccount ? <button className="settings-inline-command" type="button" onClick={onOpenAccount}>{zh ? "打开 OPL Cloud 账号" : "Open OPL Cloud account"}</button> : null}
      {(connectionReplaced || needsRecovery(state?.internet)) ? <button className="settings-action-button" type="button" disabled={busy} onClick={() => void run(async () => { recoveryAttempt.current = 0; updateStatus(await bridge.reconnectInternet()); })}><RefreshCw size={13} aria-hidden="true" />{zh ? "立即重连" : "Reconnect now"}</button> : null}
    </SettingRow>
    {showFleetBridge ? <SettingRow label="OPL Fleet Bridge">
      <span className="settings-status" role="status">{fleetBridgeStatus}</span>
      {fleetBridge?.installed && bridge.openMenuBar ? <button className="settings-action-button" type="button" disabled={busy} onClick={() => void run(async () => { await bridge.openMenuBar!(); await refresh(); })}>{zh ? "打开舰桥面板" : "Open Fleet Bridge"}</button> : null}
      {bridge.setBackgroundService && (!standaloneActive || !fleetBridge?.fleetLinkEnabled) ? <button className="settings-action-button" type="button" disabled={busy} onClick={() => void run(async () => { updateState(await bridge.setBackgroundService!({ enabled: true })); })}>{fleetBridge?.installed ? (zh ? "启用跨设备远控" : "Start remote access") : (zh ? "安装舰桥" : "Install Fleet Bridge")}</button> : null}
      {standaloneActive && fleetBridge?.fleetLinkEnabled && bridge.setBackgroundService ? <button className="settings-action-button" type="button" disabled={busy} onClick={() => void run(async () => { updateState(await bridge.setBackgroundService!({ enabled: false })); })}>{zh ? "停用远控插件" : "Disable remote access plugin"}</button> : null}
    </SettingRow> : null}
    {showBackgroundControls && !showFleetBridge ? <SettingRow label={zh ? "退出 OPL App 后保持跨设备远控在线" : "Keep remote access online after closing OPL App"} detail={zh ? "开启后由右上角 OPL Link 统一承接状态栏入口（不会出现两个图标），关闭 OPL App 后仍可远程使用本机对话与可用工具。" : "Let the background host and OPL Link menu bar manage remote access with one shared status bar icon even after closing OPL App."}>
      <Switch label={zh ? "退出 OPL App 后保持跨设备远控在线" : "Keep remote access online after closing OPL App"} checked={standaloneActive} disabled={busy || !bridge.setBackgroundService} onChange={next => {
        if (!bridge.setBackgroundService) return;
        void run(async () => { updateState(await bridge.setBackgroundService!({ enabled: next })); });
      }} />
    </SettingRow> : null}
    {!dockerWebui && !showFleetBridge && standaloneActive && (bridge.setPreferences || (bridge.openMenuBar && (state?.menuBar?.installed || state?.menuBar?.active))) ? <SettingRow label={zh ? "右上角状态栏协同" : "Menu bar icon cooperation"} detail={state?.menuBar?.active ? (zh ? "已与 OPL Link 合并为单个右上角状态栏图标；关闭共用或隐藏菜单栏时将自动恢复 OPL 托盘。" : "Sharing one status bar icon with OPL Link; OPL App tray restores automatically if hidden or stopped.") : (zh ? "打开原生菜单栏助手，可直接切换开关、弹出扫码与快捷操控 OPL App。" : "Open the native menu bar assistant to toggle access, show pairing QR, or control OPL App.")}>
      <span className="runtime-setting-control">
        {bridge.setPreferences ? <Switch label={zh ? "共用单个状态栏图标" : "Single shared menu bar icon"} checked={state?.menuBar?.singleIconCooperation ?? true} disabled={busy} onChange={next => {
          void run(async () => {
            await bridge.setPreferences!({ singleIconCooperation: next });
            await refresh();
          });
        }} /> : null}
        {bridge.openMenuBar && (state?.menuBar?.installed || state?.menuBar?.active) ? <button className="settings-action-button" type="button" disabled={busy} onClick={() => void run(async () => { await bridge.openMenuBar!(); await refresh(); })}>{zh ? "打开菜单栏面板" : "Open menu bar"}</button> : null}
      </span>
    </SettingRow> : null}
    {remoteEnabled && connection === "ready" ? <SettingRow label={zh ? "备用连接方式" : "Fallback connection"}>
      <button className="settings-action-button" type="button" disabled={busy} onClick={() => void run(async () => { const value = await bridge.createPairing(); setClock(Date.now()); setPairing(value); })}>{zh ? "生成连接码" : "Create pairing code"}</button>
    </SettingRow> : null}
    {remoteEnabled && pairing && expiresIn > 0 ? <div className="opl-link-pairing" style={{ display: "grid", justifyItems: "start", gap: 12, padding: "12px 0 20px" }}>
      <div style={{ background: "white", padding: 16, borderRadius: 12 }}><QRCodeSVG value={pairing.pairingURL} size={184} title={zh ? "用 OPL Link 扫描连接码" : "Scan in OPL Link"} /></div>
      <p className="settings-inline-note">{zh ? `在 OPL Link 中扫描，一次有效，${expiresIn} 秒后过期。` : `Scan in OPL Link. Single use; expires in ${expiresIn} seconds.`}</p>
      {pairing.hostFingerprint ? <p className="settings-inline-note">{zh ? "核对此设备的指纹：" : "Verify this device’s fingerprint: "}<code>{pairing.hostFingerprint}</code></p> : null}
      <div className="settings-row-actions">
        <button className="settings-inline-command" type="button" onClick={() => { void navigator.clipboard.writeText(pairing.pairingURL).catch(() => setError(zh ? "复制失败，请直接扫码。" : "Could not copy. Scan the code instead.")); }}>{zh ? "复制连接链接" : "Copy pairing link"}</button>
        <button className="settings-action-button" type="button" disabled={busy} onClick={() => void run(async () => { const value = await bridge.createPairing(); setClock(Date.now()); setPairing(value); })}><RefreshCw size={13} aria-hidden="true" />{zh ? "刷新二维码" : "Refresh QR"}</button>
        <button className="settings-action-button" type="button" onClick={() => setPairing(null)}>{zh ? "收起" : "Close"}</button>
      </div>
    </div> : null}
    </>}
    <SettingRow label={zh ? "已授权远程设备" : "Authorized remote devices"}>
      <button className="settings-action-button" type="button" disabled={busy} onClick={() => void run(refresh)}><RefreshCw size={13} aria-hidden="true" />{zh ? "刷新" : "Refresh"}</button>
    </SettingRow>
    {state?.devices.map(device => <SettingRow key={device.id} label={device.name} detail={`${zh ? "上次连接：" : "Last connected: "}${new Date(device.lastSeenAt).toLocaleString(zh ? "zh-CN" : "en-US")}`}>
      {typeof device.connected === "boolean" ? (
        <span className="settings-status" data-tone={device.connected ? "ready" : "neutral"} role="status">
          <span aria-hidden="true" />{device.connected ? (zh ? "在线" : "Online") : (zh ? "离线" : "Offline")}
        </span>
      ) : null}
      <button className="settings-action-button" type="button" disabled={busy} onClick={() => void run(async () => { await bridge!.revokeDevice({ id: device.id }); await refresh(); })}><X size={13} aria-hidden="true" />{zh ? "断开设备" : "Disconnect"}</button>
    </SettingRow>)}
    {state && !state.devices.length ? <p className="settings-inline-note">{zh ? "尚未连接远程客户端。" : "No companion clients connected."}</p> : null}
    {error ? <p className="settings-inline-note" role="alert">{error}</p> : null}
    <a className="settings-support-link" target="_blank" rel="noreferrer" href="https://github.com/gaofeng21cn/opl-studio/blob/main/docs/opl-link.md">{zh ? "连接指南" : "Connection guide"}</a>
  </SettingsGroup>
  {(standaloneActive || state?.hostMode === "embedded") && (state?.harnesses?.length || bridge.setPreferences) ? (() => {
    const visibleHarnesses = state?.harnesses?.length ? displayLinkHarnesses(state.harnesses, zh, dockerWebui) : [];
    if (dockerWebui && !visibleHarnesses.length && !bridge.setPreferences) return null;
    return <SettingsGroup title={zh ? "可远程访问的工具" : "Remote AI harnesses"}>
    {visibleHarnesses.map(row => <SettingRow key={row.key} label={row.title} detail={row.detail}>
      <Switch label={row.title} checked={row.enabled} disabled={busy || !bridge.setHarnesses} onChange={enabled => {
        if (!bridge.setHarnesses) return;
        const toggleIds = new Set(row.harnessIDs);
        const current = state.harnesses ?? [];
        const nextIds = current
          .filter(entry => toggleIds.has(entry.id) ? enabled : entry.enabled !== false)
          .map(entry => entry.id);
        void run(async () => {
          await bridge.setHarnesses!({ harnesses: nextIds });
          await refresh();
        });
      }} />
    </SettingRow>)}
    {bridge.setPreferences ? <SettingRow
      label={zh ? "远程执行审批策略" : "Remote approval policy"}
      detail={zh ? "控制来自手机、平板或网页端 OPL Link 的命令和文件修改是否需要人工逐条审批。" : "Control whether commands and file changes from remote OPL Link clients run automatically or require manual approval."}
    >
      <select
        className="setting-select"
        aria-label={zh ? "远程执行审批策略" : "Remote approval policy"}
        value={state?.approvalMode === "manual" ? "manual" : "auto"}
        disabled={busy}
        onChange={event => {
          const nextMode = event.currentTarget.value === "manual" ? "manual" : "auto";
          void run(async () => {
            await bridge.setPreferences!({ approvalMode: nextMode });
            await refresh();
          });
        }}
      >
        <option value="auto">{zh ? "自动执行（默认）" : "Auto-approve (Default)"}</option>
        <option value="manual">{zh ? "OPL Link 确认" : "Require OPL Link confirmation"}</option>
      </select>
    </SettingRow> : null}
  </SettingsGroup>; })() : null}
  </>;
}
