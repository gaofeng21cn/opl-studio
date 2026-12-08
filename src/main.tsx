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
  void bootDesktopDshClient(rootElement).catch(error => {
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
