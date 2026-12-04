import { OplAgyNative } from "./service.mjs";
export { OplAgyNative };

export const name = "opl-agy-native";
export const inject = ["oplStudioHostOptions", "oplDshToolMcp"];

export function apply(ctx) {
  const service = new OplAgyNative({
    ...ctx.oplStudioHostOptions,
    dshToolMcp: ctx.oplDshToolMcp
  });
  ctx.provide("oplAgyNative", service);
  ctx.effect(() => () => service.close(), "opl-agy-native: agy runtime lifecycle");
}
