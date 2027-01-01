import fs from "node:fs";
import path from "node:path";
import { ThreadAdapterError } from "@gaofeng21cn/opl-host-contracts/thread-error";
import {
  isAgyThreadId,
  resolveEffectiveStateDir,
  resolveModelExecutionBackend
} from "@gaofeng21cn/opl-host-kit/host-mcp-topology";
import { filterCodexCatalogWithUpstream, resolveCodexModelAccess } from "./codex-catalog-filter.mjs";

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

const CROSS_BACKEND_HANDOFF_ENVELOPE_RE = /<opl_cross_backend_handoff>[\s\S]*?(?:<\/opl_cross_backend_handoff>|$)\s*/gi;
const RUNTIME_CAPABILITIES_ENVELOPE_RE = /<opl_runtime_capabilities>[\s\S]*?(?:<\/opl_runtime_capabilities>|$)\s*/gi;
const APP_TIME_CONTEXT_PREFIX_RE = /(?:^|\n)\[Application time context:[^\]]*\]\s*/g;

export function stripCrossBackendHandoffEnvelope(text) {
  if (typeof text !== "string") return text;
  if (
    !text.includes("<opl_cross_backend_handoff>")
    && !text.includes("<opl_runtime_capabilities>")
    && !text.includes("[Application time context:")
  ) {
    return text;
  }
  const stripped = text
    .replace(CROSS_BACKEND_HANDOFF_ENVELOPE_RE, "\n")
    .replace(RUNTIME_CAPABILITIES_ENVELOPE_RE, "\n")
    .replace(APP_TIME_CONTEXT_PREFIX_RE, "\n")
    .replace(/^\s+/, "");
  return stripped;
}

function sanitizeUserMessageItem(item) {
  if (!item || typeof item !== "object") return item;
  if (item.type !== "userMessage" && item.type !== "user" && item.role !== "user") {
    return item;
  }
  let changed = false;
  let nextText = item.text;
  if (typeof item.text === "string") {
    const stripped = stripCrossBackendHandoffEnvelope(item.text);
    if (stripped !== item.text) {
      nextText = stripped;
      changed = true;
    }
  }
  let nextContent = item.content;
  if (Array.isArray(item.content)) {
    const mapped = item.content.map((part) => {
      if (part && typeof part === "object" && typeof part.text === "string") {
        const stripped = stripCrossBackendHandoffEnvelope(part.text);
        if (stripped !== part.text) {
          changed = true;
          return { ...part, text: stripped };
        }
      }
      return part;
    });
    if (changed) nextContent = mapped;
  }
  if (!changed) return item;
  return {
    ...item,
    ...(typeof nextText === "string" ? { text: nextText } : {}),
    ...(Array.isArray(nextContent) ? { content: nextContent } : {})
  };
}

function sanitizeTurnForDisplay(turn) {
  if (!turn || typeof turn !== "object" || !Array.isArray(turn.items)) return turn;
  const items = turn.items.map(sanitizeUserMessageItem);
  return items.some((item, i) => item !== turn.items[i]) ? { ...turn, items } : turn;
}

function sanitizeThreadForDisplay(thread) {
  if (!thread || typeof thread !== "object") return thread;
  let changed = false;
  const out = { ...thread };
  for (const field of ["preview", "summary"]) {
    if (typeof thread[field] === "string") {
      const stripped = stripCrossBackendHandoffEnvelope(thread[field]);
      if (stripped !== thread[field]) {
        out[field] = stripped;
        changed = true;
      }
    }
  }
  if (Array.isArray(thread.turns)) {
    const turns = thread.turns.map(sanitizeTurnForDisplay);
    if (turns.some((t, i) => t !== thread.turns[i])) {
      out.turns = turns;
      changed = true;
    }
  }
  return changed ? out : thread;
}

function sanitizeEventForDisplay(event) {
  if (!event || typeof event !== "object" || !event.params || typeof event.params !== "object") {
    return event;
  }
  const params = event.params;
  const nextItem = params.item ? sanitizeUserMessageItem(params.item) : params.item;
  const nextTurn = params.turn ? sanitizeTurnForDisplay(params.turn) : params.turn;
  const nextThread = params.thread ? sanitizeThreadForDisplay(params.thread) : params.thread;
  if (nextItem === params.item && nextTurn === params.turn && nextThread === params.thread) {
    return event;
  }
  return {
    ...event,
    params: {
      ...params,
      ...(params.item ? { item: nextItem } : {}),
      ...(params.turn ? { turn: nextTurn } : {}),
      ...(params.thread ? { thread: nextThread } : {})
    }
  };
}

function sanitizeMessageResultForDisplay(result) {
  if (!result || typeof result !== "object") return result;
  let changed = false;
  const out = { ...result };
  if (result.completed && typeof result.completed === "object") {
    const comp = { ...result.completed };
    let compChanged = false;
    if (comp.turn) {
      const nextTurn = sanitizeTurnForDisplay(comp.turn);
      if (nextTurn !== comp.turn) { comp.turn = nextTurn; compChanged = true; }
    }
    if (comp.thread) {
      const nextThread = sanitizeThreadForDisplay(comp.thread);
      if (nextThread !== comp.thread) { comp.thread = nextThread; compChanged = true; }
    }
    if (compChanged) { out.completed = comp; changed = true; }
  }
  if (result.canonicalThread) {
    const nextCanonical = sanitizeThreadForDisplay(result.canonicalThread);
    if (nextCanonical !== result.canonicalThread) { out.canonicalThread = nextCanonical; changed = true; }
  }
  if (result.canonicalThreadReadback && typeof result.canonicalThreadReadback === "object" && result.canonicalThreadReadback.thread) {
    const nextRb = sanitizeThreadForDisplay(result.canonicalThreadReadback.thread);
    if (nextRb !== result.canonicalThreadReadback.thread) {
      out.canonicalThreadReadback = { ...result.canonicalThreadReadback, thread: nextRb };
      changed = true;
    }
  }
  return changed ? out : result;
}

function extractTurnUserText(turn) {
  for (const item of Array.isArray(turn?.items) ? turn.items : []) {
    if (item?.type === "userMessage") {
      if (typeof item.text === "string" && item.text.trim()) {
        return stripCrossBackendHandoffEnvelope(item.text.trim());
      }
      if (Array.isArray(item.content)) {
        const joined = stripCrossBackendHandoffEnvelope(
          item.content
            .map((part) => (typeof part?.text === "string" ? part.text : ""))
            .join("\n")
            .trim()
        );
        if (joined) return joined;
      }
    }
  }
  return "";
}

function extractTurnAssistantText(turn) {
  const items = Array.isArray(turn?.items) ? turn.items : [];
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const item = items[i];
    if (item?.type === "agentMessage" && typeof item.text === "string" && item.text.trim()) {
      return item.text.trim();
    }
  }
  return "";
}

function summarizeTurnsForHandoff(turns, maxTurns = 6) {
  const recent = (Array.isArray(turns) ? turns : []).slice(-maxTurns);
  const lines = [];
  for (const turn of recent) {
    const userText = extractTurnUserText(turn);
    const assistantText = extractTurnAssistantText(turn);
    if (userText) lines.push(`User: ${userText.slice(0, 1200)}`);
    if (assistantText) lines.push(`Assistant: ${assistantText.slice(0, 1600)}`);
  }
  return lines.join("\n\n");
}

export class OplExecutionRouter {
  constructor({ codex, agy = null, dshHome, stateDir, env = process.env, fetchImpl = globalThis.fetch, isolatedCodexFixture = false } = {}) {
    this.codex = codex;
    this.agy = agy;
    this.stateDir = stateDir;
    this.env = env;
    this.fetchImpl = fetchImpl;
    this.isolatedCodexFixture = Boolean(isolatedCodexFixture);
    this.codexUpstreamCache = new Map();
    const indexRoot = dshHome
      ? path.resolve(dshHome)
      : path.join(resolveEffectiveStateDir(stateDir, env), "studio");
    this.handoffIndexFile = path.join(indexRoot, "thread-handoff-index.json");
    this.activeCompanionRewrites = new Map();
    this.deletedAnchors = new Set();
    this.anchorDeleteEpochs = new Map();
    this.inFlightDispatches = new Map();
    this.anchorLocks = new Map();
  }

  async #withAnchorLock(anchorThreadId, fn) {
    if (!anchorThreadId) return fn();
    const prev = this.anchorLocks.get(anchorThreadId) ?? Promise.resolve();
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    const queued = prev.then(() => gate, () => gate);
    this.anchorLocks.set(anchorThreadId, queued);
    await prev.catch(() => {});
    try {
      return await fn();
    } finally {
      release();
      if (this.anchorLocks.get(anchorThreadId) === queued) {
        this.anchorLocks.delete(anchorThreadId);
      }
    }
  }

  clearModelCache() {
    this.codexUpstreamCache.clear();
    this.agy?.transport?.clearModelCache?.();
  }

  #readHandoffDoc() {
    const parsed = readJsonSafe(this.handoffIndexFile);
    if (!parsed || parsed.schema !== "opl_studio_thread_handoff_index.v1" || typeof parsed.anchors !== "object") {
      return { schema: "opl_studio_thread_handoff_index.v1", anchors: {} };
    }
    return parsed;
  }

  #writeHandoffDoc(doc) {
    writeJsonAtomic(this.handoffIndexFile, doc);
  }

  #getAnchorRecord(anchorThreadId) {
    if (!anchorThreadId) return null;
    const doc = this.#readHandoffDoc();
    return doc.anchors[anchorThreadId] ?? null;
  }

  #upsertAnchorRecord(anchorThreadId, updater, { allowDeleting = false } = {}) {
    const doc = this.#readHandoffDoc();
    const existing = doc.anchors[anchorThreadId] ?? null;
    if (!allowDeleting && (this.deletedAnchors.has(anchorThreadId) || existing?.status === "deleting")) {
      return existing;
    }
    const current = existing ?? {
      anchorThreadId,
      primaryBackend: isAgyThreadId(anchorThreadId) ? "agy_cli" : "codex_cli",
      companionThreadId: null,
      lastBackend: isAgyThreadId(anchorThreadId) ? "agy_cli" : "codex_cli",
      turnLedger: []
    };
    const next = updater(current);
    doc.anchors[anchorThreadId] = next;
    this.#writeHandoffDoc(doc);
    return next;
  }

  #deleteAnchorRecord(anchorThreadId) {
    const doc = this.#readHandoffDoc();
    const existing = doc.anchors[anchorThreadId] ?? null;
    if (existing) {
      delete doc.anchors[anchorThreadId];
      this.#writeHandoffDoc(doc);
    }
    return existing;
  }

  #hiddenThreadIds() {
    const doc = this.#readHandoffDoc();
    const set = new Set();
    for (const [anchorId, entry] of Object.entries(doc.anchors)) {
      if (typeof entry?.companionThreadId === "string" && entry.companionThreadId) {
        set.add(entry.companionThreadId);
      }
      if (entry?.status === "deleting" && anchorId) {
        set.add(anchorId);
      }
    }
    for (const deletedId of this.deletedAnchors) {
      set.add(deletedId);
    }
    return set;
  }

  async #reapDeletingTombstones() {
    const doc = this.#readHandoffDoc();
    const pending = Object.entries(doc.anchors).filter(([, entry]) => entry?.status === "deleting");
    for (const [anchorId] of pending) {
      await this.#withAnchorLock(anchorId, async () => {
        const latest = this.#getAnchorRecord(anchorId);
        if (!latest || latest.status !== "deleting") return;
        let companionGone = true;
        if (latest.companionThreadId) {
          try {
            await this.#adapterForThread(latest.companionThreadId).threads.deleteThread({
              threadId: latest.companionThreadId,
              confirmed: true
            });
          } catch (err) {
            if (err?.code !== "thread_not_found" && err?.status !== 404 && !/not found|unknown/i.test(String(err?.message ?? ""))) {
              companionGone = false;
            }
          }
        }
        if (companionGone) {
          this.#deleteAnchorRecord(anchorId);
        }
      }).catch(() => {});
    }
  }

  rewriteOutgoingEvent(event) {
    const rawThreadId = event?.params?.threadId ?? event?.params?.thread?.id;
    if (!rawThreadId) return sanitizeEventForDisplay(event);
    const anchorThreadId = this.activeCompanionRewrites.get(rawThreadId);
    if (!anchorThreadId) {
      if (this.deletedAnchors.has(rawThreadId) || this.#getAnchorRecord(rawThreadId)?.status === "deleting") {
        return null;
      }
      if (event.method === "thread/started" && this.#hiddenThreadIds().has(rawThreadId)) {
        return null;
      }
      return sanitizeEventForDisplay(event);
    }
    if (this.deletedAnchors.has(anchorThreadId) || this.#getAnchorRecord(anchorThreadId)?.status === "deleting") {
      return null;
    }
    if (event.method === "thread/started") {
      return null;
    }
    return sanitizeEventForDisplay({
      ...event,
      params: {
        ...event.params,
        ...(event.params?.threadId ? { threadId: anchorThreadId } : {}),
        ...(event.params?.thread ? { thread: { ...event.params.thread, id: anchorThreadId } } : {})
      }
    });
  }

  async listCodexModels() {
    const codexAccess = resolveCodexModelAccess({ env: this.env, stateDir: this.stateDir });
    const codexValue = await this.codex.transport.listModels();
    const rawCodexRows = Array.isArray(codexValue?.data) ? codexValue.data : [];
    let codexRows = rawCodexRows;
    if (!this.isolatedCodexFixture) {
      const agyReady = Boolean(this.agy?.transport?.isConfigured?.());
      if (!codexAccess.ready && (agyReady || codexAccess.source === "opl_gateway_unconfigured" || codexAccess.source === "opl_gateway_no_codex_group")) {
        codexRows = [];
      } else if (rawCodexRows.length > 0 && codexAccess.discoveryBaseUrl && codexAccess.apiKey) {
        codexRows = await filterCodexCatalogWithUpstream({
          rows: rawCodexRows,
          access: codexAccess,
          fetchImpl: this.fetchImpl,
          cache: this.codexUpstreamCache
        });
      }
    }
    const base = codexValue && typeof codexValue === "object" ? codexValue : {};
    const configuredDefault = typeof base.defaultModel === "string" ? base.defaultModel.trim() : "";
    const defaultStillPresent = Boolean(
      configuredDefault && codexRows.some((row) => row?.id === configuredDefault || row?.model === configuredDefault)
    );
    let nextRows = codexRows;
    let resolvedDefault = defaultStillPresent ? configuredDefault : "";
    if (!defaultStillPresent && codexRows.length > 0) {
      const existingDefault = codexRows.find((row) => row?.isDefault === true);
      if (existingDefault) {
        resolvedDefault = String(existingDefault.model ?? existingDefault.id ?? "").trim();
      } else {
        nextRows = codexRows.map((row, index) => (index === 0 ? { ...row, isDefault: true } : row));
        resolvedDefault = String(nextRows[0]?.model ?? nextRows[0]?.id ?? "").trim();
      }
    }
    const out = { ...base, data: nextRows, nextCursor: base.nextCursor ?? null };
    if (configuredDefault) {
      if (resolvedDefault) out.defaultModel = resolvedDefault;
      else delete out.defaultModel;
    }
    return out;
  }

  async listModels() {
    const codexAccess = resolveCodexModelAccess({ env: this.env, stateDir: this.stateDir });
    const [codexResult, agyResult] = await Promise.allSettled([
      this.codex.transport.listModels(),
      this.agy ? this.agy.transport.listModels() : Promise.resolve({ data: [], nextCursor: null })
    ]);
    const agyRows = agyResult.status === "fulfilled" && Array.isArray(agyResult.value?.data)
      ? agyResult.value.data
      : [];
    const rawCodexRows = codexResult.status === "fulfilled" && Array.isArray(codexResult.value?.data)
      ? codexResult.value.data
      : [];
    if (codexResult.status === "rejected" && !this.agy) {
      throw codexResult.reason;
    }

    let codexRows = rawCodexRows;
    if (!this.isolatedCodexFixture) {
      if (!codexAccess.ready && agyRows.length > 0) {
        // Codex bundled catalog still lists built-in models even without credentials.
        // When Codex has no usable credentials/group and AGY has models, suppress unconfigured
        // Codex entries so Auto resolves cleanly to Gemini (gemini-4-neon + xhigh).
        codexRows = [];
      } else if (rawCodexRows.length > 0 && codexAccess.discoveryBaseUrl && codexAccess.apiKey) {
        codexRows = await filterCodexCatalogWithUpstream({
          rows: rawCodexRows,
          access: codexAccess,
          fetchImpl: this.fetchImpl,
          cache: this.codexUpstreamCache
        });
      }
    }

    const merged = [];
    const seen = new Set();
    const appendRows = (rows) => {
      for (const item of Array.isArray(rows) ? rows : []) {
        const key = String(item?.id ?? item?.model ?? "").trim();
        if (!key || seen.has(key)) continue;
        seen.add(key);
        merged.push(item);
      }
    };
    appendRows(codexRows);
    appendRows(agyRows);
    if (codexResult.status === "rejected" && merged.length === 0) {
      throw codexResult.reason;
    }
    return { data: merged, nextCursor: null };
  }

  async listCapabilities(threadId) {
    if (isAgyThreadId(threadId) && this.agy) {
      return this.agy.transport.listCapabilities(threadId);
    }
    const [codexCaps, agyCaps] = await Promise.allSettled([
      this.codex.transport.listCapabilities(threadId),
      this.agy ? this.agy.transport.listCapabilities() : Promise.resolve({ skills: [], plugins: [], apps: [], errors: [] })
    ]);
    if (codexCaps.status === "rejected" && !this.agy) {
      throw codexCaps.reason;
    }
    const base = codexCaps.status === "fulfilled"
      ? codexCaps.value
      : { skills: [], plugins: [], apps: [], errors: [String(codexCaps.reason?.message ?? codexCaps.reason)] };
    const extra = agyCaps.status === "fulfilled"
      ? agyCaps.value
      : { skills: [], plugins: [], apps: [], errors: [] };

    const seenSkills = new Set();
    const skills = [];
    for (const s of [...(base.skills ?? []), ...(extra.skills ?? [])]) {
      const key = `${s?.name ?? ""}:${s?.path ?? ""}`;
      if (!seenSkills.has(key)) {
        seenSkills.add(key);
        skills.push(s);
      }
    }

    const seenPlugins = new Set();
    const plugins = [];
    for (const p of [...(base.plugins ?? []), ...(extra.plugins ?? [])]) {
      const key = String(p?.id ?? p?.name ?? "");
      if (!seenPlugins.has(key)) {
        seenPlugins.add(key);
        plugins.push(p);
      }
    }

    return {
      skills,
      plugins,
      apps: base.apps ?? [],
      errors: [...(base.errors ?? []), ...(extra.errors ?? [])]
    };
  }

  async listThreads(payload = {}) {
    await this.#reapDeletingTombstones();
    const [codexRes, agyRes] = await Promise.allSettled([
      this.codex.threads.listThreads(payload),
      this.agy ? this.agy.threads.listThreads(payload) : Promise.resolve({ data: [], nextCursor: null })
    ]);
    if (codexRes.status === "rejected" && !this.agy) {
      throw codexRes.reason;
    }
    const hiddenIds = this.#hiddenThreadIds();
    const codexData = codexRes.status === "fulfilled" ? (codexRes.value?.data ?? []) : [];
    const agyData = agyRes.status === "fulfilled" ? (agyRes.value?.data ?? []) : [];
    const combined = [...codexData, ...agyData]
      .filter((thread) => !hiddenIds.has(thread?.id))
      .sort((a, b) => Number(b?.updatedAt ?? 0) - Number(a?.updatedAt ?? 0));
    const limited = Number.isFinite(payload.limit) && payload.limit > 0
      ? combined.slice(0, payload.limit)
      : combined;
    return { data: limited.map(sanitizeThreadForDisplay), nextCursor: null };
  }

  #adapterForThread(threadId) {
    if (isAgyThreadId(threadId)) {
      if (!this.agy) {
        throw new ThreadAdapterError("agy_unavailable", "AGY runtime service is unavailable in this host", { threadId }, 503);
      }
      return this.agy;
    }
    return this.codex;
  }

  async readThread(payload = {}) {
    const { threadId, includeTurns = false } = payload;
    const primaryOwner = this.#adapterForThread(threadId);
    const primaryThread = await primaryOwner.threads.readThread(payload);
    if (!includeTurns) return sanitizeThreadForDisplay(primaryThread);

    const handoff = this.#getAnchorRecord(threadId);
    if (!handoff?.companionThreadId) return sanitizeThreadForDisplay(primaryThread);

    const companionOwner = this.#adapterForThread(handoff.companionThreadId);
    let companionThread = null;
    try {
      companionThread = await companionOwner.threads.readThread({
        threadId: handoff.companionThreadId,
        includeTurns: true
      });
    } catch {
      return sanitizeThreadForDisplay(primaryThread);
    }

    const primaryTurns = Array.isArray(primaryThread?.turns) ? primaryThread.turns : [];
    const companionTurns = Array.isArray(companionThread?.turns) ? companionThread.turns : [];
    if (companionTurns.length === 0) return sanitizeThreadForDisplay(primaryThread);

    const byId = new Map();
    for (const turn of primaryTurns) if (turn?.id) byId.set(turn.id, turn);
    for (const turn of companionTurns) if (turn?.id) byId.set(turn.id, turn);

    const ordered = [];
    const used = new Set();
    for (const entry of handoff.turnLedger ?? []) {
      const turn = byId.get(entry.turnId);
      if (turn && !used.has(turn.id)) {
        used.add(turn.id);
        ordered.push(turn);
      }
    }
    for (const turn of primaryTurns) {
      if (turn?.id && !used.has(turn.id)) {
        used.add(turn.id);
        ordered.push(turn);
      }
    }
    for (const turn of companionTurns) {
      if (turn?.id && !used.has(turn.id)) {
        used.add(turn.id);
        ordered.push(turn);
      }
    }

    const activeTurn = [...ordered].reverse().find((t) => t?.status === "inProgress") ?? null;
    return sanitizeThreadForDisplay({
      ...primaryThread,
      updatedAt: Math.max(Number(primaryThread?.updatedAt ?? 0), Number(companionThread?.updatedAt ?? 0)),
      turns: ordered,
      ...(activeTurn ? { activeTurnId: activeTurn.id } : {})
    });
  }

  async resumeThread(payload = {}) {
    const resumed = await this.#adapterForThread(payload.threadId).threads.resumeThread(payload);
    const handoff = this.#getAnchorRecord(payload.threadId);
    if (!handoff?.companionThreadId) return sanitizeThreadForDisplay(resumed);
    return this.readThread({ threadId: payload.threadId, includeTurns: true });
  }

  async forkThread(payload = {}) {
    if (isAgyThreadId(payload.threadId)) {
      throw new ThreadAdapterError("unsupported_operation", "AGY threads do not support forkThread", { threadId: payload.threadId }, 400);
    }
    return this.codex.threads.forkThread(payload);
  }

  async renameThread(payload = {}) {
    return this.#adapterForThread(payload.threadId).threads.renameThread(payload);
  }

  async deleteThread(payload = {}) {
    const anchorThreadId = payload.threadId;
    return this.#withAnchorLock(anchorThreadId, async () => {
      if (payload.confirmed === false) {
        return this.#adapterForThread(anchorThreadId).threads.deleteThread(payload);
      }
      const handoff = this.#getAnchorRecord(anchorThreadId);
      let liveCompanionId = handoff?.companionThreadId ?? null;
      if (!liveCompanionId) {
        for (const [compId, mappedAnchor] of this.activeCompanionRewrites.entries()) {
          if (mappedAnchor === anchorThreadId) {
            liveCompanionId = compId;
            break;
          }
        }
      }
      if (handoff || liveCompanionId || (this.inFlightDispatches.get(anchorThreadId) ?? 0) > 0) {
        this.#upsertAnchorRecord(
          anchorThreadId,
          (curr) => ({
            ...curr,
            companionThreadId: liveCompanionId ?? curr.companionThreadId ?? null,
            status: "deleting",
            deletingAt: Math.floor(Date.now() / 1000)
          }),
          { allowDeleting: true }
        );
      }
      let primaryResult;
      try {
        primaryResult = await this.#adapterForThread(anchorThreadId).threads.deleteThread(payload);
      } catch (err) {
        if (handoff) {
          this.#upsertAnchorRecord(anchorThreadId, () => handoff, { allowDeleting: true });
        } else if (liveCompanionId || (this.inFlightDispatches.get(anchorThreadId) ?? 0) > 0) {
          this.#deleteAnchorRecord(anchorThreadId);
        }
        throw err;
      }
      this.deletedAnchors.add(anchorThreadId);
      this.anchorDeleteEpochs.set(anchorThreadId, (this.anchorDeleteEpochs.get(anchorThreadId) ?? 0) + 1);
      const latestHandoff = this.#getAnchorRecord(anchorThreadId);
      const companionToDelete = latestHandoff?.companionThreadId ?? liveCompanionId;
      let companionDeleted = true;
      if (companionToDelete) {
        this.activeCompanionRewrites.delete(companionToDelete);
        try {
          await this.#adapterForThread(companionToDelete).threads.deleteThread({
            threadId: companionToDelete,
            confirmed: true
          });
        } catch (err) {
          if (
            err?.code !== "thread_not_found"
            && err?.status !== 404
            && !/not found|unknown/i.test(String(err?.message ?? ""))
          ) {
            companionDeleted = false;
          }
        }
      }
      if (companionDeleted && (this.inFlightDispatches.get(anchorThreadId) ?? 0) === 0) {
        this.#deleteAnchorRecord(anchorThreadId);
      }
      return primaryResult;
    });
  }

  async setArchived(payload = {}) {
    const primaryResult = await this.#adapterForThread(payload.threadId).threads.setArchived(payload);
    const handoff = this.#getAnchorRecord(payload.threadId);
    if (handoff?.companionThreadId) {
      await this.#adapterForThread(handoff.companionThreadId).threads
        .setArchived({ ...payload, threadId: handoff.companionThreadId })
        .catch(() => {});
    }
    return primaryResult;
  }

  async steerMessage(payload = {}) {
    const handoff = this.#getAnchorRecord(payload.threadId);
    const ledgerEntry = handoff?.turnLedger?.find((item) => item.turnId === payload.expectedTurnId);
    if (ledgerEntry?.backend === "agy_cli" || isAgyThreadId(payload.threadId)) {
      throw new ThreadAdapterError("unsupported_operation", "AGY turns do not support mid-turn steer; interrupt and send a new message instead", {}, 400);
    }
    return this.codex.transport.steerMessage(payload);
  }

  async interruptMessage(payload = {}) {
    const handoff = this.#getAnchorRecord(payload.threadId);
    const ledgerEntry = handoff?.turnLedger?.find((item) => item.turnId === payload.turnId);
    if (ledgerEntry && ledgerEntry.threadId !== payload.threadId) {
      const res = await this.#adapterForThread(ledgerEntry.threadId).transport.interruptMessage({
        ...payload,
        threadId: ledgerEntry.threadId
      });
      return { ...res, threadId: payload.threadId };
    }
    return this.#adapterForThread(payload.threadId).transport.interruptMessage(payload);
  }

  async sendMessage(payload = {}) {
    return this.#dispatchMessage(payload, "sendMessage");
  }

  async acceptMessage(payload = {}) {
    return this.#dispatchMessage(payload, "acceptMessage");
  }

  async #dispatchMessage(payload, mode) {
    const targetBackend = payload.model
      ? resolveModelExecutionBackend(payload.model)
      : payload.threadId && isAgyThreadId(payload.threadId)
        ? "agy_cli"
        : "codex_cli";

    if (targetBackend === "agy_cli" && !this.agy) {
      throw new ThreadAdapterError("agy_unavailable", "AGY runtime service is unavailable in this host", {}, 503);
    }

    // Case 1: Brand new conversation
    if (!payload.threadId) {
      const owner = targetBackend === "agy_cli" ? this.agy : this.codex;
      return sanitizeMessageResultForDisplay(await owner.transport[mode](payload));
    }

    const anchorThreadId = payload.threadId;
    const primaryBackend = isAgyThreadId(anchorThreadId) ? "agy_cli" : "codex_cli";
    const { existingHandoff, startDeleteEpoch } = await this.#withAnchorLock(anchorThreadId, async () => {
      const handoff = this.#getAnchorRecord(anchorThreadId);
      if (this.deletedAnchors.has(anchorThreadId) || handoff?.status === "deleting") {
        throw new ThreadAdapterError("thread_not_found", `Thread ${anchorThreadId} is deleting or deleted`, { threadId: anchorThreadId }, 404);
      }
      this.inFlightDispatches.set(anchorThreadId, (this.inFlightDispatches.get(anchorThreadId) ?? 0) + 1);
      return {
        existingHandoff: handoff,
        startDeleteEpoch: this.anchorDeleteEpochs.get(anchorThreadId) ?? 0
      };
    });

    const isAnchorDeletedNow = () =>
      this.deletedAnchors.has(anchorThreadId)
      || (this.anchorDeleteEpochs.get(anchorThreadId) ?? 0) !== startDeleteEpoch
      || this.#getAnchorRecord(anchorThreadId)?.status === "deleting";

    const reapOrphanCompanion = async (orphanId, owner) => {
      if (!orphanId) return;
      this.activeCompanionRewrites.delete(orphanId);
      let deleted = true;
      try {
        await owner.threads.deleteThread({ threadId: orphanId, confirmed: true });
      } catch (err) {
        if (
          err?.code !== "thread_not_found"
          && err?.status !== 404
          && !/not found|unknown/i.test(String(err?.message ?? ""))
        ) {
          deleted = false;
        }
      }
      if (!deleted) {
        this.#upsertAnchorRecord(
          anchorThreadId,
          (curr) => ({
            ...curr,
            companionThreadId: orphanId,
            status: "deleting",
            deletingAt: Math.floor(Date.now() / 1000)
          }),
          { allowDeleting: true }
        );
      }
    };

    try {
      // Case 2: Same backend as anchor, and never handed off before -> pure zero-overhead fast path!
      if (targetBackend === primaryBackend && !existingHandoff) {
        const owner = primaryBackend === "agy_cli" ? this.agy : this.codex;
        return sanitizeMessageResultForDisplay(await owner.transport[mode](payload));
      }

      // Case 3: Cross-backend turn OR returning to primary backend after a companion turn!
      const unifiedThread = await this.readThread({ threadId: anchorThreadId, includeTurns: true });
      if (isAnchorDeletedNow()) {
        throw new ThreadAdapterError("thread_not_found", `Thread ${anchorThreadId} was deleted`, { threadId: anchorThreadId }, 404);
      }
      const anchorWorkspace = unifiedThread?.cwd || unifiedThread?.workspace;
      const needsContextSummary = !existingHandoff || existingHandoff.lastBackend !== targetBackend;
      const handoffSummary = needsContextSummary
        ? [
            anchorWorkspace ? `Workspace: ${anchorWorkspace}` : "",
            summarizeTurnsForHandoff(unifiedThread?.turns ?? [])
          ].filter(Boolean).join("\n\n")
        : "";

      const seedLedger = (priorLedger) => {
        const priorById = new Map();
        for (const item of Array.isArray(priorLedger) ? priorLedger : []) {
          if (item?.turnId) priorById.set(item.turnId, item);
        }
        const merged = [];
        const seen = new Set();
        for (const turn of Array.isArray(unifiedThread?.turns) ? unifiedThread.turns : []) {
          if (!turn?.id || seen.has(turn.id)) continue;
          seen.add(turn.id);
          merged.push(
            priorById.get(turn.id) ?? {
              turnId: turn.id,
              backend: primaryBackend,
              threadId: anchorThreadId
            }
          );
        }
        for (const item of Array.isArray(priorLedger) ? priorLedger : []) {
          if (item?.turnId && !seen.has(item.turnId)) {
            seen.add(item.turnId);
            merged.push(item);
          }
        }
        return merged;
      };

      if (targetBackend === primaryBackend) {
        const owner = primaryBackend === "agy_cli" ? this.agy : this.codex;
        const enrichedPayload = handoffSummary
          ? primaryBackend === "agy_cli"
            ? { ...payload, handoffSummary }
            : {
                ...payload,
                prompt: `<opl_cross_backend_handoff>\n${handoffSummary}\n</opl_cross_backend_handoff>\n\n${payload.prompt ?? ""}`
              }
          : payload;
        const response = await owner.transport[mode](enrichedPayload);
        if (!isAnchorDeletedNow()) {
          this.#upsertAnchorRecord(anchorThreadId, (curr) => ({
            ...curr,
            lastBackend: targetBackend,
            turnLedger: [
              ...seedLedger(curr.turnLedger),
              { turnId: response.turnId, backend: targetBackend, threadId: anchorThreadId }
            ]
          }));
        }
        return sanitizeMessageResultForDisplay(response);
      }

      // Executing on the companion backend!
      const companionOwner = targetBackend === "agy_cli" ? this.agy : this.codex;
      const companionThreadId = existingHandoff?.companionThreadId ?? null;
      if (companionThreadId) {
        this.activeCompanionRewrites.set(companionThreadId, anchorThreadId);
      }

      const companionPayload = {
        ...payload,
        threadId: companionThreadId ?? undefined,
        ...(companionThreadId ? { cwd: undefined, agentSelection: undefined, turnAgentSelection: payload.turnAgentSelection ?? payload.agentSelection } : { cwd: anchorWorkspace || payload.cwd }),
        ...(targetBackend === "agy_cli"
          ? { handoffSummary }
          : handoffSummary
            ? { prompt: `<opl_cross_backend_handoff>\n${handoffSummary}\n</opl_cross_backend_handoff>\n\n${payload.prompt ?? ""}` }
            : {})
      };

      const lateStartedCompanions = new Set();
      const onCompanionThreadStarted = (event) => {
        if (event?.method === "thread/started" && event?.params?.thread?.id && !companionThreadId) {
          const startedCompanionId = event.params.thread.id;
          if (isAnchorDeletedNow()) {
            lateStartedCompanions.add(startedCompanionId);
            return;
          }
          this.activeCompanionRewrites.set(startedCompanionId, anchorThreadId);
          this.#upsertAnchorRecord(anchorThreadId, (curr) => ({
            ...curr,
            companionThreadId: curr.companionThreadId ?? startedCompanionId
          }));
        }
      };
      companionOwner.on("event", onCompanionThreadStarted);

      try {
        const response = await companionOwner.transport[mode](companionPayload);
        const resolvedCompanionId = response.threadId;
        const deletedDuringRun = await this.#withAnchorLock(anchorThreadId, async () => {
          if (isAnchorDeletedNow()) {
            if (resolvedCompanionId) lateStartedCompanions.add(resolvedCompanionId);
            return true;
          }
          if (resolvedCompanionId) {
            this.activeCompanionRewrites.set(resolvedCompanionId, anchorThreadId);
          }
          this.#upsertAnchorRecord(anchorThreadId, (curr) => ({
            ...curr,
            companionThreadId: resolvedCompanionId ?? curr.companionThreadId,
            lastBackend: targetBackend,
            turnLedger: [
              ...seedLedger(curr.turnLedger),
              { turnId: response.turnId, backend: targetBackend, threadId: resolvedCompanionId }
            ]
          }));
          return false;
        });

        if (deletedDuringRun) {
          for (const orphanId of lateStartedCompanions) {
            await reapOrphanCompanion(orphanId, companionOwner);
          }
          throw new ThreadAdapterError("thread_not_found", `Thread ${anchorThreadId} was deleted during dispatch`, { threadId: anchorThreadId }, 404);
        }

        const canonicalThread = mode === "sendMessage"
          ? await this.readThread({ threadId: anchorThreadId, includeTurns: true })
          : undefined;

        return sanitizeMessageResultForDisplay({
          ...response,
          threadId: anchorThreadId,
          companionThreadId: resolvedCompanionId,
          ...(canonicalThread ? {
            canonicalThread,
            canonicalThreadReadback: { thread: canonicalThread }
          } : {})
        });
      } finally {
        companionOwner.off("event", onCompanionThreadStarted);
        if (isAnchorDeletedNow() && lateStartedCompanions.size > 0) {
          for (const orphanId of lateStartedCompanions) {
            await reapOrphanCompanion(orphanId, companionOwner);
          }
        }
      }
    } finally {
      await this.#withAnchorLock(anchorThreadId, async () => {
        const remaining = (this.inFlightDispatches.get(anchorThreadId) ?? 1) - 1;
        if (remaining <= 0) {
          this.inFlightDispatches.delete(anchorThreadId);
          const rec = this.#getAnchorRecord(anchorThreadId);
          if (rec?.status === "deleting" && !rec.companionThreadId) {
            this.#deleteAnchorRecord(anchorThreadId);
          }
        } else {
          this.inFlightDispatches.set(anchorThreadId, remaining);
        }
      });
    }
  }
}
