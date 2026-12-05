import { EventEmitter } from "node:events";

import { ThreadAdapterError } from "@gaofeng21cn/opl-host-contracts/thread-error";
import { resolveThreadProjectMetadata } from "./project-root-resolver.mjs";

export { ThreadAdapterError };

function requiredString(value, field) {
  if (typeof value !== "string" || !value.trim()) {
    throw new ThreadAdapterError("invalid_thread_request", `Missing ${field}`, { field }, 400);
  }
  return value.trim();
}

function strings(value) {
  return Array.isArray(value) ? value.filter((item) => typeof item === "string" && item) : [];
}

function runtimeStatus(value) {
  const type = typeof value === "string" ? value : value?.type;
  if (type === "active") return { type, activeFlags: strings(value?.activeFlags) };
  if (["notLoaded", "idle", "systemError"].includes(type)) return { type };
  return { type: "systemError" };
}

function stateFromStatus(status) {
  if (status.type === "notLoaded") return "unloaded";
  if (status.type === "idle") return "idle";
  if (status.type === "active") return "running";
  return "system_error";
}

function sourceKind(thread) {
  if (typeof thread?.sourceKind === "string") return thread.sourceKind;
  if (thread?.threadSource?.type || thread?.threadSource?.kind) {
    return thread.threadSource.type ?? thread.threadSource.kind;
  }
  if (typeof thread?.threadSource === "string") return thread.threadSource;
  if (thread?.source?.type || thread?.source?.kind) return thread.source.type ?? thread.source.kind;
  return typeof thread?.source === "string" ? thread.source : undefined;
}

export function projectCodexThread(thread, scope = {}) {
  const id = requiredString(thread?.id, "thread.id");
  const status = runtimeStatus(thread?.status);
  const turns = Array.isArray(thread?.turns) ? thread.turns : [];
  const activeTurn = [...turns].reverse().find((turn) => turn?.status === "inProgress") ?? null;
  const extra = thread?.extra && typeof thread.extra === "object" ? thread.extra : {};
  const projectMeta = resolveThreadProjectMetadata(thread, {
    env: scope.env,
    readGlobalState: scope.readGlobalState
  });
  return {
    ...thread,
    id,
    sessionId: typeof thread?.sessionId === "string" ? thread.sessionId : id,
    projectKey: thread?.projectKey ?? extra.projectKey ?? null,
    canonicalProjectId: projectMeta.canonicalProjectId,
    ...(projectMeta.projectLabel ? { projectLabel: projectMeta.projectLabel } : {}),
    isTemporaryWorkspace: projectMeta.isTemporaryWorkspace,
    status,
    state: stateFromStatus(status),
    summary: thread?.name ?? thread?.preview ?? "",
    workspace: thread?.cwd ?? "",
    currentWorkspace: Boolean(
      scope.currentWorkspace
      && (thread?.cwd === scope.currentWorkspace || projectMeta.canonicalProjectId === scope.currentWorkspace)
    ),
    archived: Boolean(thread?.archived ?? scope.archived),
    parentThreadId: thread?.parentThreadId ?? thread?.forkedFromId ?? null,
    agentRole: typeof thread?.agentRole === "string" ? thread.agentRole : undefined,
    agentNickname: typeof thread?.agentNickname === "string" ? thread.agentNickname : undefined,
    sourceKind: sourceKind(thread),
    createdAt: Number(thread?.createdAt ?? 0),
    updatedAt: Number(thread?.updatedAt ?? 0),
    turns,
    activeTurnId: activeTurn?.id
  };
}

export class CodexThreadAdapter extends EventEmitter {
  constructor(transport) {
    super();
    this.transport = transport;
    transport.on("event", (event) => this.emit("event", event));
  }

  capabilities() {
    return {
      available: this.transport.initialized,
      transport: "local_http_sse_stdio_json_rpc",
      threadStoreOwner: "codex_core_app_server",
      supportedProtocols: [
        "thread/list",
        "thread/read",
        "thread/start",
        "thread/resume",
        "thread/fork",
        "thread/name/set",
        "thread/delete",
        "thread/archive",
        "thread/unarchive",
        "turn/start",
        "turn/steer"
      ],
      subagentProjection: {
        metadata: ["parentThreadId", "agentRole", "agentNickname"],
        sourceKinds: ["subAgent", "subAgentReview", "subAgentCompact", "subAgentThreadSpawn", "subAgentOther"],
        itemTypes: ["collabAgentToolCall", "subAgentActivity"]
      },
      privateCoordinationLayer: false
    };
  }

  async listThreads(request = {}) {
    const requestedWorkspace = typeof request.workspace === "string" ? request.workspace : undefined;
    const requestedLimit = Number.isFinite(request.limit) && request.limit > 0 ? Math.floor(request.limit) : undefined;
    const hasClientFilter = request.projectKey !== undefined || Array.isArray(request.workspace);
    const pageLimit = requestedLimit
      ? (hasClientFilter ? Math.max(requestedLimit, 50) : requestedLimit)
      : undefined;
    const params = {
      sortKey: "updated_at",
      sortDirection: "desc",
      // Account/provider changes must not hide existing native conversations.
      modelProviders: [],
      ...(pageLimit !== undefined ? { limit: pageLimit } : {}),
      ...(typeof request.archived === "boolean" ? { archived: request.archived } : {}),
      ...(requestedWorkspace ? { cwd: requestedWorkspace } : {}),
      ...(request.searchTerm ? { searchTerm: request.searchTerm } : {})
    };
    const workspaceFilter = Array.isArray(request.workspace) ? request.workspace : request.workspace ? [request.workspace] : [];
    const matchesFilter = (thread) => (
      (request.projectKey === undefined || thread.projectKey === request.projectKey)
      && (request.archived === undefined || thread.archived === request.archived)
      && (!workspaceFilter.length || workspaceFilter.includes(thread.workspace))
    );
    const matched = [];
    const seenCursors = new Set();
    let cursor;
    let pages = 0;
    const maxFilteredPages = 20;
    do {
      const page = await this.transport.listThreads({ ...params, ...(cursor ? { cursor } : {}) });
      pages += 1;
      const projectedPage = (page.data ?? []).map((thread) => projectCodexThread(thread, {
        currentWorkspace: this.transport.cwd,
        archived: request.archived
      }));
      for (const thread of projectedPage) {
        if (matchesFilter(thread)) matched.push(thread);
      }
      if (requestedLimit !== undefined && matched.length >= requestedLimit) break;
      if (hasClientFilter && requestedLimit !== undefined && pages >= maxFilteredPages) break;
      cursor = page.nextCursor ?? undefined;
      if (cursor && seenCursors.has(cursor)) {
        throw new ThreadAdapterError("invalid_app_server_response", "thread/list repeated its pagination cursor", { cursor }, 502);
      }
      if (cursor) seenCursors.add(cursor);
    } while (cursor);

    return {
      data: requestedLimit !== undefined ? matched.slice(0, requestedLimit) : matched,
      nextCursor: null
    };
  }

  async readThread({ threadId, includeTurns = false }) {
    const response = await this.transport.readThread(requiredString(threadId, "threadId"), includeTurns);
    return projectCodexThread(response.thread);
  }

  async resumeThread({ threadId }) {
    const response = await this.transport.resumeThread(requiredString(threadId, "threadId"));
    return projectCodexThread(response.thread);
  }

  async forkThread({ threadId, throughTurnId }) {
    const response = await this.transport.forkThread(requiredString(threadId, "threadId"), throughTurnId);
    return projectCodexThread(response.thread);
  }

  async renameThread({ threadId, name }) {
    const id = requiredString(threadId, "threadId");
    const title = requiredString(name, "name");
    await this.transport.renameThread(id, title);
    const response = await this.transport.readThread(id);
    return projectCodexThread(response.thread);
  }

  async deleteThread({ threadId, confirmed }) {
    const id = requiredString(threadId, "threadId");
    if (confirmed !== true) {
      throw new ThreadAdapterError("confirmation_required", "confirmation_required", { confirmationRequired: true }, 409);
    }
    await this.transport.deleteThread(id);
    return { threadId: id, deleted: true };
  }

  async setArchived({ threadId, archived, confirmed }) {
    const id = requiredString(threadId, "threadId");
    if (archived && confirmed !== true) {
      throw new ThreadAdapterError(
        "confirmation_required",
        "Archiving a thread requires explicit user confirmation",
        { confirmationRequired: true },
        409
      );
    }
    return archived ? this.transport.archiveThread(id) : this.transport.unarchiveThread(id);
  }
}
