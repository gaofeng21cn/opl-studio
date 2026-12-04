import type {
  McpAppsBridge,
  McpAppOpen,
  OplInitializeReadback,
  OplStudioShellPanelFocus,
  OplStudioShellSnapshot,
  SuperagentState,
  TeamBotAction,
  TeamBotsState
} from "@gaofeng21cn/opl-host-contracts";
import type { ReactNode } from "react";
import type { SettingsDestinationId } from "../workbench/SettingsPanel";
import type { AgentPackageSelectionIntent, WorkbenchProjectGroup } from "../workbench/workbenchModel";
import type { ResolvedCodexModelOption } from "../workbench/modelPolicy";
import type { OplContributionSlotOwner, OplUiContributionsProjection } from "./contributionProjection";
import type { OplStudioDetailTab } from "./clientCordis";
import type { PackageActivity } from '../workbench/packageOperations';
import type { WorkspaceView } from "@deepseek-ai/dsh-api-workspace-controller/client";
import type { StudioShellCommandHandlers } from "./studioShellStore";

export type OplSetupOperationResult = {
  status: "completed" | "cancelled" | "error";
  message?: string;
};

export type OplAgentPermission = ":danger-full-access" | ":workspace" | ":read-only";

export type OplStudioPrimaryView =
  | "conversation"
  | "runtime"
  | "materials"
  | "schedules"
  | "workspace"
  | "applications"
  | "opl-flow"
  | "teams"
  | "superagent"
  | (string & {});
export type RenderSettingsContribution = (options?: { only?: string }, owner?: { close?: () => void }) => ReactNode;

export type OplStudioSurface = {
  superagent: { read(): Promise<SuperagentState>; execute(request: { operation: "start" | "stop" }): Promise<SuperagentState> };
  teamBots: { read(): Promise<TeamBotsState>; execute(request: TeamBotAction): Promise<unknown> };
  gatewayAccount?: {
    displayName: string;
    email?: string;
    status: string;
  };
  locale: "zh" | "en";
  projectTitle: string;
  sessionSubpath?: string;
  sessionTitle: string;
  agentPermissions: OplAgentPermission;
  workspacePath: string;
  pendingWorkspacePath?: string;
  directoryPickerAvailable: boolean;
  prompt: string;
  promptRevision: number;
  conversationBlank: boolean;
  sending: boolean;
  queue: Array<{
    id: string;
    placement: "queued";
    preview: string;
    text: string | null;
  }>;
  contributionOwner: OplContributionSlotOwner;
  mcpApps?: {
    bridge: McpAppsBridge;
    launch?: McpAppOpen;
    task?: { itemId: string; viewId?: string; threadId?: string };
    onManage?: () => void;
    onOpenResourceSettings?: (focus?: { packageId?: string; resourceId?: string; section?: "libraries" | "remote" }) => void;
    onConversation?: () => void;
    onContext(threadId: string, context: string): void;
    onMessage(threadId: string, text: string): void;
  };
  uiContributions: OplUiContributionsProjection;
  threadProjects: WorkbenchProjectGroup[];
  threadDirectoryStatus: "loading" | "ready" | "error";
  threadDirectoryError: string;
  codexConnectionStatus: "loading" | "ready" | "error";
  retryCodexConnection(): void;
  currentThreadId?: string;
  selectedProjectId?: string;
  modelOptions: ResolvedCodexModelOption[];
  modelSelection: string;
  reasoningSelection: string;
  reasoningOptions: string[];
  resolvedModelId?: string;
  agentPresets: Array<{
    id: string;
    name: string;
    description: string;
    selection: AgentPackageSelectionIntent | null;
  }>;
  selectedAgentPresetId: string;
  conversationBody: ReactNode;
  primaryView: OplStudioPrimaryView;
  applicationManagement: ReactNode;
  packageActivity?: PackageActivity;
  openPackageActivity?(): void;
  packageUpdateActivation?: "restart" | "reload";
  pendingUpdateRestart?: boolean;
  onRestartForUpdates?(): void;
  pendingUpdateReload?: boolean;
  onReloadForUpdates?(): void;
  scheduledTasks: ReactNode;
  shellSnapshot: OplStudioShellSnapshot;
  shellHandlers: StudioShellCommandHandlers;
  openPrimaryView(view: OplStudioPrimaryView, focus?: OplStudioShellPanelFocus): void;
  composerAccessory: ReactNode;
  composerOverlay: ReactNode;
  composerImages: Array<{ id: string; file: File; previewUrl: string }>;
  addComposerImages(files: readonly File[]): string | null;
  removeComposerImage(id: string): void;
  details: ReactNode;
  detailTabs: readonly OplStudioDetailTab[];
  activeDetailTabId: OplStudioDetailTab["id"];
  openDetailTab(tabId: OplStudioDetailTab["id"]): void;
  renderSettings(destination: SettingsDestinationId, renderContribution?: RenderSettingsContribution, onNavigate?: (destination: SettingsDestinationId) => void, onClose?: () => void): ReactNode;
  renderSettingsContribution: RenderSettingsContribution;
  openSettingsDestination(destination: SettingsDestinationId): void;
  settingsNavigation?: { open: boolean; destination?: SettingsDestinationId; revision: number };
  firstRunVisible: boolean;
  openFirstRun(): void;
  completeFirstRun(): void;
  installationProgress?: ReactNode;
  installationState?: { stage: string; status: string } | null;
  initializationStatus: "loading" | "ready" | "error";
  initialization: OplInitializeReadback | null;
  refreshInitialization(): void;
  setupCapabilities: {
    workspaceRoot: boolean;
    codexInstall: boolean;
  };
  chooseWorkspaceRoot(): Promise<OplSetupOperationResult>;
  installCodex(): Promise<OplSetupOperationResult>;
  overlay: ReactNode;
  detailsRequestRevision: number;
  startSession(): void;
  startSessionInProject(projectId?: string): void;
  selectSessionWorkspace(workspaceId: string): void;
  pickDirectory(): Promise<string | null>;
  openThread(threadId: string): void;
  assignSessionProject(threadId: string, projectIdOrPath: string | null): void;
  renameSession(threadId: string, title: string): Promise<void>;
  renameWorkspace(workspaceId: string, title: string): Promise<void>;
  deleteWorkspace(workspaceId: string): Promise<void>;
  insertWorkspaceBefore(workspaceId: string, beforeWorkspaceId?: string): Promise<void>;
  insertSessionBefore(workspaceId: string, threadId: string, beforeThreadId?: string): Promise<void>;
  createWorkspace(path: string): Promise<WorkspaceView>;
  forkThread(threadId: string): void;
  archiveThread(threadId: string): Promise<void>;
  searchThreads(query: string): Promise<Array<{ sessionId: string; snippet?: string }>>;
  reloadThreadDirectory(): void;
  selectModel(modelId: string, reasoningEffort?: string): Promise<boolean>;
  selectAgentPreset(id: string): Promise<string | undefined>;
  updatePrompt(value: string): void;
  submitPrompt(mode?: "queue" | "steer"): void;
  steerQueue(): void;
  updateQueue(itemId: string, action: { kind: string; content?: Array<{ type?: string; text?: string }> }): Promise<void>;
  notifyQueue(level: "info" | "error", text: string): void;
  openComposerPalette(): void;
  setAgentPermissions(value: OplAgentPermission): void;
  stopTurn?(): void;
};

export type RenderOplStudioShell = (surface: OplStudioSurface) => ReactNode;
