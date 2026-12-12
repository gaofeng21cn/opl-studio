import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { access, lstat, mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { createConnection } from "node:net";
import { homedir, hostname } from "node:os";
import { basename, dirname, delimiter, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { ThreadAdapterError } from "@gaofeng21cn/opl-host-contracts/thread-error";

const run = promisify(execFile);
const schema = "opl_link_studio_wire.v2";
const CONTROL_TIMEOUT_MS = 4_000;
const SERVICE_TIMEOUT_MS = 15_000;
const offline = new Set(["ENOENT", "ECONNREFUSED", "ECONNRESET", "ENOTDIR",
  "link_control_socket_invalid", "link_control_unavailable", "link_daemon_not_running"]);
const unsupported = new Set(["invalid_link_control", "link_control_unknown_command"]);
const internetStates = new Set(["disabled", "account_required", "connecting", "reconnecting", "ready", "error"]);
const fail = (code, message, status = 503) => new ThreadAdapterError(code, message, {}, status);

async function callSocket(socketPath, request, timeoutMs) {
  const info = await lstat(socketPath);
  if (!info.isSocket() || (info.mode & 0o777) !== 0o600 ||
      (process.platform !== "win32" && info.uid !== process.getuid())) {
    throw fail("link_control_socket_invalid", "Private OPL Link control socket is unavailable");
  }
  return new Promise((resolve, reject) => {
    const socket = createConnection(socketPath);
    let buffer = "";
    const timer = setTimeout(() => socket.destroy(fail("link_control_timeout", "OPL Link control request timed out", 504)), timeoutMs);
    const read = line => {
      try { resolve(JSON.parse(line)); }
      catch { reject(fail("link_control_invalid_response", "OPL Link returned an invalid response", 502)); }
      socket.destroy();
    };
    socket.setEncoding("utf8");
    socket.once("connect", () => socket.write(JSON.stringify(request) + "\n"));
    socket.on("data", chunk => {
      buffer += chunk;
      if (buffer.length > 1024 * 1024) {
        socket.destroy(fail("link_control_invalid_response", "OPL Link response exceeds the control limit", 502));
        return;
      }
      const newline = buffer.indexOf("\n");
      if (newline >= 0) read(buffer.slice(0, newline));
    });
    socket.once("end", () => {
      if (buffer) read(buffer);
      else reject(fail("link_control_unavailable", "OPL Link closed the control socket"));
    });
    socket.once("error", reject);
    socket.once("close", () => clearTimeout(timer));
  });
}

async function firstMatch(paths, matches) {
  for (const candidate of new Set(paths.filter(Boolean))) {
    if (await matches(candidate).catch(() => false)) return candidate;
  }
  return null;
}

function internetStatus(value) {
  const relay = value?.relay ?? value?.internet ?? value;
  const status = relay?.status ?? "disabled";
  const enabled = Boolean(value?.remoteEnabled ?? relay?.enabled ??
    (status !== "disabled" && status !== "stopped"));
  return {
    status: internetStates.has(status) ? status : status === "stopped" ? "disabled" : "error",
    enabled,
    ...(relay?.reasonCode ? { reasonCode: relay.reasonCode } : {})
  };
}

export async function findOplBinary(env = process.env, home = env.HOME || homedir(), platform = process.platform) {
  const pathDirs = (env.PATH || "").split(delimiter).filter(Boolean);
  const binNames = platform === "win32" ? ["opl.cmd", "opl.exe", "opl"] : ["opl"];
  const extraDirs = home ? [
    join(home, ".opl", "bin"),
    join(home, ".opl", "one-person-lab", "bin"),
    ...(platform === "darwin" ? [
      join(home, "Library", "Application Support", "OPL", "runtime", "current", "bin"),
      join(home, "Library", "Application Support", "opl-studio", "runtime", "current", "bin")
    ] : [])
  ] : [];
  const candidates = [
    env.OPL_LINK_OPL_BIN,
    env.OPL_BIN,
    env.OPL_FRAMEWORK_BIN,
    ...[...pathDirs, ...extraDirs].flatMap(dir => binNames.map(name => join(dir, name)))
  ];
  return firstMatch(candidates, async candidate => {
    if (!(await stat(candidate)).isFile()) return false;
    await access(candidate, constants.X_OK);
    return true;
  });
}

export async function resolveOplStateDir(env = process.env, home = env.HOME || homedir(), platform = process.platform) {
  if (env.OPL_STATE_DIR) return env.OPL_STATE_DIR;
  if (env.OPL_DATA_DIR || !home || platform !== "darwin") return null;
  const candidate = join(home, "Library", "Application Support", "OPL", "state");
  return (await stat(candidate).then(info => info.isDirectory(), () => false)) ? candidate : null;
}

const fleetAppName = "OPL Fleet Bridge.app";

async function readRecord(file) {
  try {
    const value = JSON.parse(await readFile(file, "utf8"));
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

async function writeRecord(file, value) {
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  const temporary = file + "." + randomUUID() + ".tmp";
  try {
    await writeFile(temporary, JSON.stringify(value, null, 2) + "\n", { flag: "wx", mode: 0o600 });
    await rename(temporary, file);
  } finally {
    await rm(temporary, { force: true }).catch(() => {});
  }
}

function isLiveBridgeSlot(slot) {
  if (slot?.schema !== "opl.fleet.bridge.slot.v1" || slot.slotId !== "bridge"
    || !Number.isInteger(slot.pid) || slot.pid <= 0) return false;
  const age = Date.now() - Date.parse(slot.updatedAt);
  if (!Number.isFinite(age) || Math.abs(age) > 15_000) return false;
  try { process.kill(slot.pid, 0); return true; }
  catch (error) { return error.code === "EPERM"; }
}

export function createLinkHostClient({
  env = process.env, dataDir, appPaths, invokeControl, controlCall = callSocket,
  platform = process.platform, runCommand = run, platformBridge = null,
  installationCacheTtlMs = 30_000, now = Date.now
} = {}) {
  const home = env.HOME || env.USERPROFILE || homedir();
  let installationCache = null;
  let installationFlight = null;
  function invalidateInstallationCache() {
    installationCache = null;
    installationFlight = null;
  }
  const directory = resolve(dataDir || env.OPL_LINK_HOST_DATA_DIR || join(home, ".opl-link-host"));
  const socketPath = join(directory, "control.sock");
  const servicePlist = platform === "darwin"
    ? join(home, "Library", "LaunchAgents", "com.onepersonlab.link-host.plist")
    : platform === "linux"
      ? join(env.XDG_CONFIG_HOME || join(home, ".config"), "systemd", "user", "opl-link-host.service")
      : null;

  const configDir = platform === "win32" ? join(env.LOCALAPPDATA || join(home, "AppData", "Local"), "OPLFleetBridge")
    : join(env.XDG_CONFIG_HOME || join(home, ".config"), "opl-fleet-bridge");
  const defaultBridgeState = join(env.XDG_STATE_HOME || join(home, ".local", "state"), "opl-fleet", "bridge");
  const bridgeState = platform === "darwin" ? env.OPL_FLEET_BRIDGE_DIR || join(home, ".local", "state", "opl-fleet", "bridge")
    : env.OPL_FLEET_BRIDGE_STATE_DIR || (platform === "win32" ? join(configDir, "state") : defaultBridgeState);
  const bridgePreferences = platform === "darwin" ? join(bridgeState, "preferences.json")
    : env.OPL_FLEET_BRIDGE_MODULES || join(configDir, "modules.json");

  async function resolveServiceEnv() {
    const [oplBin, stateDir] = await Promise.all([
      env.OPL_LINK_OPL_BIN ? Promise.resolve(env.OPL_LINK_OPL_BIN) : findOplBinary(env, home, platform),
      resolveOplStateDir(env, home, platform)
    ]);
    return {
      ...env,
      OPL_LINK_HOST_DATA_DIR: directory,
      ...(oplBin && !env.OPL_LINK_OPL_BIN ? { OPL_LINK_OPL_BIN: oplBin } : {}),
      ...(stateDir && !env.OPL_STATE_DIR ? { OPL_STATE_DIR: stateDir } : {})
    };
  }

  async function call(command, payload = {}, timeoutMs = CONTROL_TIMEOUT_MS) {
    let reply;
    const request = { ...payload, command };
    try {
      if (invokeControl) return await invokeControl(directory, request, timeoutMs);
      reply = await controlCall(socketPath, request, timeoutMs);
    } catch (error) {
      if (offline.has(error?.code)) throw fail("link_control_unavailable", "OPL Link Host is offline");
      throw error;
    }
    if (reply?.ok === true) return reply.value;
    if (reply?.ok === false) {
      const status = reply.httpStatus;
      throw fail(reply.code || "link_control_failed", reply.message || "OPL Link control request failed",
        Number.isInteger(status) && status >= 400 && status <= 599 ? status : 503);
    }
    throw fail("link_control_invalid_response", "OPL Link returned an invalid response", 502);
  }

  async function probeStatus({ timeoutMs } = {}) {
    try {
      const status = await call("status", {}, timeoutMs);
      return status?.running === true ? status : null;
    } catch (error) {
      if (offline.has(error?.code)) return null;
      // A daemon that already owns the socket may still be initializing.
      if (error?.code === "link_control_starting") return { running: true, ready: false };
      throw error;
    }
  }

  const menuBarCandidates = appPaths ?? [join(home, "Applications", "OPL Link.app"), "/Applications/OPL Link.app"];
  const isDirectory = async candidate => (await stat(candidate)).isDirectory();

  function findFleetBridgeApp() {
    if (platform !== "darwin" && !appPaths) return null;
    const candidates = appPaths
      ? appPaths.filter(candidate => basename(candidate) === fleetAppName)
      : [join("/Applications", fleetAppName), join(home, "Applications", fleetAppName)];
    return firstMatch(candidates, isDirectory);
  }

  async function findMenuBarApp() {
    return await findFleetBridgeApp() ?? await firstMatch([env.OPL_LINK_MENUBAR_APP, ...menuBarCandidates], isDirectory);
  }

  async function readFleetBridge() {
    if (typeof platformBridge?.readFleetBridgeStatus === "function") {
      return platformBridge.readFleetBridgeStatus();
    }
    const [app, preferences, slot] = await Promise.all([
      findFleetBridgeApp(),
      readRecord(bridgePreferences).catch(() => null),
      readRecord(join(bridgeState, "slots", "bridge.json")).catch(() => null)
    ]);
    const running = isLiveBridgeSlot(slot);
    const installed = Boolean(app || running || (platform !== "darwin" && preferences));
    const fleetLinkEnabled = installed && (platform === "darwin"
      ? (!Array.isArray(preferences?.enabledPlugins) || preferences.enabledPlugins.includes("fleet_link"))
      : preferences?.["fleet-link"] !== false);
    return { installed, running, fleetLinkEnabled };
  }

  async function setFleetLinkEnabled(enabled) {
    invalidateInstallationCache();
    if (typeof platformBridge?.setFleetBridgeLinkEnabled === "function") {
      await platformBridge.setFleetBridgeLinkEnabled({ enabled });
      invalidateInstallationCache();
      return;
    }
    const preferences = await readRecord(bridgePreferences) ?? {};
    if (platform === "darwin") {
      const plugins = Array.isArray(preferences.enabledPlugins) ? preferences.enabledPlugins
        : ["pulse_fuel", "fleet_link", "gateway",
          ...(await stat(join(home, ".local", "state", "opl-flow", "fleet")).then(() => true, () => false) ? ["fleet_host"] : [])];
      if (plugins.includes("fleet_link") === enabled) return;
      preferences.enabledPlugins = enabled ? [...plugins, "fleet_link"] : plugins.filter(id => id !== "fleet_link");
    } else {
      if ((preferences["fleet-link"] !== false) === enabled) return;
      preferences["fleet-link"] = enabled;
    }
    await writeRecord(bridgePreferences, { ...preferences, updatedAt: new Date().toISOString() });
    invalidateInstallationCache();
  }

  function findCli() {
    const binPaths = (env.PATH || "").split(delimiter).filter(Boolean);
    return firstMatch([
      env.OPL_LINK_HOST_BIN,
      ...[...binPaths, join(home, ".local", "bin"), join(home, ".npm-global", "bin"),
        "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"].map(dir => join(dir, "opl-link-host"))
    ], async candidate => {
      if (!(await stat(candidate)).isFile()) return false;
      await access(candidate, constants.X_OK);
      return true;
    });
  }

  function serviceIsInstalled() {
    return servicePlist ? stat(servicePlist).then(info => info.isFile(), () => false) : false;
  }

  async function detectInstallation({ forceRefresh = false } = {}) {
    if (!forceRefresh && installationCache && now() < installationCache.expiresAt) {
      return installationCache.value;
    }
    if (!forceRefresh && installationFlight) {
      return installationFlight;
    }
    const flight = (async () => {
      const [menuBarApp, cli, serviceInstalled, dataDirExists, fleetBridge] = await Promise.all([
        findMenuBarApp(),
        findCli(),
        serviceIsInstalled(),
        stat(directory).then(info => info.isDirectory(), () => false),
        readFleetBridge()
      ]);
      return {
        servicePlist, serviceInstalled, dataDir: directory, dataDirExists, menuBarApp,
        menuBarInstalled: Boolean(menuBarApp), cli, cliAvailable: Boolean(cli), fleetBridge
      };
    })().then(value => {
      if (installationCacheTtlMs > 0 && installationFlight === flight) {
        installationCache = { expiresAt: now() + installationCacheTtlMs, value };
      }
      return value;
    }).finally(() => {
      if (installationFlight === flight) installationFlight = null;
    });
    installationFlight = flight;
    return flight;
  }

  async function readDevices(status) {
    status ??= await call("status");
    const name = status.hostName || hostname();
    // The initial standalone CLI reports only a device count from status.
    const devices = status.devices ?? (typeof status.pairedDevices === "number"
      ? (await call("devices")).devices : []);
    return {
      schema,
      host: { id: name, name },
      endpoint: status.direct ?? null,
      internet: {
        ...internetStatus(status),
        enabled: Boolean(status.remoteEnabled)
      },
      devices: Array.isArray(devices) ? devices : [],
      hostMode: "standalone",
      fleetBridge: await readFleetBridge(),
      harnesses: status.harnesses ?? [],
      service: status.service ?? { installed: false, active: false },
      menuBar: {
        installed: status.menuBar?.installed ?? Boolean(await findMenuBarApp()),
        active: Boolean(status.menuBar?.active),
        singleIconCooperation: Boolean(status.config?.singleIconCooperation ?? true),
        hidden: Boolean(status.menuBar?.hidden)
      },
      account: status.account,
      approvalMode: status.config?.approvalMode === "manual" ? "manual" : "auto"
    };
  }

  async function runService(cli, action) {
    const serviceEnv = await resolveServiceEnv();
    const { stdout } = await runCommand(cli, ["service", action, "--data-dir", directory], { env: serviceEnv, timeout: SERVICE_TIMEOUT_MS });
    return JSON.parse(stdout);
  }

  async function serviceAction({ action }) {
    invalidateInstallationCache();
    try { return await call("serviceAction", { action }, SERVICE_TIMEOUT_MS); }
    catch (error) {
      if (!offline.has(error.code) && !unsupported.has(error.code)) throw error;
      const cli = await findCli();
      if (!cli) throw error;
      return await runService(cli, action);
    } finally {
      invalidateInstallationCache();
    }
  }

  async function launchMenuBarApp({ showPanel = true } = {}) {
    if (typeof platformBridge?.openFleetBridge === "function") {
      return platformBridge.openFleetBridge({ showPanel });
    }
    if (platform !== "darwin") return { launched: false };
    const [app, serviceEnv] = await Promise.all([findMenuBarApp(), resolveServiceEnv()]);
    const launchEnv = [
      "--env", `OPL_LINK_HOST_DATA_DIR=${directory}`,
      ...(serviceEnv.OPL_LINK_OPL_BIN ? ["--env", `OPL_LINK_OPL_BIN=${serviceEnv.OPL_LINK_OPL_BIN}`] : []),
      ...(serviceEnv.OPL_STATE_DIR ? ["--env", `OPL_STATE_DIR=${serviceEnv.OPL_STATE_DIR}`] : [])
    ];
    if (app && basename(app) === fleetAppName) {
      if (showPanel) {
        const id = randomUUID();
        await writeRecord(join(bridgeState, "actions", `bridge-${Date.now()}-${id}.json`), {
          schema: "opl.fleet.bridge.action.v1", id, targetSlot: "bridge",
          action: "open_bridge_popover", arguments: { tab: "link" },
          createdAt: new Date().toISOString().replace(/\.\d{3}Z$/, "Z")
        });
      }
      await runCommand("/usr/bin/open", ["-g", ...launchEnv, "-a", app], { env: serviceEnv, timeout: CONTROL_TIMEOUT_MS });
      return { launched: true };
    }
    const args = [
      "--env", `OPL_LINK_HOST_DATA_DIR=${directory}`,
      ...(serviceEnv.OPL_LINK_OPL_BIN ? ["--env", `OPL_LINK_OPL_BIN=${serviceEnv.OPL_LINK_OPL_BIN}`] : []),
      ...(serviceEnv.OPL_STATE_DIR ? ["--env", `OPL_STATE_DIR=${serviceEnv.OPL_STATE_DIR}`] : []),
      ...(app ? ["-a", app] : ["opl-fleet-bridge://link"])
    ];
    try {
      await runCommand("/usr/bin/open", args, { env: serviceEnv, timeout: CONTROL_TIMEOUT_MS });
      return { launched: true };
    } catch (error) {
      if (!app) return { launched: false };
      throw error;
    }
  }

  async function startStandaloneDaemon({ installService = false } = {}) {
    try {
      const installation = await detectInstallation();
      if (installation.fleetBridge.installed) {
        await setFleetLinkEnabled(true);
        if (platform === "darwin" || typeof platformBridge?.openFleetBridge === "function") {
          await launchMenuBarApp({ showPanel: false });
        }
        const status = await waitForStatus(SERVICE_TIMEOUT_MS);
        if (!status) throw fail("link_standalone_start_timeout", "Fleet Bridge phone access did not come online");
        return { launched: true, status };
      }
      if (platform === "darwin" && installation.menuBarInstalled) {
        await launchMenuBarApp();
        if (installService) {
          const status = await waitForStatus();
          if (!status) throw fail("link_standalone_start_timeout", "OPL Link Host did not come online");
          if (!status.service?.installed && !installation.serviceInstalled) {
            await serviceAction({ action: "install" });
          }
        }
        return { launched: true };
      }
      if (installation.cli) {
        if (installService) await runService(installation.cli, installation.serviceInstalled ? "start" : "install");
        else {
          const serviceEnv = await resolveServiceEnv();
          await new Promise((resolve, reject) => {
            const child = spawn(installation.cli, ["start", "--data-dir", directory], {
              env: serviceEnv, detached: true, stdio: "ignore"
            });
            child.once("error", reject);
            child.once("spawn", () => { child.unref(); resolve(); });
          });
        }
        return { launched: true };
      }
      throw fail("link_standalone_unavailable", "Install OPL Link before starting its background service");
    } finally {
      invalidateInstallationCache();
    }
  }

  async function waitForStatus(timeoutMs = 3_000, { running = true, serviceUninstalled = false } = {}) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const status = await probeStatus({ timeoutMs: Math.min(300, deadline - Date.now()) }).catch(error => {
        if (error.code !== "link_control_timeout") throw error;
      });
      if (running && status?.running && status.ready !== false) return status;
      if (!running && status === null && (!serviceUninstalled || !await serviceIsInstalled())) return null;
      await delay(Math.max(0, Math.min(100, deadline - Date.now())));
    }
    return undefined;
  }

  return {
    probeStatus,
    detectInstallation,
    invalidateInstallationCache,
    readDevices,
    enableInternet: async () => internetStatus(await call("enableRemote")),
    disableInternet: async () => internetStatus(await call("disableRemote")),
    reconnectInternet: async () => internetStatus(await call("reconnectRemote")),
    createPairing: async () => ({ ...await call("pair"), schema }),
    async revokeDevice({ id }) {
      await call("revoke", { id });
      return { id, revoked: true };
    },
    setHarnesses: ({ harnesses }) => call("setHarnesses", { harnesses }),
    setPreferences: ({ singleIconCooperation, approvalMode }) => call("setPreferences", {
      ...(singleIconCooperation !== undefined ? { singleIconCooperation } : {}),
      ...(approvalMode !== undefined ? { approvalMode } : {})
    }),
    authorizeAccount: ({ mode }) => call("authorizeAccount", { mode }, mode === "reuse_opl" ? 75_000 : 15_000),
    serviceAction,
    oplAppHeartbeat: payload => call("oplAppHeartbeat", payload),
    oplAppDisconnect: payload => call("oplAppDisconnect", payload, 500),
    launchMenuBarApp,
    setFleetLinkEnabled,
    startStandaloneDaemon,
    waitForStatus,
    async shutdown() {
      invalidateInstallationCache();
      try { return await call("shutdown"); }
      catch (error) {
        // Launchd or systemd may already be stopping the daemon after uninstall.
        if (!offline.has(error.code) && error.code !== "link_control_starting") throw error;
      } finally {
        invalidateInstallationCache();
      }
    }
  };
}
