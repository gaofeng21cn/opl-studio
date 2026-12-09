import { access } from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createWebUiHost } from "../../src/host/http-host.mjs";

import { resolveAgyManagedHomeDir } from "../../packages/host-kit/host-mcp-topology.mjs";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

function integer(value, fallback, { minimum, maximum, name }) {
  const normalized = value === undefined || value === "" ? fallback : Number(value);
  if (!Number.isInteger(normalized) || normalized < minimum || normalized > maximum) {
    throw new Error(`${name} must be an integer from ${minimum} through ${maximum}`);
  }
  return normalized;
}

export function resolveHeadlessConfig(env = process.env) {
  const address = (env.OPL_HEADLESS_HOST ?? env.HOST ?? "127.0.0.1").trim();
  if (!address) throw new Error("OPL_HEADLESS_HOST must not be empty");
  return {
    address,
    port: integer(env.OPL_HEADLESS_PORT ?? env.PORT, 3000, {
      minimum: 0,
      maximum: 65_535,
      name: "OPL_HEADLESS_PORT"
    }),
    shutdownTimeoutMs: integer(env.OPL_HEADLESS_SHUTDOWN_TIMEOUT_MS, 8_000, {
      minimum: 100,
      maximum: 30_000,
      name: "OPL_HEADLESS_SHUTDOWN_TIMEOUT_MS"
    }),
    webRoot: path.resolve(env.OPL_WEBUI_ROOT?.trim() || path.join(repositoryRoot, "dist", "webui"))
  };
}

export async function prewarmInstalledFlowAgy({ client, env, loadPack = async root => {
  const require = createRequire(path.join(root, "package.json"));
  return import(pathToFileURL(require.resolve("@opl/pack")).href);
} }) {
  const root = env.OPL_FRAMEWORK_PACKAGE_ROOT;
  if (!root || !client) return;
  let installed;
  try {
    installed = await client.call("pack.inspect", { package_id: "opl-flow" }, 5_000);
  } catch (error) {
    if (error.code === "PACK_NOT_FOUND") return;
    throw error;
  }
  if (!installed?.enabled || installed.origin === "external" || !installed.install_path
    || installed.manifest?.identity?.id !== "opl-flow") return;
  const baseline = path.join(installed.install_path, "templates", "antigravity", "baseline-manifest.json");
  if (!await access(baseline).then(() => true, () => false)) return;
  const { projectPackageToAgyCarrier } = await loadPack(root);
  // Use the local projector directly. The lifecycle sync can invoke the native
  // marketplace CLI, which is outside container prewarm's offline boundary.
  await projectPackageToAgyCarrier({
    manifest: installed.manifest, installPath: installed.install_path,
    agyHome: resolveAgyManagedHomeDir(undefined, env), env
  });
}

export async function startHeadlessHost({
  config = resolveHeadlessConfig(),
  createHost = createWebUiHost,
  env = process.env
} = {}) {
  await access(path.join(config.webRoot, "index.html"));
  let official;
  const resourcesPath = env.OPL_OFFICIAL_PROFILE_RESOURCES;
  if (resourcesPath) {
    const profile = await import('../../packages/host-kit/official-profile.mjs');
    const admission = profile.captureOfficialProfileAdmission({ env: {
      ...env, OPL_APP_OPL_BIN: undefined, OPL_COMMAND: undefined, OPL_FRAMEWORK_PACKAGE_ROOT: undefined
    } });
    official = { ...profile, admission };
  }
  const host = await createHost({
    env,
    webRoot: config.webRoot,
    webHost: config.address,
    webPort: config.port,
    channelBindingFile: env.OPL_STUDIO_CHANNEL_BINDINGS_FILE
      ?? path.join(env.OPL_DATA_DIR ?? os.homedir(), ".opl-studio", "channel-transport-bindings.json")
  });
  await prewarmInstalledFlowAgy({ client: host.core?.framework?.client, env }).catch(error => {
    process.stderr.write(`[OPL:agy-prewarm] ${error.code ?? error.message}\n`);
  });
  if (official) {
    const options = { admission: official.admission, resourcesPath, env,
      logEvent: (event) => process.stderr.write(`[OPL:official-profile] ${JSON.stringify(event)}\n`) };
    const prewarmAfterInstall = (receipt) => {
      const flowReady = receipt?.status === "completed"
        || receipt?.package_results?.some(item => item.package_id === "opl-flow" && ["installed", "reconciled", "already_present"].includes(item.status));
      if (!flowReady) return;
      return prewarmInstalledFlowAgy({ client: host.core?.framework?.client, env }).catch(error => {
        process.stderr.write(`[OPL:agy-prewarm] ${error.code ?? error.message}\n`);
      });
    };
    host.core.applyOfficialProfileWhenReady = async (initialize) => {
      const receipt = await official.startOfficialProfileFirstInstall({
        ...options, readInitialize: async () => initialize, readinessTimeoutMs: 0
      });
      await prewarmAfterInstall(receipt);
      return receipt;
    };
    void official.startOfficialProfileFirstInstall({ ...options,
      readInitialize: () => host.core.invoke('readState', { profile: 'fast' }) })
      .then(prewarmAfterInstall, () => {});
  }
  return {
    host,
    config,
    address: host.host,
    port: host.port
  };
}

export async function closeWithin(host, timeoutMs) {
  let timer;
  const outcome = await Promise.race([
    Promise.resolve().then(() => host.close()).then(() => ({ timedOut: false })),
    new Promise((resolve) => {
      timer = setTimeout(() => resolve({ timedOut: true }), timeoutMs);
    })
  ]);
  clearTimeout(timer);
  return outcome;
}
