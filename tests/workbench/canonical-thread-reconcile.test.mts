import { describe, expect, test } from "bun:test";
import {
  collectCanonicalReconcileTargets,
  isEventForActiveTurn,
  resolveCanonicalTurn,
  shouldNotifyCanonicalCompletion
} from "../../plugins/core/opl-studio-client/src/client/workbench/canonicalThreadReconcile";
import {
  deriveThreadDirectory,
  deriveThreadMessages,
  sanitizeDisplayUserText
} from "../../plugins/core/opl-studio-client/src/client/workbench/workbenchModel-threads";

describe("canonical thread reconcile", () => {
  test("restores an active turn and its stable pending identity from canonical readback", () => {
    const result = resolveCanonicalTurn({
      activeTurnId: "turn-active",
      turns: [{ id: "turn-active", status: "inProgress" }]
    });
    expect(result).toEqual({ activeTurnId: "turn-active" });
    expect(`assistant-pending:thread-1:${result.activeTurnId}`).toBe("assistant-pending:thread-1:turn-active");
  });

  test.each(["completed", "interrupted", "failed"] as const)("settles %s turns from canonical state", (status) => {
    const result = resolveCanonicalTurn({
      turns: [{ id: "turn-terminal", status }]
    }, "turn-terminal");
    expect(result.activeTurnId).toBeUndefined();
    expect(result.terminalTurn).toEqual({ id: "turn-terminal", status });
  });

  test("keeps a newer active turn while an older completion arrives out of order", () => {
    const result = resolveCanonicalTurn({
      activeTurnId: "turn-new",
      turns: [
        { id: "turn-old", status: "completed" },
        { id: "turn-new", status: "inProgress" }
      ]
    }, "turn-old");
    expect(result.activeTurnId).toBe("turn-new");
    expect(result.terminalTurn?.id).toBe("turn-old");
  });

  test("empty or partial canonical history does not end an accepted turn", () => {
    for (const turns of [[], [{ id: "older", status: "completed" as const }]]) {
      expect(resolveCanonicalTurn({ turns }, "turn-accepted")).toEqual({ activeTurnId: "turn-accepted" });
    }
  });

  test("streams only events for the visible active turn", () => {
    const active = { threadId: "thread-selected", turnId: "turn-selected" };
    expect(isEventForActiveTurn({ threadId: "thread-selected", turnId: "turn-selected" }, active)).toBe(true);
    expect(isEventForActiveTurn({ threadId: "thread-background", turnId: "turn-background" }, active)).toBe(false);
    expect(isEventForActiveTurn({ threadId: "thread-selected", turnId: "turn-old" }, active)).toBe(false);
    expect(isEventForActiveTurn({}, active)).toBe(false);
  });

  test("reconnect reconciles selected and every known background active thread once", () => {
    const targets = collectCanonicalReconcileTargets(
      "thread-selected",
      [
        { id: "thread-selected" },
        { id: "thread-directory", activeTurnId: "turn-directory" },
        { id: "thread-tracked", activeTurnId: "stale-directory-turn" }
      ],
      new Map([["thread-tracked", "turn-tracked"]])
    );
    expect(targets).toEqual([
      { threadId: "thread-tracked", expectedTurnId: "turn-tracked" },
      { threadId: "thread-directory", expectedTurnId: "turn-directory" },
      { threadId: "thread-selected" }
    ]);
  });

  test("notifications require current preference, background state, and turn-level deduplication", () => {
    const input = {
      enabled: true,
      threadId: "thread-background",
      turnId: "turn-1",
      selectedThreadId: "thread-selected",
      documentVisible: true,
      windowFocused: true,
      notifiedTurnIds: new Set<string>()
    };
    expect(shouldNotifyCanonicalCompletion(input)).toBe(true);
    input.notifiedTurnIds.add("thread-background:turn-1");
    expect(shouldNotifyCanonicalCompletion(input)).toBe(false);
    expect(shouldNotifyCanonicalCompletion({ ...input, enabled: false, notifiedTurnIds: new Set() })).toBe(false);
    expect(shouldNotifyCanonicalCompletion({
      ...input,
      selectedThreadId: "thread-background",
      notifiedTurnIds: new Set()
    })).toBe(false);
  });

  test("strips cross-backend handoff and time context prefixes from displayed user messages, titles, and previews", () => {
    const wrapped = [
      "[Application time context: 2026-12-09T00:00:00Z]",
      "<opl_cross_backend_handoff>\nPrevious Gemini turn summary\n</opl_cross_backend_handoff>",
      "测试"
    ].join("\n\n");

    expect(sanitizeDisplayUserText(wrapped)).toBe("测试");

    const messages = deriveThreadMessages({
      id: "thread-handoff-1",
      items: [
        { id: "msg-user", role: "user", text: wrapped },
        { id: "msg-assistant", role: "assistant", text: "收到" }
      ]
    });
    expect(messages.map((item) => ({ role: item.role, text: item.text }))).toEqual([
      { role: "user", text: "测试" },
      { role: "assistant", text: "收到" }
    ]);

    const directory = deriveThreadDirectory({
      threads: [
        {
          id: "thread-handoff-1",
          workspace: "/workspace/demo",
          title: wrapped,
          preview: wrapped,
          updatedAt: "2026-12-09T00:00:00Z"
        }
      ]
    });
    expect(directory[0]?.threads[0]?.title).toBe("测试");
    expect(directory[0]?.threads[0]?.preview).toBe("测试");
  });
});
