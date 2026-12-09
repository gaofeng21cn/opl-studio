import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { nativeHostOptions, startGuestHostCore } from "./guest-host-core.mjs";
import { validateWindowsRuntimeIdentity } from "./windows-runtime.mjs";
import { agyOfflineSeedEnvironment, prepareDesktopAgyRuntime } from "./agy-offline-seed.mjs";
import { codexOfflineSeedEnvironment } from "./codex-offline-seed.mjs";
import { captureOfficialProfileAdmission, startOfficialProfileFirstInstall, syncPreBootstrapOfficialProfileIntent } from "../packages/host-kit/official-profile.mjs";

function resolveFullPythonBin(runtimeRoot) {
  try {
    const pyRoot = path.join(runtimeRoot, "python");
    const entry = fs.readdirSync(pyRoot, { withFileTypes: true })
      .filter(item => item.isDirectory() && item.name.startsWith("cpython-"))
      .map(item => path.join(pyRoot, item.name, "bin"))
      .find(dir => fs.existsSync(dir));
    return entry ?? null;
  } catch {
    return null;
  }
}

export async function startWindowsGuestHost({ input = process.stdin, output = process.stdout, createCore,
  platform = process.platform, arch = process.arch, fullRuntimeRoot = "/opt/opl/full-runtime/current",
  prepareAgy = prepareDesktopAgyRuntime } = {}) {
  if (platform !== "linux" || arch !== "x64") throw new Error("Windows guest Host requires Linux x64");
  let profileOptions;
  let hostCore;
  let preparedAgy = false;
  return startGuestHostCore({ input, output,
    createCore: async options => {
      if (!createCore) ({ createOplHostCore: createCore } = await import("../src/host/create-host.mjs"));
      hostCore = await createCore(options);
      return hostCore;
    },
    prepare: async (payload, native, emit) => {
        const identity = validateWindowsRuntimeIdentity(payload.identity);
        if (typeof payload.canonicalThreadHost !== "string" || !payload.canonicalThreadHost.trim()
          || /[\r\n\0]/.test(payload.canonicalThreadHost)) throw new Error("Canonical Windows thread host is missing");
        if (typeof payload.guestDataRoot !== "string" || !payload.guestDataRoot.startsWith("/mnt/")
          || /[\r\n\0]/.test(payload.guestDataRoot)) throw new Error("Guest App data projection is invalid");
        const hasFullRuntime = Boolean(fullRuntimeRoot && fs.existsSync(path.join(fullRuntimeRoot, "manifest", "full-package-manifest.json")));
        const basePath = [
          ...(hasFullRuntime ? [
            path.join(fullRuntimeRoot, "bin"),
            path.join(fullRuntimeRoot, "node", "bin"),
            path.join(fullRuntimeRoot, "uv", "bin"),
            resolveFullPythonBin(fullRuntimeRoot)
          ] : []),
          "/home/opl/.opl/one-person-lab/bin",
          "/home/opl/.npm-global/bin",
          "/home/opl/.local/bin",
          "/usr/local/bin",
          "/usr/bin",
          "/bin"
        ].filter(Boolean).join(":");
        let env = { ...process.env, HOME: "/home/opl", CODEX_HOME: "/home/opl/.codex",
          OPL_WORKSPACE_ROOT: "/home/opl/code", OPL_STUDIO_CODEX_CWD: "/home/opl/code",
          OPL_APP_OPL_BIN: identity.framework_path, OPL_CODEX_BIN: identity.codex_command_path,
          OPL_FRAMEWORK_PACKAGE_ROOT: path.dirname(path.dirname(identity.framework_path)),
          OPL_FRAMEWORK_UPDATE_TARGET_ROOT: path.dirname(path.dirname(identity.framework_path)),
          OPL_OFFICIAL_PROFILE_RESOURCES: path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../resources"),
          OPL_DATA_DIR: payload.guestDataRoot,
          OPL_STATE_DIR: "/home/opl/.local/state/opl",
          OPL_LINK_COMPANION_DATA_DIR: "/home/opl/.local/state/opl/link-companion",
          OPL_APP_VERSION: String(payload.version ?? "unknown"), OPL_APP_PROCESS_INSTANCE_ID: String(payload.instanceId ?? ""),
          OPL_APP_HOST_KIND: "desktop", OPL_STUDIO_READ_ONLY: "0",
          OPL_DESKTOP_CARRIER: "1",
          ...(payload.desktopLinkManaged ? { OPL_DISABLE_DESKTOP_EMBEDDED_LINK_INTERNET: "1" } : {}),
          ...(hasFullRuntime ? {
            OPL_FULL_RUNTIME_HOME: fullRuntimeRoot,
            OPL_PACKAGED_SKILLS_ROOT: path.join(fullRuntimeRoot, "skills"),
            OPL_MODULE_PATH_MEDAUTOSCIENCE: path.join(fullRuntimeRoot, "modules", "mas"),
            OPL_MODULE_PATH_MAS_SCHOLAR_SKILLS: path.join(fullRuntimeRoot, "modules", "mas-scholar-skills"),
            OPL_MODULE_PATH_MEDAUTOGRANT: path.join(fullRuntimeRoot, "modules", "mag"),
            OPL_MODULE_PATH_REDCUBE: path.join(fullRuntimeRoot, "modules", "rca"),
            OPL_MODULE_PATH_OPLMETAAGENT: path.join(fullRuntimeRoot, "modules", "meta-agent"),
            OPL_MODULE_PATH_OPLBOOKFORGE: path.join(fullRuntimeRoot, "modules", "bookforge"),
            OPL_FLOW_REPO_ROOT: path.join(fullRuntimeRoot, "modules", "opl-flow")
          } : {}),
          PATH: basePath };
        if (hasFullRuntime) {
          env = agyOfflineSeedEnvironment(fullRuntimeRoot, codexOfflineSeedEnvironment(fullRuntimeRoot, env));
        }
        // Set process HOME as well: Framework profile imports read process.env.
        Object.assign(process.env, env);
        const options = { env, workspaceRoot: "/home/opl/code", canonicalThreadHost: payload.canonicalThreadHost,
          channelBindingFile: payload.channelBindingFile,
          candidateActionAllowlist: payload.candidateActionAllowlist ?? [],
          ...nativeHostOptions(native, payload.nativePlatformMethods)
        };
        syncPreBootstrapOfficialProfileIntent({ preBootstrapHomeDir: "/home/opl", env });
        const admission = captureOfficialProfileAdmission({ homeDir: "/home/opl", env });
        profileOptions = { admission, resourcesPath: path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../resources"),
          env, nodeCommand: "/usr/local/bin/node", readinessTimeoutMs: 0, logEvent: result => emit({ method: "host/official-profile", params: { status: result.status } }) };

      return { options, afterInvoke(method, result) {
        if (method === "readInitialize" && profileOptions?.admission.eligible) {
          void startOfficialProfileFirstInstall({ ...profileOptions, readInitialize: async () => result });
        }
        if (method === "readInitialize" && !preparedAgy
          && env.OPL_STUDIO_READ_ONLY !== "1" && env.OPL_STUDIO_MANAGED_UPDATES !== "0"
          && hostCore?.opl?.executeAction) {
          preparedAgy = true;
          void prepareAgy({ env, opl: hostCore.opl }).then(prep => {
            if (prep?.backgroundPrewarmNeeded) {
              return hostCore.opl.executeAction({ actionId: "agy_install", dryRun: false, payload: { confirmed: true } });
            }
            return undefined;
          }).catch(() => undefined);
        }
      } };
    }
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  // Reserve stdout exclusively for the private RPC pipe.
  for (const name of ["log", "info", "debug"]) console[name] = (...args) => console.error(...args);
  const host = await startWindowsGuestHost();
  process.stdin.once("end", () => { void host.close().finally(() => process.exit(0)); });
  for (const signal of ["SIGTERM", "SIGINT"]) process.once(signal, () => { void host.close().finally(() => process.exit(0)); });
}
