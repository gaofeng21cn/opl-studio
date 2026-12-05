import { OplAgyNative } from "./service.mjs";
export { OplAgyNative };
export { runEmbeddedGeminiTurn } from "./embedded-gemini-harness.mjs";

export const name = "opl-agy-native";
export const inject = {
  required: ["oplStudioHostOptions", "oplDshToolMcp"],
  optional: ["oplFrameworkBridge"]
};

export function apply(ctx) {
  const service = new OplAgyNative({
    ...ctx.oplStudioHostOptions,
    dshToolMcp: ctx.oplDshToolMcp,
    framework: ctx.oplFrameworkBridge
  });
  ctx.provide("oplAgyNative", service);
  ctx.effect(() => () => service.close(), "opl-agy-native: agy runtime lifecycle");
}
