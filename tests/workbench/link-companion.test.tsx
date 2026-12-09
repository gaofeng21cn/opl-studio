import React, { act } from "react";
let createRoot: typeof import("react-dom/client").createRoot;
import { afterEach, beforeEach, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { LinkCompanionSection } from "../../plugins/core/opl-studio-client/src/client/workbench/settings/LinkCompanionSection";
import type { LinkDeviceReadback, LinkInternetStatus } from "../../packages/host-contracts/src/platform-events";

let browser: Window;
let root: ReturnType<typeof createRoot>;
let originalWindow: PropertyDescriptor | undefined;
let originalDocument: PropertyDescriptor | undefined;
let originalActEnvironment: PropertyDescriptor | undefined;

beforeEach(async () => {
  browser = new Window({ url: "http://localhost/" });
  originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  originalDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
  originalActEnvironment = Object.getOwnPropertyDescriptor(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  Object.defineProperty(globalThis, "window", { configurable: true, writable: true, value: browser });
  Object.defineProperty(globalThis, "document", { configurable: true, writable: true, value: browser.document });
  Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, writable: true, value: true });
  ({ createRoot } = await import("react-dom/client"));
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  browser.close();
  if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
  else Reflect.deleteProperty(globalThis, "window");
  if (originalDocument) Object.defineProperty(globalThis, "document", originalDocument);
  else Reflect.deleteProperty(globalThis, "document");
  if (originalActEnvironment) Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", originalActEnvironment);
  else Reflect.deleteProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT");
});

test("automatically recovers an interrupted Link connection without requiring Reconnect", async () => {
  let reconnects = 0;
  const readback = {
    schema: "opl_link_studio_wire.v2" as const,
    host: { id: "host-1", name: "Test Mac" },
    devices: [],
    internet: { status: "error" as const, reasonCode: "carrier_closed" }
  };
  const bridge = {
    readDevices: async () => readback,
    enableInternet: async () => ({ status: "ready" as const }),
    disableInternet: async () => ({ status: "disabled" as const, enabled: false }),
    reconnectInternet: async () => { reconnects += 1; return { status: "ready" as const }; },
    createPairing: async () => { throw new Error("not used"); },
    revokeDevice: async () => ({ id: "", revoked: true })
  };
  (browser as any).oplStudio = { linkCompanion: bridge };
  await act(async () => root.render(<LinkCompanionSection locale="zh" />));
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)); });
  expect(reconnects).toBe(1);
  expect(document.body.textContent).toContain("跨设备访问已就绪");
  expect(document.body.textContent).not.toContain("连接需要处理");
});

function button(label: string) {
  const element = [...document.querySelectorAll("button")].find(candidate => candidate.textContent === label);
  if (!element) throw new Error(`Missing button: ${label}`);
  return element;
}

test("shows replacement and allows manual reconnect without competing for the Host identity", async () => {
  const internet: LinkInternetStatus = { status: "error", enabled: true, reasonCode: "CONNECTION_REPLACED" };
  let reconnects = 0;
  (browser as any).oplStudio = { linkCompanion: {
    readDevices: async () => ({ schema: "opl_link_studio_wire.v2", devices: [], internet }),
    reconnectInternet: async () => { reconnects++; return { status: "ready", enabled: true }; }
  } };
  await act(async () => root.render(<LinkCompanionSection locale="zh" />));
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)); });
  expect(document.body.textContent).toContain("当前设备连接已被替换");
  expect(reconnects).toBe(0);
  await act(async () => button("立即重连").click());
  expect(reconnects).toBe(1);
  expect(document.body.textContent).toContain("跨设备访问已就绪");
});

test("allows explicit opt-out and clears the backup QR code", async () => {
  let internet: LinkInternetStatus = { status: "ready", enabled: true };
  const bridge = {
    readDevices: async () => ({ schema: "opl_link_studio_wire.v2", devices: [], internet }),
    enableInternet: async () => internet = { status: "ready", enabled: true },
    disableInternet: async () => internet = { status: "disabled", enabled: false },
    reconnectInternet: async () => internet,
    createPairing: async () => ({
      schema: "opl_link_studio_wire.v2",
      code: "test-pairing",
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      pairingURL: "opllink://pair?code=test-pairing"
    })
  };
  (browser as any).oplStudio = { linkCompanion: bridge };
  await act(async () => root.render(<LinkCompanionSection locale="zh" />));
  expect(document.body.textContent).toContain("登录同一个 OPL Cloud 账号");
  await act(async () => button("生成连接码").click());
  expect(document.querySelector(".opl-link-pairing")).not.toBeNull();
  await act(async () => button("关闭跨设备访问").click());
  expect(internet.enabled).toBe(false);
  expect(document.body.textContent).toContain("跨设备访问已关闭");
  expect(document.querySelector(".opl-link-pairing")).toBeNull();
  await act(async () => button("开启跨设备访问").click());
  expect(internet.enabled).toBe(true);
  expect(document.body.textContent).toContain("跨设备访问已就绪");
});

test("turns off phone access through the action channel on an older desktop preload", async () => {
  let internet: LinkInternetStatus = { status: "ready", enabled: true };
  const requests: unknown[] = [];
  (browser as any).oplStudio = {
    linkCompanion: { readDevices: async () => ({ schema: "opl_link_studio_wire.v2", devices: [], internet }) },
    executeAction: async (request: unknown) => {
      requests.push(request);
      internet = { status: "disabled", enabled: false };
      return { status: "executed" };
    }
  };
  await act(async () => root.render(<LinkCompanionSection locale="zh" />));
  await act(async () => button("关闭跨设备访问").click());
  expect(requests).toEqual([{ actionId: "link_disable_internet", mode: "execute", dryRun: false, payload: { confirmed: true } }]);
  expect(document.body.textContent).toContain("跨设备访问已关闭");
  expect(document.querySelector('[role="alert"]')).toBeNull();
});

test("keeps explicit opt-out after an earlier recovery and status read complete", async () => {
  const active: LinkDeviceReadback = {
    schema: "opl_link_studio_wire.v2", devices: [],
    internet: { status: "error", enabled: true }
  };
  const disabled: LinkInternetStatus = { status: "disabled", enabled: false };
  const staleRead = Promise.withResolvers<LinkDeviceReadback>();
  const recovery = Promise.withResolvers<LinkInternetStatus>();
  const reconnectStarted = Promise.withResolvers<void>();
  let reads = 0;
  let reconnects = 0;
  const bridge = {
    readDevices: async () => ++reads === 1 ? active : staleRead.promise,
    disableInternet: async () => disabled,
    reconnectInternet: () => {
      reconnects++;
      reconnectStarted.resolve();
      return recovery.promise;
    }
  };
  (browser as any).oplStudio = { linkCompanion: bridge };
  await act(async () => root.render(<LinkCompanionSection locale="zh" />));
  await act(async () => reconnectStarted.promise);
  await act(async () => { browser.document.dispatchEvent(new browser.Event("visibilitychange")); });
  expect(reads).toBe(2);
  await act(async () => button("关闭跨设备访问").click());
  await act(async () => {
    staleRead.resolve(active);
    recovery.resolve({ status: "ready", enabled: true });
  });
  expect(reconnects).toBe(1);
  expect(document.body.textContent).toContain("跨设备访问已关闭");
  expect(button("开启跨设备访问").disabled).toBe(false);
});

test("supports standalone background daemon controls, menu bar cooperation, and per-harness toggles", async () => {
  let hostMode: "embedded" | "standalone" = "embedded";
  let singleIcon = true;
  let launchedMenuBar = 0;
  let enabledHarnesses = new Set(["codex", "antigravity-cli", "antigravity-desktop"]);
  const readback = (): LinkDeviceReadback => ({
    schema: "opl_link_studio_wire.v2",
    host: { id: "mac", name: "Mac mini" },
    internet: { status: "ready", enabled: true },
    devices: [],
    hostMode,
    standaloneAvailable: true,
    menuBar: { installed: true, active: hostMode === "standalone", singleIconCooperation: singleIcon },
    account: { signedIn: true, email: "dev@medopl.com" },
    harnesses: hostMode === "standalone" ? [
      { id: "codex", kind: "codex", name: "Codex", mode: "readwrite", online: enabledHarnesses.has("codex"), enabled: enabledHarnesses.has("codex") },
      { id: "antigravity-cli", kind: "antigravity", name: "Antigravity", mode: "readwrite", online: enabledHarnesses.has("antigravity-cli"), enabled: enabledHarnesses.has("antigravity-cli") },
      { id: "antigravity-desktop", kind: "antigravity", name: "Antigravity", mode: "readonly", online: enabledHarnesses.has("antigravity-desktop"), enabled: enabledHarnesses.has("antigravity-desktop") }
    ] : []
  });
  const bridge = {
    readDevices: async () => readback(),
    enableInternet: async () => ({ status: "ready" as const, enabled: true }),
    disableInternet: async () => ({ status: "disabled" as const, enabled: false }),
    reconnectInternet: async () => ({ status: "ready" as const, enabled: true }),
    createPairing: async () => ({ schema: "opl_link_studio_wire.v2" as const, code: "c", expiresAt: new Date(Date.now() + 60_000).toISOString(), pairingURL: "opllink://pair?code=c" }),
    revokeDevice: async () => ({ id: "", revoked: true }),
    setBackgroundService: async ({ enabled }: { enabled: boolean }) => { hostMode = enabled ? "standalone" : "embedded"; return readback(); },
    setPreferences: async ({ singleIconCooperation }: { singleIconCooperation?: boolean }) => {
      if (typeof singleIconCooperation === "boolean") singleIcon = singleIconCooperation;
      return { config: { singleIconCooperation: singleIcon } };
    },
    setHarnesses: async ({ harnesses }: { harnesses: string[] }) => {
      enabledHarnesses = new Set(harnesses);
      return { harnesses: readback().harnesses ?? [], enabledHarnesses: harnesses };
    },
    openMenuBar: async () => { launchedMenuBar += 1; return { launched: true }; }
  };
  (browser as any).oplStudio = { linkCompanion: bridge };
  await act(async () => root.render(<LinkCompanionSection locale="zh" />));
  const bgSwitch = () => document.querySelector<HTMLButtonElement>('[role="switch"][aria-label="退出 OPL App 后保持跨设备远控在线"]')!;
  expect(bgSwitch()).not.toBeNull();
  expect(bgSwitch().getAttribute("aria-checked")).toBe("false");
  await act(async () => bgSwitch().click());
  expect(hostMode).toBe("standalone");
  expect(document.body.textContent).toContain("dev@medopl.com");
  const agySwitches = document.querySelectorAll<HTMLButtonElement>('[role="switch"][aria-label="Antigravity"]');
  expect(agySwitches.length).toBe(1);

  await act(async () => agySwitches[0].click());
  expect(enabledHarnesses.has("antigravity-cli")).toBe(false);
  expect(enabledHarnesses.has("antigravity-desktop")).toBe(false);

  const iconSwitch = document.querySelector<HTMLButtonElement>('[role="switch"][aria-label="共用单个状态栏图标"]')!;
  await act(async () => iconSwitch.click());
  expect(singleIcon).toBe(false);

  await act(async () => button("打开菜单栏面板").click());
  expect(launchedMenuBar).toBe(1);
});

test("displays and toggles remote AI harnesses in embedded mode for Cloud and Android hosts", async () => {
  let enabledHarnesses = new Set(["codex", "antigravity-cli"]);
  const readback = (): LinkDeviceReadback => ({
    schema: "opl_link_studio_wire.v2",
    host: { id: "android-1", name: "Android Tablet" },
    internet: { status: "ready", enabled: true },
    devices: [],
    hostMode: "embedded",
    harnesses: [
      { id: "codex", kind: "codex", name: "Codex", mode: "readwrite", online: enabledHarnesses.has("codex"), enabled: enabledHarnesses.has("codex") },
      { id: "antigravity-cli", kind: "antigravity", name: "Antigravity", mode: "readwrite", online: enabledHarnesses.has("antigravity-cli"), enabled: enabledHarnesses.has("antigravity-cli") }
    ]
  });
  const bridge = {
    readDevices: async () => readback(),
    enableInternet: async () => ({ status: "ready" as const, enabled: true }),
    disableInternet: async () => ({ status: "disabled" as const, enabled: false }),
    reconnectInternet: async () => ({ status: "ready" as const, enabled: true }),
    createPairing: async () => ({ schema: "opl_link_studio_wire.v2" as const, code: "c", expiresAt: new Date(Date.now() + 60_000).toISOString(), pairingURL: "opllink://pair?code=c" }),
    revokeDevice: async () => ({ id: "", revoked: true }),
    setHarnesses: async ({ harnesses }: { harnesses: string[] }) => {
      enabledHarnesses = new Set(harnesses);
      return { harnesses: readback().harnesses ?? [], enabledHarnesses: harnesses };
    }
  };
  (browser as any).oplStudio = { linkCompanion: bridge };
  await act(async () => root.render(<LinkCompanionSection locale="zh" />));
  const codexSwitch = document.querySelector<HTMLButtonElement>('[role="switch"][aria-label="Codex"]');
  const agySwitch = document.querySelector<HTMLButtonElement>('[role="switch"][aria-label="Antigravity"]');
  expect(codexSwitch).not.toBeNull();
  expect(agySwitch).not.toBeNull();
  await act(async () => agySwitch!.click());
  expect(enabledHarnesses.has("antigravity-cli")).toBe(false);
  expect(enabledHarnesses.has("codex")).toBe(true);
});

test("supports pairing refresh/collapse, device online badges, approvalMode selection, and Android host suppression", async () => {
  let approvalMode: "auto" | "manual" = "auto";
  let pairCount = 0;
  const readback = (): LinkDeviceReadback => ({
    schema: "opl_link_studio_wire.v2",
    host: { id: "android-2", name: "Android Pad" },
    internet: { status: "ready", enabled: true },
    devices: [
      { id: "dev-1", name: "iPhone 16 Pro", createdAt: "2026-12-01T00:00:00Z", lastSeenAt: "2026-12-09T01:00:00Z", expiresAt: "2027-01-01T00:00:00Z", connected: true },
      { id: "dev-2", name: "OPL Web", createdAt: "2026-12-01T00:00:00Z", lastSeenAt: "2026-12-08T12:00:00Z", expiresAt: "2027-01-01T00:00:00Z", connected: false }
    ],
    hostMode: "embedded",
    approvalMode,
    harnesses: [
      { id: "codex", kind: "codex", name: "Codex", mode: "readwrite", online: true, enabled: true }
    ]
  });
  const bridge = {
    readDevices: async () => readback(),
    enableInternet: async () => ({ status: "ready" as const, enabled: true }),
    disableInternet: async () => ({ status: "disabled" as const, enabled: false }),
    reconnectInternet: async () => ({ status: "ready" as const, enabled: true }),
    createPairing: async () => {
      pairCount += 1;
      return { schema: "opl_link_studio_wire.v2" as const, code: `c${pairCount}`, expiresAt: new Date(Date.now() + 60_000).toISOString(), pairingURL: `opllink://pair?code=c${pairCount}` };
    },
    revokeDevice: async () => ({ id: "", revoked: true }),
    setPreferences: async ({ approvalMode: nextMode }: { approvalMode?: "auto" | "manual" }) => {
      if (nextMode) approvalMode = nextMode;
      return { config: { approvalMode } };
    }
  };
  (browser as any).oplStudio = { linkCompanion: bridge };
  await act(async () => root.render(<LinkCompanionSection locale="zh" />));
  expect(document.body.textContent).toContain("已授权远程设备");
  expect(document.body.textContent).toContain("在线");
  expect(document.body.textContent).toContain("离线");

  await act(async () => button("生成连接码").click());
  expect(pairCount).toBe(1);
  await act(async () => button("刷新二维码").click());
  expect(pairCount).toBe(2);
  await act(async () => button("收起").click());
  expect(document.querySelector(".opl-link-pairing")).toBeNull();

  const select = document.querySelector<HTMLSelectElement>('select[aria-label="远程执行审批策略"]')!;
  expect(select.value).toBe("auto");
  select.value = "manual";
  await act(async () => {
    select.dispatchEvent(new (browser as any).Event("change", { bubbles: true }));
  });
  expect(approvalMode).toBe("manual");

  (browser as any).__OPL_ANDROID_HOST__ = true;
  try {
    await act(async () => root.render(<LinkCompanionSection locale="zh" />));
    expect(document.body.textContent).toContain("Android 宿主顶部");
    expect(Array.from(document.querySelectorAll("button")).some(btn => btn.textContent?.includes("生成连接码"))).toBe(false);
    expect(document.querySelector('select[aria-label="远程执行审批策略"]')).not.toBeNull();
  } finally {
    delete (browser as any).__OPL_ANDROID_HOST__;
  }
});
