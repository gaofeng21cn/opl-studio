import { WorkspaceFilePreview } from "./WorkspaceFilePreview";
import type { EcosystemWorkspaceBridge } from "./ecosystemWorkspaceProvider";

export type EcosystemFilePreviewProps = Pick<EcosystemWorkspaceBridge, "threadId" | "nativeFileAccess" | "accessWorkspace"> & {
  relativePath: string;
  locale: "zh" | "en";
  line?: number;
  startSeconds?: number;
  endSeconds?: number;
  onClose(): void;
};

export function EcosystemFilePreview({ threadId, accessWorkspace, ...props }: EcosystemFilePreviewProps) {
  return <div className="opl-ecosystem-file-preview" data-testid="opl-ecosystem-file-preview">
    <WorkspaceFilePreview {...props} sessionId={`thread:${threadId}`}
      accessFile={action => accessWorkspace({ threadId, relativePath: props.relativePath, action })} />
  </div>;
}
