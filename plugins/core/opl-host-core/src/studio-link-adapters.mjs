import path from "node:path";
import { ThreadAdapterError } from "@gaofeng21cn/opl-host-contracts/thread-error";
import { isAgyThreadId } from "@gaofeng21cn/opl-host-kit/host-mcp-topology";
import {
  AdapterEvents,
  LinkError,
  WORKSPACE_CAPABILITIES,
  threadFields,
  threadNotFound
} from "../../../../vendor/opl-link-host/embedded.mjs";

const CODEX_BASE_CAPABILITIES = [
  "listThreads",
  "readThread",
  "startTurn",
  "steerTurn",
  "interruptTurn",
  "forkThread",
  "readCodexModels",
  "listPendingServerRequests",
  "respondToServerRequest",
  "renameThread",
  "setArchived"
];

const AGY_BASE_CAPABILITIES = [
  "listThreads",
  "readThread",
  "startTurn",
  "interruptTurn",
  "readCodexModels",
  "renameThread",
  "setArchived"
];

function toLinkError(error) {
  if (error instanceof LinkError) return error;
  if (error instanceof ThreadAdapterError) {
    const code = error.code === "thread_not_found" ? "link_thread_not_found" : error.code;
    return new LinkError(code, error.message, error.httpStatus ?? 400);
  }
  if (error && typeof error === "object" && typeof error.code === "string" && typeof error.httpStatus === "number") {
    const code = error.code === "thread_not_found" ? "link_thread_not_found" : error.code;
    return new LinkError(code, error.message || error.code, error.httpStatus);
  }
  return error;
}

function withWorkspaceErrorMapping(fn) {
  return async (...args) => {
    try {
      return await fn(...args);
    } catch (error) {
      throw toLinkError(error);
    }
  };
}

function createWorkspaceHandlers(hostCore) {
  const ws = hostCore?.threadWorkspace;
  if (!ws) return {};
  return {
    listWorkspace: ws.list
      ? withWorkspaceErrorMapping((threadId, relativePath) => ws.list({ threadId, relativePath }))
      : undefined,
    readWorkspaceFile: ws.read
      ? withWorkspaceErrorMapping((threadId, relativePath) => ws.read({ threadId, relativePath }))
      : undefined,
    readWorkspaceGit: ws.git
      ? withWorkspaceErrorMapping((threadId) => ws.git({ threadId }))
      : undefined,
    downloadWorkspaceFile: ws.download
      ? withWorkspaceErrorMapping((threadId, relativePath) => ws.download({ threadId, relativePath }))
      : undefined
  };
}

function projectStudioThread(raw, descriptor, { preserveMinimal = false } = {}) {
  const unwrapped = raw?.thread && typeof raw.thread === "object" ? raw.thread : raw;
  if (!unwrapped || typeof unwrapped !== "object") {
    throw threadNotFound();
  }
  if (preserveMinimal) {
    return unwrapped;
  }
  return threadFields(unwrapped, descriptor);
}

function extractEventThreadId(event) {
  const params = event?.params;
  if (!params || typeof params !== "object") return "";
  for (const candidate of [params.threadId, params.thread?.id, params.turn?.threadId, params.params?.threadId]) {
    if (typeof candidate === "string" && candidate) return candidate;
  }
  return "";
}

export class StudioCodexHarnessAdapter extends AdapterEvents {
  constructor(hostCore) {
    super();
    this.hostCore = hostCore;
    this.approvalMode = "auto";
    this._onHostEvent = (event) => {
      if (!event || typeof event !== "object") return;
      const threadId = extractEventThreadId(event);
      if (threadId && isAgyThreadId(threadId)) return;
      this.emit("event", event);
    };
  }

  descriptor = () => {
    const wsCaps = this.hostCore?.threadWorkspace ? WORKSPACE_CAPABILITIES : [];
    const transport = this.hostCore?.codex?.transport ?? this.hostCore?.transport;
    const online = transport ? transport.initialized !== false : typeof this.hostCore?.invoke === "function";
    return {
      id: "codex",
      kind: "codex",
      name: "Codex",
      mode: "readwrite",
      online,
      capabilities: [...CODEX_BASE_CAPABILITIES, ...wsCaps]
    };
  };

  setApprovalMode(mode) {
    this.approvalMode = mode === "manual" ? "manual" : "auto";
  }

  async start() {
    this.hostCore?.off?.("event", this._onHostEvent);
    this.hostCore?.on?.("event", this._onHostEvent);
  }

  async stop() {
    this.hostCore?.off?.("event", this._onHostEvent);
  }

  async listThreads(query = {}) {
    try {
      const threadsOwner = this.hostCore?.codex?.threads ?? this.hostCore?.threads;
      if (threadsOwner?.listThreads) {
        const res = await threadsOwner.listThreads(query);
        const rows = Array.isArray(res?.data) ? res.data : [];
        return { data: rows.map((row) => projectStudioThread(row, this.descriptor())) };
      }
      if (typeof this.hostCore?.invoke === "function") {
        const res = await this.hostCore.invoke("listThreads", query);
        const rows = Array.isArray(res?.data) ? res.data : Array.isArray(res) ? res : [];
        return { data: rows.map((row) => projectStudioThread(row, this.descriptor())) };
      }
      return { data: [] };
    } catch (error) {
      throw toLinkError(error);
    }
  }

  async readThread(threadId) {
    if (isAgyThreadId(threadId)) throw threadNotFound();
    try {
      const codexThreads = this.hostCore?.codex?.threads;
      if (codexThreads?.readThread) {
        const raw = this.hostCore?.router?.readThread
          ? await this.hostCore.router.readThread({ threadId, includeTurns: true })
          : await codexThreads.readThread({ threadId, includeTurns: true });
        return projectStudioThread(raw, this.descriptor());
      }
      const fallbackThreads = this.hostCore?.threads;
      if (fallbackThreads?.readThread) {
        const raw = await fallbackThreads.readThread({ threadId, includeTurns: true });
        return projectStudioThread(raw, this.descriptor());
      }
      if (typeof this.hostCore?.invoke === "function") {
        const raw = await this.hostCore.invoke("readThread", { threadId, includeTurns: true });
        return projectStudioThread(raw, this.descriptor(), { preserveMinimal: true });
      }
      throw threadNotFound();
    } catch (error) {
      throw toLinkError(error);
    }
  }

  async startTurn(input = {}) {
    try {
      const transport = this.hostCore?.codex?.transport ?? this.hostCore?.transport;
      if (transport?.startTurn) {
        let threadId = input.threadId;
        if (input.forkFromThreadId) {
          const threadsOwner = this.hostCore?.codex?.threads ?? this.hostCore?.threads;
          if (threadsOwner?.forkThread) {
            const forked = await threadsOwner.forkThread({ threadId: input.forkFromThreadId });
            threadId = forked?.id ?? forked?.thread?.id;
          } else if (typeof transport.forkThread === "function") {
            const forked = await transport.forkThread(input.forkFromThreadId);
            threadId = forked?.thread?.id ?? forked?.id;
          } else if (typeof this.hostCore?.invoke === "function") {
            const forked = await this.hostCore.invoke("forkThread", { threadId: input.forkFromThreadId });
            threadId = forked?.id ?? forked?.thread?.id;
          } else {
            throw new LinkError("link_harness_capability_unavailable", "Forking conversations is unavailable", 403);
          }
        } else if (threadId !== undefined) {
          if (typeof transport.resumeThread === "function") {
            await transport.resumeThread(threadId);
          }
        } else {
          if (typeof transport.startThread !== "function") {
            throw new LinkError("link_harness_offline", "Codex transport is unavailable", 503);
          }
          const sameWorkspace = !input.cwd || (transport.cwd && path.resolve(input.cwd) === path.resolve(transport.cwd));
          const started = sameWorkspace ? await transport.startThread() : await transport.startThread({ cwd: input.cwd });
          threadId = started?.thread?.id ?? started?.id;
        }
        if (!threadId) {
          throw new LinkError("invalid_app_server_response", "The host did not return a conversation", 502);
        }
        const overrides = {
          ...(input.model ? { model: input.model } : {}),
          ...(input.reasoningEffort ? { effort: input.reasoningEffort } : {}),
          ...(this.approvalMode === "manual" ? { approvalPolicy: "on-request", sandbox: "workspace-write" } : {})
        };
        const response = await transport.startTurn(threadId, input.prompt ?? "", input.inputs ?? [], overrides);
        const turnId = response?.turn?.id ?? response?.turnId;
        if (!turnId) {
          throw new LinkError("invalid_app_server_response", "The host did not confirm a turn", 502);
        }
        return { threadId, turnId, accepted: true };
      }
      if (typeof this.hostCore?.invoke === "function") {
        return await this.hostCore.invoke("startTurn", {
          ...(input.threadId ? { threadId: input.threadId } : {}),
          ...(input.forkFromThreadId ? { forkFromThreadId: input.forkFromThreadId } : {}),
          ...(input.cwd ? { cwd: input.cwd } : {}),
          ...(input.prompt !== undefined ? { prompt: input.prompt } : {}),
          ...(input.model ? { model: input.model } : {}),
          ...(input.reasoningEffort ? { reasoningEffort: input.reasoningEffort } : {}),
          ...(input.inputs ? { inputs: input.inputs } : {}),
          ...(this.approvalMode === "manual" ? { approvalPolicy: "on-request" } : {})
        });
      }
      throw new LinkError("link_harness_offline", "Codex host is unavailable", 503);
    } catch (error) {
      throw toLinkError(error);
    }
  }

  async steerTurn(input = {}) {
    try {
      return await this.hostCore.invoke("steerTurn", {
        threadId: input.threadId,
        expectedTurnId: input.expectedTurnId,
        prompt: input.prompt ?? "",
        inputs: input.inputs ?? []
      });
    } catch (error) {
      throw toLinkError(error);
    }
  }

  async interruptTurn(threadId, turnId) {
    try {
      return await this.hostCore.invoke("interruptTurn", { threadId, turnId });
    } catch (error) {
      throw toLinkError(error);
    }
  }

  async listPendingServerRequests() {
    try {
      const pending = await this.hostCore.invoke("listPendingServerRequests");
      return Array.isArray(pending) ? pending : [];
    } catch (error) {
      throw toLinkError(error);
    }
  }

  async respondToServerRequest(id, result) {
    try {
      return await this.hostCore.invoke("respondToServerRequest", { id, response: { result } });
    } catch (error) {
      throw toLinkError(error);
    }
  }

  async readModels() {
    try {
      if (this.hostCore?.router?.listCodexModels) {
        return await this.hostCore.router.listCodexModels();
      }
      if (this.hostCore?.codex?.transport?.listModels) {
        return await this.hostCore.codex.transport.listModels();
      }
      return await this.hostCore.invoke("readCodexModels");
    } catch (error) {
      throw toLinkError(error);
    }
  }

  async renameThread(threadId, name) {
    try {
      return await this.hostCore.invoke("renameThread", { threadId, name });
    } catch (error) {
      throw toLinkError(error);
    }
  }

  async setArchived(threadId, archived) {
    try {
      return await this.hostCore.invoke("setArchived", { threadId, archived, confirmed: true });
    } catch (error) {
      throw toLinkError(error);
    }
  }

  get listWorkspace() {
    return createWorkspaceHandlers(this.hostCore).listWorkspace;
  }

  get readWorkspaceFile() {
    return createWorkspaceHandlers(this.hostCore).readWorkspaceFile;
  }

  get readWorkspaceGit() {
    return createWorkspaceHandlers(this.hostCore).readWorkspaceGit;
  }

  get downloadWorkspaceFile() {
    return createWorkspaceHandlers(this.hostCore).downloadWorkspaceFile;
  }
}

export class StudioAgyHarnessAdapter extends AdapterEvents {
  constructor(hostCore) {
    super();
    this.hostCore = hostCore;
    this.approvalMode = "auto";
    this._onHostEvent = (event) => {
      if (!event || typeof event !== "object") return;
      const threadId = extractEventThreadId(event);
      if (threadId && isAgyThreadId(threadId)) {
        this.emit("event", event);
      }
    };
  }

  descriptor = () => {
    const agy = this.hostCore?.agy;
    const online = Boolean(
      agy?.transport && (typeof agy.transport.isConfigured !== "function" || agy.transport.isConfigured())
    );
    const wsCaps = this.hostCore?.threadWorkspace ? WORKSPACE_CAPABILITIES : [];
    return {
      id: "antigravity-cli",
      kind: "antigravity",
      name: "Antigravity",
      mode: "readwrite",
      online,
      optional: true,
      capabilities: [...AGY_BASE_CAPABILITIES, ...wsCaps],
      ...(online ? {} : { statusDetail: "Gemini / Antigravity access is not configured" })
    };
  };

  setApprovalMode(mode) {
    this.approvalMode = mode === "manual" ? "manual" : "auto";
  }

  async start() {
    this.hostCore?.off?.("event", this._onHostEvent);
    this.hostCore?.on?.("event", this._onHostEvent);
  }

  async stop() {
    this.hostCore?.off?.("event", this._onHostEvent);
  }

  async listThreads(query = {}) {
    const agy = this.hostCore?.agy;
    if (!agy?.threads?.listThreads) return { data: [] };
    try {
      const res = await agy.threads.listThreads(query);
      const rows = Array.isArray(res?.data) ? res.data : [];
      return { data: rows.map((row) => projectStudioThread(row, this.descriptor())) };
    } catch (error) {
      throw toLinkError(error);
    }
  }

  async readThread(threadId) {
    if (!isAgyThreadId(threadId)) throw threadNotFound();
    const agy = this.hostCore?.agy;
    if (!agy?.threads?.readThread) throw threadNotFound();
    try {
      const raw = await agy.threads.readThread({ threadId, includeTurns: true });
      return projectStudioThread(raw, this.descriptor());
    } catch (error) {
      throw toLinkError(error);
    }
  }

  async startTurn(input = {}) {
    const agy = this.hostCore?.agy;
    if (!agy?.transport?.acceptMessage) {
      throw new LinkError("link_harness_offline", "Antigravity runtime is unavailable", 503);
    }
    try {
      const response = await agy.transport.acceptMessage({
        ...(input.threadId ? { threadId: input.threadId } : {}),
        ...(input.cwd ? { cwd: input.cwd } : {}),
        prompt: input.prompt ?? "",
        ...(input.model ? { model: input.model } : {}),
        ...(input.reasoningEffort ? { reasoningEffort: input.reasoningEffort } : {}),
        ...(input.inputs ? { inputs: input.inputs } : {})
      });
      const threadId = response?.threadId;
      const turnId = response?.turnId;
      if (!threadId || !turnId) {
        throw new LinkError("invalid_app_server_response", "Antigravity did not confirm a turn", 502);
      }
      return { threadId, turnId, accepted: true };
    } catch (error) {
      throw toLinkError(error);
    }
  }

  async interruptTurn(threadId, turnId) {
    const agy = this.hostCore?.agy;
    if (!agy?.transport?.interruptMessage) {
      throw new LinkError("link_harness_offline", "Antigravity runtime is unavailable", 503);
    }
    try {
      return await agy.transport.interruptMessage({ threadId, turnId });
    } catch (error) {
      throw toLinkError(error);
    }
  }

  async readModels() {
    const agy = this.hostCore?.agy;
    if (!agy?.transport?.listModels) return { data: [], nextCursor: null };
    try {
      return await agy.transport.listModels();
    } catch (error) {
      throw toLinkError(error);
    }
  }

  async renameThread(threadId, name) {
    const agy = this.hostCore?.agy;
    if (!agy?.threads?.renameThread) throw threadNotFound();
    try {
      return await agy.threads.renameThread({ threadId, name });
    } catch (error) {
      throw toLinkError(error);
    }
  }

  async setArchived(threadId, archived) {
    const agy = this.hostCore?.agy;
    if (!agy?.threads?.setArchived) throw threadNotFound();
    try {
      return await agy.threads.setArchived({ threadId, archived, confirmed: true });
    } catch (error) {
      throw toLinkError(error);
    }
  }

  get listWorkspace() {
    return createWorkspaceHandlers(this.hostCore).listWorkspace;
  }

  get readWorkspaceFile() {
    return createWorkspaceHandlers(this.hostCore).readWorkspaceFile;
  }

  get readWorkspaceGit() {
    return createWorkspaceHandlers(this.hostCore).readWorkspaceGit;
  }

  get downloadWorkspaceFile() {
    return createWorkspaceHandlers(this.hostCore).downloadWorkspaceFile;
  }
}
