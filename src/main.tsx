import { AppWebEntry } from "@deepseek-ai/dsh-client-web";
import type { OplStudioSurface } from "@gaofeng21cn/opl-host-contracts";
import { installWebTransport } from "./bridge/webTransport";
import { bootDesktopDshClient } from "./composition/dshClientModuleRuntime";

declare global {
  interface Window { oplStudio?: OplStudioSurface; }
}

const desktopTransportInstalled = Boolean(window.oplStudio);
document.documentElement.dataset.oplHost = desktopTransportInstalled ? "desktop" : "web";
if (!desktopTransportInstalled && window.location.protocol !== "file:") installWebTransport();
const rootElement = document.getElementById("root");
if (!rootElement) throw new Error("missing #root renderer mount");
if (desktopTransportInstalled || window.location.protocol === "file:") {
  type RuntimeSetupParams = { stage?: string; status?: string; elapsedSeconds?: number };
  const STAGE_LABELS: Record<string, string> = {
    checking_host: "正在检查运行环境…",
    enabling_wsl: "正在启用 Windows WSL2 子系统…",
    installing_owned_distribution: "正在安装并注册 OPL-Linux 环境…",
    initializing_guest: "正在初始化 Linux 运行环境与依赖组件…",
    starting_guest_host: "正在启动本地运行环境…",
    updating_guest_runtime: "正在更新本地运行时组件…",
    validating_routes: "正在校验系统接口与路由…",
    preparing_framework: "正在准备 One Person Lab 核心服务…",
    checking_components: "正在检查应用扩展与工作台组件…",
    ready: "正在连接本地工作台…"
  };
  const HEAVY_SETUP_STAGES = new Set([
    "enabling_wsl",
    "installing_owned_distribution",
    "initializing_guest",
    "updating_guest_runtime"
  ]);
  const setupBridge = (window as {
    oplStudio?: { subscribeEvents?: (listener: (ev: { method?: string; params?: RuntimeSetupParams }) => void) => unknown };
  }).oplStudio;
  let setupMounted = false;
  let bootFinished = false;
  let setupWrap: HTMLDivElement | null = null;
  let setupStageEl: HTMLParagraphElement | null = null;
  let setupElapsedEl: HTMLParagraphElement | null = null;
  let setupNoteEl: HTMLParagraphElement | null = null;
  let latestSetup: RuntimeSetupParams | null = null;
  const formatElapsed = (sec?: number) => {
    if (typeof sec !== "number" || !Number.isFinite(sec) || sec <= 0) return "";
    const whole = Math.floor(sec);
    const min = Math.floor(whole / 60);
    const rem = whole % 60;
    return min > 0 ? `已用时 ${min} 分 ${rem} 秒` : `已用时 ${rem} 秒`;
  };
  const ensureSetupUi = () => {
    if (bootFinished || setupMounted) return;
    setupMounted = true;
    const isDark = window.matchMedia?.("(prefers-color-scheme: dark)")?.matches ?? false;
    const textColor = isDark ? "#f4f4f5" : "#111827";
    const mutedColor = isDark ? "#a1a1aa" : "#4b5563";
    const cardBg = isDark ? "#18181b" : "#ffffff";
    const borderColor = isDark ? "#27272a" : "#e5e7eb";
    const trackColor = isDark ? "#27272a" : "#e5e7eb";
    const spinnerAccent = isDark ? "#e4e4e7" : "#111827";
    const wrap = document.createElement("div");
    wrap.dataset.oplPrebootSetup = "true";
    wrap.style.cssText = `min-height:100vh;display:flex;align-items:center;justify-content:center;padding:24px;font-family:system-ui,-apple-system,"Segoe UI",sans-serif;color:${textColor};`;
    const card = document.createElement("div");
    card.style.cssText = `width:100%;max-width:440px;padding:28px 24px;border-radius:14px;border:1px solid ${borderColor};background:${cardBg};box-shadow:0 8px 24px rgba(0,0,0,${isDark ? "0.35" : "0.06"});`;
    const header = document.createElement("div");
    header.style.cssText = "display:flex;align-items:center;gap:12px;margin-bottom:14px;";
    const spinner = document.createElement("div");
    spinner.style.cssText = `width:18px;height:18px;border-radius:999px;border:2px solid ${trackColor};border-top-color:${spinnerAccent};animation:oplSpin 0.8s linear infinite;flex:0 0 auto;`;
    if (!document.getElementById("opl-preboot-spin-style")) {
      const style = document.createElement("style");
      style.id = "opl-preboot-spin-style";
      style.textContent = "@keyframes oplSpin{to{transform:rotate(360deg)}}";
      document.head.appendChild(style);
    }
    const title = document.createElement("h2");
    title.style.cssText = "margin:0;font-size:16px;font-weight:600;";
    title.textContent = "One Person Lab";
    header.append(spinner, title);
    const stageEl = document.createElement("p");
    stageEl.style.cssText = `margin:0 0 8px;font-size:14px;font-weight:500;color:${textColor};`;
    const elapsedEl = document.createElement("p");
    elapsedEl.style.cssText = `margin:0 0 8px;font-size:12px;color:${mutedColor};`;
    const noteEl = document.createElement("p");
    noteEl.style.cssText = `margin:0;font-size:12px;line-height:1.5;color:${mutedColor};`;
    noteEl.textContent = "正在连接本地工作台，通常只需数秒…";
    card.append(header, stageEl, elapsedEl, noteEl);
    wrap.appendChild(card);
    rootElement.textContent = "";
    rootElement.appendChild(wrap);
    setupWrap = wrap;
    setupStageEl = stageEl;
    setupElapsedEl = elapsedEl;
    setupNoteEl = noteEl;
  };
  const renderSetupUi = (params?: RuntimeSetupParams | null) => {
    if (bootFinished) return;
    if (params) latestSetup = params;
    ensureSetupUi();
    if (!setupStageEl || !setupElapsedEl || !setupNoteEl) return;
    const stageKey = typeof latestSetup?.stage === "string" ? latestSetup.stage : "";
    setupStageEl.textContent = STAGE_LABELS[stageKey] ?? (stageKey ? `正在初始化环境 (${stageKey})…` : "正在准备本地运行环境…");
    setupNoteEl.textContent = HEAVY_SETUP_STAGES.has(stageKey)
      ? "首次安装系统依赖与运行时可能需要数分钟，请勿关闭窗口。"
      : "正在连接本地工作台，通常只需数秒…";
    const elapsedText = formatElapsed(latestSetup?.elapsedSeconds);
    setupElapsedEl.textContent = elapsedText;
    setupElapsedEl.style.display = elapsedText ? "block" : "none";
  };
  const delayTimer = window.setTimeout(() => {
    if (!bootFinished) renderSetupUi(latestSetup);
  }, 350);
  const maybeUnsub = setupBridge?.subscribeEvents?.((event) => {
    if (bootFinished || event?.method !== "desktop/runtime-setup" || !event.params) return;
    latestSetup = event.params;
    if (event.params.status === "running") {
      renderSetupUi(event.params);
    } else if (event.params.status === "completed") {
      cleanupSetupUi();
    }
  });
  const cleanupSetupUi = () => {
    if (bootFinished) return;
    bootFinished = true;
    window.clearTimeout(delayTimer);
    if (typeof maybeUnsub === "function") maybeUnsub();
    setupWrap?.remove();
    setupWrap = null;
  };
  void bootDesktopDshClient(rootElement)
    .then(() => {
      cleanupSetupUi();
    })
    .catch(error => {
      cleanupSetupUi();
      console.error(error);
    const message = `OPL client boot failed: ${String(error?.message ?? error)}`;
    const bridge = (window as { oplStudio?: { reloadRenderer?: () => unknown; retryDesktopHost?: () => Promise<unknown>; checkNativeAppUpdate?: () => Promise<any>; applyNativeAppUpdate?: () => Promise<any>; restartNativeApp?: () => Promise<unknown> } }).oplStudio;
    const hasNativeRecovery = typeof bridge?.reloadRenderer === "function"
      || typeof bridge?.retryDesktopHost === "function"
      || typeof bridge?.checkNativeAppUpdate === "function";
    if (!hasNativeRecovery) {
      rootElement.textContent = message;
      return;
    }
    rootElement.textContent = "";
    const wrap = document.createElement("div");
    wrap.style.cssText = "max-width:560px;margin:48px auto;padding:24px;font-family:system-ui,sans-serif;line-height:1.5;color:#111827;";
    const heading = document.createElement("h2");
    heading.style.cssText = "margin:0 0 8px;font-size:16px;font-weight:600;";
    heading.textContent = "One Person Lab";
    const summary = document.createElement("p");
    summary.style.cssText = "margin:0 0 16px;font-size:14px;color:#4b5563;white-space:pre-wrap;word-break:break-word;";
    summary.textContent = message;
    const actions = document.createElement("div");
    actions.style.cssText = "display:flex;gap:8px;flex-wrap:wrap;align-items:center;";
    const statusNote = document.createElement("p");
    statusNote.style.cssText = "margin:12px 0 0;font-size:13px;color:#374151;";
    const makeBtn = (label: string, primary = false) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.textContent = label;
      btn.style.cssText = primary
        ? "padding:8px 14px;border-radius:8px;border:none;background:#111827;color:#fff;font-size:13px;cursor:pointer;"
        : "padding:8px 14px;border-radius:8px;border:1px solid #d1d5db;background:#fff;color:#111827;font-size:13px;cursor:pointer;";
      return btn;
    };
    const retryBtn = makeBtn("Retry / 重试连接", true);
    retryBtn.onclick = async () => {
      retryBtn.disabled = true;
      statusNote.textContent = "Retrying startup...";
      try {
        if (typeof bridge?.retryDesktopHost === "function") await bridge.retryDesktopHost();
        if (typeof bridge?.reloadRenderer === "function") bridge.reloadRenderer();
        else location.reload();
      } catch (retryErr) {
        retryBtn.disabled = false;
        statusNote.textContent = String((retryErr as Error)?.message ?? retryErr);
      }
    };
    actions.appendChild(retryBtn);
    if (typeof bridge?.checkNativeAppUpdate === "function") {
      const updateBtn = makeBtn("Check for Updates / 检查更新");
      updateBtn.onclick = async () => {
        updateBtn.disabled = true;
        statusNote.textContent = "Checking for updates...";
        try {
          const checked = await bridge.checkNativeAppUpdate?.();
          if (checked?.state === "available" && typeof bridge?.applyNativeAppUpdate === "function") {
            statusNote.textContent = `Downloading update ${checked.availableVersion ?? ""}...`;
            const applied = await bridge.applyNativeAppUpdate();
            if (applied?.state === "downloaded" && typeof bridge?.restartNativeApp === "function") {
              statusNote.textContent = "Update ready. Restarting...";
              await bridge.restartNativeApp();
              return;
            }
          }
          statusNote.textContent = checked?.state === "downloaded"
            ? "Update downloaded. Click Restart to install."
            : `Update status: ${String(checked?.state ?? "unknown")}`;
        } catch (updErr) {
          statusNote.textContent = String((updErr as Error)?.message ?? updErr);
        } finally {
          updateBtn.disabled = false;
        }
      };
      actions.appendChild(updateBtn);
    }
    wrap.append(heading, summary, actions, statusNote);
    rootElement.appendChild(wrap);
  });
} else {
  void new AppWebEntry(rootElement).run();
}
