import { OplFrameworkBridge } from "./service.mjs";

export { OplFrameworkBridge, createOplPassthrough } from "./service.mjs";
export {
  OpldClient,
  OpldRpcError,
  computeJitteredReconnectDelayMs,
  resolveOplStatePaths,
  rotateLogFileIfNeeded,
} from "./opld-client.mjs";

export const name = "opl-framework-bridge";
export const inject = ["oplStudioHostOptions", "oplCodexNative"];

export function apply(ctx) {
  const service = new OplFrameworkBridge({
    ...ctx.oplStudioHostOptions,
    codex: ctx.oplCodexNative,
  });
  ctx.provide("oplFrameworkBridge", service);
  ctx.effect(() => () => service.close(), "opl-framework-bridge: provider lifecycle");
}
