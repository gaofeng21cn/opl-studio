import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const policy = JSON.parse(fs.readFileSync(fileURLToPath(new URL("./node-host-policy.json", import.meta.url)), "utf8"));

export function assertPatchedHostNode(version) {
  const parts = /^(\d+)\.(\d+)\.(\d+)$/.exec(version ?? "")?.slice(1).map(Number);
  const minimum = parts && policy.minimum_patched_versions[parts[0]];
  const floor = minimum?.split(".").map(Number);
  if (!parts || parts[0] < 22 || (parts[0] === 22 && parts[1] < 18)) {
    throw Object.assign(new Error(`Desktop Host requires a stable standalone Node version >= 22.18.0; received ${version ?? "unknown"}`),
      { code: "node_host_runtime_unsupported" });
  }
  if (floor && (parts[1] < floor[1] || (parts[1] === floor[1] && parts[2] < floor[2]))) {
    console.warn(`[opl-studio] Node ${version} is below the recommended security floor ${minimum}. Update the Framework-selected Node runtime. Advisory: ${policy.security_advisory}`);
  }
}

export function readHostNodeIdentity(command = process.execPath, version = process.versions.node, source = "framework_runtime") {
  assertPatchedHostNode(version);
  const executable = path.resolve(command);
  fs.accessSync(executable, fs.constants.X_OK);
  if (!fs.statSync(executable).isFile()) throw new Error("Node Host executable must be a regular file");
  return { command: executable, version, source, sha256: crypto.createHash("sha256").update(fs.readFileSync(executable)).digest("hex") };
}

// Keep the current runtime selection, but persist its carrier's PATH entry when
// available. process.execPath has already dereferenced a package-manager link.
export function resolveCurrentNodeEntrypoint({ env = process.env, executable = process.execPath } = {}) {
  const current = fs.realpathSync(executable);
  for (const directory of (env.PATH ?? "").split(path.delimiter)) {
    if (!path.isAbsolute(directory)) continue;
    const candidate = path.resolve(directory, path.basename(executable));
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      if (candidate !== current && fs.statSync(candidate).isFile()
        && fs.realpathSync(candidate) === current) return candidate;
    } catch { /* Continue past unavailable PATH entries. */ }
  }
  return path.resolve(executable);
}

// Framework selects/installs Node. This adapter admits its existing binary or
// the system Node already accepted by Framework; it never installs a runtime.
export function resolveHostNode({ nodeExecutable, env = process.env, probe = spawnSync } = {}) {
  const candidates = nodeExecutable ? [nodeExecutable]
    : (env.PATH ?? "").split(path.delimiter).filter(Boolean).map(directory => path.join(directory, process.platform === "win32" ? "node.exe" : "node"));
  for (const command of [...new Set(candidates)]) {
    try { fs.accessSync(command, fs.constants.X_OK); } catch { continue; }
    const result = probe(command, ["-p", "JSON.stringify({node:process.versions.node,electron:process.versions.electron??null})"], {
      env: { ...env, NODE_OPTIONS: "", NODE_PATH: "", ELECTRON_RUN_AS_NODE: "" }, encoding: "utf8", timeout: 10000
    });
    let identity;
    try { identity = JSON.parse(result.stdout); } catch { continue; }
    if (result.status !== 0 || identity.electron) continue;
    return readHostNodeIdentity(command, identity.node, nodeExecutable ? "framework_runtime" : "framework_system_node");
  }
  throw Object.assign(new Error("Desktop Host requires the standalone Node selected by Framework; Electron cannot provide this runtime"), { code: "node_host_runtime_unavailable" });
}
