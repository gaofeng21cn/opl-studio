import { access } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { resolveAgyManagedHomeDir } from "./host-mcp-topology.mjs";

export async function prewarmInstalledFlowAgy({
  client,
  env = process.env,
  stateDir,
  loadPack = async (root) => {
    const require = createRequire(path.join(root, "package.json"));
    return import(pathToFileURL(require.resolve("@opl/pack")).href);
  }
} = {}) {
  const root = env?.OPL_FRAMEWORK_PACKAGE_ROOT;
  if (!root || !client || typeof client.call !== "function") return false;
  let installed;
  try {
    installed = await client.call("pack.inspect", { package_id: "opl-flow" }, 5_000);
  } catch (error) {
    if (error?.code === "PACK_NOT_FOUND") return false;
    throw error;
  }
  if (
    !installed?.enabled
    || installed.origin === "external"
    || !installed.install_path
    || installed.manifest?.identity?.id !== "opl-flow"
  ) {
    return false;
  }
  const baseline = path.join(installed.install_path, "templates", "antigravity", "baseline-manifest.json");
  if (!(await access(baseline).then(() => true, () => false))) {
    return false;
  }
  const { projectPackageToAgyCarrier } = await loadPack(root);
  await projectPackageToAgyCarrier({
    manifest: installed.manifest,
    installPath: installed.install_path,
    agyHome: resolveAgyManagedHomeDir(stateDir, env),
    ...(stateDir !== undefined ? { stateDir } : {}),
    env
  });
  return true;
}

export function didOfficialProfileReceiptInstallFlow(receipt) {
  return Boolean(
    receipt?.status === "completed"
    || receipt?.package_results?.some(
      (item) => item?.package_id === "opl-flow"
        && ["installed", "reconciled", "already_present"].includes(item.status)
    )
  );
}
