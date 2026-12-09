import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { chmod, lstat, mkdtemp, rm } from "node:fs/promises";
import { createConnection, createServer } from "node:net";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { createOplAppBridge, projectRecentThreads } from "./opl-app-bridge.mjs";
import {
  buildDesktopTrayMenu,
  createDesktopTray,
  MAX_RECENT_THREAD_TITLE_LENGTH,
  readProjectedRunningCount,
  shouldCreateDesktopTray,
  truncateMenuTitle
} from "./tray.mjs";

test("macOS ordinary desktop enables the tray while IPC smoke launches stay isolated", () => {
  assert.equal(shouldCreateDesktopTray({ platform: "darwin", ipcConnected: false }), true);
  assert.equal(shouldCreateDesktopTray({ platform: "darwin", ipcConnected: true }), false);
  assert.equal(shouldCreateDesktopTray({ platform: "darwin", ipcConnected: true, force: true }), true);
  assert.equal(shouldCreateDesktopTray({ platform: "win32", ipcConnected: false }), false);
});

test("tray reads the bounded Host work-item projection for a global running count", () => {
  assert.equal(readProjectedRunningCount({
    app_state: {
      app_state: {
        operator: { workbench: { work_item_projection_v2: { summary: { running_count: 4.9 } } } }
      }
    }
  }), 4);
  assert.equal(readProjectedRunningCount({ app_state: { operator: { workbench: {} } } }), null);
});

test("tray menu exposes real window, runtime, recent-thread, update, restart, and quit actions", () => {
  const calls = [];
  const actions = {
    showWindow: () => calls.push("show"),
    hideWindow: () => calls.push("hide"),
    newTask: () => calls.push("new"),
    openRuntime: () => calls.push("runtime"),
    openThread: (id) => calls.push(`thread:${id}`),
    checkForUpdates: () => calls.push("update"),
    showAbout: () => calls.push("about"),
    restart: () => calls.push("restart"),
    quit: () => calls.push("quit")
  };
  const template = buildDesktopTrayMenu({
    locale: "zh",
    runningCount: 2,
    recentThreads: [{ id: "thread-1", name: "研究任务" }],
    actions
  });
  const byLabel = new Map(template.filter((item) => item.label).map((item) => [item.label, item]));
  assert.equal(byLabel.get("运行中任务：2")?.enabled, false);
  assert.equal(byLabel.get("最近任务")?.enabled, false);
  assert.equal(template.find((item) => item.label === "研究任务")?.label, "研究任务");
  byLabel.get("显示 One Person Lab")?.click();
  byLabel.get("运行状态")?.click();
  template.find((item) => item.label === "研究任务")?.click();
  byLabel.get("检查更新")?.click();
  byLabel.get("重新启动")?.click();
  byLabel.get("退出 One Person Lab")?.click();
  assert.deepEqual(calls, ["show", "runtime", "thread:thread-1", "update", "restart", "quit"]);
});

test("recent thread labels stay bounded without changing the thread target", () => {
  const longTitle = `ACTIVE | OPL Studio | ${"更新投影与完整 App 集成 ".repeat(12)}`;
  const opened = [];
  const template = buildDesktopTrayMenu({
    locale: "zh",
    recentThreads: [{ id: "thread-long", title: longTitle }],
    actions: {
      showWindow: () => undefined,
      hideWindow: () => undefined,
      newTask: () => undefined,
      openRuntime: () => undefined,
      openThread: (id) => opened.push(id),
      checkForUpdates: () => undefined,
      showAbout: () => undefined,
      restart: () => undefined,
      quit: () => undefined
    }
  });
  const item = template.find((entry) => entry.label?.endsWith("…"));
  assert.ok(item);
  assert.equal(Array.from(item.label).length, MAX_RECENT_THREAD_TITLE_LENGTH);
  assert.equal(truncateMenuTitle(longTitle), item.label);
  item.click();
  assert.deepEqual(opened, ["thread-long"]);
});

test("tray controller reads recent threads and routes menu actions through existing host and renderer callers", async () => {
  class FakeTray extends EventEmitter {
    constructor(image) {
      super();
      this.image = image;
    }
    setToolTip(value) { this.tooltip = value; }
    setContextMenu(value) { this.menu = value; }
    destroy() { this.destroyed = true; }
  }
  const builtTemplates = [];
  const image = { empty: false, isEmpty() { return this.empty; }, setTemplateImage(value) { this.template = value; } };
  const windowCalls = [];
  const window = {
    isDestroyed: () => false,
    isMinimized: () => false,
    show: () => windowCalls.push("show"),
    hide: () => windowCalls.push("hide"),
    restore: () => windowCalls.push("restore"),
    focus: () => windowCalls.push("focus")
  };
  const rendererEvents = [];
  const controller = await createDesktopTray({
    electron: {
      Tray: FakeTray,
      Menu: { buildFromTemplate: (template) => { builtTemplates.push(template); return { template }; } },
      nativeImage: { createFromPath: () => image },
      dialog: { showMessageBox: async () => ({ response: 0 }) },
      app: { getVersion: () => "0.1.0", dock: { show() { windowCalls.push("dock-show"); }, hide() { windowCalls.push("dock-hide"); } } }
    },
    repositoryRoot: "/workspace",
    resourcesPath: "/resources",
    isPackaged: true,
    invokeHost: async (method, payload) => {
      if (method === "listThreads") {
        assert.deepEqual(payload, { archived: false, limit: 8 });
        return { data: [{ id: "thread-1", name: "Recent", status: "running" }] };
      }
      assert.equal(method, "readState");
      assert.deepEqual(payload, { profile: "fast" });
      return { app_state: { operator: { workbench: { work_item_projection_v2: { summary: { running_count: 3 } } } } } };
    },
    checkForUpdates: async () => ({ supported: true, state: "not_available" }),
    getWindow: () => window,
    sendRendererEvent: (method, params) => rendererEvents.push({ method, params }),
    restart: () => undefined,
    quit: () => undefined,
    platform: "darwin",
    enabled: true
  });

  assert.ok(controller);
  assert.equal(image.template, true);
  assert.equal(controller.tray.tooltip, "One Person Lab");
  const template = builtTemplates.at(-1);
  assert.equal(template.find((item) => item.label === "运行中任务：3")?.enabled, false);
  assert.equal(template.find((item) => item.label === "最近任务")?.enabled, false);
  template.find((item) => item.label === "运行状态")?.click();
  template.find((item) => item.label === "Recent")?.click();
  assert.deepEqual(rendererEvents, [
    { method: "desktop/navigate", params: { view: "runtime" } },
    { method: "desktop/open-thread", params: { threadId: "thread-1" } }
  ]);
  assert.deepEqual(windowCalls, ["dock-show", "show", "focus", "dock-show", "show", "focus"]);
  controller.destroy();
  assert.equal(controller.tray.destroyed, true);
});

test("tray suppression unmounts once and restores a refreshed menu", async () => {
  const trays = [];
  class FakeTray extends EventEmitter {
    constructor() { super(); trays.push(this); }
    setToolTip() {}
    setContextMenu(menu) { this.menu = menu; }
    destroy() { this.destroyCount = (this.destroyCount ?? 0) + 1; }
  }
  let title = "Before suppression";
  const controller = await createDesktopTray({
    electron: {
      Tray: FakeTray,
      Menu: { buildFromTemplate: template => template },
      nativeImage: { createFromPath: () => ({}) }
    },
    repositoryRoot: "/workspace",
    invokeHost: async method => method === "listThreads" ? { data: [{ id: "recent", title }] } : {},
    enabled: true
  });
  const original = controller.tray;
  assert.ok(original.menu.some(item => item.label === title));
  controller.setSuppressed(true);
  controller.setSuppressed(true);
  assert.equal(original.destroyCount, 1);
  assert.equal(controller.tray, null);
  title = "After suppression";
  await controller.setSuppressed(false);
  controller.setSuppressed(false);
  assert.equal(trays.length, 2);
  assert.equal(controller.tray, trays[1]);
  assert.ok(controller.tray.menu.some(item => item.label === title));
  controller.destroy();
  controller.destroy();
  controller.setSuppressed(false);
  assert.equal(trays[1].destroyCount, 1);
  assert.equal(trays.length, 2);
});

async function waitForBridge(predicate) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (await predicate()) return;
    await delay(15);
  }
  assert.fail("Expected OPL App bridge state was not reached");
}

async function sendBridgeAction(path, request) {
  const socket = createConnection({ path, signal: AbortSignal.timeout(1_000) });
  await once(socket, "connect");
  socket.write(JSON.stringify(request) + "\n");
  let response = "";
  for await (const chunk of socket) response += chunk;
  return JSON.parse(response);
}

test("OPL App bridge dispatches tray actions, yields to Link, and recovers when the control socket closes", { skip: process.platform === "win32" }, async t => {
  // Keep Unix paths below macOS sockaddr_un.sun_path even under a long TMPDIR.
  const dataDir = await mkdtemp("/tmp/opl-app-");
  const controlPath = join(dataDir, "control.sock");
  const bridgePath = join(dataDir, "opl-app-bridge.sock");
  const requests = [];
  let menuBar = { active: true, singleIconCooperation: true, hidden: false };
  const control = createServer(socket => {
    let buffer = "";
    socket.on("error", () => {});
    socket.on("data", chunk => {
      buffer += chunk;
      if (!buffer.includes("\n")) return;
      const request = JSON.parse(buffer);
      requests.push(request);
      const value = request.command === "status" ? { running: true } : { menuBar };
      socket.end(JSON.stringify({ ok: true, value }));
    });
  });
  const cooperation = [];
  const actions = [];
  const bridge = createOplAppBridge({
    dataDir, pid: 1234, intervalMs: 20,
    invokeHost: async (method, payload) => {
      if (method === "listThreads") {
        assert.deepEqual(payload, { archived: false, limit: 8 });
        return { data: [{ id: "thread-1", title: "Recent", name: "Recent work", status: { type: "running" } }] };
      }
      assert.equal(method, "readState");
      assert.deepEqual(payload, { profile: "fast" });
      return { operator: { workbench: { work_item_projection_v2: { summary: { running_count: 2 } } } } };
    },
    getWindow: () => ({ isVisible: () => true }),
    actions: {
      showWindow: () => actions.push("showWindow"),
      openThread: id => actions.push(id),
      openLinkSettings: () => actions.push("openLinkSettings")
    },
    onCooperationChanged: value => cooperation.push(value)
  });
  t.after(async () => {
    await bridge.close();
    if (control.listening) await new Promise(resolve => control.close(resolve));
    await rm(dataDir, { recursive: true, force: true });
  });
  await assert.rejects(lstat(bridgePath), { code: "ENOENT" });
  control.listen(controlPath);
  await once(control, "listening");
  await chmod(controlPath, 0o600);
  await waitForBridge(() => cooperation.at(-1) === true);
  assert.equal((await lstat(bridgePath)).mode & 0o777, 0o600);
  assert.deepEqual(requests.find(item => item.command === "oplAppHeartbeat"), {
    command: "oplAppHeartbeat", pid: 1234, runningCount: 2, windowVisible: true,
    recentThreads: [{ id: "thread-1", title: "Recent", name: "Recent work", status: "running" }],
    bridgeSocket: bridgePath
  });
  for (const request of [{ action: "showWindow" }, { action: "openThread", threadId: "thread-1" }, { action: "openLinkSettings" }]) {
    assert.deepEqual(await sendBridgeAction(bridgePath, request), { ok: true, value: {} });
  }
  assert.equal((await sendBridgeAction(bridgePath, { action: "openThread" })).code, "invalid_opl_app_action");
  assert.equal((await sendBridgeAction(bridgePath, { action: "constructor" })).code, "invalid_opl_app_action");
  assert.deepEqual(actions, ["showWindow", "thread-1", "openLinkSettings"]);
  menuBar = { ...menuBar, hidden: true };
  await waitForBridge(() => cooperation.at(-1) === false);
  assert.ok((await lstat(bridgePath)).isSocket());
  menuBar = { ...menuBar, hidden: false };
  await waitForBridge(() => cooperation.at(-1) === true);
  await new Promise(resolve => control.close(resolve));
  await waitForBridge(() => cooperation.length === 4);
  assert.deepEqual(cooperation, [true, false, true, false]);
  await waitForBridge(async () => await lstat(bridgePath).then(() => false, error => error.code === "ENOENT"));
  control.listen(controlPath);
  await once(control, "listening");
  await chmod(controlPath, 0o600);
  await waitForBridge(() => cooperation.at(-1) === true);
  await bridge.close();
  assert.deepEqual(requests.at(-1), { command: "oplAppDisconnect", pid: 1234 });
  await assert.rejects(lstat(bridgePath), { code: "ENOENT" });
});

test("OPL App bridge projects preview titles and suppresses raw UUID session IDs", () => {
  const projected = projectRecentThreads([
    {
      id: "01a243ec-eef7-75e0-940d-37eb60e01e97",
      name: null,
      preview: "<USER_REQUEST>\nOPL Link 菜单显示对话名称\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\n2026-12-05\n</ADDITIONAL_METADATA>",
      cwd: "/Users/gaofeng/workspace/opl-link",
      status: { type: "idle" }
    },
    {
      id: "01a24419-36f3-79c1-b9ad-8ce4fc25bda8",
      title: "01a24419-36f3-79c1-b9ad-8ce4fc25bda8",
      preview: "# 修复状态栏任务标题\n补充说明",
      status: "running"
    },
    {
      id: "01a2441d-ec33-78d1-bd28-b5b2b6de1bdc",
      status: { type: "idle" }
    }
  ]);
  assert.deepEqual(projected, [
    {
      id: "01a243ec-eef7-75e0-940d-37eb60e01e97",
      title: "OPL Link 菜单显示对话名称",
      name: undefined,
      workspace: "/Users/gaofeng/workspace/opl-link",
      status: "idle"
    },
    {
      id: "01a24419-36f3-79c1-b9ad-8ce4fc25bda8",
      title: "修复状态栏任务标题",
      name: undefined,
      status: "running"
    },
    {
      id: "01a2441d-ec33-78d1-bd28-b5b2b6de1bdc",
      title: undefined,
      name: undefined,
      status: "idle"
    }
  ]);
});

test("OPL App bridge leaves an absent Link data directory untouched", { skip: process.platform === "win32" }, async t => {
  const parent = await mkdtemp("/tmp/opl-app-");
  const dataDir = join(parent, "missing");
  const bridge = createOplAppBridge({
    env: { OPL_LINK_HOST_DATA_DIR: dataDir }, intervalMs: 10,
    invokeHost: () => assert.fail("Offline Link must not cause Host reads"),
    onCooperationChanged: () => assert.fail("Offline Link must not change tray ownership")
  });
  t.after(async () => { await bridge.close(); await rm(parent, { recursive: true, force: true }); });
  await delay(50);
  await bridge.close();
  await assert.rejects(lstat(dataDir), { code: "ENOENT" });
});

test("tray checkForUpdates reports combined plugin updates, catches errors cleanly, and navigates to Software Center updates", async () => {
  class FakeTray extends EventEmitter {
    setToolTip() {}
    setContextMenu(value) { this.menu = value; }
    destroy() {}
  }
  const dialogs = [];
  const events = [];
  let responseChoice = 0;
  let updateResult = {
    schema: "opl_native_app_updater.v1",
    supported: true,
    state: "available",
    targetVersion: "26.11.24",
    pluginUpdatesCount: 2,
    restartRequired: false
  };
  const controller = await createDesktopTray({
    electron: {
      Tray: FakeTray,
      Menu: { buildFromTemplate: (template) => ({ template }) },
      nativeImage: { createFromPath: () => ({ isEmpty: () => false, setTemplateImage() {} }) },
      dialog: {
        showMessageBox: async (_window, options) => {
          dialogs.push(options ?? _window);
          return { response: responseChoice };
        }
      },
      app: { getVersion: () => "26.11.23", dock: { show() {}, hide() {} } }
    },
    repositoryRoot: "/workspace",
    resourcesPath: "/resources",
    isPackaged: true,
    invokeHost: async (method) => method === "listThreads" ? { data: [] } : { app_state: {} },
    checkForUpdates: async () => updateResult,
    getWindow: () => ({ isDestroyed: () => false, isMinimized: () => false, show() {}, focus() {} }),
    sendRendererEvent: (method, params) => events.push({ method, params }),
    restart: () => undefined,
    quit: () => undefined,
    platform: "darwin",
    enabled: true
  });
  const checkItem = controller.tray.menu.template.find((item) => item.label === "检查更新");
  const aboutItem = controller.tray.menu.template.find((item) => item.label === "关于 One Person Lab");
  await aboutItem.click();
  assert.equal(dialogs.at(-1).detail, "版本 26.11.23");
  await checkItem.click();
  assert.match(dialogs.at(-1).message, /26\.11\.24.*软件中心 > 更新/);
  assert.deepEqual(events.at(-1), { method: "desktop/deep-link", params: { action: "navigate", params: { route: "/apps?section=updates" } } });

  updateResult = Promise.reject(new Error("offline"));
  responseChoice = 1;
  await checkItem.click();
  assert.match(dialogs.at(-1).message, /检查更新失败：offline/);
  controller.destroy();
});

test("OPL App bridge caches tray activity between idle 3s heartbeats until TTL or dirty event", { skip: process.platform === "win32" }, async t => {
  const dataDir = await mkdtemp("/tmp/opl-app-cache-");
  const controlPath = join(dataDir, "control.sock");
  let listCalls = 0;
  let stateCalls = 0;
  const sockets = new Set();
  const control = createServer(socket => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
    let buffer = "";
    socket.on("error", () => {});
    socket.on("data", chunk => {
      buffer += chunk;
      if (!buffer.includes("\n")) return;
      const request = JSON.parse(buffer);
      socket.end(JSON.stringify({ ok: true, value: request.command === "status" ? { running: true } : { menuBar: { active: false } } }));
    });
  });
  control.listen(controlPath);
  await once(control, "listening");
  await chmod(controlPath, 0o600);
  const bridge = createOplAppBridge({
    dataDir,
    pid: 2345,
    intervalMs: 15,
    activityTtlMs: 60_000,
    invokeHost: async (method) => {
      if (method === "listThreads") {
        listCalls += 1;
        return { data: [] };
      }
      stateCalls += 1;
      return {};
    },
    getWindow: () => ({ isVisible: () => true })
  });
  t.after(async () => {
    await bridge.close();
    for (const socket of sockets) socket.destroy();
    if (control.listening) await new Promise(resolve => control.close(resolve));
    await rm(dataDir, { recursive: true, force: true });
  });
  await waitForBridge(() => listCalls === 1 && stateCalls === 1);
  await delay(60);
  assert.equal(listCalls, 1);
  assert.equal(stateCalls, 1);
  bridge.invalidateActivity();
  await waitForBridge(() => listCalls === 2 && stateCalls === 2);
});
