import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const LOG_ACTIVE_WINDOW_MS = 60 * 60 * 1000;
const CACHE_ACTIVE_WINDOW_MS = 60 * 1000;
const STAGING_ORPHAN_WINDOW_MS = 10 * 60 * 1000;
const MAX_RECLAIM_FILES_PER_CATEGORY = 600;
const SCAN_YIELD_EVERY = 500;
const MEMORY_EXTENSIONS = new Set([".md", ".markdown", ".txt", ".json", ".jsonl", ".yaml", ".yml"]);

function errReq(message, code = "invalid_request") {
  return Object.assign(new Error(message), { code });
}

function isRecord(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function resolveHomeDir(env) {
  return env.HOME?.trim() || env.USERPROFILE?.trim() || os.homedir();
}

function resolveCodexHome(env) {
  if (typeof env.CODEX_HOME === "string" && env.CODEX_HOME.trim()) {
    return path.resolve(env.CODEX_HOME.trim());
  }
  return path.join(resolveHomeDir(env), ".codex");
}

function resolveDefaultOplStateDir(env) {
  if (env.OPL_STATE_DIR?.trim()) {
    return path.resolve(env.OPL_STATE_DIR.trim());
  }
  if (env.OPL_DATA_DIR?.trim()) {
    return path.join(path.resolve(env.OPL_DATA_DIR.trim()), "opl", "state");
  }
  const home = resolveHomeDir(env);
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

function resolveDefaultRuntimeRoot(env) {
  if (env.OPL_RUNTIME_ROOT?.trim()) {
    return path.resolve(env.OPL_RUNTIME_ROOT.trim());
  }
  const home = resolveHomeDir(env);
  if (process.platform === "darwin") {
    return path.join(home, "Library", "Application Support", "OPL", "runtime");
  }
  if (process.platform === "win32") {
    const appData = env.LOCALAPPDATA?.trim() || path.join(home, "AppData", "Local");
    return path.join(appData, "OPL", "runtime");
  }
  const xdgState = env.XDG_STATE_HOME?.trim() || path.join(home, ".local", "state");
  return path.join(xdgState, "opl", "runtime");
}

function resolveOplHomeDir(env) {
  if (env.OPL_HOME?.trim()) {
    return path.resolve(env.OPL_HOME.trim());
  }
  return path.join(resolveHomeDir(env), ".opl");
}

function resolveFamilyUnifiedDataRoot(env) {
  if (env.OPL_FAMILY_DATA_ROOT?.trim()) {
    return path.resolve(env.OPL_FAMILY_DATA_ROOT.trim());
  }
  const home = resolveHomeDir(env);
  if (process.platform === "darwin") {
    return path.join(home, "Library", "Application Support", "OPL", "data");
  }
  if (process.platform === "win32") {
    const appData = env.LOCALAPPDATA?.trim() || path.join(home, "AppData", "Local");
    return path.join(appData, "OPL", "data");
  }
  const xdgData = env.XDG_DATA_HOME?.trim() || path.join(home, ".local", "share");
  return path.join(xdgData, "opl", "data");
}

function resolveFamilyCacheRoots(env) {
  if (env.OPL_FAMILY_CACHE_ROOT?.trim()) {
    return [path.resolve(env.OPL_FAMILY_CACHE_ROOT.trim())];
  }
  const home = resolveHomeDir(env);
  const roots = [];
  if (process.platform === "darwin") {
    const cachesParent = path.join(home, "Library", "Caches");
    if (fs.existsSync(cachesParent)) {
      try {
        for (const entry of fs.readdirSync(cachesParent, { withFileTypes: true })) {
          if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
          if (!entry.name.startsWith("com.onepersonlab.")) continue;
          if (entry.name === "com.onepersonlab.opl-session-vault") continue;
          roots.push(path.join(cachesParent, entry.name));
        }
      } catch {}
    }
  } else if (process.platform === "linux") {
    const xdgCache = env.XDG_CACHE_HOME?.trim() || path.join(home, ".cache");
    const oplCache = path.join(xdgCache, "opl");
    if (fs.existsSync(oplCache)) roots.push(oplCache);
  }
  roots.sort();
  return roots;
}

async function scanFamilyHygieneAsync(env, { seenInodes = new Set(), counter = { ops: 0 } } = {}) {
  const home = resolveHomeDir(env);
  const unifiedDataRoot = resolveFamilyUnifiedDataRoot(env);
  const apps = [];
  let unifiedDataBytes = 0;

  if (fs.existsSync(unifiedDataRoot)) {
    let entries = [];
    try {
      entries = fs.readdirSync(unifiedDataRoot, { withFileTypes: true });
    } catch {}
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.isSymbolicLink() || entry.name.startsWith(".")) continue;
      const appDir = path.join(unifiedDataRoot, entry.name);
      const measured = await measureDirectoryAsync(appDir, { seenInodes, counter });
      if (!measured.exists) continue;
      unifiedDataBytes += measured.bytes;
      apps.push({
        id: entry.name,
        bytes: measured.bytes,
        fileCount: measured.fileCount
      });
    }
  }
  apps.sort((a, b) => b.bytes - a.bytes || a.id.localeCompare(b.id));

  const legacySpecs = [
    { appId: "iphone-steward", label: "~/.local/share/iphone-steward", rel: [".local", "share", "iphone-steward"] },
    { appId: "opl-photo-restore", label: "~/Library/Application Support/OldPhotoRestore", rel: ["Library", "Application Support", "OldPhotoRestore"] },
    { appId: "opl-photo-restore", label: "~/.local/share/opl-photo-restore", rel: [".local", "share", "opl-photo-restore"] },
    { appId: "u60-pro-companion", label: "~/.config/u60-pro-companion", rel: [".config", "u60-pro-companion"] },
    { appId: "opl-session-vault", label: "~/.config/agent-session-vault/archive-staging", rel: [".config", "agent-session-vault", "archive-staging"] }
  ];
  const legacyRemnants = [];
  for (const spec of legacySpecs) {
    const legacyPath = path.join(home, ...spec.rel);
    const measured = await measureDirectoryAsync(legacyPath, { seenInodes, counter });
    if (measured.exists && (measured.bytes > 0 || measured.fileCount > 0)) {
      legacyRemnants.push({
        appId: spec.appId,
        label: spec.label,
        bytes: measured.bytes,
        fileCount: measured.fileCount
      });
    }
  }
  legacyRemnants.sort((a, b) => b.bytes - a.bytes || a.appId.localeCompare(b.appId));

  return {
    status: legacyRemnants.length === 0 ? "clean" : "legacy_detected",
    unifiedDataBytes,
    apps,
    legacyRemnants
  };
}

function resolveWorkbenchStateFile(env) {
  const explicit = env.OPL_STUDIO_DATA_ROOT || env.OPL_STATE_DIR;
  if (explicit) {
    return path.join(path.resolve(explicit), "workbench-schedule-history.json");
  }
  const canonical = path.join(resolveDefaultOplStateDir(env), "workbench-schedule-history.json");
  const legacy = path.join(resolveHomeDir(env), ".opl", "state", "workbench-schedule-history.json");
  if (!fs.existsSync(canonical) && fs.existsSync(legacy)) {
    return legacy;
  }
  return canonical;
}

function readJsonSafe(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    return fallback;
  }
}

function writeJsonAtomic(filePath, value) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
    fs.renameSync(tmp, filePath);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

function sha256Short(text) {
  return createHash("sha256").update(text, "utf8").digest("hex").slice(0, 16);
}

function isPidAlive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === "EPERM";
  }
}

function calendarPartsInZone(date, timeZone) {
  if (!timeZone || timeZone === "local") {
    return {
      month: date.getMonth() + 1,
      day: date.getDate(),
      hour: date.getHours(),
      minute: date.getMinutes()
    };
  }
  if (timeZone === "UTC" || timeZone === "Etc/UTC") {
    return {
      month: date.getUTCMonth() + 1,
      day: date.getUTCDate(),
      hour: date.getUTCHours(),
      minute: date.getUTCMinutes()
    };
  }
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    hourCycle: "h23"
  }).formatToParts(date);
  const map = {};
  for (const part of parts) {
    if (part.type !== "literal") map[part.type] = Number.parseInt(part.value, 10);
  }
  return {
    month: map.month || 1,
    day: map.day || 1,
    hour: (map.hour ?? 0) % 24,
    minute: map.minute ?? 0
  };
}

function cronAndNextRunFromSchedule(schedule, nowMs = Date.now()) {
  if (!isRecord(schedule) || typeof schedule.kind !== "string") {
    throw errReq("Invalid task schedule");
  }
  const timeZone = typeof schedule.timeZone === "string" && schedule.timeZone.trim()
    ? schedule.timeZone.trim()
    : "UTC";

  if (schedule.kind === "once") {
    const targetMs = Date.parse(String(schedule.at ?? ""));
    if (!Number.isFinite(targetMs)) throw errReq("Invalid one-shot schedule timestamp");
    const parts = calendarPartsInZone(new Date(targetMs), timeZone);
    return {
      cronExpr: `${parts.minute} ${parts.hour} ${parts.day} ${parts.month} *`,
      timeZone,
      nextRunAt: new Date(targetMs).toISOString()
    };
  }

  if (schedule.kind === "interval") {
    const minutes = Number(schedule.minutes);
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > 525_600) {
      throw errReq("Invalid interval minutes");
    }
    let cronExpr = "* * * * *";
    if (minutes < 60) {
      cronExpr = `*/${minutes} * * * *`;
    } else if (minutes % 60 === 0 && minutes / 60 <= 23) {
      cronExpr = `0 */${minutes / 60} * * *`;
    } else if (minutes % 1440 === 0 && minutes / 1440 <= 28) {
      cronExpr = `0 0 */${minutes / 1440} * *`;
    }
    const nextRunAt = new Date(Math.ceil((nowMs + 1000) / 60_000) * 60_000 + minutes * 60_000).toISOString();
    return { cronExpr, timeZone, nextRunAt };
  }

  if (schedule.kind === "daily" || schedule.kind === "weekly") {
    const rawTime = String(schedule.time ?? "");
    const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(rawTime);
    if (!match) throw errReq("Invalid schedule time");
    const hour = Number.parseInt(match[1], 10);
    const minute = Number.parseInt(match[2], 10);
    if (schedule.kind === "daily") {
      return { cronExpr: `${minute} ${hour} * * *`, timeZone, nextRunAt: undefined };
    }
    const weekdays = Array.isArray(schedule.weekdays)
      ? [...new Set(schedule.weekdays.map((d) => Number(d) % 7))].filter((d) => Number.isInteger(d) && d >= 0 && d <= 6).sort((a, b) => a - b)
      : [];
    if (weekdays.length === 0) throw errReq("Invalid weekly schedule weekdays");
    return { cronExpr: `${minute} ${hour} * * ${weekdays.join(",")}`, timeZone, nextRunAt: undefined };
  }

  throw errReq(`Unsupported schedule kind: ${String(schedule.kind)}`);
}

function inferScheduleFromCron(cronExpr, timezone) {
  const timeZone = typeof timezone === "string" && timezone.trim() && timezone !== "local"
    ? timezone.trim()
    : Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  const parts = String(cronExpr ?? "").trim().split(/\s+/);
  if (parts.length === 5) {
    const [min, hour, dom, mon, dow] = parts;
    if (/^\*\/\d+$/.test(min) && hour === "*" && dom === "*" && mon === "*" && dow === "*") {
      return { kind: "interval", minutes: Math.max(1, Number.parseInt(min.slice(2), 10)), timeZone };
    }
    if (min === "0" && /^\*\/\d+$/.test(hour) && dom === "*" && mon === "*" && dow === "*") {
      return { kind: "interval", minutes: Math.max(1, Number.parseInt(hour.slice(2), 10) * 60), timeZone };
    }
    if (/^\d+$/.test(min) && /^\d+$/.test(hour) && dom === "*" && mon === "*") {
      const hh = String(Number.parseInt(hour, 10)).padStart(2, "0");
      const mm = String(Number.parseInt(min, 10)).padStart(2, "0");
      if (dow === "*") {
        return { kind: "daily", time: `${hh}:${mm}`, timeZone };
      }
      const weekdays = dow.split(",").map((v) => Number.parseInt(v, 10) % 7).filter((n) => Number.isInteger(n) && n >= 0 && n <= 6);
      if (weekdays.length > 0) {
        return { kind: "weekly", time: `${hh}:${mm}`, timeZone, weekdays };
      }
    }
  }
  return { kind: "daily", time: "09:00", timeZone };
}

function parseSchedulePayload(row) {
  if (isRecord(row?.payload)) return row.payload;
  if (typeof row?.payload_json === "string" && row.payload_json.trim()) {
    try {
      const parsed = JSON.parse(row.payload_json);
      if (isRecord(parsed)) return parsed;
    } catch {}
  }
  return {};
}

function mapRunwayTaskStatus(status) {
  if (status === "completed") return "completed";
  if (status === "failed") return "failed";
  if (status === "cancelled") return "cancelled";
  if (status === "active" || status === "awaiting_human" || status === "paused_by_human") return "running";
  return "pending";
}

function readSymlinkVersionSegment(pointerPath) {
  try {
    const st = fs.lstatSync(pointerPath);
    if (!st.isSymbolicLink()) return null;
    const target = fs.readlinkSync(pointerPath).replace(/\\/g, "/").replace(/\/+$/, "");
    const parts = target.split("/");
    const idx = parts.lastIndexOf("versions");
    if (idx >= 0 && parts[idx + 1]) return parts[idx + 1];
    return path.basename(target) || null;
  } catch {
    return null;
  }
}

function readLiveLeasedEngineVersions(runtimeRoot) {
  const byEngine = { codex: new Set(), agy: new Set() };
  const leaseDir = path.join(runtimeRoot, "active-leases");
  if (!fs.existsSync(leaseDir)) return byEngine;
  let entries = [];
  try {
    entries = fs.readdirSync(leaseDir, { withFileTypes: true });
  } catch {
    return byEngine;
  }
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".lease")) continue;
    try {
      const parsed = JSON.parse(fs.readFileSync(path.join(leaseDir, entry.name), "utf8"));
      const pid = Number(parsed?.pid);
      const engineId = parsed?.engine_id;
      const version = parsed?.version;
      if ((engineId === "codex" || engineId === "agy") && typeof version === "string" && version && isPidAlive(pid)) {
        byEngine[engineId].add(version);
      }
    } catch {}
  }
  return byEngine;
}

async function measureDirectoryAsync(dirPath, { excludedSubdirs = [], seenInodes = new Set(), counter = { ops: 0 } } = {}) {
  if (typeof dirPath !== "string" || !dirPath.trim()) {
    return { exists: false, bytes: 0, fileCount: 0 };
  }
  const root = path.resolve(dirPath);
  let rootStat;
  try {
    rootStat = await fsp.lstat(root);
  } catch {
    return { exists: false, bytes: 0, fileCount: 0 };
  }
  if (rootStat.isSymbolicLink()) {
    return { exists: false, bytes: 0, fileCount: 0 };
  }
  if (rootStat.isFile()) {
    const inodeKey = rootStat.dev && rootStat.ino ? `${rootStat.dev}:${rootStat.ino}` : null;
    if (inodeKey && seenInodes.has(inodeKey)) {
      return { exists: true, bytes: 0, fileCount: 0 };
    }
    if (inodeKey) seenInodes.add(inodeKey);
    return { exists: true, bytes: rootStat.size, fileCount: 1 };
  }
  if (!rootStat.isDirectory()) {
    return { exists: false, bytes: 0, fileCount: 0 };
  }

  const excluded = new Set(excludedSubdirs.filter(Boolean).map((p) => path.resolve(p)));
  let bytes = 0;
  let fileCount = 0;
  const stack = [root];

  while (stack.length > 0) {
    const current = stack.pop();
    if (excluded.has(current)) continue;
    let dir;
    try {
      dir = await fsp.opendir(current);
    } catch {
      continue;
    }
    for await (const entry of dir) {
      counter.ops += 1;
      if (counter.ops % SCAN_YIELD_EVERY === 0) {
        await new Promise((resolve) => setImmediate(resolve));
      }
      if (entry.isSymbolicLink()) continue;
      const fullPath = path.join(current, entry.name);
      if (excluded.has(fullPath)) continue;
      if (entry.isDirectory()) {
        stack.push(fullPath);
        continue;
      }
      if (!entry.isFile()) continue;
      try {
        const st = await fsp.lstat(fullPath);
        if (st.isSymbolicLink() || !st.isFile()) continue;
        const inodeKey = st.dev && st.ino ? `${st.dev}:${st.ino}` : null;
        if (inodeKey) {
          if (seenInodes.has(inodeKey)) continue;
          seenInodes.add(inodeKey);
        }
        bytes += st.size;
        fileCount += 1;
      } catch {}
    }
  }
  return { exists: true, bytes, fileCount };
}

async function scanSafeFileCategoryAsync(categoryId, rootsInput, { cutoffMs = Infinity, seenInodes = new Set(), counter = { ops: 0 } } = {}) {
  const rootList = (Array.isArray(rootsInput) ? rootsInput : [rootsInput])
    .filter((item) => typeof item === "string" && item.trim())
    .map((item, idx) => ({ index: idx, path: path.resolve(item.trim()) }));

  const uniqueRoots = [];
  const seenRootSet = new Set();
  for (const item of rootList) {
    if (seenRootSet.has(item.path)) continue;
    seenRootSet.add(item.path);
    uniqueRoots.push(item);
  }

  const files = [];
  let reclaimableBytes = 0;
  let totalBytes = 0;
  const multiRoot = uniqueRoots.length > 1;

  for (let rIdx = 0; rIdx < uniqueRoots.length; rIdx += 1) {
    const root = uniqueRoots[rIdx].path;
    if (!fs.existsSync(root)) continue;
    const stack = [root];
    while (stack.length > 0) {
      const current = stack.pop();
      let dir;
      try {
        dir = await fsp.opendir(current);
      } catch {
        continue;
      }
      for await (const entry of dir) {
        counter.ops += 1;
        if (counter.ops % SCAN_YIELD_EVERY === 0) {
          await new Promise((resolve) => setImmediate(resolve));
        }
        if (entry.isSymbolicLink()) continue;
        const fullPath = path.join(current, entry.name);
        if (entry.isDirectory()) {
          stack.push(fullPath);
          continue;
        }
        if (!entry.isFile()) continue;
        let st;
        try {
          st = await fsp.lstat(fullPath);
        } catch {
          continue;
        }
        if (st.isSymbolicLink() || !st.isFile()) continue;
        const inodeKey = st.dev && st.ino ? `${st.dev}:${st.ino}` : null;
        if (inodeKey) {
          if (seenInodes.has(inodeKey)) continue;
          seenInodes.add(inodeKey);
        }
        totalBytes += st.size;
        const lower = entry.name.toLowerCase();
        if (
          lower.endsWith(".lock")
          || lower.endsWith(".tmp")
          || lower.endsWith(".part")
          || lower === "host-failure.json"
        ) {
          continue;
        }
        if (st.mtimeMs > cutoffMs) continue;
        const rel = path.relative(root, fullPath).split(path.sep).join("/");
        if (!rel || rel.startsWith("..")) continue;
        reclaimableBytes += st.size;
        if (files.length < MAX_RECLAIM_FILES_PER_CATEGORY) {
          const itemKey = multiRoot ? `${rIdx}/${rel}` : rel;
          files.push({
            id: `${categoryId}:${itemKey}`,
            name: rel,
            bytes: st.size
          });
        }
      }
    }
  }

  files.sort((a, b) => b.bytes - a.bytes || a.name.localeCompare(b.name));
  return { id: categoryId, reclaimableBytes, files, totalBytes };
}

async function scanOldEngineVersionsAsync(runtimeRoot, { seenInodes = new Set(), counter = { ops: 0 } } = {}) {
  const categoryId = "engine_old_versions";
  if (!runtimeRoot || !fs.existsSync(runtimeRoot)) {
    return {
      id: categoryId,
      reclaimableBytes: 0,
      totalBytes: 0,
      files: [],
      activeEngines: { codex: null, agy: null }
    };
  }

  const leased = readLiveLeasedEngineVersions(runtimeRoot);
  const files = [];
  let reclaimableBytes = 0;
  const activeEngines = { codex: null, agy: null };

  for (const engineId of ["codex", "agy"]) {
    const engineRoot = path.join(runtimeRoot, "engines", engineId);
    const versionsDir = path.join(engineRoot, "versions");
    const currentVer = readSymlinkVersionSegment(path.join(engineRoot, "current"));
    const previousVer = readSymlinkVersionSegment(path.join(engineRoot, "previous"));

    if (currentVer) {
      const currentDir = path.join(versionsDir, currentVer);
      const measuredCurrent = await measureDirectoryAsync(currentDir, { seenInodes, counter });
      if (measuredCurrent.exists) {
        activeEngines[engineId] = {
          version: currentVer,
          bytes: measuredCurrent.bytes,
          path: currentDir
        };
      }
    }

    if (fs.existsSync(versionsDir)) {
      let entries = [];
      try {
        entries = fs.readdirSync(versionsDir, { withFileTypes: true });
      } catch {}
      for (const entry of entries) {
        if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
        const ver = entry.name;
        if (ver === currentVer || leased[engineId].has(ver)) continue;
        const slotDir = path.join(versionsDir, ver);
        const measured = await measureDirectoryAsync(slotDir, { seenInodes, counter });
        if (!measured.exists || measured.bytes <= 0) continue;
        reclaimableBytes += measured.bytes;
        const rel = `engines/${engineId}/versions/${ver}`;
        const labelPrefix = engineId === "codex" ? "Codex CLI" : "Antigravity CLI";
        const suffix = ver === previousVer ? " (rollback slot)" : "";
        files.push({
          id: `${categoryId}:${rel}`,
          name: `${labelPrefix} ${ver}${suffix}`,
          bytes: measured.bytes,
          kind: "directory"
        });
      }
    }
  }

  // Legacy Codex generations (runtime/generations/codex-*) not backing current/bin/codex
  let activeCodexReal = null;
  try {
    const compatCodex = path.join(runtimeRoot, "current", "bin", process.platform === "win32" ? "codex.exe" : "codex");
    if (fs.existsSync(compatCodex)) {
      activeCodexReal = fs.realpathSync(compatCodex);
    }
  } catch {}

  const legacyGenRoot = path.join(runtimeRoot, "generations");
  if (fs.existsSync(legacyGenRoot)) {
    let entries = [];
    try {
      entries = fs.readdirSync(legacyGenRoot, { withFileTypes: true });
    } catch {}
    for (const entry of entries) {
      if (!entry.isDirectory() || !entry.name.startsWith("codex-")) continue;
      const fullGen = path.join(legacyGenRoot, entry.name);
      let realGen = fullGen;
      try {
        realGen = fs.realpathSync(fullGen);
      } catch {}
      if (activeCodexReal && (activeCodexReal === realGen || activeCodexReal.startsWith(`${realGen}${path.sep}`))) {
        if (!activeEngines.codex) {
          const measuredActiveLegacy = await measureDirectoryAsync(fullGen, { seenInodes, counter });
          activeEngines.codex = { version: "legacy", bytes: measuredActiveLegacy.bytes, path: fullGen };
        }
        continue;
      }
      const measured = await measureDirectoryAsync(fullGen, { seenInodes, counter });
      if (!measured.exists || measured.bytes <= 0) continue;
      reclaimableBytes += measured.bytes;
      files.push({
        id: `${categoryId}:generations/${entry.name}`,
        name: `Codex legacy generation (${entry.name.slice(0, 14)})`,
        bytes: measured.bytes,
        kind: "directory"
      });
    }
  }

  // Orphan staging directories older than 10 minutes
  const stagingRoot = path.join(runtimeRoot, "staging");
  const stagingCutoff = Date.now() - STAGING_ORPHAN_WINDOW_MS;
  if (fs.existsSync(stagingRoot)) {
    let entries = [];
    try {
      entries = fs.readdirSync(stagingRoot, { withFileTypes: true });
    } catch {}
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const fullStage = path.join(stagingRoot, entry.name);
      let st;
      try {
        st = fs.lstatSync(fullStage);
      } catch {
        continue;
      }
      if (st.isSymbolicLink() || st.mtimeMs > stagingCutoff) continue;
      const measured = await measureDirectoryAsync(fullStage, { seenInodes, counter });
      if (!measured.exists || measured.bytes <= 0) continue;
      reclaimableBytes += measured.bytes;
      files.push({
        id: `${categoryId}:staging/${entry.name}`,
        name: `Staging temp (${entry.name})`,
        bytes: measured.bytes,
        kind: "directory"
      });
    }
  }

  files.sort((a, b) => b.bytes - a.bytes || a.name.localeCompare(b.name));
  return {
    id: categoryId,
    reclaimableBytes,
    totalBytes: reclaimableBytes,
    files,
    activeEngines
  };
}

function isSafeRelativePath(rel) {
  if (typeof rel !== "string" || !rel.trim() || path.isAbsolute(rel) || rel.includes("\0")) return false;
  const normalized = path.posix.normalize(rel.replaceAll("\\", "/"));
  return !normalized.startsWith("../") && normalized !== ".." && normalized !== ".";
}

function canonicalizeWithNearestAncestor(targetPath) {
  const absolute = path.resolve(targetPath);
  const missing = [];
  let cursor = absolute;
  while (!fs.existsSync(cursor)) {
    const parent = path.dirname(cursor);
    if (parent === cursor) return null;
    missing.unshift(path.basename(cursor));
    cursor = parent;
  }
  try {
    const real = fs.realpathSync(cursor);
    return path.join(real, ...missing);
  } catch {
    return null;
  }
}

function resolveInsideRoot(rootDir, rel) {
  if (!isSafeRelativePath(rel)) return null;
  const realRoot = canonicalizeWithNearestAncestor(rootDir);
  if (!realRoot) return null;
  const candidate = path.resolve(realRoot, ...rel.split("/"));
  const canonical = canonicalizeWithNearestAncestor(candidate);
  if (!canonical) return null;
  const relative = path.relative(realRoot, canonical);
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) return null;
  return canonical;
}

export function createWorkbenchServicesAdapter({ client, env = process.env, defaultCwd } = {}) {
  const historyFile = () => resolveWorkbenchStateFile(env);
  let inventoryCache = null;

  function readHistoryStore() {
    const data = readJsonSafe(historyFile(), { runs: [] });
    return Array.isArray(data?.runs) ? data.runs : [];
  }

  function appendHistoryRecords(records) {
    if (!records.length) return;
    const existing = readHistoryStore();
    const byKey = new Map(existing.map((item) => [`${item.workflowId}:${item.runId}`, item]));
    for (const record of records) {
      byKey.set(`${record.workflowId}:${record.runId}`, { ...byKey.get(`${record.workflowId}:${record.runId}`), ...record });
    }
    const merged = [...byKey.values()]
      .sort((a, b) => String(b.startTime ?? "").localeCompare(String(a.startTime ?? "")))
      .slice(0, 200);
    writeJsonAtomic(historyFile(), { schema: "opl_workbench_schedule_history.v1", runs: merged });
  }

  async function ensureWorkspaceForCwd(rawCwd) {
    const hasExplicitCwd = typeof rawCwd === "string" && Boolean(rawCwd.trim());
    const cwd = hasExplicitCwd
      ? path.resolve(rawCwd.trim())
      : path.resolve(defaultCwd || resolveHomeDir(env));
    if (hasExplicitCwd && (!fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory())) {
      throw errReq(`Selected working directory does not exist: ${cwd}`, "invalid_cwd");
    }
    const listed = await client.call("workspace.list", {});
    const workspaces = Array.isArray(listed?.workspaces) ? listed.workspaces : [];
    const matched = workspaces.find((ws) => typeof ws?.root_path === "string" && path.resolve(ws.root_path) === cwd);
    if (matched?.workspace_id) return { workspaceId: matched.workspace_id, cwd };
    const targetPath = fs.existsSync(cwd) ? cwd : resolveHomeDir(env);
    const fallbackMatch = workspaces.find((ws) => typeof ws?.root_path === "string" && path.resolve(ws.root_path) === targetPath);
    if (fallbackMatch?.workspace_id) return { workspaceId: fallbackMatch.workspace_id, cwd };
    const created = await client.call("workspace.init", {
      root_path: targetPath,
      name: path.basename(targetPath) || "Workspace"
    });
    const workspaceId = created?.workspace_id ?? created?.workspace?.workspace_id;
    if (!workspaceId) throw errReq("Could not register workspace for scheduled task");
    return { workspaceId, cwd };
  }

  async function listOwnerTasks() {
    const [scheduleRes, workspaceRes, taskRes] = await Promise.all([
      client.call("runway.schedule.list", {}),
      client.call("workspace.list", {}),
      client.call("runway.task.list", {})
    ]);
    const schedules = Array.isArray(scheduleRes?.schedules) ? scheduleRes.schedules : [];
    const workspaces = new Map(
      (Array.isArray(workspaceRes?.workspaces) ? workspaceRes.workspaces : [])
        .filter((ws) => ws?.workspace_id)
        .map((ws) => [ws.workspace_id, ws.root_path])
    );
    const activeTasks = new Set(
      (Array.isArray(taskRes?.tasks) ? taskRes.tasks : [])
        .filter((t) => t?.status === "active" || t?.status === "awaiting_human")
        .map((t) => t.task_id)
    );
    const items = [];

    for (const row of schedules) {
      if (!row?.schedule_id) continue;
      const payload = parseSchedulePayload(row);
      const schedule = isRecord(payload.schedule) && typeof payload.schedule.kind === "string"
        ? payload.schedule
        : inferScheduleFromCron(row.cron_expr, row.timezone);
      const cwd = (typeof payload.cwd === "string" && payload.cwd.startsWith("/") ? payload.cwd : null)
        || workspaces.get(row.workspace_id)
        || defaultCwd
        || resolveHomeDir(env);
      const enabled = row.enabled === 1 || row.enabled === true;
      const explicitPaused = payload.paused === true;
      const onceCompleted = schedule.kind === "once" && Boolean(
        row.last_run_at && Date.parse(row.last_run_at) >= Date.parse(schedule.at)
      );
      if (schedule.kind === "once" && onceCompleted && enabled && !explicitPaused) {
        void client.call("runway.schedule.toggle", { schedule_id: row.schedule_id, enabled: false }).catch(() => {});
      }
      const paused = schedule.kind === "once" && onceCompleted ? explicitPaused : !enabled;
      const candidateRunIds = [
        ...(Array.isArray(payload.run_task_ids) ? payload.run_task_ids : []),
        ...(row.last_task_id ? [row.last_task_id] : [])
      ];
      const running = [...new Set(candidateRunIds)].filter((taskId) => activeTasks.has(taskId));
      const nextRuns = paused
        ? []
        : schedule.kind === "once"
          ? (onceCompleted ? [] : [new Date(schedule.at).toISOString()])
          : (row.next_run_at ? [row.next_run_at] : []);

      if (row.last_task_id && row.last_run_at) {
        appendHistoryRecords([{
          workflowId: row.schedule_id,
          runId: row.last_task_id,
          taskId: row.schedule_id,
          runwayTaskId: row.last_task_id,
          title: typeof payload.title === "string" && payload.title.trim() ? payload.title.trim() : row.schedule_id,
          startTime: row.last_run_at
        }]);
      }

      items.push({
        id: row.schedule_id,
        title: typeof payload.title === "string" && payload.title.trim() ? payload.title.trim() : row.schedule_id,
        prompt: typeof payload.prompt === "string" && payload.prompt.trim()
          ? payload.prompt
          : (typeof payload.goal_prompt === "string" && payload.goal_prompt.trim() ? payload.goal_prompt : row.cron_expr),
        cwd,
        permissions: payload.permissions === ":workspace" ? ":workspace" : ":read-only",
        timeoutMinutes: Number.isSafeInteger(payload.timeoutMinutes) && payload.timeoutMinutes >= 1 ? payload.timeoutMinutes : 30,
        revision: Number.isSafeInteger(payload.revision) && payload.revision >= 1 ? payload.revision : 1,
        schedule,
        ...(paused ? { paused: true } : {}),
        nextRuns,
        ...(running.length ? { running } : {}),
        ...(typeof payload.model === "string" ? { model: payload.model } : {}),
        ...(typeof payload.reasoningEffort === "string" ? { reasoningEffort: payload.reasoningEffort } : {})
      });
    }

    return {
      status: "available",
      readAt: new Date().toISOString(),
      items
    };
  }

  async function readHistory(input = {}) {
    const filterTaskId = typeof input?.id === "string" && input.id.trim() ? input.id.trim() : undefined;
    const [scheduleRes, taskRes] = await Promise.all([
      client.call("runway.schedule.list", {}),
      client.call("runway.task.list", {})
    ]);
    const schedules = Array.isArray(scheduleRes?.schedules) ? scheduleRes.schedules : [];
    const tasksById = new Map(
      (Array.isArray(taskRes?.tasks) ? taskRes.tasks : [])
        .filter((t) => t?.task_id)
        .map((t) => [t.task_id, t])
    );

    const discovered = [];
    for (const row of schedules) {
      const payload = parseSchedulePayload(row);
      const title = typeof payload.title === "string" && payload.title.trim() ? payload.title.trim() : row.schedule_id;
      const runIds = [...new Set([
        ...(Array.isArray(payload.run_task_ids) ? payload.run_task_ids : []),
        ...(row.last_task_id ? [row.last_task_id] : [])
      ])];
      for (const runTaskId of runIds) {
        const taskRow = tasksById.get(runTaskId);
        discovered.push({
          workflowId: row.schedule_id,
          runId: runTaskId,
          taskId: row.schedule_id,
          runwayTaskId: runTaskId,
          title: taskRow?.title || title,
          startTime: taskRow?.created_at || row.last_run_at || row.updated_at
        });
      }
    }
    if (discovered.length > 0) appendHistoryRecords(discovered);

    const stored = readHistoryStore().filter((item) => !filterTaskId || item.taskId === filterTaskId || item.workflowId === filterTaskId);
    const recent = stored.slice(0, 30);
    const items = await Promise.all(recent.map(async (entry) => {
      const taskRow = tasksById.get(entry.runwayTaskId);
      let threadId = entry.threadId;
      let status = taskRow ? mapRunwayTaskStatus(taskRow.status) : (entry.status ?? "completed");
      let reason = entry.reason;
      if (taskRow && !threadId) {
        try {
          const detail = await client.call("runway.task.get", { task_id: entry.runwayTaskId });
          const attempts = Array.isArray(detail?.attempts) ? detail.attempts : [];
          const sessionRef = [...attempts].reverse().find((a) => typeof a?.executor_session_ref === "string" && a.executor_session_ref)?.executor_session_ref;
          if (sessionRef) threadId = sessionRef;
          status = mapRunwayTaskStatus(detail?.status ?? taskRow.status);
        } catch {}
      }
      return {
        workflowId: entry.workflowId,
        runId: entry.runId,
        taskId: entry.taskId,
        title: taskRow?.title || entry.title || entry.taskId,
        startTime: taskRow?.created_at || entry.startTime,
        result: {
          status,
          ...(reason ? { reason } : {}),
          ...(threadId ? { threadId } : {})
        }
      };
    }));

    return { status: "available", items };
  }

  function resolvePackageCacheRoots() {
    const stateDir = resolveDefaultOplStateDir(env);
    const oplHome = resolveOplHomeDir(env);
    const candidates = [
      path.join(stateDir, "cache"),
      path.join(oplHome, "cache")
    ];
    const unique = [];
    const seen = new Set();
    for (const dir of candidates) {
      const resolved = path.resolve(dir);
      if (seen.has(resolved)) continue;
      seen.add(resolved);
      unique.push(resolved);
    }
    return unique;
  }

  async function readInventory(input = {}) {
    const nowMs = Date.now();
    if (!input?.refresh && inventoryCache && nowMs - inventoryCache.atMs < 8_000) {
      return inventoryCache.payload;
    }

    const seenInodes = new Set();
    const counter = { ops: 0 };
    const codexHome = resolveCodexHome(env);
    const codexLogsDir = path.join(codexHome, "log");
    const stateDir = resolveDefaultOplStateDir(env);
    const stateLogsDir = path.join(stateDir, "logs");
    const appLogsRoots = [env.OPL_STUDIO_LOG_ROOT || "", stateLogsDir].filter(Boolean);
    const appCacheDir = env.OPL_STUDIO_CACHE_ROOT || "";
    const packageCacheRoots = resolvePackageCacheRoots();
    const runtimeRoot = resolveDefaultRuntimeRoot(env);
    const oplHome = resolveOplHomeDir(env);

    const logCutoffMs = nowMs - LOG_ACTIVE_WINDOW_MS;
    const cacheCutoffMs = nowMs - CACHE_ACTIVE_WINDOW_MS;

    const oldEnginesScan = await scanOldEngineVersionsAsync(runtimeRoot, { seenInodes, counter });
    const packageCacheScan = await scanSafeFileCategoryAsync("package_cache", packageCacheRoots, {
      cutoffMs: Infinity,
      seenInodes,
      counter
    });
    const appCacheScan = await scanSafeFileCategoryAsync("app_cache", appCacheDir, {
      cutoffMs: cacheCutoffMs,
      seenInodes,
      counter
    });
    const codexLogsScan = await scanSafeFileCategoryAsync("codex_logs", codexLogsDir, {
      cutoffMs: logCutoffMs,
      seenInodes,
      counter
    });
    const appLogsScan = await scanSafeFileCategoryAsync("app_logs", appLogsRoots, {
      cutoffMs: logCutoffMs,
      seenInodes,
      counter
    });
    const familyCacheRoots = resolveFamilyCacheRoots(env);
    const familyCachesScan = await scanSafeFileCategoryAsync("family_caches", familyCacheRoots, {
      cutoffMs: cacheCutoffMs,
      seenInodes,
      counter
    });
    const familyHygiene = await scanFamilyHygieneAsync(env, { seenInodes, counter });

    const scanned = [
      oldEnginesScan,
      packageCacheScan,
      appCacheScan,
      familyCachesScan,
      codexLogsScan,
      appLogsScan
    ];

    const categories = scanned
      .filter((cat) => cat.files.length > 0 || cat.totalBytes > 0)
      .map(({ id, reclaimableBytes, totalBytes, files }) => ({
        id,
        reclaimableBytes,
        totalBytes,
        files
      }));

    // Measure protected core categories with zero truncation & shared hardlink deduplication
    const agentDirs = [
      path.join(stateDir, "packages"),
      path.join(oplHome, "packages"),
      path.join(oplHome, "carriers", "codex-marketplace")
    ];
    let installedAgentsBytes = 0;
    let hasAgentsDir = false;
    for (const d of agentDirs) {
      const m = await measureDirectoryAsync(d, { seenInodes, counter });
      if (m.exists) {
        hasAgentsDir = true;
        installedAgentsBytes += m.bytes;
      }
    }

    const codexHomeMeasured = await measureDirectoryAsync(codexHome, {
      excludedSubdirs: [codexLogsDir],
      seenInodes,
      counter
    });

    const appDataRoots = [...new Set([
      env.OPL_STUDIO_DATA_ROOT ? path.resolve(env.OPL_STUDIO_DATA_ROOT) : "",
      path.resolve(stateDir)
    ].filter(Boolean))];
    let appDataBytes = 0;
    let hasAppData = false;
    for (const d of appDataRoots) {
      const m = await measureDirectoryAsync(d, {
        excludedSubdirs: [
          appCacheDir,
          stateLogsDir,
          ...packageCacheRoots,
          ...agentDirs
        ],
        seenInodes,
        counter
      });
      if (m.exists) {
        hasAppData = true;
        appDataBytes += m.bytes;
      }
    }

    const runtimeSubstrateRoots = [...new Set([
      runtimeRoot,
      env.OPL_FULL_RUNTIME_HOME ? path.resolve(env.OPL_FULL_RUNTIME_HOME) : ""
    ].filter(Boolean))];
    let runtimeSubstrateBytes = 0;
    let hasRuntimeSubstrate = false;
    for (const d of runtimeSubstrateRoots) {
      const m = await measureDirectoryAsync(d, {
        excludedSubdirs: [
          path.join(runtimeRoot, "engines"),
          path.join(runtimeRoot, "generations"),
          path.join(runtimeRoot, "staging")
        ],
        seenInodes,
        counter
      });
      if (m.exists) {
        hasRuntimeSubstrate = true;
        runtimeSubstrateBytes += m.bytes;
      }
    }

    const protectedCategories = [];
    if (oldEnginesScan.activeEngines.codex) {
      protectedCategories.push({
        id: "active_engine_codex",
        bytes: oldEnginesScan.activeEngines.codex.bytes,
        version: oldEnginesScan.activeEngines.codex.version,
        truncated: false
      });
    }
    if (oldEnginesScan.activeEngines.agy) {
      protectedCategories.push({
        id: "active_engine_agy",
        bytes: oldEnginesScan.activeEngines.agy.bytes,
        version: oldEnginesScan.activeEngines.agy.version,
        truncated: false
      });
    }
    if (hasAgentsDir) {
      protectedCategories.push({
        id: "installed_agents",
        bytes: installedAgentsBytes,
        truncated: false
      });
    }
    if (codexHomeMeasured.exists) {
      protectedCategories.push({
        id: "codex_home",
        bytes: codexHomeMeasured.bytes,
        truncated: false
      });
    }
    if (hasAppData) {
      protectedCategories.push({
        id: "app_data",
        bytes: appDataBytes,
        truncated: false
      });
    }
    if (familyHygiene.unifiedDataBytes > 0) {
      protectedCategories.push({
        id: "family_unified_data",
        bytes: familyHygiene.unifiedDataBytes,
        truncated: false
      });
    }
    if (hasRuntimeSubstrate && runtimeSubstrateBytes > 0) {
      protectedCategories.push({
        id: "runtime_substrate",
        bytes: runtimeSubstrateBytes,
        truncated: false
      });
    }

    const reclaimableBytes = scanned.reduce((sum, cat) => sum + cat.reclaimableBytes, 0);
    const activeNonReclaimableLogCacheBytes = scanned.reduce(
      (sum, cat) => sum + Math.max(0, cat.totalBytes - cat.reclaimableBytes),
      0
    );
    const protectedBytes = protectedCategories.reduce((sum, cat) => sum + (cat.bytes ?? 0), 0);
    const totalBytes = reclaimableBytes + activeNonReclaimableLogCacheBytes + protectedBytes;

    const activeEnginesTotal =
      (oldEnginesScan.activeEngines.codex?.bytes ?? 0)
      + (oldEnginesScan.activeEngines.agy?.bytes ?? 0)
      + runtimeSubstrateBytes;

    const segments = [
      { id: "engines_runtime", bytes: activeEnginesTotal },
      { id: "installed_agents", bytes: installedAgentsBytes },
      { id: "conversations_memory", bytes: codexHomeMeasured.bytes },
      { id: "app_data", bytes: appDataBytes + familyHygiene.unifiedDataBytes + activeNonReclaimableLogCacheBytes },
      { id: "reclaimable", bytes: reclaimableBytes }
    ];

    const payload = {
      schema: "opl_local_data_lifecycle_inventory.v1",
      observed_at: new Date().toISOString(),
      total_bytes: totalBytes,
      reclaimable_bytes: reclaimableBytes,
      segments,
      categories,
      protectedCategories,
      family_hygiene: familyHygiene
    };
    inventoryCache = { atMs: Date.now(), payload };
    return payload;
  }

  function listMemories() {
    const memRoot = path.join(resolveCodexHome(env), "memories");
    const notesRoot = path.join(memRoot, "user_notes");
    const items = [];

    if (fs.existsSync(memRoot)) {
      const stack = [memRoot];
      while (stack.length > 0) {
        const current = stack.pop();
        if (path.resolve(current) === path.resolve(notesRoot)) continue;
        let entries;
        try {
          entries = fs.readdirSync(current, { withFileTypes: true });
        } catch {
          continue;
        }
        for (const entry of entries) {
          if (entry.isSymbolicLink()) continue;
          const full = path.join(current, entry.name);
          if (entry.isDirectory()) {
            if (path.resolve(full) !== path.resolve(notesRoot)) stack.push(full);
            continue;
          }
          if (!entry.isFile() || !MEMORY_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) continue;
          try {
            const stat = fs.statSync(full);
            const rel = path.relative(memRoot, full).split(path.sep).join("/");
            items.push({
              id: `canon:${rel}`,
              name: rel,
              editable: false,
              modifiedAt: new Date(stat.mtimeMs).toISOString(),
              bytes: stat.size
            });
          } catch {}
        }
      }
    }

    if (fs.existsSync(notesRoot)) {
      let entries = [];
      try {
        entries = fs.readdirSync(notesRoot, { withFileTypes: true });
      } catch {}
      for (const entry of entries) {
        if (entry.isSymbolicLink() || !entry.isFile()) continue;
        if (!MEMORY_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) continue;
        const full = path.join(notesRoot, entry.name);
        try {
          const stat = fs.statSync(full);
          items.push({
            id: `note:${entry.name}`,
            name: entry.name,
            editable: true,
            modifiedAt: new Date(stat.mtimeMs).toISOString(),
            bytes: stat.size
          });
        } catch {}
      }
    }

    items.sort((a, b) => String(b.modifiedAt).localeCompare(String(a.modifiedAt)) || a.name.localeCompare(b.name));
    return { status: "available", items };
  }

  function readMemoryItem(input = {}) {
    const rawId = typeof input?.id === "string" ? input.id : "";
    const memRoot = path.join(resolveCodexHome(env), "memories");
    const notesRoot = path.join(memRoot, "user_notes");
    let targetPath = null;
    let editable = false;
    if (rawId.startsWith("note:")) {
      editable = true;
      targetPath = resolveInsideRoot(notesRoot, rawId.slice(5));
    } else if (rawId.startsWith("canon:")) {
      targetPath = resolveInsideRoot(memRoot, rawId.slice(6));
      if (targetPath && targetPath.startsWith(`${path.resolve(notesRoot)}${path.sep}`)) targetPath = null;
    }
    if (!targetPath || !fs.existsSync(targetPath) || fs.lstatSync(targetPath).isSymbolicLink()) {
      throw errReq("Memory file not found", "not_found");
    }
    const content = fs.readFileSync(targetPath, "utf8");
    const stat = fs.statSync(targetPath);
    return {
      id: rawId,
      name: path.basename(targetPath),
      editable,
      content,
      revision: sha256Short(content),
      modifiedAt: new Date(stat.mtimeMs).toISOString()
    };
  }

  async function findScheduleRow(scheduleId) {
    const res = await client.call("runway.schedule.list", {});
    const rows = Array.isArray(res?.schedules) ? res.schedules : [];
    return rows.find((item) => item?.schedule_id === scheduleId) ?? null;
  }

  function pruneEmptyParents(filePath, stopRoot) {
    const realStop = path.resolve(stopRoot);
    let cursor = path.dirname(path.resolve(filePath));
    while (cursor.startsWith(`${realStop}${path.sep}`) && cursor !== realStop) {
      try {
        const entries = fs.readdirSync(cursor);
        if (entries.length > 0) break;
        fs.rmdirSync(cursor);
        cursor = path.dirname(cursor);
      } catch {
        break;
      }
    }
  }

  return {
    async read(ref, input = {}) {
      const op = String(ref ?? "").replace(/^workbench#/, "");
      switch (op) {
        case "tasks":
          return listOwnerTasks();
        case "history":
          return readHistory(input);
        case "inventory":
          return readInventory(input);
        case "memory":
          return listMemories();
        case "memory_read":
          return readMemoryItem(input);
        default:
          throw errReq(`Unknown workbench read operation: ${op}`);
      }
    },

    preview(ref, input = {}) {
      const op = String(ref ?? "").replace(/^workbench#/, "");
      const supported = new Set([
        "task_create",
        "task_update",
        "task_pause",
        "task_resume",
        "task_delete",
        "task_run",
        "cleanup",
        "memory_correct",
        "memory_update_note",
        "memory_delete_note"
      ]);
      if (!supported.has(op)) throw errReq(`Unknown workbench action: ${op}`);
      return {
        status: "preview_ready",
        confirmation_required: true,
        operation: op,
        summary: op === "cleanup"
          ? { selectedCount: Array.isArray(input?.ids) ? input.ids.length : 0 }
          : { id: input?.id ?? null, title: input?.title ?? null }
      };
    },

    async execute(ref, input = {}) {
      const op = String(ref ?? "").replace(/^workbench#/, "");
      const receiptId = `wb-${randomUUID()}`;

      if (op === "task_create") {
        const id = typeof input.id === "string" && /^[a-z0-9-]{1,64}$/.test(input.id)
          ? input.id
          : `task-${randomUUID().replaceAll("-", "").slice(0, 24)}`;
        const title = typeof input.title === "string" ? input.title.trim() : "";
        const prompt = typeof input.prompt === "string" ? input.prompt.trim() : "";
        if (!title || !prompt) throw errReq("Scheduled task title and prompt are required");
        const existing = await findScheduleRow(id);
        if (existing) {
          return { status: "executed", receipt_id: receiptId, result: { id } };
        }
        const { workspaceId, cwd } = await ensureWorkspaceForCwd(input.cwd);
        const { cronExpr, timeZone, nextRunAt } = cronAndNextRunFromSchedule(input.schedule);
        const payload = {
          opl_workbench_task_v1: true,
          title,
          prompt,
          goal_prompt: prompt,
          cwd,
          permissions: input.permissions === ":workspace" ? ":workspace" : ":read-only",
          timeoutMinutes: Number.isSafeInteger(input.timeoutMinutes) && input.timeoutMinutes >= 1 ? input.timeoutMinutes : 30,
          revision: 1,
          paused: false,
          schedule: input.schedule,
          run_task_ids: [],
          ...(typeof input.model === "string" ? { model: input.model } : {}),
          ...(typeof input.reasoningEffort === "string" ? { reasoningEffort: input.reasoningEffort } : {})
        };
        await client.call("runway.schedule.create", {
          schedule_id: id,
          workspace_id: workspaceId,
          cron_expr: cronExpr,
          timezone: timeZone,
          overlap_policy: "skip",
          payload,
          enabled: true,
          ...(nextRunAt ? { next_run_at: nextRunAt } : {})
        });
        return { status: "executed", receipt_id: receiptId, result: { id, revision: 1 } };
      }

      if (op === "task_update" || op === "task_pause" || op === "task_resume") {
        const id = typeof input.id === "string" ? input.id.trim() : "";
        const existing = id ? await findScheduleRow(id) : null;
        if (!existing) throw errReq("Scheduled task not found", "not_found");
        const prevPayload = parseSchedulePayload(existing);
        const prevRevision = Number.isSafeInteger(prevPayload.revision) && prevPayload.revision >= 1 ? prevPayload.revision : 1;
        if (Number.isSafeInteger(input.revision) && input.revision > 0 && input.revision !== prevRevision) {
          throw errReq("Scheduled task revision conflict", "revision_conflict");
        }
        const nextRevision = prevRevision + 1;

        if (op === "task_pause" || op === "task_resume") {
          const paused = op === "task_pause";
          const schedule = isRecord(prevPayload.schedule) ? prevPayload.schedule : inferScheduleFromCron(existing.cron_expr, existing.timezone);
          const { cronExpr, timeZone, nextRunAt } = cronAndNextRunFromSchedule(schedule);
          const nextPayload = { ...prevPayload, opl_workbench_task_v1: true, paused, revision: nextRevision };
          await client.call("runway.schedule.create", {
            schedule_id: id,
            workspace_id: existing.workspace_id,
            agent_id: existing.agent_id ?? undefined,
            cron_expr: cronExpr,
            timezone: timeZone,
            overlap_policy: existing.overlap_policy ?? "skip",
            payload: nextPayload,
            enabled: !paused,
            ...(nextRunAt ? { next_run_at: nextRunAt } : {})
          });
          return { status: "executed", receipt_id: receiptId, result: { id, revision: nextRevision, paused } };
        }

        const title = typeof input.title === "string" ? input.title.trim() : String(prevPayload.title ?? id);
        const prompt = typeof input.prompt === "string" ? input.prompt.trim() : String(prevPayload.prompt ?? "");
        const schedule = isRecord(input.schedule) ? input.schedule : prevPayload.schedule;
        const { workspaceId, cwd } = await ensureWorkspaceForCwd(input.cwd ?? prevPayload.cwd);
        const { cronExpr, timeZone, nextRunAt } = cronAndNextRunFromSchedule(schedule);
        const paused = prevPayload.paused === true || !(existing.enabled === 1 || existing.enabled === true);
        const nextPayload = {
          ...prevPayload,
          opl_workbench_task_v1: true,
          title,
          prompt,
          goal_prompt: prompt,
          cwd,
          permissions: input.permissions === ":workspace" ? ":workspace" : ":read-only",
          timeoutMinutes: Number.isSafeInteger(input.timeoutMinutes) && input.timeoutMinutes >= 1 ? input.timeoutMinutes : 30,
          revision: nextRevision,
          paused,
          schedule
        };
        await client.call("runway.schedule.create", {
          schedule_id: id,
          workspace_id: workspaceId,
          agent_id: existing.agent_id ?? undefined,
          cron_expr: cronExpr,
          timezone: timeZone,
          overlap_policy: existing.overlap_policy ?? "skip",
          payload: nextPayload,
          enabled: !paused,
          ...(nextRunAt ? { next_run_at: nextRunAt } : {})
        });
        return { status: "executed", receipt_id: receiptId, result: { id, revision: nextRevision } };
      }

      if (op === "task_delete") {
        const id = typeof input.id === "string" ? input.id.trim() : "";
        const existing = id ? await findScheduleRow(id) : null;
        if (!existing) return { status: "no_op", receipt_id: receiptId };
        await client.call("runway.schedule.delete", { schedule_id: id });
        return { status: "executed", receipt_id: receiptId, result: { id, deleted: true } };
      }

      if (op === "task_run") {
        const id = typeof input.id === "string" ? input.id.trim() : "";
        const existing = id ? await findScheduleRow(id) : null;
        if (!existing) throw errReq("Scheduled task not found", "not_found");
        const payload = parseSchedulePayload(existing);
        const title = typeof payload.title === "string" && payload.title.trim() ? payload.title.trim() : id;
        const prompt = typeof payload.prompt === "string" && payload.prompt.trim()
          ? payload.prompt.trim()
          : String(payload.goal_prompt ?? existing.cron_expr);
        const permissions = payload.permissions === ":workspace" ? ":workspace" : ":read-only";
        const timeoutMinutes = Number.isSafeInteger(payload.timeoutMinutes) && payload.timeoutMinutes >= 1 ? payload.timeoutMinutes : 30;
        const created = await client.call("runway.task.create", {
          workspace_id: existing.workspace_id,
          agent_id: existing.agent_id ?? undefined,
          title,
          goal_prompt: prompt,
          permissions,
          timeout_minutes: timeoutMinutes,
          ...(typeof payload.cwd === "string" && payload.cwd.trim() ? { cwd: payload.cwd.trim() } : {}),
          ...(typeof payload.model === "string" && payload.model.trim() ? { model: payload.model.trim() } : {}),
          ...(typeof payload.reasoningEffort === "string" && payload.reasoningEffort.trim() ? { reasoning_effort: payload.reasoningEffort.trim() } : {}),
          auto_start: true
        });
        const runTaskId = created?.task_id;
        if (runTaskId) {
          const nowIso = new Date().toISOString();
          appendHistoryRecords([{
            workflowId: id,
            runId: runTaskId,
            taskId: id,
            runwayTaskId: runTaskId,
            title,
            startTime: nowIso
          }]);
          const runIds = [...new Set([...(Array.isArray(payload.run_task_ids) ? payload.run_task_ids : []), runTaskId])].slice(-50);
          await client.call("runway.schedule.create", {
            schedule_id: id,
            workspace_id: existing.workspace_id,
            agent_id: existing.agent_id ?? undefined,
            cron_expr: existing.cron_expr,
            timezone: existing.timezone,
            overlap_policy: existing.overlap_policy ?? "skip",
            payload: { ...payload, run_task_ids: runIds },
            enabled: existing.enabled === 1 || existing.enabled === true,
            ...(existing.next_run_at ? { next_run_at: existing.next_run_at } : {})
          });
        }
        return { status: "executed", receipt_id: receiptId, result: { id, taskId: runTaskId ?? null } };
      }

      if (op === "cleanup") {
        inventoryCache = null;
        const ids = Array.isArray(input.ids) ? input.ids.filter((v) => typeof v === "string") : [];
        const stateDir = resolveDefaultOplStateDir(env);
        const runtimeRoot = resolveDefaultRuntimeRoot(env);
        const packageCacheRoots = resolvePackageCacheRoots();
        const appLogsRoots = [env.OPL_STUDIO_LOG_ROOT || "", path.join(stateDir, "logs")].filter(Boolean);
        const singleFileRoots = {
          codex_logs: [path.join(resolveCodexHome(env), "log")],
          app_logs: appLogsRoots,
          app_cache: [env.OPL_STUDIO_CACHE_ROOT || ""].filter(Boolean),
          family_caches: resolveFamilyCacheRoots(env),
          package_cache: packageCacheRoots
        };
        const cutoffs = {
          codex_logs: Date.now() - LOG_ACTIVE_WINDOW_MS,
          app_logs: Date.now() - LOG_ACTIVE_WINDOW_MS,
          app_cache: Date.now() - CACHE_ACTIVE_WINDOW_MS,
          family_caches: Date.now() - CACHE_ACTIVE_WINDOW_MS,
          package_cache: Infinity
        };
        const leasedVersions = readLiveLeasedEngineVersions(runtimeRoot);
        let activeCodexReal = null;
        try {
          const compatCodex = path.join(runtimeRoot, "current", "bin", process.platform === "win32" ? "codex.exe" : "codex");
          if (fs.existsSync(compatCodex)) activeCodexReal = fs.realpathSync(compatCodex);
        } catch {}

        let deletedCount = 0;
        let freedBytes = 0;
        const removed = [];

        for (const rawId of ids) {
          const sep = rawId.indexOf(":");
          if (sep <= 0) continue;
          const category = rawId.slice(0, sep);
          const relSpec = rawId.slice(sep + 1);

          if (category === "engine_old_versions") {
            const target = resolveInsideRoot(runtimeRoot, relSpec);
            if (!target || !fs.existsSync(target)) continue;
            const normalizedRel = relSpec.replaceAll("\\", "/");
            let allowed = false;

            const slotMatch = /^engines\/(codex|agy)\/versions\/([^/]+)$/.exec(normalizedRel);
            if (slotMatch) {
              const [, engineId, ver] = slotMatch;
              const engineRoot = path.join(runtimeRoot, "engines", engineId);
              const currentVer = readSymlinkVersionSegment(path.join(engineRoot, "current"));
              const previousVer = readSymlinkVersionSegment(path.join(engineRoot, "previous"));
              if (ver !== currentVer && !leasedVersions[engineId].has(ver)) {
                allowed = true;
                if (ver === previousVer) {
                  try {
                    fs.rmSync(path.join(engineRoot, "previous"), { force: true });
                  } catch {}
                }
              }
            } else if (/^generations\/codex-[^/]+$/.test(normalizedRel)) {
              let realGen = target;
              try {
                realGen = fs.realpathSync(target);
              } catch {}
              if (!activeCodexReal || (activeCodexReal !== realGen && !activeCodexReal.startsWith(`${realGen}${path.sep}`))) {
                allowed = true;
              }
            } else if (/^staging\/[^/]+$/.test(normalizedRel)) {
              try {
                const st = fs.lstatSync(target);
                if (!st.isSymbolicLink() && st.mtimeMs <= Date.now() - STAGING_ORPHAN_WINDOW_MS) {
                  allowed = true;
                }
              } catch {}
            }

            if (!allowed) continue;
            try {
              const measured = await measureDirectoryAsync(target);
              await fsp.rm(target, { recursive: true, force: true });
              deletedCount += 1;
              freedBytes += measured.bytes;
              removed.push(rawId);
            } catch {}
            continue;
          }

          const rootList = singleFileRoots[category];
          if (!rootList?.length) continue;
          let rootDir = rootList[0];
          let relPath = relSpec;
          if (rootList.length > 1) {
            const idxMatch = /^(\d+)\/(.+)$/.exec(relSpec);
            if (idxMatch) {
              const rIdx = Number.parseInt(idxMatch[1], 10);
              if (rIdx >= 0 && rIdx < rootList.length) {
                rootDir = rootList[rIdx];
                relPath = idxMatch[2];
              } else {
                continue;
              }
            }
          }
          if (!rootDir) continue;
          const target = resolveInsideRoot(rootDir, relPath);
          if (!target || !fs.existsSync(target)) continue;
          try {
            const lstat = fs.lstatSync(target);
            if (lstat.isSymbolicLink() || !lstat.isFile()) continue;
            const lower = path.basename(target).toLowerCase();
            if (
              lower.endsWith(".lock")
              || lower.endsWith(".tmp")
              || lower.endsWith(".part")
              || lower === "host-failure.json"
              || lstat.mtimeMs > cutoffs[category]
            ) {
              continue;
            }
            fs.unlinkSync(target);
            pruneEmptyParents(target, rootDir);
            deletedCount += 1;
            freedBytes += lstat.size;
            removed.push(rawId);
          } catch {}
        }

        const receiptRef = `opl-cleanup-receipt:${receiptId}`;
        try {
          const receiptPath = path.join(stateDir, "receipts", "workbench-cleanup", `${receiptId}.json`);
          writeJsonAtomic(receiptPath, {
            schema: "opl_workbench_cleanup_receipt.v1",
            receipt_id: receiptId,
            receipt_ref: receiptRef,
            executed_at: new Date().toISOString(),
            removed_count: deletedCount,
            freed_bytes: freedBytes,
            removed
          });
        } catch {}

        return {
          status: "executed",
          receipt_id: receiptId,
          result: {
            status: "executed",
            receipt_ref: receiptRef,
            removed,
            deletedCount,
            freedBytes
          }
        };
      }

      if (op === "memory_correct") {
        const content = typeof input.content === "string" ? input.content.trim() : "";
        if (!content) throw errReq("Correction content is required");
        const notesRoot = path.join(resolveCodexHome(env), "memories", "user_notes");
        fs.mkdirSync(notesRoot, { recursive: true });
        const stamp = new Date().toISOString().replace(/[:.]/g, "-");
        const fileName = `correction-${stamp}-${randomUUID().slice(0, 8)}.md`;
        const filePath = path.join(notesRoot, fileName);
        const sanitizedSourceId = typeof input.source_id === "string"
          ? input.source_id.replace(/-->|[\r\n]/g, "").trim()
          : "";
        const header = sanitizedSourceId
          ? `<!-- source: ${sanitizedSourceId} -->\n\n`
          : "";
        fs.writeFileSync(filePath, `${header}${content}\n`, { encoding: "utf8", mode: 0o600 });
        return { status: "executed", receipt_id: receiptId, result: { id: `note:${fileName}` } };
      }

      if (op === "memory_update_note" || op === "memory_delete_note") {
        const rawId = typeof input.id === "string" ? input.id : "";
        if (!rawId.startsWith("note:")) throw errReq("Only user correction notes can be modified");
        const notesRoot = path.join(resolveCodexHome(env), "memories", "user_notes");
        const target = resolveInsideRoot(notesRoot, rawId.slice(5));
        if (!target || !fs.existsSync(target) || fs.lstatSync(target).isSymbolicLink()) {
          throw errReq("Correction note not found", "not_found");
        }
        const currentContent = fs.readFileSync(target, "utf8");
        if (typeof input.revision === "string" && input.revision && sha256Short(currentContent) !== input.revision) {
          throw errReq("Correction note changed on disk; reload before saving", "revision_conflict");
        }
        if (op === "memory_delete_note") {
          fs.unlinkSync(target);
          return { status: "executed", receipt_id: receiptId, result: { id: rawId, deleted: true } };
        }
        const nextContent = typeof input.content === "string" ? input.content : "";
        fs.writeFileSync(target, nextContent, { encoding: "utf8", mode: 0o600 });
        return {
          status: "executed",
          receipt_id: receiptId,
          result: { id: rawId, revision: sha256Short(nextContent) }
        };
      }

      throw errReq(`Unknown workbench action: ${op}`);
    }
  };
}
