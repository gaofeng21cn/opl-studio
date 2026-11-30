import { createHash } from "node:crypto";
import path from "node:path";
import { ThreadAdapterError } from "@gaofeng21cn/opl-host-contracts/thread-error";
import { isInside, normalizeRelativePath } from "@gaofeng21cn/opl-host-kit/workspace-fs";

const DEFAULT_TAIL_TURNS = 15;
const MAX_ARTIFACTS = 500;
const MAX_MESSAGE_CHARS = 524288;
const MAX_APPROVAL_DIFF_BYTES = 65536;
const MAX_ITEM_BYTES = 8 * 1024 * 1024;
const fail = (code, message, status = 400) => new ThreadAdapterError(code, message, {}, status);
const array = value => Array.isArray(value) ? value : [];
const record = value => value && typeof value === "object" && !Array.isArray(value);
const text = value => typeof value === "string" ? value : "";

function hashPart(hash, value) {
  const json = JSON.stringify(value ?? null, (_, field) => record(field)
    ? Object.fromEntries(Object.keys(field).sort().map(key => [key, field[key]]))
    : field);
  hash.update(String(Buffer.byteLength(json))).update(":").update(json);
}

export function computeThreadRevision(thread) {
  const turns = array(thread?.turns);
  const hash = createHash("sha256");
  hashPart(hash, [thread?.id, thread?.updatedAt, thread?.status, turns.length]);
  for (const turn of turns) {
    const items = array(turn?.items);
    hashPart(hash, [turn?.id, turn?.status, items.length]);
    // Hash the canonical item fields, including nested text, diffs and tool results.
    for (const item of items) hashPart(hash, item);
  }
  return hash.digest("hex").slice(0, 24);
}

export function safeRelativeArtifactPath(candidate, workspace) {
  if (typeof candidate !== "string" || !candidate.trim()) return null;
  let target;
  try { target = decodeURIComponent(candidate.trim()); } catch { return null; }
  if (/[\\\0:]/.test(target) || target.startsWith("//") || target.split("/").includes("..")) return null;
  if (path.isAbsolute(target)) {
    if (typeof workspace !== "string" || !path.isAbsolute(workspace) || !isInside(workspace, target)) return null;
    target = path.relative(workspace, target);
  }
  return normalizeRelativePath(target).relativePath || null;
}

export function collectThreadArtifactsSummary(thread) {
  const turns = array(thread?.turns);
  const workspace = thread?.workspace || thread?.cwd;
  const artifacts = new Map();
  function add(candidate, kind) {
    const relativePath = safeRelativeArtifactPath(candidate, workspace);
    if (relativePath && !artifacts.has(relativePath)) artifacts.set(relativePath, { relativePath, kind });
    return artifacts.size === MAX_ARTIFACTS;
  }
  // Visit changes first so the cap and deduplication both prioritize changed files.
  for (const turn of turns) {
    for (const item of array(turn?.items)) {
      if (item?.type !== "fileChange") continue;
      for (const change of array(item.changes)) {
        if (add(change?.path, "changed")) return [...artifacts.values()];
      }
    }
  }
  for (const turn of turns) {
    for (const item of array(turn?.items)) {
      if (item?.type !== "agentMessage" || typeof item.text !== "string") continue;
      const links = item.text.matchAll(/\[[^[\]\n]*\]\(\s*(?:<([^<>\n]+)>|((?:[^\s()]|\([^()\s]*\))+))(?:[ \t]+(?:"[^"\n]*"|'[^'\n]*'|\([^()\n]*\)))?[ \t]*\)/g);
      for (const [, bracketed, plain] of links) {
        if (add((bracketed ?? plain).split("#", 1)[0], "referenced")) return [...artifacts.values()];
      }
    }
  }
  return [...artifacts.values()];
}

function previewText(value, limit, explainOmission = true) {
  if (value.length <= limit) return value;
  if (limit === 0) return "";
  const retainedChars = explainOmission ? limit : limit - 1;
  const headChars = Math.floor(retainedChars * 0.4);
  const tailChars = retainedChars - headChars;
  const head = value.slice(0, headChars).replace(/[\uD800-\uDBFF]$/, "");
  const tail = tailChars > 0 ? value.slice(-tailChars).replace(/^[\uDC00-\uDFFF]/, "") : "";
  if (!explainOmission) return head + "…" + tail;
  const omittedBytes = Buffer.byteLength(value) - Buffer.byteLength(head) - Buffer.byteLength(tail);
  return `${head}\n… [已省略 ${omittedBytes} 字节，点按可查看完整内容] …\n${tail}`;
}

function trimTexts(values, maxChars, explainOmission = true) {
  const chars = values.reduce((sum, value) => sum + value.length, 0);
  if (chars <= maxChars) return null;
  // Keep short fields intact where possible and share the remainder across long fields.
  let remaining = maxChars;
  const indices = [...values.keys()].filter(index => values[index]).sort((a, b) => values[a].length - values[b].length);
  const limits = new Array(values.length).fill(0);
  for (const [offset, index] of indices.entries()) {
    limits[index] = Math.min(values[index].length, Math.floor(remaining / (indices.length - offset)));
    remaining -= limits[index];
  }
  return {
    fullBytes: values.reduce((sum, value) => sum + Buffer.byteLength(value), 0),
    previews: values.map((value, index) => previewText(value, limits[index], explainOmission && (indices.length === 1 || limits[index] >= 100)))
  };
}

function slimToolItem(item, maxChars) {
  const fields = ["text", "arguments", "plan", "output", "aggregatedOutput", "output_text", "diff", "command", "content", "contentItems", "message", "query", "input", "error"];
  const previewFields = (value, keys) => keys.filter(key => value[key] != null).map(key => [value, key]);
  const entries = previewFields(item, fields);
  if (record(item.result)) entries.push(...previewFields(item.result, Object.keys(item.result)));
  else entries.push(...previewFields(item, ["result"]));
  const values = entries.map(([source, key]) => {
    const value = source[key];
    if (typeof value === "string") return value;
    if (Array.isArray(value) && value.length === 1 && value[0]?.type === "text") return text(value[0].text);
    return JSON.stringify(value);
  });
  const trimmed = trimTexts(values, maxChars);
  if (!trimmed) return item;
  const result = { ...item, truncated: true, fullBytes: trimmed.fullBytes };
  let resultFields;
  for (const [index, [source, key]] of entries.entries()) {
    const preview = trimmed.previews[index];
    if (preview === values[index]) continue;
    const target = source === item ? result : (resultFields ??= { ...item.result });
    const original = source[key];
    target[key] = Array.isArray(original) && ["content", "contentItems"].includes(key)
      ? [{ type: original[0]?.type === "inputText" ? "inputText" : "text", text: preview }]
      : preview;
  }
  if (resultFields) result.result = resultFields;
  return result;
}

function commandActionsRemoved(original, rest) {
  return Object.hasOwn(original, "commandActions") ? rest : original;
}

export function slimTimelineItem(item, { maxPreviewChars = 1500, turnStatus } = {}) {
  if (!record(item)) return item;
  let values, maxChars = maxPreviewChars, withPreviews;
  let retainedBytes = 0;
  let explainOmission = true;
  switch (item.type) {
    case "agentMessage":
    case "userMessage": {
      maxChars = MAX_MESSAGE_CHARS;
      explainOmission = false;
      if (typeof item.text === "string") {
        values = [item.text];
        withPreviews = ([preview]) => ({ ...item, text: preview });
      } else {
        const content = array(item.content);
        values = content.map(entry => text(entry?.text));
        withPreviews = previews => ({ ...item, content: content.map((entry, i) => typeof entry?.text === "string" ? { ...entry, text: previews[i] } : entry) });
      }
      break;
    }
    case "commandExecution": {
      const { commandActions: _droppedActions, ...rest } = item;
      const command = text(item.command);
      const output = text(item.aggregatedOutput);
      if (command.length <= 400 && output.length <= maxPreviewChars) {
        return commandActionsRemoved(item, rest);
      }
      if (command.length <= 400) {
        values = [output];
        withPreviews = ([preview]) => ({ ...rest, aggregatedOutput: preview });
      } else {
        values = [command, output];
        withPreviews = ([cmdPreview, outPreview]) => ({ ...rest, command: cmdPreview, aggregatedOutput: outPreview });
      }
      break;
    }
    case "fileChange": {
      const changes = array(item.changes);
      const pending = turnStatus === "inProgress" || item.status === "inProgress" || item.status === "pending";
      values = changes.map(change => {
        const diff = text(change?.diff);
        if (!pending) return diff;
        const bytes = Buffer.byteLength(diff);
        // RequestSheet needs the complete diff to approve changes within its byte limit.
        if (bytes > MAX_APPROVAL_DIFF_BYTES) return diff;
        retainedBytes += bytes;
        return "";
      });
      withPreviews = previews => ({ ...item, changes: changes.map((change, i) => values[i] ? { ...change, diff: previews[i] } : change) });
      break;
    }
    case "reasoning":
      values = array(item.content).map(text);
      withPreviews = previews => ({ ...item, content: item.content.map((entry, i) => typeof entry === "string" ? previews[i] : entry) });
      break;
    default:
      return slimToolItem(item, maxPreviewChars);
  }
  const trimmed = trimTexts(values, maxChars, explainOmission);
  return trimmed ? { ...withPreviews(trimmed.previews), truncated: true, fullBytes: trimmed.fullBytes + retainedBytes } : item;
}

export function validateThreadProjectionOptions(options) {
  if (!record(options)) throw fail("invalid_link_request", "Thread projection options are invalid");
  const { slim, tailTurns, beforeTurnId, afterTurnId, ifRevision } = options;
  if (slim !== undefined && typeof slim !== "boolean") throw fail("invalid_link_request", "slim is invalid");
  if (tailTurns !== undefined && (!Number.isSafeInteger(tailTurns) || tailTurns < 1 || tailTurns > 200)) {
    throw fail("invalid_link_request", "tailTurns is invalid");
  }
  for (const [key, value, max] of [["beforeTurnId", beforeTurnId, 200], ["afterTurnId", afterTurnId, 200], ["ifRevision", ifRevision, 128]]) {
    if (value !== undefined && (typeof value !== "string" || !value.trim() || value.length > max || value.includes("\0"))) {
      throw fail("invalid_link_request", `${key} is invalid`);
    }
  }
  if (beforeTurnId !== undefined && afterTurnId !== undefined) {
    throw fail("invalid_link_request", "beforeTurnId and afterTurnId are mutually exclusive");
  }
}

export function projectThreadForLink(thread, options = {}) {
  validateThreadProjectionOptions(options);
  const { slim, tailTurns, beforeTurnId, afterTurnId, ifRevision } = options;
  const turns = array(thread?.turns);
  const revision = computeThreadRevision(thread);
  const totalTurns = turns.length;
  if (ifRevision === revision && !beforeTurnId) {
    return { id: thread.id, threadId: thread.id, revision, unchanged: true, totalTurns };
  }
  if (!slim && tailTurns === undefined && !beforeTurnId && !afterTurnId) return { ...thread, revision };

  let start = 0, end = totalTurns;
  const limit = tailTurns ?? DEFAULT_TAIL_TURNS;
  if (beforeTurnId) {
    end = turns.findIndex(turn => turn?.id === beforeTurnId);
    if (end < 0) throw fail("link_turn_not_found", "Conversation history changed; refresh the thread", 409);
    start = Math.max(0, end - limit);
  } else if (afterTurnId) {
    const index = turns.findIndex(turn => turn?.id === afterTurnId);
    start = index >= 0 ? index : Math.max(0, totalTurns - limit);
  } else if (tailTurns !== undefined) {
    start = Math.max(0, totalTurns - limit);
  }
  const window = turns.slice(start, end);
  return {
    ...thread,
    turns: slim ? window.map(turn => Array.isArray(turn?.items)
      ? { ...turn, items: turn.items.map(item => slimTimelineItem(item, { turnStatus: turn.status })) }
      : turn) : window,
    revision,
    totalTurns,
    hasOlderTurns: start > 0,
    oldestTurnId: window[0]?.id ?? null,
    artifactsSummary: collectThreadArtifactsSummary(thread)
  };
}

export function readSingleThreadItem(thread, { turnId, itemId }) {
  const turn = array(thread?.turns).find(turn => turn?.id === turnId);
  const item = array(turn?.items).find(item => item?.id === itemId);
  if (!item) throw fail("link_item_not_found", "Requested item is no longer available", 404);
  const json = JSON.stringify(item);
  const fullBytes = Buffer.byteLength(json);
  if (fullBytes <= MAX_ITEM_BYTES) return { threadId: thread.id, turnId, item, fullBytes, truncated: false };

  // JSON escaping can take up to six UTF-8 bytes per retained code unit.
  const previewChars = Math.floor(MAX_ITEM_BYTES / 8);
  const preview = slimTimelineItem(item, { maxPreviewChars: previewChars });
  const capped = Buffer.byteLength(JSON.stringify(preview)) <= MAX_ITEM_BYTES
    ? preview
    : { id: itemId, type: text(item.type).slice(0, 200), text: previewText(json, previewChars) };
  return { threadId: thread.id, turnId, item: capped, fullBytes, truncated: true };
}
