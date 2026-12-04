import { OplHostCore } from "./service.mjs";
import { OplExecutionRouter } from "./execution-router.mjs";

export { OplHostCore, OplExecutionRouter };

export const name = "opl-host-core";
export const inject = ["oplStudioHostOptions", "oplCodexNative", "oplFrameworkBridge", "oplMcpApps"];

export function apply(ctx) {
  const core = new OplHostCore({
    ...ctx.oplStudioHostOptions,
    codex: ctx.oplCodexNative,
    agy: ctx.get("oplAgyNative") ?? null,
    framework: ctx.oplFrameworkBridge,
    mcpApps: ctx.oplMcpApps,
    managedByDsh: true
  });
  ctx.provide("oplHostCore", core);
  ctx.inject(["oplAgyNative"], (sub) => {
    core.setAgy(sub.oplAgyNative);
    sub.effect(() => () => {
      if (core.agy === sub.oplAgyNative) core.setAgy(null);
    }, "opl-host-core: detach agy");
  });
}
