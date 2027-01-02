import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { normalizeAgentSelection } from "./app-server-protocol.mjs";

export const AGY_THREAD_ID_PREFIX = "agy:";
export const DSH_CUA_SERVER_NAME = "dsh_cua";
const CUA_PROFILE_NAME = "cua-mcp";
const CUA_SETTINGS_MODES = new Set(["elicit", "allow"]);

export function isAgyThreadId(threadId) {
  return typeof threadId === "string" && threadId.startsWith(AGY_THREAD_ID_PREFIX) && threadId.length > AGY_THREAD_ID_PREFIX.length;
}

export function stripAgyThreadIdPrefix(threadId) {
  return isAgyThreadId(threadId) ? threadId.slice(AGY_THREAD_ID_PREFIX.length) : threadId;
}

export function toAgyThreadId(rawConversationId) {
  const trimmed = String(rawConversationId ?? "").trim();
  return trimmed.startsWith(AGY_THREAD_ID_PREFIX) ? trimmed : `${AGY_THREAD_ID_PREFIX}${trimmed}`;
}

export function resolveModelExecutionBackend(modelId) {
  if (typeof modelId === "string" && /^gemini(?:-|$)/i.test(modelId.trim())) {
    return "agy_cli";
  }
  return "codex_cli";
}

function readJsonSafe(filePath) {
  try {
    if (!fs.existsSync(filePath)) return null;
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    return null;
  }
}

export function resolveOplCoreStateDir(stateDir, env = process.env) {
  const explicit = stateDir?.trim() || env.OPL_STATE_DIR?.trim();
  if (explicit) return path.resolve(explicit);
  if (env.OPL_DATA_DIR?.trim()) {
    return path.join(path.resolve(env.OPL_DATA_DIR.trim()), "opl", "state");
  }
  const home = env.HOME?.trim() || env.USERPROFILE?.trim() || os.homedir();
  if (process.platform === "darwin") {
    return path.join(home, "Library", "Application Support", "OPL", "state");
  }
  if (process.platform === "win32") {
    const appData = env.LOCALAPPDATA?.trim() || path.join(home, "AppData", "Local");
    return path.join(appData, "OPL", "state");
  }
  const xdgState = env.XDG_STATE_HOME?.trim() || path.join(home, ".local", "state");
  return path.join(xdgState, "opl");
}

export function resolveEffectiveStateDir(stateDir, env = process.env) {
  const explicit = stateDir?.trim() || env.OPL_STATE_DIR?.trim();
  if (explicit) return path.resolve(explicit);
  if (env.OPL_DATA_DIR?.trim()) {
    const dataRoot = path.resolve(env.OPL_DATA_DIR.trim());
    const nestedState = path.join(dataRoot, "opl", "state");
    return fs.existsSync(nestedState) || !fs.existsSync(path.join(dataRoot, "carriers"))
      ? nestedState
      : dataRoot;
  }
  const home = env.HOME?.trim() || env.USERPROFILE?.trim() || os.homedir();
  const coreState = resolveOplCoreStateDir(undefined, env);
  const legacyOpl = path.join(home, ".opl");
  if (fs.existsSync(path.join(coreState, "carriers")) || (!fs.existsSync(path.join(legacyOpl, "carriers")) && fs.existsSync(coreState))) {
    return coreState;
  }
  return legacyOpl;
}

export function resolveAgyManagedHomeDir(stateDir, env = process.env) {
  const explicit = env.OPL_AGY_HOME?.trim();
  return explicit ? path.resolve(explicit) : path.join(resolveEffectiveStateDir(stateDir, env), "carriers", "agy-home");
}

export function isSameDir(dirA, dirB) {
  const normA = path.resolve(dirA);
  const normB = path.resolve(dirB);
  return process.platform === "win32"
    ? normA.toLowerCase() === normB.toLowerCase()
    : normA === normB;
}

export function defaultManagedRuntimeRoots(home, env = process.env, { includeEnvOverride = true } = {}) {
  if (includeEnvOverride && env?.OPL_RUNTIME_ROOT?.trim()) {
    return [path.resolve(env.OPL_RUNTIME_ROOT.trim())];
  }
  if (process.platform === "win32") {
    const localAppData = env?.LOCALAPPDATA?.trim() || path.join(home, "AppData", "Local");
    return [path.join(localAppData, "OPL", "runtime")];
  }
  if (process.platform === "darwin") {
    return [
      path.join(home, "Library", "Application Support", "OPL", "runtime"),
      path.join(home, "Library", "Application Support", "opl-studio", "runtime")
    ];
  }
  const xdgState = env?.XDG_STATE_HOME?.trim() || path.join(home, ".local", "state");
  return [path.join(xdgState, "opl", "runtime")];
}

export function readEngineSourcePreference(stateDir, env = process.env, { readFile = fs.readFileSync, checkEffectiveFallback = false } = {}) {
  const envOverride = env?.OPL_ENGINE_SOURCE?.trim()?.toLowerCase();
  if (envOverride === "external" || envOverride === "managed") return envOverride;
  const dirs = checkEffectiveFallback
    ? [...new Set([resolveOplCoreStateDir(stateDir, env), resolveEffectiveStateDir(stateDir, env)].filter(Boolean))]
    : [resolveOplCoreStateDir(stateDir, env)].filter(Boolean);
  for (const dir of dirs) {
    const prefFile = path.join(dir, "engine-preferences.json");
    try {
      if (readFile === fs.readFileSync) {
        const st = fs.lstatSync(prefFile);
        if (st.isSymbolicLink() || !st.isFile()) continue;
      }
      const parsed = JSON.parse(readFile(prefFile, "utf8"));
      if (parsed?.engine_source === "external" || parsed?.engine_source === "managed") {
        return parsed.engine_source;
      }
    } catch {
      // Try next candidate state directory or fall back to managed-first.
    }
  }
  return "managed";
}

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function statSafe(filePath) {
  try {
    return fs.statSync(filePath);
  } catch {
    return null;
  }
}

function listDirectories(directory) {
  try {
    return fs.readdirSync(directory).filter((name) =>
      !name.startsWith(".") && statSafe(path.join(directory, name))?.isDirectory()
    );
  } catch {
    return [];
  }
}

function expandPluginRoot(value, pluginDir) {
  if (typeof value === "string") return value.replaceAll("${PLUGIN_ROOT}", () => pluginDir);
  if (Array.isArray(value)) return value.map((item) => expandPluginRoot(item, pluginDir));
  if (isRecord(value)) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, expandPluginRoot(item, pluginDir)]));
  }
  return value;
}

function collectPluginOverlay(pluginsRoot, entries, managedHome = false) {
  const skillDirs = [];
  const mcpServers = {};
  const plugins = [];
  const skills = [];
  for (const entry of entries) {
    const pluginName = typeof entry?.name === "string" ? entry.name.trim() : "";
    if (!pluginName || pluginName === "." || pluginName.includes("..") || pluginName.includes("/") || pluginName.includes("\\")) continue;
    const pluginDir = path.join(pluginsRoot, pluginName);
    if (!fs.existsSync(pluginDir)) continue;
    plugins.push({
      id: `${pluginName}@opl-local`,
      name: pluginName,
      version: entry.version ?? (managedHome ? readJsonSafe(path.join(pluginDir, "plugin.json"))?.version : null) ?? null,
      installed: true,
      enabled: true,
      marketplaceName: "opl-local"
    });
    const skillsDir = path.join(pluginDir, "skills");
    if (statSafe(skillsDir)?.isDirectory()) {
      skillDirs.push(skillsDir);
      for (const name of listDirectories(skillsDir)) {
        const skillMd = path.join(skillsDir, name, "SKILL.md");
        if (statSafe(skillMd)?.isFile()) {
          skills.push({ name, path: skillMd, scope: "plugin", pluginName });
        }
      }
    }
    const preferredMcp = managedHome ? readJsonSafe(path.join(pluginDir, "mcp_config.json"))?.mcpServers : null;
    const serverConfigs = isRecord(preferredMcp) ? preferredMcp : readJsonSafe(path.join(pluginDir, "mcp.json"))?.mcpServers;
    if (isRecord(serverConfigs)) {
      const servers = Object.fromEntries(
        Object.entries(serverConfigs).filter(([id, cfg]) => id !== "__proto__" && isRecord(cfg))
          .map(([id, cfg]) => [id, managedHome ? expandPluginRoot(cfg, pluginDir) : cfg])
      );
      Object.assign(mcpServers, servers);
    }
  }
  return { skillDirs, mcpServers, plugins, skills };
}

function collectCarrierMarketplaceOverlay(carrierRoot) {
  const marketplaceDoc = readJsonSafe(path.join(carrierRoot, "marketplace.json"))
    ?? readJsonSafe(path.join(carrierRoot, ".agents", "plugins", "marketplace.json"));
  const entries = Array.isArray(marketplaceDoc?.plugins) ? marketplaceDoc.plugins : [];
  return collectPluginOverlay(path.join(carrierRoot, "plugins"), entries);
}

export function resolveAgyCarrierMarketplaceRoots({ stateDir, env = process.env } = {}) {
  const effectiveStateDir = resolveEffectiveStateDir(stateDir, env);
  const coreStateDir = resolveOplCoreStateDir(stateDir, env);
  const home = env.HOME?.trim() || env.USERPROFILE?.trim() || os.homedir();
  const legacyOplDir = path.join(home, ".opl");
  const candidateStateDirs = [...new Set([
    effectiveStateDir,
    ...(stateDir?.trim() || env.OPL_STATE_DIR?.trim() ? [] : [coreStateDir, legacyOplDir])
  ])];
  return env.OPL_AGY_MARKETPLACE_DIR?.trim()
    ? [path.resolve(env.OPL_AGY_MARKETPLACE_DIR.trim())]
    : candidateStateDirs.map((dir) => path.join(dir, "carriers", "agy-plugins"));
}

export function collectInstalledPackageCarrierOverlay({ stateDir, env = process.env } = {}) {
  const effectiveStateDir = resolveEffectiveStateDir(stateDir, env);
  const coreStateDir = resolveOplCoreStateDir(stateDir, env);
  const home = env.HOME?.trim() || env.USERPROFILE?.trim() || os.homedir();
  const legacyOplDir = path.join(home, ".opl");
  const candidateStateDirs = [...new Set([
    effectiveStateDir,
    ...(stateDir?.trim() || env.OPL_STATE_DIR?.trim() ? [] : [coreStateDir, legacyOplDir])
  ])];

  const agyRoots = resolveAgyCarrierMarketplaceRoots({ stateDir, env });
  const codexRoots = env.OPL_CODEX_MARKETPLACE_DIR?.trim()
    ? [path.resolve(env.OPL_CODEX_MARKETPLACE_DIR.trim())]
    : candidateStateDirs.map((dir) => path.join(dir, "carriers", "codex-marketplace"));

  const agyConfigDir = path.join(resolveAgyManagedHomeDir(stateDir, env), "config");
  const agyPluginsDir = path.join(agyConfigDir, "plugins");
  const managedOverlay = collectPluginOverlay(
    agyPluginsDir,
    listDirectories(agyPluginsDir)
      .filter((name) => !name.startsWith("opl-pkg-"))
      .map((name) => ({ name })),
    true
  );
  const hooks = readJsonSafe(path.join(agyConfigDir, "hooks.json"));
  const agyMarketplaceOverlays = agyRoots.map(collectCarrierMarketplaceOverlay);
  const agyOverlays = [managedOverlay, ...agyMarketplaceOverlays];
  const codexOverlays = codexRoots.map((root) => collectCarrierMarketplaceOverlay(root));

  const seenSkillDirs = new Set();
  const skillDirs = [];
  for (const dir of [...agyOverlays.flatMap((o) => o.skillDirs), ...codexOverlays.flatMap((o) => o.skillDirs)]) {
    if (!seenSkillDirs.has(dir)) {
      seenSkillDirs.add(dir);
      skillDirs.push(dir);
    }
  }

  const mcpServers = Object.assign(
    {},
    ...codexOverlays.map((o) => o.mcpServers),
    ...agyMarketplaceOverlays.map((o) => o.mcpServers),
    managedOverlay.mcpServers
  );

  const seenPlugins = new Set();
  const plugins = [];
  for (const p of [...agyOverlays.flatMap((o) => o.plugins), ...codexOverlays.flatMap((o) => o.plugins)]) {
    if (!seenPlugins.has(p.name)) {
      seenPlugins.add(p.name);
      plugins.push(p);
    }
  }

  const seenSkills = new Set();
  const skills = [];
  for (const s of [...agyOverlays.flatMap((o) => o.skills), ...codexOverlays.flatMap((o) => o.skills)]) {
    const key = `${s.pluginName}:${s.name}`;
    if (!seenSkills.has(key)) {
      seenSkills.add(key);
      skills.push(s);
    }
  }

  return { skillDirs, mcpServers, plugins, skills, hooks: isRecord(hooks) ? hooks : {} };
}

export function buildHostMcpTopology({
  dshToolMcpConnection = null,
  computerUseConfig = null,
  stateDir,
  env = process.env,
  includeSharedAppsMcp = true
} = {}) {
  const packageOverlay = collectInstalledPackageCarrierOverlay({ stateDir, env });
  const mcpServers = { ...packageOverlay.mcpServers };

  if (dshToolMcpConnection?.url) {
    mcpServers.opl_studio_dsh = {
      type: "http",
      url: dshToolMcpConnection.url,
      ...(dshToolMcpConnection.bearerToken
        ? { headers: { Authorization: `Bearer ${dshToolMcpConnection.bearerToken}` } }
        : {})
    };
  }

  if (includeSharedAppsMcp) {
    const readOnly = env.OPL_STUDIO_READ_ONLY === "1" || env.OPL_NATIVE_WORKBENCH_READ_ONLY === "1";
    const oplBin = env.OPL_APP_OPL_BIN || env.OPL_COMMAND || "opl";
    const args = readOnly ? ["connect", "mcp-app-stdio", "--read-only"] : ["connect", "mcp-app-stdio"];
    const serverEnv = {};
    const explicitState = stateDir?.trim() || env.OPL_STATE_DIR?.trim();
    if (explicitState) serverEnv.OPL_STATE_DIR = path.resolve(explicitState);
    else if (env.OPL_DATA_DIR?.trim()) serverEnv.OPL_DATA_DIR = path.resolve(env.OPL_DATA_DIR.trim());
    mcpServers["opl-apps"] = {
      type: "stdio",
      command: oplBin,
      args,
      ...(Object.keys(serverEnv).length > 0 ? { env: serverEnv } : {})
    };
  }

  if (computerUseConfig?.enabled && computerUseConfig.cuaHome && computerUseConfig.dshCliEntry && computerUseConfig.command) {
    const consentMode = CUA_SETTINGS_MODES.has(computerUseConfig.consentMode) ? computerUseConfig.consentMode : "elicit";
    const workspace = computerUseConfig.workspace || path.join(computerUseConfig.cuaHome, "workspace");
    mcpServers[DSH_CUA_SERVER_NAME] = {
      type: "stdio",
      command: computerUseConfig.command,
      args: [computerUseConfig.dshCliEntry, "--profile", CUA_PROFILE_NAME],
      env: {
        DSH_HOME: computerUseConfig.cuaHome,
        DSH_CUA_CONSENT: consentMode,
        DSH_CUA_WORKSPACE: workspace,
        ELECTRON_RUN_AS_NODE: "1"
      }
    };
  }

  return {
    mcpServers,
    skillDirs: packageOverlay.skillDirs,
    plugins: packageOverlay.plugins,
    skills: packageOverlay.skills,
    hooks: packageOverlay.hooks
  };
}

export function buildUnifiedPromptInjection({
  prompt = "",
  inputs = [],
  agentSelection,
  turnAgentSelection,
  additionalInstructions,
  handoffSummary,
  codexDelegationUnavailable = false,
  codexSupervisorCtlPath = undefined,
  timeContext = false
} = {}) {
  const blocks = [];
  if (codexDelegationUnavailable) {
    blocks.push("<opl_runtime_capabilities>Codex delegation is unavailable in this environment; complete tasks directly in Antigravity without invoking codex-supervisor.</opl_runtime_capabilities>");
  } else if (typeof codexSupervisorCtlPath === "string" && codexSupervisorCtlPath.trim()) {
    blocks.push([
      "<opl_codex_supervisor_runtime>",
      `Codex supervisor CLI path: ${codexSupervisorCtlPath.trim()}`,
      'Always double-quote "$CODEX_SUPERVISOR_CTL" (or "$CTL") when invoking `node "$CODEX_SUPERVISOR_CTL" ...` because runtime paths may contain spaces.',
      "</opl_codex_supervisor_runtime>"
    ].join("\n"));
  }
  if (typeof handoffSummary === "string" && handoffSummary.trim()) {
    blocks.push(`<opl_cross_backend_handoff>\n${handoffSummary.trim()}\n</opl_cross_backend_handoff>`);
  }
  const activeAgent = normalizeAgentSelection(agentSelection) ?? normalizeAgentSelection(turnAgentSelection);
  if (activeAgent) {
    blocks.push([
      "<opl_standard_agent_selection>",
      JSON.stringify(activeAgent),
      `Activate OPL Standard Agent '${activeAgent.package_id}' (entry '${activeAgent.codex_visible_entry}') and load required skills: ${activeAgent.required_skill_ids.join(", ")}. Do not mutate package installation state.`,
      "</opl_standard_agent_selection>"
    ].join("\n"));
  }
  const skillInputs = (Array.isArray(inputs) ? inputs : []).filter(
    (item) => (item?.type === "skill" || item?.type === "mention") && typeof item.name === "string" && typeof item.path === "string"
  );
  if (skillInputs.length > 0) {
    const lines = skillInputs.map((s) => `- ${s.name}: ${s.path}`);
    blocks.push(`<opl_invoked_skills>\n${lines.join("\n")}\n</opl_invoked_skills>`);
  }
  const imageInputs = (Array.isArray(inputs) ? inputs : []).filter(
    (item) => item?.type === "localImage" && typeof item.path === "string"
  );
  if (imageInputs.length > 0) {
    const lines = imageInputs.map((img) => `- ${img.path}`);
    blocks.push(`<opl_local_attachments>\n${lines.join("\n")}\n</opl_local_attachments>`);
  }
  if (typeof additionalInstructions === "string" && additionalInstructions.trim()) {
    blocks.push(`<opl_developer_instructions>\n${additionalInstructions.trim()}\n</opl_developer_instructions>`);
  }
  if (timeContext) {
    blocks.push(`[Application time context: ${new Date().toISOString()}; timezone: ${Intl.DateTimeFormat().resolvedOptions().timeZone}]`);
  }
  const userText = typeof prompt === "string" ? prompt.trim() : "";
  if (userText) {
    blocks.push(userText);
  }
  return blocks.join("\n\n");
}
