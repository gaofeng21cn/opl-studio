import type {
  WorkbenchProjectGroup,
  WorkbenchThreadItem,
  WorkbenchThreadMessage
} from "./workbenchModel-contracts";
import {
  asRecord,
  asRecordArray,
  asStringArray,
  firstBoolean,
  firstString,
  isManagedCodexScratchWorkspace,
  listRecords,
  nestedRecord,
  normalizeWorkspacePath,
  pathLabel,
  payloadRecord,
  resolvePureProjectRoot,
  timestampString
} from "./workbenchModel-primitives";

export const PROJECTLESS_AFFINITY_ID = "__projectless__";

export type DeriveThreadDirectoryOptions = {
  savedWorkspaces?: readonly string[];
  knownProjectRoots?: readonly string[];
  threadProjectOverrides?: Readonly<Record<string, string>>;
};

function stripGroupPrefix(idOrPath: string): string {
  if (idOrPath.startsWith("project:")) return idOrPath.slice("project:".length);
  if (idOrPath.startsWith("workspace:")) return idOrPath.slice("workspace:".length);
  return idOrPath;
}

function threadFromRecord(
  record: Record<string, unknown>,
  inheritedProject?: Record<string, unknown>
): WorkbenchThreadItem | null {
  const id = firstString(record, ["id", "threadId", "thread_id", "threadID"]);
  if (!id) return null;
  const project = nestedRecord(record, ["project", "projectRef", "project_ref"]) ?? inheritedProject ?? null;
  const projectId = firstString(record, ["projectId", "project_id"])
    ?? firstString(project, ["id", "projectId", "project_id"])
    ?? undefined;
  const projectLabel = firstString(record, ["projectLabel", "project_label", "projectName", "project_name"])
    ?? firstString(project, ["label", "name", "title"])
    ?? undefined;
  const workspace = firstString(record, ["workspace", "workspaceRoot", "workspace_root", "cwd", "path"])
    ?? firstString(project, ["workspace", "workspaceRoot", "workspace_root", "cwd", "path"])
    ?? undefined;
  return {
    id,
    sessionId: firstString(record, ["sessionId", "session_id"]) ?? undefined,
    projectKey: firstString(record, ["projectKey", "project_key"]) ?? undefined,
    sourceKind: firstString(record, ["sourceKind", "source_kind"])
      ?? firstString(nestedRecord(record, ["threadSource", "thread_source"]), ["type", "kind"])
      ?? firstString(record, ["threadSource", "thread_source"])
      ?? firstString(nestedRecord(record, ["source"]), ["type", "kind"])
      ?? firstString(record, ["source"])
      ?? undefined,
    agentRole: firstString(record, ["agentRole", "agent_role"]) ?? undefined,
    agentNickname: firstString(record, ["agentNickname", "agent_nickname"]) ?? undefined,
    title: sanitizeDisplayUserText(
      firstString(record, ["title", "name", "displayName", "display_name", "summary", "preview", "subject"]) ?? ""
    ) || `Thread ${id.slice(0, 8)}`,
    projectId,
    canonicalProjectId: firstString(record, ["canonicalProjectId", "canonical_project_id"])
      ?? firstString(asRecord(record.extra), ["canonicalProjectId", "canonical_project_id"])
      ?? undefined,
    projectLabel,
    workspace,
    isTemporaryWorkspace: firstBoolean(record, ["isTemporaryWorkspace", "is_temporary_workspace"])
      || firstBoolean(asRecord(record.extra), ["isTemporaryWorkspace", "is_temporary_workspace"]),
    currentWorkspace: firstBoolean(record, ["currentWorkspace", "current_workspace"]),
    parentThreadId: firstString(record, ["parentThreadId", "parent_thread_id", "parentId", "parent_id"]) ?? undefined,
    activeTurnId: firstString(record, ["activeTurnId", "active_turn_id"])
      ?? firstString(nestedRecord(record, ["activeTurn", "active_turn"]), ["id", "turnId", "turn_id"])
      ?? undefined,
    status: firstString(record, ["status", "state", "phase"]) ?? "unknown",
    preview: sanitizeDisplayUserText(
      firstString(record, ["preview", "summary", "lastMessage", "last_message", "snippet"]) ?? ""
    ),
    updatedAt: timestampString(record.updatedAt ?? record.updated_at ?? record.modifiedAt ?? record.modified_at),
    archived: firstBoolean(record, ["archived", "isArchived", "is_archived"])
  };
}

export function deriveThreadDirectory(value: unknown, options?: DeriveThreadDirectoryOptions): WorkbenchProjectGroup[] {
  const payload = payloadRecord(value);
  const projectRows = asRecordArray(payload?.projects ?? payload?.workspaces);
  const inheritedThreads = projectRows.flatMap((project) => {
    const rows = asRecordArray(project.threads ?? project.items);
    return rows.map((thread) => threadFromRecord(thread, project));
  });
  const directThreads = listRecords(value, ["data", "threads", "items", "entries"])
    .map((thread) => threadFromRecord(thread));
  const threads = [...inheritedThreads, ...directThreads]
    .filter((thread): thread is WorkbenchThreadItem => Boolean(thread));
  const uniqueThreads = Array.from(new Map(threads.map((thread) => [thread.id, thread])).values());

  const savedRoots = (options?.savedWorkspaces ?? [])
    .map((entry) => normalizeWorkspacePath(stripGroupPrefix(entry)))
    .filter((entry) => Boolean(entry) && !isManagedCodexScratchWorkspace(entry));
  const knownRoots = (options?.knownProjectRoots ?? [])
    .map((entry) => normalizeWorkspacePath(stripGroupPrefix(entry)))
    .filter((entry) => Boolean(entry) && !isManagedCodexScratchWorkspace(entry));

  const explicitCandidateRoots = [
    ...savedRoots,
    ...knownRoots,
    ...uniqueThreads
      .map((thread) => thread.canonicalProjectId ? normalizeWorkspacePath(thread.canonicalProjectId) : "")
      .filter((entry) => Boolean(entry) && !isManagedCodexScratchWorkspace(entry))
  ];
  const allCandidateRoots = [
    ...explicitCandidateRoots,
    ...uniqueThreads
      .filter((thread) => !thread.isTemporaryWorkspace && thread.workspace)
      .map((thread) => normalizeWorkspacePath(thread.workspace ?? ""))
      .filter((entry) => Boolean(entry) && !isManagedCodexScratchWorkspace(entry))
  ];

  const canonicalKeyRoots = new Set<string>();
  for (const thread of uniqueThreads) {
    const rawCanonical = thread.canonicalProjectId ? normalizeWorkspacePath(thread.canonicalProjectId) : "";
    if (rawCanonical && !isManagedCodexScratchWorkspace(rawCanonical)) {
      canonicalKeyRoots.add(resolvePureProjectRoot(rawCanonical, explicitCandidateRoots));
    }
  }
  const groupKeyForRoot = (root: string) => canonicalKeyRoots.has(root) ? `project:${root}` : `workspace:${root}`;

  const groups = new Map<string, WorkbenchProjectGroup>();

  for (const saved of savedRoots) {
    const root = resolvePureProjectRoot(saved, allCandidateRoots);
    if (!root || isManagedCodexScratchWorkspace(root)) continue;
    const key = groupKeyForRoot(root);
    if (!groups.has(key)) {
      groups.set(key, {
        id: key,
        label: pathLabel(root),
        workspace: root,
        projectless: false,
        threads: []
      });
    }
  }

  const overrides = options?.threadProjectOverrides ?? {};

  for (const thread of uniqueThreads) {
    const rawOverride = overrides[thread.id]?.trim();
    if (rawOverride === PROJECTLESS_AFFINITY_ID) {
      const group = groups.get("projectless") ?? {
        id: "projectless",
        label: "No project",
        workspace: undefined,
        projectless: true,
        threads: []
      };
      group.threads.push(thread);
      groups.set("projectless", group);
      continue;
    }

    if (rawOverride) {
      const overrideRoot = resolvePureProjectRoot(stripGroupPrefix(rawOverride), allCandidateRoots);
      if (overrideRoot && !isManagedCodexScratchWorkspace(overrideRoot)) {
        const key = rawOverride.startsWith("project:") || rawOverride.startsWith("workspace:")
          ? (groups.has(rawOverride) ? rawOverride : groupKeyForRoot(overrideRoot))
          : groupKeyForRoot(overrideRoot);
        const group = groups.get(key) ?? {
          id: key,
          label: pathLabel(overrideRoot),
          workspace: overrideRoot,
          projectless: false,
          threads: []
        };
        group.threads.push(thread);
        groups.set(key, group);
        continue;
      }
    }

    const rawCanonical = thread.canonicalProjectId ? normalizeWorkspacePath(thread.canonicalProjectId) : "";
    const canonicalRoot = rawCanonical && !isManagedCodexScratchWorkspace(rawCanonical)
      ? resolvePureProjectRoot(rawCanonical, explicitCandidateRoots)
      : undefined;
    const rawWorkspace = thread.workspace ? normalizeWorkspacePath(thread.workspace) : "";
    const rolledWorkspace = !canonicalRoot
      && !thread.isTemporaryWorkspace
      && rawWorkspace
      && !isManagedCodexScratchWorkspace(rawWorkspace)
      ? resolvePureProjectRoot(rawWorkspace, allCandidateRoots)
      : undefined;

    const effectiveWorkspace = canonicalRoot ?? rolledWorkspace;
    const projectless = !effectiveWorkspace || isManagedCodexScratchWorkspace(effectiveWorkspace);
    const projectKey = projectless ? "projectless" : groupKeyForRoot(effectiveWorkspace);
    const preferredLabel = projectless
      ? "No project"
      : (canonicalRoot && thread.projectLabel && canonicalRoot === rawCanonical
          ? thread.projectLabel
          : pathLabel(effectiveWorkspace));
    const group = groups.get(projectKey) ?? {
      id: projectKey,
      label: preferredLabel,
      workspace: projectless ? undefined : effectiveWorkspace,
      projectless,
      threads: []
    };
    group.threads.push(thread);
    groups.set(projectKey, group);
  }

  return Array.from(groups.values())
    .map((group) => ({
      ...group,
      threads: group.threads.sort((left, right) => (right.updatedAt ?? "").localeCompare(left.updatedAt ?? ""))
    }))
    .sort((left, right) => {
      if (left.projectless !== right.projectless) return Number(left.projectless) - Number(right.projectless);
      const leftHasThreads = left.threads.length > 0;
      const rightHasThreads = right.threads.length > 0;
      if (leftHasThreads !== rightHasThreads) return Number(rightHasThreads) - Number(leftHasThreads);
      const leftUpdated = left.threads[0]?.updatedAt ?? "";
      const rightUpdated = right.threads[0]?.updatedAt ?? "";
      return rightUpdated.localeCompare(leftUpdated)
        || left.label.localeCompare(right.label);
    });
}

const CLIENT_HIDDEN_USER_PREFIX_RE = /<(?:opl_cross_backend_handoff|opl_runtime_capabilities|opl_standard_agent_selection|opl_invoked_skills|opl_local_attachments|opl_developer_instructions)>[\s\S]*?(?:<\/(?:opl_cross_backend_handoff|opl_runtime_capabilities|opl_standard_agent_selection|opl_invoked_skills|opl_local_attachments|opl_developer_instructions)>|$)\s*/gi;
const CLIENT_TIME_CONTEXT_RE = /(?:^|\n)\[Application time context:[^\]]*\]\s*/g;

export function sanitizeDisplayUserText(text: string): string {
  if (
    !text.includes("<opl_")
    && !text.includes("[Application time context:")
  ) {
    return text;
  }
  return text
    .replace(CLIENT_HIDDEN_USER_PREFIX_RE, "\n")
    .replace(CLIENT_TIME_CONTEXT_RE, "\n")
    .trim();
}

function textFromContent(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map(textFromContent).filter(Boolean).join("\n");
  const record = asRecord(value);
  if (!record) return "";
  return firstString(record, ["text", "content", "message", "delta", "output_text"])
    ?? textFromContent(record.parts ?? record.items ?? record.content)
    ?? "";
}

function messageFromRecord(record: Record<string, unknown>, index: number): WorkbenchThreadMessage | null {
  const type = firstString(record, ["type", "kind", "event"])?.toLowerCase() ?? "";
  const subagentType = type === "collabagenttoolcall"
    ? "collabAgentToolCall"
    : type === "subagentactivity"
      ? "subAgentActivity"
      : null;
  const status = firstString(record, ["status", "state"]);
  const failed = status === "failed" || status === "error" || status === "declined"
    || (typeof record.exitCode === "number" && record.exitCode !== 0)
    || Boolean(record.error) || asRecord(record.result)?.isError === true;
  const failureText = textFromContent(record.error) || firstString(record, ["text", "message", "aggregatedOutput"]) || status || "";
  const execution = {
    ...(status ? { executionStatus: status } : {}),
    ...(failed ? { failureSummary: failureText.split("\n")[0].slice(0, 240) } : {})
  };
  if (subagentType) {
    const agent = nestedRecord(record, ["agent", "subAgent", "sub_agent"]);
    const agentRole = firstString(record, ["agentRole", "agent_role"]) ?? firstString(agent, ["role", "agentRole", "agent_role"]) ?? undefined;
    const agentNickname = firstString(record, ["agentNickname", "agent_nickname", "nickname"])
      ?? firstString(agent, ["nickname", "agentNickname", "agent_nickname"])
      ?? undefined;
    const status = firstString(record, ["status", "state", "phase"]);
    const text = firstString(record, ["text", "message", "summary", "title", "tool"])
      ?? [agentNickname ?? agentRole ?? "Subagent", status].filter(Boolean).join(" · ");
    return {
      id: firstString(record, ["id", "itemId", "item_id", "callId", "call_id"]) ?? `subagent-item-${index}`,
      role: "system",
      text,
      presentation: "execution",
      ...execution,
      subagent: { type: subagentType, agentRole, agentNickname, status: status ?? undefined,
        childThreadIds: [...new Set([...asStringArray(record.receiverThreadIds), ...Object.keys(asRecord(record.agentsStates) ?? {})])]
          .filter(id => /^[0-9A-Za-z-]+$/.test(id)) }
    };
  }
  const explicitRole = firstString(record, ["role", "author"]);
  const role = explicitRole === "user" || /user.?message|input.?message/.test(type)
    ? "user"
    : explicitRole === "assistant" || /agent.?message|assistant.?message|output.?message/.test(type)
      ? "assistant"
      : explicitRole === "system" || ["commandexecution", "filechange", "mcpToolCall".toLowerCase(), "tool", "process", "diff", "file", "websearch"].includes(type)
        ? "system"
        : null;
  if (!role) return null;
  let text = firstString(record, ["text", "message", "output_text", "aggregatedOutput", "command", "query"])
    ?? textFromContent(record.content ?? record.parts ?? record.items ?? record.result)
    ?? "";
  if (role === "user") text = sanitizeDisplayUserText(text);
  if (!text.trim() && failed) text = textFromContent(record.error) || failureText || "Execution unsuccessful";
  if (!text.trim()) return null;
  return {
    id: firstString(record, ["id", "itemId", "item_id", "messageId", "message_id"]) ?? `thread-message-${index}`,
    role,
    text,
    ...execution,
    ...(role === "system" && ["commandexecution", "filechange", "mcptoolcall", "tool", "process", "diff", "file", "websearch"].includes(type)
      ? { presentation: "execution" as const }
      : role === "assistant" && record.phase === "commentary"
        ? { presentation: "progress" as const }
        : {})
  };
}

export function deriveThreadMessages(value: unknown): WorkbenchThreadMessage[] {
  const payload = payloadRecord(value);
  const thread = nestedRecord(payload, ["thread"]);
  const direct = [payload, thread]
    .filter((record): record is Record<string, unknown> => Boolean(record))
    .flatMap((record) => asRecordArray(record.messages ?? record.items));
  const turns = [payload, thread]
    .filter((record): record is Record<string, unknown> => Boolean(record))
    .flatMap((record) => asRecordArray(record.turns));
  const turnItems = turns.flatMap((turn) => asRecordArray(turn.items ?? turn.messages)
    .map((item) => ({ ...item, turnId: firstString(turn, ["id"]) ?? undefined })));
  const imported = [payload, thread]
    .filter((record): record is Record<string, unknown> => Boolean(record))
    .flatMap((record) => asRecordArray(asRecord(record.importedHistory)?.messages));
  return [...imported, ...direct, ...turnItems]
    .map((record, index) => {
      const message = messageFromRecord(record, index);
      const turnId = firstString(record, ["turnId"]);
      return message && turnId ? { ...message, turnId } : message;
    })
    .filter((message): message is WorkbenchThreadMessage => Boolean(message));
}
