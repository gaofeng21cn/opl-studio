import { workspaceError } from "@gaofeng21cn/opl-host-kit/workspace-fs";

const PAGE_BYTES = 256 * 1024;
const errors = {
  invalid_workspace_path: "workspace-file/outside-workspace",
  workspace_path_outside: "workspace-file/outside-workspace",
  workspace_not_regular_file: "workspace-file/not-regular-file",
  workspace_path_not_directory: "workspace-file/not-regular-file",
  workspace_path_not_found: "workspace-file/not-found",
  workspace_file_too_large: "workspace-file/too-large",
};

export async function previewResult(read, { result = false } = {}) {
  try {
    const value = await read();
    return result ? value : { ok: true, value };
  } catch (error) {
    return { ok: false, error: {
      code: error.code ?? "workspace-file/unavailable",
      message: error.message,
      details: error.details ?? {}
    } };
  }
}

function splitPreviewScope(sessionId) {
  if (typeof sessionId !== "string" || !sessionId) {
    throw workspaceError("workspace-file/outside-workspace", "A workspace scope is required", {}, 400);
  }
  return sessionId.startsWith("materials:")
    ? { projectId: sessionId.slice("materials:".length) }
    : { threadId: sessionId.replace(/^thread:/, "") };
}

export function createWorkspacePreviewService({ threadWorkspace, materialsSpace }) {
  async function withFile(request, action) {
    const scope = splitPreviewScope(request.sessionId);
    try {
      if (typeof request.path !== "string" || !request.path || request.path.includes("\0")
        || (request.baseFile !== undefined && (typeof request.baseFile !== "string" || !request.baseFile))) {
        throw workspaceError("workspace-file/outside-workspace", "A valid workspace file path is required", {}, 400);
      }
      const owner = scope.projectId === undefined ? threadWorkspace : materialsSpace();
      const { handle, absolutePath, etag: version, sizeBytes: bytes } = await owner.openPreview({
        ...scope, relativePath: request.path, baseFile: request.baseFile
      });
      try {
        return await action({ handle, absolutePath, version, bytes });
      } finally {
        await handle.close();
      }
    } catch (error) {
      const code = errors[error.code];
      if (!code) throw error;
      throw workspaceError(code, error.message, { ...error.details, limit: error.details?.maxDownloadBytes }, error.httpStatus);
    }
  }

  return {
    withFile,
    stat: request => withFile(request, ({ absolutePath, version, bytes }) => ({ absolutePath, version, bytes, type: "file" })),
    readBytes: request => withFile(request, async ({ handle, absolutePath, version, bytes }) => {
      const { offset = 0, length = bytes - offset } = request.range ?? {};
      if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset < 0 || offset > bytes || length < 0) {
        throw workspaceError("workspace-file/outside-workspace", "Invalid byte range", {}, 416);
      }
      const result = Buffer.alloc(Math.min(length, bytes - offset));
      let read = 0;
      while (read < result.length) {
        const { bytesRead } = await handle.read(result, read, result.length - read, offset + read);
        if (!bytesRead) break;
        read += bytesRead;
      }
      return { absolutePath, version, bytes, type: "file", offset, eof: offset + read >= bytes, data: result.subarray(0, read).toString("base64") };
    }),
    readTextPage: request => withFile(request, async ({ handle, absolutePath, version, bytes }) => {
      const { offset = 1, limit = 500 } = request.range ?? {};
      if (!Number.isSafeInteger(offset) || offset < 1 || !Number.isSafeInteger(limit) || limit < 1) {
        throw workspaceError("workspace-file/outside-workspace", "Invalid line range", {}, 400);
      }
      const lines = [];
      const decoder = new TextDecoder("utf-8", { fatal: true });
      let lineNumber = 1;
      let pageBytes = 0;
      let pending = "";
      function append(line) {
        if (lineNumber++ < offset) return;
        pageBytes += Buffer.byteLength(line) + 1;
        if (pageBytes > PAGE_BYTES) {
          throw workspaceError("workspace-file/too-large", "Text page exceeds the preview limit", { limit: PAGE_BYTES }, 413);
        }
        lines.push(line.replace(/\r$/, ""));
      }
      try {
        for await (const chunk of handle.createReadStream({ autoClose: false })) {
          if (chunk.includes(0)) throw new TypeError("Text contains NUL");
          const parts = (pending + decoder.decode(chunk, { stream: true })).split("\n");
          pending = parts.pop();
          for (const line of parts) {
            if (lines.length === limit) {
              return { absolutePath, version, bytes, type: "file", offset, text: lines.join("\n"), lines: lines.length, eof: false };
            }
            append(line);
          }
          if (lines.length === limit && pending) {
            return { absolutePath, version, bytes, type: "file", offset, text: lines.join("\n"), lines: lines.length, eof: false };
          }
          if (Buffer.byteLength(pending) > PAGE_BYTES) {
            throw workspaceError("workspace-file/too-large", "Text line exceeds the preview limit", { limit: PAGE_BYTES }, 413);
          }
        }
        pending += decoder.decode();
      } catch (error) {
        if (!(error instanceof TypeError)) throw error;
        throw workspaceError("workspace-file/not-text", "Workspace file is not UTF-8 text", {}, 415);
      }
      const eof = lines.length < limit || !pending;
      if (lines.length < limit && pending) append(pending);
      return { absolutePath, version, bytes, type: "file", offset, text: lines.join("\n"), lines: lines.length, eof };
    }),
  };
}
