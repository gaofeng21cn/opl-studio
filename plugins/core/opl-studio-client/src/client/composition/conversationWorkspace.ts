import { brandString } from "@deepseek-ai/dsh-brand";
import type {
  EnvironmentId as EnvironmentIdBrand,
  WorkspaceView,
  WorkspaceId as WorkspaceIdBrand
} from "@deepseek-ai/dsh-api-workspace-controller/client";
import type { SessionId as SessionIdBrand } from "@deepseek-ai/dsh-session/types";
import type { CodexPickedInput } from "../bridge/oplBridge-types-codex-workspace";
import type { WorkbenchProjectGroup } from "../workbench/workbenchModel";

export type ConversationWorkspaceSelection = {
  selectedProjectId?: string;
  pendingWorkspacePath?: string;
};

export const NO_PROJECT_WORKSPACE_ID = "__opl_no_project__";

const SessionId = (id: string) => brandString<SessionIdBrand>(id);
const WorkspaceId = (id: string) => brandString<WorkspaceIdBrand>(id);
const EnvironmentId = (id: string) => brandString<EnvironmentIdBrand>(id);

const projectionTimestamp = "1970-01-01T00:00:00.000Z";

export function directoryLabel(path: string): string {
  const normalized = path.replace(/[\\/]+$/, "");
  return (normalized || path).split(/[\\/]/).at(-1) || path;
}

function projectForWorkspace(workspaceId: string, projects: readonly WorkbenchProjectGroup[]) {
  return projects.find(project => !project.projectless
    && (project.id === workspaceId || (project.workspace ?? project.label) === workspaceId));
}

export function selectConversationWorkspace(workspaceId: string, projects: readonly WorkbenchProjectGroup[]): ConversationWorkspaceSelection {
  const normalized = workspaceId.trim();
  if (!normalized || normalized === NO_PROJECT_WORKSPACE_ID) return {};
  const project = projectForWorkspace(normalized, projects);
  return project ? { selectedProjectId: project.id } : { pendingWorkspacePath: normalized };
}

export function resetConversationWorkspace(selectedProjectId?: string): ConversationWorkspaceSelection {
  if (!selectedProjectId || selectedProjectId === "projectless" || selectedProjectId === NO_PROJECT_WORKSPACE_ID) {
    return {};
  }
  return { selectedProjectId };
}

export function createConversationWorkspaceView(path: string, projects: readonly WorkbenchProjectGroup[]): WorkspaceView | null {
  const normalized = path.trim();
  if (!normalized) return null;
  const selection = selectConversationWorkspace(normalized, projects);
  const project = selection.selectedProjectId
    ? projectForWorkspace(selection.selectedProjectId, projects)
    : undefined;
  const workspacePath = project?.workspace ?? selection.pendingWorkspacePath ?? normalized;
  const id = project?.id ?? workspacePath;
  return {
    workspaceId: WorkspaceId(id),
    defaultEnvironmentId: EnvironmentId(`env:${id}`),
    path: workspacePath,
    title: project?.label ?? directoryLabel(workspacePath),
    sessionIds: [],
    createdAt: projectionTimestamp,
    updatedAt: projectionTimestamp
  };
}

export function firstSendCwd(input: {
  threadId?: string;
  pendingWorkspacePath?: string;
  selectedWorkspace?: string;
}): string | undefined {
  return input.threadId ? undefined : input.pendingWorkspacePath ?? input.selectedWorkspace;
}

export function buildConversationWorkspaceItems(input: {
  projects: readonly WorkbenchProjectGroup[];
  currentThreadId?: string;
  selectedProjectId?: string;
  pendingWorkspacePath?: string;
  workspacePath: string;
  projectTitle: string;
  sessionId: string;
  includeNoProjectOption?: boolean;
  noProjectLabel?: string;
}): WorkspaceView[] {
  const projects = input.projects.filter(project => !project.projectless);
  const pendingMatchedProject = !input.currentThreadId && input.pendingWorkspacePath
    ? projects.find(project => project.id === input.pendingWorkspacePath || (project.workspace ?? project.label) === input.pendingWorkspacePath)
    : undefined;
  const currentProject = pendingMatchedProject ?? (input.includeNoProjectOption
    ? projects.find(project => project.id === input.selectedProjectId)
    : (projects.find(project => project.id === input.selectedProjectId)
        ?? projects.find(project => (project.workspace ?? project.label) === input.workspacePath)));
  const items: WorkspaceView[] = projects.map(project => ({
    workspaceId: WorkspaceId(project.id),
    defaultEnvironmentId: EnvironmentId(`env:${project.id}`),
    path: project.workspace ?? project.label,
    title: project.label,
    sessionIds: [
      ...project.threads.map(thread => SessionId(thread.id === input.currentThreadId ? input.sessionId : thread.id)),
      ...(!input.currentThreadId && (!input.pendingWorkspacePath || pendingMatchedProject !== undefined) && project.id === currentProject?.id ? [SessionId(input.sessionId)] : [])
    ],
    createdAt: projectionTimestamp,
    updatedAt: projectionTimestamp
  }));
  if (!input.currentThreadId && input.pendingWorkspacePath && !pendingMatchedProject
    && !items.some(item => item.workspaceId === input.pendingWorkspacePath || item.path === input.pendingWorkspacePath)) {
    items.unshift({
      workspaceId: WorkspaceId(input.pendingWorkspacePath),
      defaultEnvironmentId: EnvironmentId(`env:${input.pendingWorkspacePath}`),
      path: input.pendingWorkspacePath,
      title: directoryLabel(input.pendingWorkspacePath),
      sessionIds: [SessionId(input.sessionId)],
      createdAt: projectionTimestamp,
      updatedAt: projectionTimestamp
    });
  }
  if (input.includeNoProjectOption) {
    const ownedByProjectOrPending = items.some(item => item.sessionIds.includes(SessionId(input.sessionId)));
    items.unshift({
      workspaceId: WorkspaceId(NO_PROJECT_WORKSPACE_ID),
      defaultEnvironmentId: EnvironmentId(`env:${NO_PROJECT_WORKSPACE_ID}`),
      path: "",
      title: input.noProjectLabel ?? "No project",
      sessionIds: ownedByProjectOrPending ? [] : [SessionId(input.sessionId)],
      createdAt: projectionTimestamp,
      updatedAt: projectionTimestamp
    });
  }
  if (items.length === 0) {
    items.push({
      workspaceId: WorkspaceId("opl-workspace"),
      defaultEnvironmentId: EnvironmentId("env:opl-workspace"),
      path: input.workspacePath,
      title: input.projectTitle,
      sessionIds: [SessionId(input.sessionId)],
      createdAt: projectionTimestamp,
      updatedAt: projectionTimestamp
    });
  }
  return items;
}

export async function pickConversationDirectory(input: {
  supported: boolean;
  pick(): Promise<CodexPickedInput[]>;
}): Promise<string | null> {
  if (!input.supported) return null;
  const selected = await input.pick();
  return selected.find(item => item.kind === "folder")?.path ?? null;
}
