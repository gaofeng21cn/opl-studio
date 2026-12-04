import * as Dialog from "@radix-ui/react-dialog";
import { Archive, ArchiveRestore, GitFork, Trash2, X } from "lucide-react";
import type { WorkbenchThreadItem } from "../workbenchModel";

export type ThreadLifecycleAction = "fork" | "archive" | "unarchive" | "delete";

type ThreadLifecycleConfirmationDialogProps = {
  thread: WorkbenchThreadItem | null;
  action: ThreadLifecycleAction;
  locale: "zh" | "en";
  busy: boolean;
  developerDetails?: boolean;
  error?: string;
  onClose: () => void;
  onConfirm: () => void;
};

export function ThreadLifecycleConfirmationDialog({
  thread,
  action,
  locale,
  busy,
  developerDetails = false,
  error,
  onClose,
  onConfirm
}: ThreadLifecycleConfirmationDialogProps) {
  const copy = locale === "zh"
    ? {
        fork: "确认派生新对话",
        archive: "确认归档对话",
        restore: "确认恢复对话",
        delete: "确认删除对话",
        forkAction: "派生对话",
        archiveAction: "归档对话",
        restoreAction: "恢复对话",
        deleteAction: "永久删除",
        cancel: "取消",
        deleteWarning: "删除后无法恢复对话历史。若需保留记录，请先选择归档。",
        close: "关闭",
        workspace: "工作区",
        confirmation: "会话标识",
        thread: "对话标题"
      }
    : {
        fork: "Confirm fork",
        archive: "Confirm archive",
        restore: "Confirm restore",
        delete: "Confirm deletion",
        forkAction: "Fork conversation",
        archiveAction: "Archive conversation",
        restoreAction: "Restore conversation",
        deleteAction: "Permanently delete",
        cancel: "Cancel",
        deleteWarning: "Deletion cannot be undone. Archive the conversation instead if you want to keep its history.",
        close: "Close",
        workspace: "Workspace",
        confirmation: "Conversation ID",
        thread: "Conversation"
      };
  const Icon = action === "fork" ? GitFork : action === "archive" ? Archive : action === "unarchive" ? ArchiveRestore : Trash2;
  const title = action === "fork" ? copy.fork : action === "archive" ? copy.archive : action === "unarchive" ? copy.restore : copy.delete;
  const actionLabel = action === "fork" ? copy.forkAction : action === "archive" ? copy.archiveAction : action === "unarchive" ? copy.restoreAction : copy.deleteAction;

  return (
    <Dialog.Root open={Boolean(thread)} onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay" />
        <Dialog.Content data-testid="opl-thread-lifecycle-confirmation" className="thread-confirmation-dialog" aria-describedby={undefined}>
          <header>
            <span className="dialog-icon"><Icon aria-hidden="true" size={17} /></span>
            <Dialog.Title>{title}</Dialog.Title>
            <Dialog.Close asChild><button className="icon-button" type="button" disabled={busy} aria-label={copy.close}><X aria-hidden="true" size={16} /></button></Dialog.Close>
          </header>
          <dl>
            <div><dt>{copy.thread}</dt><dd>{thread?.title ?? "-"}</dd></div>
            {thread?.workspace ? <div><dt>{copy.workspace}</dt><dd><code>{thread.workspace}</code></dd></div> : null}
            {developerDetails && thread?.id ? <div><dt>{copy.confirmation}</dt><dd><code>{thread.id}</code></dd></div> : null}
          </dl>
          {action === "delete" ? <p className="dialog-warning" role="alert">{copy.deleteWarning}</p> : null}
          {error ? <p className="dialog-error" role="alert">{error}</p> : null}
          <footer>
            <button className="secondary" type="button" disabled={busy} onClick={onClose}>
              {copy.cancel}
            </button>
            <button className={action === "delete" ? "danger primary" : "primary"} type="button" disabled={busy || !thread} onClick={onConfirm}>
              <Icon aria-hidden="true" size={14} />{actionLabel}
            </button>
          </footer>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
