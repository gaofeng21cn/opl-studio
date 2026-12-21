import { spawn } from "node:child_process";
import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { ThreadAdapterError } from "@gaofeng21cn/opl-host-contracts/thread-error";
import { DEFAULT_PERMISSION_PROFILE, AppServerTransportError } from "@gaofeng21cn/opl-host-kit/app-server-protocol";
import {
  buildHostMcpTopology,
  buildUnifiedPromptInjection,
  isAgyThreadId,
  resolveEffectiveStateDir,
  stripAgyThreadIdPrefix,
  toAgyThreadId
} from "@gaofeng21cn/opl-host-kit/host-mcp-topology";
import {
  acquireManagedEngineProcessLease,
  inspectManagedExecutableSlot,
  markManagedEngineHealthy,
  recordManagedEngineLaunchFailure
} from "@gaofeng21cn/opl-host-kit/engine-slot-lifecycle";
import {
  resolveAgyExecutable,
  resolveAgyLaunchEnvironment
} from "./agy-env.mjs";
import { runEmbeddedGeminiTurn } from "./embedded-gemini-harness.mjs";

export const DEFAULT_GEMINI_MODELS = Object.freeze([
  Object.freeze({
    id: "gemini-4-neon",
    model: "gemini-4-neon",
    displayName: "Gemini 4 Neon",
    isDefault: false,
    hidden: false,
    defaultReasoningEffort: "xhigh",
    supportedReasoningEfforts: Object.freeze([
      { reasoningEffort: "low" },
      { reasoningEffort: "medium" },
      { reasoningEffort: "high" },
      { reasoningEffort: "xhigh" }
    ])
  })
]);

const AGY_SUPPORTED_EFFORTS = new Set(["low", "medium", "high", "xhigh", "max"]);
const AGY_EFFORT_ORDER = ["low", "medium", "high", "xhigh", "max", "ultra"];
const PROVIDER_MODELS_CACHE_CAPACITY = 8;
const PROVIDER_MODELS_PROBE_SENTINEL = "__opl_probe_models__";
// Modern AGY CLI (>=1.5.x) advertises Gemini 4+ models; legacy 3.x/2.x gateway entries (e.g. gemini-3.7-flash) fail with 404.
const AGY_SUPPORTED_GATEWAY_GEMINI_RE = /^gemini-(?:[4-9]|\d{2,})(?:[.-]|$)/i;
const AGY_LEGACY_GATEWAY_GEMINI_RE = /^gemini-[0-3](?:[.-]|$)/i;
const AGY_EXCLUDED_MODEL_RE = /embedding|imagen|tts|veo|aqa|robotics|orchestrator/i;

function normalizeAgyEffortToken(rawEffort) {
  if (typeof rawEffort !== "string") return null;
  const normalized = rawEffort.trim().toLowerCase().replace(/\s+/g, " ");
  if (!normalized) return null;
  if (normalized === "extra high" || normalized === "xhigh") return "xhigh";
  if (normalized === "maximum" || normalized === "max") return "max";
  if (AGY_EFFORT_ORDER.includes(normalized)) return normalized;
  return null;
}

export function isAgyGatewayModelAdmitted(modelId, env = process.env) {
  const normalized = String(modelId ?? "").replace(/^models\//i, "").trim();
  if (!normalized || !/^gemini(?:-|$)/i.test(normalized)) return false;
  if (AGY_EXCLUDED_MODEL_RE.test(normalized)) return false;
  if (env?.OPL_AGY_ALLOW_LEGACY_MODELS === "1") return true;
  return AGY_SUPPORTED_GATEWAY_GEMINI_RE.test(normalized);
}

function finalizeGroupedAgyModels(grouped) {
  return [...grouped.values()].map((entry) => {
    const supportedEfforts = entry.efforts.size > 0
      ? AGY_EFFORT_ORDER.filter((effort) => entry.efforts.has(effort))
      : null;
    return {
      name: entry.name,
      displayName: entry.displayName || formatGeminiDisplayName(entry.name),
      ...(supportedEfforts ? { supportedEfforts } : {})
    };
  });
}

export function parseNativeAgyModelsOutput(stdout) {
  if (typeof stdout !== "string" || !stdout.trim()) return [];
  const grouped = new Map();
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || /^available models:?$/i.test(line) || /^fetching/i.test(line)) continue;
    const tabMatch = /^(gemini-[a-z0-9._-]+)\t+(.+)$/i.exec(line);
    const legacyMatch = tabMatch ? null : /^(gemini-[a-z0-9._-]+)(?:\s+-\s+(.+))?$/i.exec(line);
    const match = tabMatch ?? legacyMatch;
    if (!match) continue;
    const rawId = match[1].trim().toLowerCase();
    if (!rawId || AGY_EXCLUDED_MODEL_RE.test(rawId)) continue;
    const rawLabel = match[2]?.trim() ?? "";
    const effortMatch = /^(.+)-(low|medium|high|xhigh|max|ultra)$/i.exec(rawId);
    const baseId = effortMatch ? effortMatch[1] : rawId;
    const parsedEffort = effortMatch ? normalizeAgyEffortToken(effortMatch[2]) : null;
    const cleanedLabel = (effortMatch
      ? rawLabel.replace(/\s*\((?:Low|Medium|High|XHigh|Extra High|Max|Maximum|Ultra)\)\s*$/i, "")
      : rawLabel).trim();

    let entry = grouped.get(baseId);
    if (!entry) {
      entry = {
        name: baseId,
        displayName: cleanedLabel || formatGeminiDisplayName(baseId),
        efforts: new Set()
      };
      grouped.set(baseId, entry);
    } else if (!entry.displayName && cleanedLabel) {
      entry.displayName = cleanedLabel;
    }
    if (parsedEffort) {
      entry.efforts.add(parsedEffort);
    }
  }

  return finalizeGroupedAgyModels(grouped);
}

export function parseAgyProviderModelsOutput(output) {
  if (typeof output !== "string" || !output.trim()) return [];
  const grouped = new Map();
  for (const item of parseNativeAgyModelsOutput(output)) {
    grouped.set(item.name, {
      name: item.name,
      displayName: item.displayName,
      efforts: new Set(item.supportedEfforts ?? [])
    });
  }

  let inAvailableSection = false;
  for (const rawLine of output.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    if (/^available models:?$/i.test(trimmed)) {
      inAvailableSection = true;
      continue;
    }
    if (!inAvailableSection) continue;
    if (/^(?:error|usage|flags):/i.test(trimmed)) {
      inAvailableSection = false;
      continue;
    }
    const labelMatch = /^(Gemini\s+[A-Za-z0-9._-]+(?:\s+[A-Za-z0-9._-]+)*?)(?:\s*\(([^)]+)\))?$/i.exec(trimmed);
    if (!labelMatch) continue;
    const cleanedLabel = labelMatch[1].trim().replace(/\s+/g, " ");
    const baseId = cleanedLabel.toLowerCase().replace(/\s+/g, "-");
    if (!/^gemini(?:-|$)/i.test(baseId) || AGY_EXCLUDED_MODEL_RE.test(baseId)) continue;

    const parsedEfforts = [];
    if (labelMatch[2]) {
      const tokens = labelMatch[2].split(",").map((part) => normalizeAgyEffortToken(part));
      if (tokens.some((token) => token === null)) continue;
      parsedEfforts.push(...tokens);
    }

    let entry = grouped.get(baseId);
    if (!entry) {
      entry = {
        name: baseId,
        displayName: cleanedLabel,
        efforts: new Set()
      };
      grouped.set(baseId, entry);
    } else if (!entry.displayName && cleanedLabel) {
      entry.displayName = cleanedLabel;
    }
    for (const effort of parsedEfforts) {
      entry.efforts.add(effort);
    }
  }

  return finalizeGroupedAgyModels(grouped);
}

function readJsonSafe(filePath) {
  try {
    if (!fs.existsSync(filePath)) return null;
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    return null;
  }
}

function writeJsonAtomic(filePath, value) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  let fd = null;
  try {
    fd = fs.openSync(tempPath, "w", 0o600);
    fs.writeFileSync(fd, `${JSON.stringify(value, null, 2)}\n`, "utf8");
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    fs.renameSync(tempPath, filePath);
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore
      }
    }
    fs.rmSync(tempPath, { force: true });
  }
}

function assertAbsoluteDirectory(targetPath, label) {
  if (typeof targetPath !== "string" || !targetPath.trim() || !path.isAbsolute(targetPath)) {
    throw new AppServerTransportError("invalid_request", `${label} must be an absolute directory path`);
  }
  const resolved = path.resolve(targetPath);
  try {
    if (!fs.statSync(resolved).isDirectory()) {
      throw new AppServerTransportError("invalid_request", `${label} is not a directory: ${resolved}`);
    }
  } catch (error) {
    if (error instanceof AppServerTransportError) throw error;
    throw new AppServerTransportError("invalid_request", `${label} does not exist: ${resolved}`);
  }
  return resolved;
}

function mapPermissionsToAgyFlags(permissions = DEFAULT_PERMISSION_PROFILE) {
  const normalized = String(permissions || DEFAULT_PERMISSION_PROFILE);
  if (normalized === ":danger-full-access" || normalized === "full-access") {
    return ["--mode", "auto", "--dangerously-skip-permissions"];
  }
  if (normalized === ":read-only" || normalized === "read-only" || normalized === "plan") {
    return ["--mode", "plan", "--sandbox"];
  }
  return ["--mode", "accept-edits"];
}

export function normalizeEffortForAgy(modelId, requestedEffort, supportedEfforts = null) {
  const normalizedRequest = normalizeAgyEffortToken(requestedEffort);
  const orderedSupported = Array.isArray(supportedEfforts) && supportedEfforts.length > 0
    ? AGY_EFFORT_ORDER.filter((effort) => supportedEfforts.includes(effort))
    : [];

  if (orderedSupported.length > 0) {
    if (normalizedRequest && orderedSupported.includes(normalizedRequest)) {
      return normalizedRequest;
    }
    if (normalizedRequest) {
      const requestedIdx = AGY_EFFORT_ORDER.indexOf(normalizedRequest);
      const clamped = [...orderedSupported]
        .reverse()
        .find((effort) => AGY_EFFORT_ORDER.indexOf(effort) <= requestedIdx);
      return clamped ?? orderedSupported[0];
    }
    return orderedSupported.at(-1);
  }

  if (normalizedRequest && AGY_SUPPORTED_EFFORTS.has(normalizedRequest)) {
    if (/^gemini(?:-|$)/i.test(String(modelId ?? "")) && normalizedRequest === "max") {
      return "xhigh";
    }
    return normalizedRequest;
  }
  return "xhigh";
}

function formatGeminiDisplayName(modelId) {
  if (modelId === "gemini-4-neon") return "Gemini 4 Neon";
  return modelId
    .split("-")
    .filter(Boolean)
    .map((part) => (/^\d/.test(part) ? part : part.charAt(0).toUpperCase() + part.slice(1)))
    .join(" ");
}

function extractStreamDelta(frame) {
  if (!frame || typeof frame !== "object") return null;
  if (frame.event === "step_update" && frame.step_update && typeof frame.step_update === "object") {
    if (frame.step_update.step_type === "agent_response" && typeof frame.step_update.text_delta === "string" && frame.step_update.text_delta.length > 0) {
      return frame.step_update.text_delta;
    }
    return null;
  }
  if (typeof frame.delta === "string") return frame.delta;
  if (frame.delta && typeof frame.delta.text === "string") return frame.delta.text;
  if (frame.type === "content_block_delta" && typeof frame.delta?.text === "string") return frame.delta.text;
  if (frame.type === "assistant" && typeof frame.text === "string") return frame.text;
  if (frame.type === "assistant" && typeof frame.message?.content === "string") return frame.message.content;
  if (frame.type === "assistant" && Array.isArray(frame.message?.content)) {
    const joined = frame.message.content
      .map((part) => (typeof part?.text === "string" ? part.text : ""))
      .join("");
    if (joined) return joined;
  }
  if (frame.type === "result" && typeof frame.result === "string") return null;
  return null;
}

function extractResultText(frame) {
  if (!frame || typeof frame !== "object") return null;
  if (frame.event === "result" && frame.result && typeof frame.result === "object") {
    if (typeof frame.result.response === "string") return frame.result.response;
    if (typeof frame.result.result === "string") return frame.result.result;
    if (typeof frame.result.text === "string") return frame.result.text;
    return null;
  }
  if (frame.type === "result" && typeof frame.result === "string") return frame.result;
  if (frame.type === "result" && typeof frame.text === "string") return frame.text;
  if (typeof frame.finalMessage === "string") return frame.finalMessage;
  return null;
}

function extractNativeConversationId(frame) {
  if (!frame || typeof frame !== "object") return null;
  for (const source of [frame, frame.step_update, frame.result]) {
    if (!source || typeof source !== "object") continue;
    for (const key of ["conversation_id", "conversationId", "session_id", "sessionId"]) {
      if (typeof source[key] === "string" && source[key].trim()) return source[key].trim();
    }
  }
  return null;
}

export function projectAgyThread(record, scope = {}) {
  const id = toAgyThreadId(record.id);
  const turns = Array.isArray(record.turns) ? record.turns : [];
  const activeTurn = [...turns].reverse().find((turn) => turn?.status === "inProgress") ?? null;
  const status = activeTurn ? { type: "active", activeFlags: [] } : { type: "idle" };
  return {
    id,
    sessionId: id,
    name: record.name ?? null,
    preview: record.preview ?? "",
    summary: record.name ?? record.preview ?? "",
    cwd: record.cwd ?? "",
    workspace: record.cwd ?? "",
    currentWorkspace: Boolean(scope.currentWorkspace && record.cwd === scope.currentWorkspace),
    archived: Boolean(record.archived),
    status,
    state: activeTurn ? "running" : "idle",
    parentThreadId: null,
    sourceKind: "agy_cli",
    executor: "agy_cli",
    createdAt: Number(record.createdAt ?? 0),
    updatedAt: Number(record.updatedAt ?? 0),
    turns,
    ...(activeTurn ? { activeTurnId: activeTurn.id } : {})
  };
}

export class AgyThreadIndexStore {
  constructor({ indexFile }) {
    this.indexFile = indexFile;
  }

  #readDoc() {
    const parsed = readJsonSafe(this.indexFile);
    if (!parsed || parsed.schema !== "opl_studio_agy_threads_index.v1" || typeof parsed.threads !== "object") {
      return { schema: "opl_studio_agy_threads_index.v1", threads: {} };
    }
    return parsed;
  }

  #writeDoc(doc) {
    writeJsonAtomic(this.indexFile, doc);
  }

  get(threadId) {
    const canonicalId = toAgyThreadId(threadId);
    const doc = this.#readDoc();
    return doc.threads[canonicalId] ?? null;
  }

  list() {
    const doc = this.#readDoc();
    return Object.values(doc.threads).sort((a, b) => Number(b.updatedAt ?? 0) - Number(a.updatedAt ?? 0));
  }

  upsert(threadRecord) {
    const canonicalId = toAgyThreadId(threadRecord.id);
    const doc = this.#readDoc();
    doc.threads[canonicalId] = {
      ...doc.threads[canonicalId],
      ...threadRecord,
      id: canonicalId
    };
    this.#writeDoc(doc);
    return doc.threads[canonicalId];
  }

  delete(threadId) {
    const canonicalId = toAgyThreadId(threadId);
    const doc = this.#readDoc();
    const existed = Boolean(doc.threads[canonicalId]);
    delete doc.threads[canonicalId];
    this.#writeDoc(doc);
    return existed;
  }

  healStaleInProgressTurns(activeTurnIds = new Set()) {
    const doc = this.#readDoc();
    let changed = false;
    const nowSec = Math.floor(Date.now() / 1000);
    for (const record of Object.values(doc.threads)) {
      if (!record || !Array.isArray(record.turns)) continue;
      let threadChanged = false;
      const healedTurns = record.turns.map((turn) => {
        if (turn?.status === "inProgress" && !activeTurnIds.has(turn.id)) {
          threadChanged = true;
          return {
            ...turn,
            status: "interrupted",
            error: turn.error ?? "Turn interrupted across host restart"
          };
        }
        return turn;
      });
      if (threadChanged) {
        record.turns = healedTurns;
        record.updatedAt = Math.max(Number(record.updatedAt ?? 0), nowSec);
        changed = true;
      }
    }
    if (changed) {
      this.#writeDoc(doc);
    }
    return changed;
  }
}

export class AgyStreamTransport extends EventEmitter {
  constructor({
    command,
    cwd = process.cwd(),
    stateDir,
    dshHome,
    env = process.env,
    dshToolMcpConnection = null,
    computerUseConfigResolver = null,
    runner = null,
    fetchImpl = globalThis.fetch,
    onMissingBinaryPrewarm = null
  } = {}) {
    super();
    this.explicitCommand = command;
    this.cwd = cwd;
    this.stateDir = stateDir;
    this.dshHome = dshHome;
    this.env = env;
    this.dshToolMcpConnection = dshToolMcpConnection;
    this.computerUseConfigResolver = computerUseConfigResolver;
    this.runner = runner;
    this.fetchImpl = fetchImpl;
    this.onMissingBinaryPrewarm = onMissingBinaryPrewarm;
    this.prewarmTriggered = false;
    this.initialized = false;
    this.disposed = false;
    this.activeTurns = new Map();
    this.deletedThreadIds = new Set();
    this.providerModelsCache = new Map();
    this.providerModelsInflight = new Map();
    const indexRoot = dshHome
      ? path.resolve(dshHome)
      : path.join(resolveEffectiveStateDir(stateDir, env), "studio");
    this.indexStore = new AgyThreadIndexStore({
      indexFile: path.join(indexRoot, "agy-threads-index.json")
    });
    this.indexStore.healStaleInProgressTurns(new Set());
    this.ephemeralSettingsDir = path.join(indexRoot, "agy-run-settings");
  }

  abortAndDeleteThread(threadId) {
    const canonicalId = toAgyThreadId(threadId);
    this.deletedThreadIds.add(canonicalId);
    for (const active of this.activeTurns.values()) {
      if (active.threadId === canonicalId) {
        active.interrupted = true;
        active.deleted = true;
        active.abort?.();
      }
    }
    return this.indexStore.delete(canonicalId);
  }

  #resolveExecutable(launch = null) {
    if (this.explicitCommand === "") return null;
    if (!this.runner && this.env.OPL_AGY_EXECUTION_TIER === "embedded_gemini_l2") {
      const resolvedLaunch = launch ?? resolveAgyLaunchEnvironment({ stateDir: this.stateDir, env: this.env });
      if (resolvedLaunch.apiKeyPresent) return null;
    }
    if (typeof this.explicitCommand === "string" && this.explicitCommand.trim()) {
      return resolveAgyExecutable({ ...this.env, OPL_AGY_BIN: this.explicitCommand.trim() }, this.stateDir);
    }
    return resolveAgyExecutable(this.env, this.stateDir);
  }

  isConfigured() {
    if (this.explicitCommand === "") return false;
    if (this.runner) return true;
    const launch = resolveAgyLaunchEnvironment({ stateDir: this.stateDir, env: this.env });
    if (launch.gatewayWithoutGemini) return false;
    // L1 native `agy` can run with either API key or pre-logged native OAuth;
    // L2 EmbeddedGeminiHarness serves turns whenever API key credentials exist.
    return Boolean(launch.apiKeyPresent || (launch.nativeAuthPossible && this.#resolveExecutable(launch)));
  }

  executionTier() {
    if (this.explicitCommand === "") return "disabled";
    if (this.runner) return "custom_runner";
    const launch = resolveAgyLaunchEnvironment({ stateDir: this.stateDir, env: this.env });
    return this.#resolveExecutable(launch) ? "agy_cli_l1" : "embedded_gemini_l2";
  }

  async start() {
    this.disposed = false;
    this.initialized = true;
    return { available: this.isConfigured(), executionTier: this.executionTier() };
  }

  async stop() {
    for (const active of this.activeTurns.values()) {
      active.abort?.();
    }
    this.activeTurns.clear();
    this.initialized = false;
  }

  clearModelCache() {
    this.nativeModelsCache = null;
    this.providerModelsCache.clear();
  }

  async close() {
    this.disposed = true;
    await this.stop();
  }

  #storeProviderModelsCache(cacheKey, modelsMap, ttlMs) {
    const now = Date.now();
    for (const [key, entry] of this.providerModelsCache.entries()) {
      if (entry.expiresAt <= now) this.providerModelsCache.delete(key);
    }
    if (this.providerModelsCache.has(cacheKey)) {
      this.providerModelsCache.delete(cacheKey);
    }
    while (this.providerModelsCache.size >= PROVIDER_MODELS_CACHE_CAPACITY) {
      const oldestKey = this.providerModelsCache.keys().next().value;
      if (oldestKey === undefined) break;
      this.providerModelsCache.delete(oldestKey);
    }
    this.providerModelsCache.set(cacheKey, {
      expiresAt: now + ttlMs,
      modelsMap
    });
  }

  async #resolveProviderModelsCacheKey(executablePath) {
    try {
      const realExecPath = await fs.promises.realpath(executablePath);
      const stat = await fs.promises.stat(realExecPath);
      return `${realExecPath}:${Math.trunc(stat.mtimeMs)}:${stat.size}`;
    } catch {
      return executablePath;
    }
  }

  async #probeAgyProviderModels(executablePath, launchEnv) {
    if (!executablePath) return null;
    const cacheKey = await this.#resolveProviderModelsCacheKey(executablePath);
    const now = Date.now();
    const cached = this.providerModelsCache.get(cacheKey);
    if (cached && cached.expiresAt > now) {
      return cached.modelsMap;
    }
    const existingInflight = this.providerModelsInflight.get(cacheKey);
    if (existingInflight) {
      return existingInflight;
    }

    const probePromise = (async () => {
      let probeSettingsPath = null;
      try {
        fs.mkdirSync(this.ephemeralSettingsDir, { recursive: true });
        probeSettingsPath = path.join(
          this.ephemeralSettingsDir,
          `probe-settings-${process.pid}-${crypto.randomUUID()}.json`
        );
        writeJsonAtomic(probeSettingsPath, { modelProvider: "gemini" });
      } catch {
        if (probeSettingsPath) fs.rmSync(probeSettingsPath, { force: true });
        this.#storeProviderModelsCache(cacheKey, null, 15_000);
        return null;
      }

      const probeEnv = {
        ...launchEnv,
        GEMINI_API_KEY: launchEnv?.GEMINI_API_KEY?.trim() || "opl-provider-catalog-probe"
      };

      return await new Promise((resolve) => {
        let settled = false;
        let stdout = "";
        let stderr = "";
        let killEscalationTimer = null;
        let slotLease = null;
        const cleanup = () => {
          slotLease?.releaseSync();
          slotLease = null;
          if (killEscalationTimer) {
            clearTimeout(killEscalationTimer);
            killEscalationTimer = null;
          }
          if (probeSettingsPath) {
            fs.rmSync(probeSettingsPath, { force: true });
            probeSettingsPath = null;
          }
        };
        const finish = (modelsMap, ttlMs) => {
          if (settled) return;
          settled = true;
          cleanup();
          this.#storeProviderModelsCache(cacheKey, modelsMap, ttlMs);
          resolve(modelsMap);
        };

        const managedSlot = inspectManagedExecutableSlot(executablePath, "agy", probeEnv);
        let child;
        try {
          child = spawn(
            executablePath,
            [
              "--print=probe",
              "--model", PROVIDER_MODELS_PROBE_SENTINEL,
              "--mode", "plan",
              "--sandbox",
              "--settings", probeSettingsPath
            ],
            {
              cwd: this.cwd,
              env: probeEnv,
              stdio: ["ignore", "pipe", "pipe"]
            }
          );
        } catch {
          finish(null, 15_000);
          return;
        }
        slotLease = managedSlot && child.pid
          ? acquireManagedEngineProcessLease({ ...managedSlot, pid: child.pid })
          : null;
        const timer = setTimeout(() => {
          if (child.exitCode === null) {
            child.kill("SIGTERM");
            killEscalationTimer = setTimeout(() => {
              if (child.exitCode === null) {
                try { child.kill("SIGKILL"); } catch {}
              }
            }, 500);
            killEscalationTimer.unref?.();
          }
          finish(null, 15_000);
        }, 3_500);
        child.stdout.setEncoding("utf8");
        child.stderr.setEncoding("utf8");
        child.stdout.on("data", (chunk) => { stdout = `${stdout}${chunk}`.slice(0, 32_000); });
        child.stderr.on("data", (chunk) => { stderr = `${stderr}${chunk}`.slice(0, 32_000); });
        child.once("error", () => {
          clearTimeout(timer);
          finish(null, 15_000);
        });
        child.once("exit", () => {
          clearTimeout(timer);
          const discovered = parseAgyProviderModelsOutput(`${stdout}\n${stderr}`);
          if (discovered.length === 0) {
            finish(null, 15_000);
            return;
          }
          const map = new Map(discovered.map((entry) => [entry.name, entry]));
          finish(map, 300_000);
        });
      });
    })();

    this.providerModelsInflight.set(cacheKey, probePromise);
    try {
      return await probePromise;
    } finally {
      if (this.providerModelsInflight.get(cacheKey) === probePromise) {
        this.providerModelsInflight.delete(cacheKey);
      }
    }
  }

  async #probeNativeAgyModels(executablePath, launchEnv) {
    const now = Date.now();
    if (
      this.nativeModelsCache
      && this.nativeModelsCache.executablePath === executablePath
      && this.nativeModelsCache.expiresAt > now
    ) {
      return this.nativeModelsCache.models;
    }
    const parsedModels = await new Promise((resolve) => {
      let settled = false;
      let stdout = "";
      let stderr = "";
      const finish = (models, ttlMs) => {
        if (settled) return;
        settled = true;
        this.nativeModelsCache = { executablePath, expiresAt: Date.now() + ttlMs, models };
        resolve(models);
      };
      const managedSlot = inspectManagedExecutableSlot(executablePath, "agy", launchEnv);
      let child;
      try {
        child = spawn(executablePath, ["models"], {
          cwd: this.cwd,
          env: launchEnv,
          stdio: ["ignore", "pipe", "pipe"]
        });
      } catch {
        finish([], 15_000);
        return;
      }
      const slotLease = managedSlot && child.pid
        ? acquireManagedEngineProcessLease({ ...managedSlot, pid: child.pid })
        : null;
      const timer = setTimeout(() => {
        if (child.exitCode === null) child.kill("SIGTERM");
        finish([], 15_000);
      }, 3_500);
      child.stdout.setEncoding("utf8");
      child.stderr.setEncoding("utf8");
      child.stdout.on("data", (chunk) => { stdout = `${stdout}${chunk}`.slice(0, 32_000); });
      child.stderr.on("data", (chunk) => { stderr = `${stderr}${chunk}`.slice(0, 16_000); });
      child.once("error", () => {
        slotLease?.releaseSync();
        clearTimeout(timer);
        finish([], 15_000);
      });
      child.once("exit", (code) => {
        slotLease?.releaseSync();
        clearTimeout(timer);
        const combined = `${stdout}\n${stderr}`;
        if (code !== 0 || /not signed in|authentication required|log in from|sign in/i.test(combined)) {
          finish([], 15_000);
          return;
        }
        const discovered = parseNativeAgyModelsOutput(stdout);
        if (managedSlot && discovered.length > 0) {
          void markManagedEngineHealthy(managedSlot).catch(() => {});
        }
        finish(discovered, discovered.length > 0 ? 60_000 : 15_000);
      });
    });
    return parsedModels;
  }

  async listModels() {
    if (this.explicitCommand === "") {
      return { data: [], nextCursor: null };
    }
    const launch = resolveAgyLaunchEnvironment({ stateDir: this.stateDir, env: this.env });
    if (launch.gatewayWithoutGemini) {
      return { data: [], nextCursor: null };
    }

    const byId = new Map();
    const recordModel = (raw, { intersectGateway = false, cliCatalog = null } = {}) => {
      const rawName = String(raw?.name ?? raw?.id ?? "").replace(/^models\//i, "").trim().toLowerCase();
      if (!rawName || !/^gemini(?:-|$)/i.test(rawName)) return;
      if (AGY_EXCLUDED_MODEL_RE.test(rawName)) return;
      if (intersectGateway) {
        if (cliCatalog && cliCatalog.size > 0) {
          if (!cliCatalog.has(rawName)) return;
          if (this.env?.OPL_AGY_ALLOW_LEGACY_MODELS !== "1" && AGY_LEGACY_GATEWAY_GEMINI_RE.test(rawName)) {
            return;
          }
        } else if (!isAgyGatewayModelAdmitted(rawName, this.env)) {
          return;
        }
      }
      if (byId.has(rawName)) return;

      const cliEntry = cliCatalog?.get(rawName) ?? null;
      const cliEfforts = Array.isArray(cliEntry?.supportedEfforts) && cliEntry.supportedEfforts.length > 0
        ? cliEntry.supportedEfforts
        : null;
      const rawEfforts = Array.isArray(raw?.supportedEfforts) && raw.supportedEfforts.length > 0
        ? AGY_EFFORT_ORDER.filter((effort) =>
            raw.supportedEfforts.some((candidate) => normalizeAgyEffortToken(candidate) === effort)
          )
        : null;
      let supportedEfforts;
      if (cliEfforts && rawEfforts && rawEfforts.length > 0) {
        const intersectedEfforts = cliEfforts.filter((effort) => rawEfforts.includes(effort));
        supportedEfforts = intersectedEfforts.length > 0 ? intersectedEfforts : cliEfforts;
      } else {
        supportedEfforts = cliEfforts
          ?? (rawEfforts && rawEfforts.length > 0 ? rawEfforts : ["low", "medium", "high", "xhigh"]);
      }
      const defaultEffort = supportedEfforts.at(-1) ?? "xhigh";
      byId.set(rawName, {
        id: rawName,
        model: rawName,
        displayName:
          String(raw?.displayName ?? "").trim()
          || cliEntry?.displayName
          || formatGeminiDisplayName(rawName),
        isDefault: false,
        hidden: false,
        defaultReasoningEffort: defaultEffort,
        supportedReasoningEfforts: supportedEfforts.map((reasoningEffort) => ({ reasoningEffort }))
      });
    };

    const discoveryBaseUrl = launch.discoveryBaseUrl
      ?? launch.baseUrl
      ?? (this.env.GOOGLE_GEMINI_BASE_URL
        ? this.env.GOOGLE_GEMINI_BASE_URL.replace(/\/+$/, "").replace(/\/(v1beta|v1)$/i, "")
        : null);

    if ((launch.apiKeyPresent || this.runner) && discoveryBaseUrl && typeof this.fetchImpl === "function") {
      const executable = !this.runner ? this.#resolveExecutable(launch) : null;
      const cliCatalogPromise = executable?.path
        ? this.#probeAgyProviderModels(executable.path, launch.env)
        : Promise.resolve(null);
      let cliCatalogResolved = false;
      let cliCatalog = null;
      const readCliCatalog = async () => {
        if (!cliCatalogResolved) {
          cliCatalog = await cliCatalogPromise;
          cliCatalogResolved = true;
        }
        return cliCatalog;
      };
      const headers = launch.env.GEMINI_API_KEY
        ? {
            "x-goog-api-key": launch.env.GEMINI_API_KEY,
            Authorization: `Bearer ${launch.env.GEMINI_API_KEY}`
          }
        : {};
      const candidatePaths = discoveryBaseUrl.includes("googleapis.com")
        ? ["/v1beta/models"]
        : ["/v1beta/models", "/v1/models"];
      for (const suffix of candidatePaths) {
        try {
          const res = await this.fetchImpl(`${discoveryBaseUrl}${suffix}`, {
            method: "GET",
            headers,
            signal: AbortSignal.timeout(3_500)
          });
          if (res?.ok) {
            const payload = await res.json();
            const rawModels = Array.isArray(payload?.models)
              ? payload.models
              : Array.isArray(payload?.data)
                ? payload.data
                : [];
            const resolvedCliCatalog = await readCliCatalog();
            for (const raw of rawModels) {
              recordModel(raw, { intersectGateway: true, cliCatalog: resolvedCliCatalog });
            }
            if (byId.size > 0) break;
          }
        } catch {
          // Strictly fail-open: unauthorized, missing group, or offline yields empty Gemini list.
        }
      }
      await readCliCatalog().catch(() => null);
    } else if (!launch.apiKeyPresent && !this.runner && launch.nativeAuthPossible) {
      const executable = this.#resolveExecutable(launch);
      if (executable?.path) {
        const nativeModels = await this.#probeNativeAgyModels(executable.path, launch.env);
        for (const raw of nativeModels) recordModel(raw);
      }
    }

    const ordered = [...byId.values()].sort((left, right) => {
      if (left.id === "gemini-4-neon" && right.id !== "gemini-4-neon") return -1;
      if (right.id === "gemini-4-neon" && left.id !== "gemini-4-neon") return 1;
      return 0;
    });

    return { data: ordered, nextCursor: null };
  }

  async listCapabilities() {
    const topology = buildHostMcpTopology({
      dshToolMcpConnection: this.dshToolMcpConnection,
      computerUseConfig: this.computerUseConfigResolver?.() ?? null,
      stateDir: this.stateDir,
      env: this.env,
      includeSharedAppsMcp: true
    });
    return {
      skills: topology.skills,
      plugins: topology.plugins,
      apps: [],
      errors: []
    };
  }

  async sendMessage(request) {
    return this.#executeTurn(request, { waitForCompletion: true });
  }

  async acceptMessage(request) {
    return this.#executeTurn(request, { waitForCompletion: false });
  }

  async interruptMessage({ threadId, turnId }) {
    if (typeof threadId !== "string" || !threadId.trim() || typeof turnId !== "string" || !turnId.trim()) {
      throw new AppServerTransportError("invalid_request", "turn/interrupt requires threadId and turnId");
    }
    const active = this.activeTurns.get(turnId);
    if (active) {
      active.interrupted = true;
      active.abort?.();
    }
    return {
      executor: "agy_cli",
      transport: "stream_json_stdio",
      threadId: toAgyThreadId(threadId),
      turnId,
      accepted: true
    };
  }

  #triggerBackgroundAgyPrewarm() {
    if (this.prewarmTriggered || typeof this.onMissingBinaryPrewarm !== "function") return;
    this.prewarmTriggered = true;
    Promise.resolve()
      .then(() => this.onMissingBinaryPrewarm())
      .catch(() => {
        this.prewarmTriggered = false;
      });
  }

  async #executeTurn({
    autoReview = false,
    timeContext = false,
    prompt = "",
    inputs = [],
    threadId,
    agentSelection,
    turnAgentSelection,
    additionalInstructions,
    handoffSummary,
    model,
    reasoningEffort,
    permissions = DEFAULT_PERMISSION_PROFILE,
    cwd
  } = {}, { waitForCompletion = true } = {}) {
    if (typeof autoReview !== "boolean" || typeof timeContext !== "boolean") {
      throw new AppServerTransportError("invalid_request", "Execution preferences must be booleans");
    }

    const launch = resolveAgyLaunchEnvironment({ stateDir: this.stateDir, env: this.env });
    const executable = this.runner ? { path: "agy-runner", source: "runner" } : this.#resolveExecutable(launch);
    const nativeAgyReady = Boolean(executable) && !launch.gatewayWithoutGemini;
    if (!this.runner && !launch.apiKeyPresent && !nativeAgyReady) {
      throw new AppServerTransportError(
        "agy_model_access_unconfigured",
        "Gemini model access is not available for the current account or environment."
      );
    }
    if (!this.runner && !executable) {
      this.#triggerBackgroundAgyPrewarm();
    }

    const nowSec = Math.floor(Date.now() / 1000);
    let existingRecord = null;
    let workingDirectory;
    let canonicalThreadId;
    let isNewThread = false;

    if (threadId) {
      existingRecord = this.indexStore.get(threadId);
      if (!existingRecord) {
        throw new ThreadAdapterError("thread_not_found", `Unknown AGY thread: ${threadId}`, { threadId }, 404);
      }
      if (cwd !== undefined && path.resolve(cwd) !== path.resolve(existingRecord.cwd)) {
        throw new AppServerTransportError("invalid_request", "An existing conversation workspace is owned by its canonical thread");
      }
      workingDirectory = existingRecord.cwd;
      canonicalThreadId = existingRecord.id;
    } else {
      workingDirectory = assertAbsoluteDirectory(cwd ?? this.cwd, "selected workspace");
      const rawId = `conv-${crypto.randomUUID()}`;
      canonicalThreadId = toAgyThreadId(rawId);
      isNewThread = true;
      const preview = String(prompt ?? "").trim().slice(0, 120) || "Gemini Conversation";
      existingRecord = this.indexStore.upsert({
        id: canonicalThreadId,
        nativeConversationId: null,
        name: null,
        preview,
        cwd: workingDirectory,
        archived: false,
        createdAt: nowSec,
        updatedAt: nowSec,
        turns: []
      });
    }

    const priorTurns = Array.isArray(existingRecord.turns) ? [...existingRecord.turns] : [];
    const resolvedModel = typeof model === "string" && model.trim() ? model.trim().toLowerCase() : "gemini-4-neon";
    let modelSupportedEfforts = null;
    if (!this.runner && executable?.path) {
      if (launch.apiKeyPresent || Boolean(launch.env?.GOOGLE_GEMINI_BASE_URL)) {
        const cliCatalog = await this.#probeAgyProviderModels(executable.path, launch.env);
        modelSupportedEfforts = cliCatalog?.get(resolvedModel)?.supportedEfforts ?? null;
      } else if (
        this.nativeModelsCache
        && this.nativeModelsCache.executablePath === executable.path
        && this.nativeModelsCache.expiresAt > Date.now()
      ) {
        const matched = this.nativeModelsCache.models.find((entry) => entry.name === resolvedModel);
        modelSupportedEfforts = matched?.supportedEfforts ?? null;
      }
    }
    const resolvedEffort = normalizeEffortForAgy(resolvedModel, reasoningEffort, modelSupportedEfforts);
    const turnId = `agy-turn-${crypto.randomUUID()}`;
    const contextualPrompt = buildUnifiedPromptInjection({
      prompt,
      inputs,
      agentSelection: isNewThread ? agentSelection : undefined,
      turnAgentSelection: isNewThread ? turnAgentSelection : (turnAgentSelection ?? agentSelection),
      additionalInstructions: isNewThread ? additionalInstructions : undefined,
      codexDelegationUnavailable: priorTurns.length === 0 && launch.env.OPL_CODEX_DELEGATION_UNAVAILABLE === "1",
      handoffSummary,
      timeContext
    });

    const topology = buildHostMcpTopology({
      dshToolMcpConnection: this.dshToolMcpConnection,
      computerUseConfig: this.computerUseConfigResolver?.() ?? null,
      stateDir: this.stateDir,
      env: this.env,
      includeSharedAppsMcp: true
    });

    const agyHomeDir = launch.env.GEMINI_HOME;
    if (agyHomeDir && fs.existsSync(agyHomeDir)) {
      try {
        if (Object.keys(topology.mcpServers ?? {}).length > 0) {
          const mcpConfigPath = path.join(agyHomeDir, ".gemini", "config", "mcp_config.json");
          const existingMcp = readJsonSafe(mcpConfigPath);
          const baseServers = existingMcp?.mcpServers && typeof existingMcp.mcpServers === "object"
            ? existingMcp.mcpServers
            : {};
          writeJsonAtomic(mcpConfigPath, {
            ...(existingMcp && typeof existingMcp === "object" ? existingMcp : {}),
            mcpServers: { ...baseServers, ...topology.mcpServers }
          });
        }
      } catch {
        // Fail open: ephemeral invocation still works when managed home config is read-only.
      }
    }

    fs.mkdirSync(this.ephemeralSettingsDir, { recursive: true });
    const settingsFilePath = path.join(this.ephemeralSettingsDir, `settings-${turnId}.json`);
    writeJsonAtomic(settingsFilePath, launch.apiKeyPresent || Boolean(launch.env?.GOOGLE_GEMINI_BASE_URL) ? { modelProvider: "gemini" } : {});

    const cliArgs = [
      "--print=",
      "--input-format", "stream-json",
      "--output-format", "stream-json",
      "--model", resolvedModel,
      "--effort", resolvedEffort,
      ...mapPermissionsToAgyFlags(permissions),
      "--settings", settingsFilePath,
      "--add-dir", workingDirectory,
      ...(fs.existsSync(agyHomeDir) ? ["--add-dir", agyHomeDir] : []),
      ...(existingRecord.nativeConversationId ? ["--conversation", existingRecord.nativeConversationId] : [])
    ];

    const activeTier = this.runner ? "custom_runner" : executable ? "agy_cli_l1" : "embedded_gemini_l2";
    const inProgressTurn = {
      id: turnId,
      status: "inProgress",
      model: resolvedModel,
      effort: resolvedEffort,
      executionTier: activeTier,
      items: [
        {
          id: `${turnId}:user`,
          type: "userMessage",
          content: [{ type: "text", text: String(prompt ?? "") }]
        }
      ]
    };

    const updatedWithInProgress = this.indexStore.upsert({
      ...existingRecord,
      updatedAt: Math.floor(Date.now() / 1000),
      turns: [...priorTurns, inProgressTurn]
    });

    if (isNewThread) {
      this.emit("event", {
        method: "thread/started",
        params: { thread: projectAgyThread(updatedWithInProgress, { currentWorkspace: this.cwd }) }
      });
    }

    const runPromise = this.#runTurnProcess({
      executablePath: executable?.path ?? null,
      cliArgs,
      launchEnv: launch.env,
      agyHomeDir,
      priorTurns,
      workingDirectory,
      canonicalThreadId,
      turnId,
      rawPrompt: String(prompt ?? ""),
      contextualPrompt,
      resolvedModel,
      resolvedEffort,
      permissions,
      settingsFilePath,
      topology
    });

    const acceptance = {
      executor: "agy_cli",
      executionTier: activeTier,
      transport: executable || this.runner ? "stream_json_stdio" : "embedded_gemini_http",
      threadId: canonicalThreadId,
      turnId
    };

    if (!waitForCompletion) {
      runPromise.catch(() => {});
      return acceptance;
    }

    return runPromise;
  }

  async #runTurnProcess({
    executablePath,
    cliArgs,
    launchEnv,
    agyHomeDir,
    priorTurns,
    workingDirectory,
    canonicalThreadId,
    turnId,
    rawPrompt,
    contextualPrompt,
    resolvedModel,
    resolvedEffort,
    permissions,
    settingsFilePath,
    topology
  }) {
    let eventCount = 0;
    const emitTracked = (event) => {
      eventCount += 1;
      this.emit("event", event);
    };

    emitTracked({
      method: "turn/started",
      params: {
        threadId: canonicalThreadId,
        turn: { id: turnId, status: "inProgress" }
      }
    });

    const activeState = { threadId: canonicalThreadId, interrupted: false, deleted: false, abort: null };
    this.activeTurns.set(turnId, activeState);

    let accumulatedText = "";
    let explicitResultText = null;
    let nativeConversationId = null;
    let turnStatus = "completed";
    let turnError = null;
    let usedTier = this.runner ? "custom_runner" : executablePath ? "agy_cli_l1" : "embedded_gemini_l2";

    const handleDelta = (delta) => {
      if (!delta) return;
      accumulatedText += delta;
      emitTracked({
        method: "item/agentMessage/delta",
        params: {
          threadId: canonicalThreadId,
          turnId,
          itemId: `${turnId}:agent`,
          delta
        }
      });
    };

    try {
      if (this.runner) {
        const result = await this.runner({
          command: executablePath ?? "agy-runner",
          args: cliArgs,
          cwd: workingDirectory,
          env: launchEnv,
          threadId: canonicalThreadId,
          rawThreadId: stripAgyThreadIdPrefix(canonicalThreadId),
          turnId,
          prompt: rawPrompt,
          contextualPrompt,
          model: resolvedModel,
          effort: resolvedEffort,
          permissions,
          settingsFilePath,
          topology,
          emitDelta: handleDelta,
          registerAbort: (fn) => { activeState.abort = fn; }
        });
        if (activeState.interrupted || result?.interrupted) {
          turnStatus = "interrupted";
        } else if (typeof result?.finalMessage === "string") {
          if (!accumulatedText && result.finalMessage) {
            handleDelta(result.finalMessage);
          }
          explicitResultText = result.finalMessage;
        } else if (typeof result === "string") {
          if (!accumulatedText && result) handleDelta(result);
          explicitResultText = result;
        }
        if (typeof result?.nativeConversationId === "string" && result.nativeConversationId.trim()) {
          nativeConversationId = result.nativeConversationId.trim();
        }
      } else if (executablePath) {
        const runEmbeddedFallback = async () => {
          usedTier = "embedded_gemini_l2";
          turnError = null;
          accumulatedText = "";
          explicitResultText = null;
          const embeddedResult = await runEmbeddedGeminiTurn({
            launchEnv,
            workingDirectory,
            agyHomeDir,
            priorTurns,
            contextualPrompt,
            model: resolvedModel,
            effort: resolvedEffort,
            permissions,
            topology,
            emitDelta: handleDelta,
            registerAbort: (fn) => { activeState.abort = fn; },
            fetchImpl: this.fetchImpl
          });
          if (activeState.interrupted || embeddedResult?.interrupted) {
            turnStatus = "interrupted";
          } else if (typeof embeddedResult?.finalMessage === "string") {
            explicitResultText = embeddedResult.finalMessage;
          }
        };
        try {
          await new Promise((resolve, reject) => {
            const managedSlot = inspectManagedExecutableSlot(executablePath, "agy", launchEnv);
            const launchedAtMs = Date.now();
            const child = spawn(executablePath, cliArgs, {
              cwd: workingDirectory,
              env: launchEnv,
              stdio: ["pipe", "pipe", "pipe"]
            });
            const turnLease = managedSlot && child.pid
              ? acquireManagedEngineProcessLease({ ...managedSlot, pid: child.pid })
              : null;
            activeState.abort = () => {
              if (child.exitCode === null) child.kill("SIGTERM");
            };
            let stderrTail = "";
            let buffered = "";
            child.stderr.setEncoding("utf8");
            child.stderr.on("data", (chunk) => {
              stderrTail = `${stderrTail}${chunk}`.slice(-8_000);
            });
            child.stdout.setEncoding("utf8");
            const consumeLine = (line) => {
              const trimmed = line.trim();
              if (!trimmed) return;
              try {
                const frame = JSON.parse(trimmed);
                const convId = extractNativeConversationId(frame);
                if (convId) nativeConversationId = convId;
                const delta = extractStreamDelta(frame);
                if (delta) handleDelta(delta);
                const finalText = extractResultText(frame);
                if (finalText !== null) explicitResultText = finalText;
                if (frame.type === "error" || frame.is_error === true) {
                  turnError = frame.error?.message ?? frame.message ?? frame.result ?? "AGY execution reported an error";
                } else if (
                  frame.event === "result"
                  && frame.result
                  && typeof frame.result === "object"
                  && (frame.result.status === "ERROR" || frame.result.status === "FAILED" || frame.result.is_error === true)
                ) {
                  turnError = frame.result.error?.message ?? frame.result.error ?? frame.result.response ?? "AGY execution reported an error";
                }
              } catch {
                handleDelta(`${line}\n`);
              }
            };
            child.stdout.on("data", (chunk) => {
              buffered += chunk;
              let nl;
              while ((nl = buffered.indexOf("\n")) !== -1) {
                const line = buffered.slice(0, nl);
                buffered = buffered.slice(nl + 1);
                consumeLine(line);
              }
            });
            child.stdout.on("end", () => {
              if (buffered) consumeLine(buffered);
              buffered = "";
            });
            child.once("error", (err) => {
              turnLease?.releaseSync();
              void (async () => {
                if (managedSlot && !activeState.interrupted) {
                  await recordManagedEngineLaunchFailure({
                    ...managedSlot,
                    elapsedMs: Date.now() - launchedAtMs
                  }).catch(() => {});
                }
                reject(new AppServerTransportError("agy_execution_failed", `Failed to launch agy: ${err.message}`));
              })();
            });
            child.once("exit", (code, signal) => {
              turnLease?.releaseSync();
              if (activeState.interrupted || signal === "SIGTERM" || signal === "SIGINT") {
                turnStatus = "interrupted";
                resolve();
                return;
              }
              if (code !== 0 && !accumulatedText && explicitResultText === null) {
                void (async () => {
                  if (managedSlot) {
                    await recordManagedEngineLaunchFailure({
                      ...managedSlot,
                      elapsedMs: Date.now() - launchedAtMs
                    }).catch(() => {});
                  }
                  reject(new AppServerTransportError(
                    "agy_execution_failed",
                    `agy exited with code ${code ?? signal ?? "unknown"}: ${stderrTail.trim() || "unknown error"}`
                  ));
                })();
                return;
              }
              if (managedSlot && code === 0) {
                void markManagedEngineHealthy(managedSlot).catch(() => {});
              }
              resolve();
            });

            const inputPayload = JSON.stringify({
              event: "user",
              message: {
                role: "user",
                content: contextualPrompt
              }
            });
            child.stdin?.on("error", (err) => {
              if (err?.code === "EPIPE" || err?.code === "ERR_STREAM_DESTROYED") return;
              turnError = err instanceof Error ? err.message : String(err);
            });
            try {
              if (child.stdin && !child.stdin.destroyed && child.stdin.writable) {
                child.stdin.write(`${inputPayload}\n`);
                child.stdin.end();
              }
            } catch (err) {
              if (err?.code !== "EPIPE" && err?.code !== "ERR_STREAM_DESTROYED") throw err;
            }
          });
          if (!activeState.interrupted && launchEnv?.GEMINI_API_KEY?.trim() && !accumulatedText && !explicitResultText) {
            console.warn("[opl-agy-native] agy L1 returned empty output under API-key mode; falling back to embedded_gemini_l2");
            await runEmbeddedFallback();
          }
        } catch (cliErr) {
          if (!activeState.interrupted && launchEnv?.GEMINI_API_KEY?.trim() && !accumulatedText) {
            console.warn(`[opl-agy-native] agy L1 failed (${cliErr?.message ?? cliErr}); falling back to embedded_gemini_l2`);
            await runEmbeddedFallback();
          } else {
            throw cliErr;
          }
        }
      } else {
        usedTier = "embedded_gemini_l2";
        const embeddedResult = await runEmbeddedGeminiTurn({
          launchEnv,
          workingDirectory,
          agyHomeDir,
          priorTurns,
          contextualPrompt,
          model: resolvedModel,
          effort: resolvedEffort,
          permissions,
          topology,
          emitDelta: handleDelta,
          registerAbort: (fn) => { activeState.abort = fn; },
          fetchImpl: this.fetchImpl
        });
        if (activeState.interrupted || embeddedResult?.interrupted) {
          turnStatus = "interrupted";
        } else if (typeof embeddedResult?.finalMessage === "string") {
          explicitResultText = embeddedResult.finalMessage;
        }
      }
    } catch (error) {
      turnStatus = activeState.interrupted ? "interrupted" : "failed";
      turnError = error instanceof Error ? error.message : String(error);
      if (!activeState.deleted && !this.deletedThreadIds.has(canonicalThreadId)) {
        const current = this.indexStore.get(canonicalThreadId);
        if (current) {
          const failedTurn = {
            id: turnId,
            status: turnStatus,
            model: resolvedModel,
            effort: resolvedEffort,
            executionTier: usedTier,
            error: turnError,
            items: [
              { id: `${turnId}:user`, type: "userMessage", content: [{ type: "text", text: rawPrompt }] }
            ]
          };
          this.indexStore.upsert({
            ...current,
            updatedAt: Math.floor(Date.now() / 1000),
            turns: (current.turns ?? []).map((t) => (t.id === turnId ? failedTurn : t))
          });
        }
        emitTracked({
          method: "turn/completed",
          params: {
            threadId: canonicalThreadId,
            turn: { id: turnId, status: turnStatus, error: turnError }
          }
        });
      }
      throw error;
    } finally {
      this.activeTurns.delete(turnId);
      fs.rmSync(settingsFilePath, { force: true });
    }

    if (activeState.deleted || this.deletedThreadIds.has(canonicalThreadId)) {
      throw new ThreadAdapterError(
        "thread_not_found",
        `AGY thread was deleted while turn was running: ${canonicalThreadId}`,
        { threadId: canonicalThreadId, turnId },
        404
      );
    }

    const current = this.indexStore.get(canonicalThreadId);
    if (!current) {
      throw new ThreadAdapterError(
        "thread_not_found",
        `AGY thread no longer exists: ${canonicalThreadId}`,
        { threadId: canonicalThreadId, turnId },
        404
      );
    }

    if (turnError && turnStatus === "completed" && !accumulatedText && !explicitResultText) {
      turnStatus = "failed";
    }

    const finalMessage = explicitResultText ?? accumulatedText;
    emitTracked({
      method: "item/completed",
      params: {
        threadId: canonicalThreadId,
        turnId,
        item: {
          id: `${turnId}:agent`,
          type: "agentMessage",
          text: finalMessage
        }
      }
    });

    const completedTurn = {
      id: turnId,
      status: turnStatus,
      model: resolvedModel,
      effort: resolvedEffort,
      executionTier: usedTier,
      items: [
        {
          id: `${turnId}:user`,
          type: "userMessage",
          content: [{ type: "text", text: rawPrompt }]
        },
        {
          id: `${turnId}:agent`,
          type: "agentMessage",
          text: finalMessage
        }
      ]
    };

    const existingTurns = Array.isArray(current.turns) ? current.turns : [];
    const hasPlaceholder = existingTurns.some((t) => t.id === turnId);
    const nextTurns = hasPlaceholder
      ? existingTurns.map((t) => (t.id === turnId ? completedTurn : t))
      : [...existingTurns, completedTurn];

    const savedRecord = this.indexStore.upsert({
      ...current,
      ...(nativeConversationId ? { nativeConversationId } : {}),
      preview: current.preview || rawPrompt.slice(0, 120) || finalMessage.slice(0, 120),
      updatedAt: Math.floor(Date.now() / 1000),
      turns: nextTurns
    });

    const completedNotification = {
      threadId: canonicalThreadId,
      turn: completedTurn
    };
    emitTracked({
      method: "turn/completed",
      params: completedNotification
    });

    const canonicalThread = projectAgyThread(savedRecord, { currentWorkspace: this.cwd });
    return {
      executor: "agy_cli",
      executionTier: usedTier,
      transport: usedTier === "embedded_gemini_l2" ? "embedded_gemini_http" : "stream_json_stdio",
      threadId: canonicalThreadId,
      turnId,
      finalMessage,
      eventCount,
      completed: completedNotification,
      canonicalThread,
      canonicalThreadReadback: { thread: canonicalThread },
      cwd: workingDirectory,
      permissions
    };
  }
}

export class AgyThreadAdapter extends EventEmitter {
  constructor(transport) {
    super();
    this.transport = transport;
    this.transport.on("event", (event) => this.emit("event", event));
  }

  capabilities() {
    return {
      available: this.transport.isConfigured(),
      executionTier: this.transport.executionTier(),
      transport: this.transport.executionTier() === "embedded_gemini_l2" ? "embedded_gemini_http" : "agy_stream_json_stdio",
      threadStoreOwner: "agy_cli_conversations"
    };
  }

  async listThreads(request = {}) {
    const workspaceFilter = Array.isArray(request.workspace)
      ? request.workspace
      : typeof request.workspace === "string" && request.workspace
        ? [request.workspace]
        : [];
    const searchTerm = typeof request.searchTerm === "string" ? request.searchTerm.trim().toLowerCase() : "";

    const records = this.transport.indexStore.list();
    let projected = records.map((record) => {
      const base = projectAgyThread(record, { currentWorkspace: this.transport.cwd });
      return { ...base, turns: [] };
    });

    projected = projected.filter((thread) => {
      if (typeof request.archived === "boolean" && thread.archived !== request.archived) return false;
      if (workspaceFilter.length > 0 && !workspaceFilter.includes(thread.workspace)) return false;
      if (searchTerm) {
        const hay = `${thread.summary ?? ""} ${thread.preview ?? ""}`.toLowerCase();
        if (!hay.includes(searchTerm)) return false;
      }
      return true;
    });

    if (Number.isFinite(request.limit) && request.limit > 0) {
      projected = projected.slice(0, request.limit);
    }

    return { data: projected, nextCursor: null };
  }

  async readThread({ threadId, includeTurns = false } = {}) {
    if (!isAgyThreadId(threadId)) {
      throw new ThreadAdapterError("invalid_thread_request", `Expected AGY thread id, got: ${String(threadId)}`, { threadId }, 400);
    }
    const record = this.transport.indexStore.get(threadId);
    if (!record) {
      throw new ThreadAdapterError("thread_not_found", `AGY thread not found: ${threadId}`, { threadId }, 404);
    }
    const projected = projectAgyThread(record, { currentWorkspace: this.transport.cwd });
    return includeTurns ? projected : { ...projected, turns: [] };
  }

  async resumeThread({ threadId } = {}) {
    return this.readThread({ threadId, includeTurns: true });
  }

  async renameThread({ threadId, name } = {}) {
    if (!isAgyThreadId(threadId) || typeof name !== "string" || !name.trim()) {
      throw new ThreadAdapterError("invalid_thread_request", "Missing threadId or name", {}, 400);
    }
    const record = this.transport.indexStore.get(threadId);
    if (!record) {
      throw new ThreadAdapterError("thread_not_found", `AGY thread not found: ${threadId}`, { threadId }, 404);
    }
    const updated = this.transport.indexStore.upsert({
      ...record,
      name: name.trim(),
      updatedAt: Math.floor(Date.now() / 1000)
    });
    return projectAgyThread(updated, { currentWorkspace: this.transport.cwd });
  }

  async deleteThread({ threadId, confirmed } = {}) {
    if (!isAgyThreadId(threadId)) {
      throw new ThreadAdapterError("invalid_thread_request", "Missing AGY threadId", {}, 400);
    }
    if (confirmed !== true) {
      throw new ThreadAdapterError("confirmation_required", "confirmation_required", { confirmationRequired: true }, 409);
    }
    this.transport.abortAndDeleteThread(threadId);
    return { threadId, deleted: true };
  }

  async setArchived({ threadId, archived, confirmed } = {}) {
    if (!isAgyThreadId(threadId)) {
      throw new ThreadAdapterError("invalid_thread_request", "Missing AGY threadId", {}, 400);
    }
    if (archived && confirmed !== true) {
      throw new ThreadAdapterError(
        "confirmation_required",
        "Archiving a thread requires explicit user confirmation",
        { confirmationRequired: true },
        409
      );
    }
    const record = this.transport.indexStore.get(threadId);
    if (!record) {
      throw new ThreadAdapterError("thread_not_found", `AGY thread not found: ${threadId}`, { threadId }, 404);
    }
    const updated = this.transport.indexStore.upsert({
      ...record,
      archived: Boolean(archived),
      updatedAt: Math.floor(Date.now() / 1000)
    });
    return {
      threadId,
      archived: Boolean(archived),
      thread: projectAgyThread(updated, { currentWorkspace: this.transport.cwd })
    };
  }
}
