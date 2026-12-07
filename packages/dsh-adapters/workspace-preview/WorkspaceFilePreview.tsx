import { createContext, useContext, type Context, type ReactNode } from "react";

export type WorkspaceFilePreviewProps = {
  sessionId: string;
  relativePath: string;
  locale: "zh" | "en";
  nativeFileAccess: boolean;
  accessFile(action: "open" | "reveal" | "download"): Promise<unknown>;
  onCopyPath?(): void;
  copied?: boolean;
  onClose?(): void;
  title?: string;
  subtitle?: string;
  line?: number;
  startSeconds?: number;
  endSeconds?: number;
};

type PreviewOutlet = (props: WorkspaceFilePreviewProps) => ReactNode;

// Independently packaged client plugins share the window's React runtime.
const contextKey = Symbol.for("@gaofeng21cn/opl-studio/workspace-preview-outlet");
const runtime = globalThis as typeof globalThis & { [contextKey]?: Context<PreviewOutlet | null> };
export const WorkspacePreviewOutlet = runtime[contextKey] ??= createContext<PreviewOutlet | null>(null);

export function WorkspaceFilePreview(props: WorkspaceFilePreviewProps) {
  const outlet = useContext(WorkspacePreviewOutlet);
  return (
    <section className="opl-workspace-file-preview" data-testid="opl-workspace-file-preview">
      {props.title || props.onClose ? (
        <header className="opl-workspace-file-preview-header">
          <div className="opl-workspace-file-preview-meta">
            <strong title={props.relativePath}>{props.title ?? props.relativePath.split("/").at(-1)}</strong>
            {props.subtitle && <small>{props.subtitle}</small>}
          </div>
          {props.onClose && <button type="button" className="opl-preview-action-btn" onClick={props.onClose}>
            {props.locale === "zh" ? "关闭预览" : "Close preview"}
          </button>}
        </header>
      ) : null}
      <div className="opl-workspace-file-preview-body">
        {outlet?.(props) ?? <p role="status">{props.locale === "zh" ? "预览暂不可用" : "Preview is unavailable"}</p>}
      </div>
    </section>
  );
}
