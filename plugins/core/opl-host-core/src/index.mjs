import { OplHostCore } from "./service.mjs";
import { OplExecutionRouter } from "./execution-router.mjs";

export { OplHostCore, OplExecutionRouter };

export const name = "opl-host-core";
export const inject = {
  required: ["oplStudioHostOptions", "oplCodexNative", "oplFrameworkBridge", "oplMcpApps"],
  optional: ["oplAgyNative"]
};

export function apply(ctx) {
  ctx.provide("oplHostCore", new OplHostCore({
    ...ctx.oplStudioHostOptions,
    codex: ctx.oplCodexNative,
    agy: ctx.oplAgyNative,
    framework: ctx.oplFrameworkBridge,
    mcpApps: ctx.oplMcpApps,
    managedByDsh: true
  }));
}
