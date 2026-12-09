export const UNIVERSAL_L0_REQUIRED_COMMANDS = Object.freeze([
  "node",
  "opl",
  "codex",
  "agy",
  "uv",
  "officecli",
  "xberg",
  "rg",
  "fd",
  "jq",
  "rtk",
]);

function isDockerCarrier(env = {}) {
  return env.HOME === "/data"
    && env.OPL_DATA_DIR === "/data"
    && env.OPL_WORKSPACE_ROOT === "/projects"
    && env.OPL_LINK_HOST_PLATFORM !== "android";
}

function isAndroidCarrier(env = {}) {
  return env.OPL_LINK_HOST_PLATFORM === "android"
    || (env.HOME === "/data" && env.OPL_HEADLESS_HOST === "127.0.0.1" && Boolean(env.OPL_WEBUI_PASSWORD_FILE));
}

export function detectCarrierIdentity({ env = process.env, platform = process.platform } = {}) {
  if (isAndroidCarrier(env)) {
    return {
      carrierId: "android_proot",
      carrierFamily: "android_apk_plus_proot_rootfs",
      runtimeSubstrate: "proot_linux_arm64",
    };
  }
  if (isDockerCarrier(env)) {
    return {
      carrierId: "docker_webui",
      carrierFamily: "oci_multiarch_container",
      runtimeSubstrate: "oci_container",
    };
  }
  if (env.OPL_DESKTOP_CARRIER === "1") {
    if (platform === "darwin") {
      return {
        carrierId: "macos_desktop",
        carrierFamily: "electron_desktop",
        runtimeSubstrate: "native_posix",
      };
    }
    if (platform === "win32") {
      return {
        carrierId: "windows_wsl_desktop",
        carrierFamily: "electron_desktop",
        runtimeSubstrate: "wsl2_linux_guest",
      };
    }
    return {
      carrierId: "linux_desktop",
      carrierFamily: "electron_desktop",
      runtimeSubstrate: "native_posix",
    };
  }
  return {
    carrierId: "standalone_headless_webui",
    carrierFamily: "headless_node_webui",
    runtimeSubstrate: platform === "win32" ? "wsl2_linux_guest" : "native_posix",
  };
}

export function resolveCarrierCapabilities({
  env = process.env,
  platform = process.platform,
  arch = process.arch,
  setLogDirectorySupported = false,
  nativeFileDialogSupported = false,
  localPathRevealSupported = false,
  standaloneLinkRunning = false,
  desktopLinkManaged = false,
} = {}) {
  const { carrierId, carrierFamily, runtimeSubstrate } = detectCarrierIdentity({ env, platform });
  const isDesktop = carrierFamily === "electron_desktop";
  const isMacDesktop = carrierId === "macos_desktop";
  const isWinDesktop = carrierId === "windows_wsl_desktop";
  const isLinuxDesktop = carrierId === "linux_desktop";
  const isAndroid = carrierId === "android_proot";
  const isDocker = carrierId === "docker_webui";

  const remoteMode = (isMacDesktop || isWinDesktop || desktopLinkManaged)
    ? "fleet_bridge_companion"
    : isLinuxDesktop
      ? (standaloneLinkRunning ? "standalone_daemon" : "adaptive_systemd_or_embedded")
      : "embedded_in_process";

  const workspaceMountModel = isAndroid
    ? "android_saf_projects"
    : isDocker
      ? "container_projects_volume"
      : isWinDesktop
        ? "ntfs_and_wsl2"
        : "host_filesystem";

  return {
    schema: "opl_app_carrier_capabilities.v1",
    carrierId,
    carrierFamily,
    runtimeSubstrate,
    platform,
    arch,
    engines: {
      codex: true,
      agy: true,
      dualEngineFlow: true,
    },
    l0Microkernel: {
      requiredCommands: [...UNIVERSAL_L0_REQUIRED_COMMANDS],
      localDocumentParser: "xberg",
      heavyDocumentParserRoute: "mineru-open-api",
    },
    surfaces: {
      desktopCua: {
        supported: isMacDesktop,
        provider: isMacDesktop ? "dsh-cua" : null,
        requiresOsPermissions: isMacDesktop,
        fallback: "structured_browser_or_workspace",
      },
      structuredBrowserMcp: {
        supported: isDesktop,
        provider: isDesktop ? "playwright-mcp" : null,
        requiresHostChrome: isDesktop,
      },
      nativeFileDialog: Boolean(isDesktop || nativeFileDialogSupported),
      localPathReveal: Boolean(isDesktop || localPathRevealSupported),
      setLogDirectory: Boolean(setLogDirectorySupported),
      remoteCompanion: {
        supported: true,
        mode: remoteMode,
        dualHarness: true,
      },
      workspaceMountModel,
    },
  };
}
