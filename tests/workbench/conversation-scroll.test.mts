import assert from "node:assert/strict";
import test from "node:test";
import { applyConversationScrollPosition, findConversationScrollContainer } from "../../plugins/core/opl-studio-client/src/client/workbench/conversationScroll.ts";

test("conversationScroll locates nearest overflow-y scroller and jumps to latest reply or top", () => {
  const originalGetComputedStyle = globalThis.getComputedStyle;
  try {
    const scroller = {
      overflowY: "auto",
      scrollTop: 0,
      scrollHeight: 2480,
      parentElement: null as unknown
    };
    const viewArea = {
      overflowY: "visible",
      parentElement: scroller
    };
    const thread = {
      overflowY: "visible",
      parentElement: viewArea,
      scrollIntoViewCalls: 0,
      scrollIntoView() { this.scrollIntoViewCalls += 1; }
    };
    globalThis.getComputedStyle = ((el: unknown) => ({
      overflowY: (el as { overflowY?: string })?.overflowY ?? "visible"
    })) as typeof globalThis.getComputedStyle;

    assert.equal(findConversationScrollContainer(thread as unknown as HTMLElement), scroller as unknown as HTMLElement);
    assert.equal(applyConversationScrollPosition(thread as unknown as HTMLElement, { toBottom: true }), true);
    assert.equal(scroller.scrollTop, 2480);
    assert.equal(thread.scrollIntoViewCalls, 0);

    assert.equal(applyConversationScrollPosition(thread as unknown as HTMLElement, { toBottom: false }), true);
    assert.equal(scroller.scrollTop, 0);

    // Fallback to scrollIntoView when no scrollable ancestor is present
    viewArea.parentElement = null;
    assert.equal(applyConversationScrollPosition(thread as unknown as HTMLElement, { toBottom: true }), false);
    assert.equal(thread.scrollIntoViewCalls, 1);
  } finally {
    globalThis.getComputedStyle = originalGetComputedStyle;
  }
});
