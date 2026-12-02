export { AppearanceRow } from "../../vendor/deepseek-harness/packages/client/ui-theme/src/client/AppearanceRow";
export { FontSizeRow } from "../../vendor/deepseek-harness/packages/client/ui-theme/src/client/FontSizeRow";
export { installIconSprite } from "../../vendor/deepseek-harness/packages/client/ui-theme/src/client/icon-sprite.ts";

const HAIRLINE_WIDTH = "--dsh-hairline-width";

/**
 * Publish the current document's DPR-aware stroke width without importing CSS assets
 * so Node/Bun test harnesses can evaluate dsh-theme without a Vite CSS loader.
 */
export function installThemeStyles(ctx) {
  if (typeof document === "undefined") return;
  const view = document.defaultView;
  if (view === null) return;
  ctx.effect(() => {
    const root = document.documentElement;
    const previousWidth = root.style.getPropertyValue(HAIRLINE_WIDTH);
    const previousPriority = root.style.getPropertyPriority(HAIRLINE_WIDTH);
    const matchMedia = typeof view.matchMedia === "function" ? view.matchMedia.bind(view) : undefined;
    let resolution;
    const updateStroke = () => {
      const dpr = view.devicePixelRatio || 1;
      const width = Math.max(1, Math.floor(0.5 * dpr)) / dpr;
      root.style.setProperty(HAIRLINE_WIDTH, `${width}px`);
      resolution?.removeEventListener("change", updateStroke);
      resolution = matchMedia?.(`(resolution: ${dpr}dppx)`);
      resolution?.addEventListener("change", updateStroke);
    };
    updateStroke();
    return () => {
      resolution?.removeEventListener("change", updateStroke);
      if (previousWidth === "") root.style.removeProperty(HAIRLINE_WIDTH);
      else root.style.setProperty(HAIRLINE_WIDTH, previousWidth, previousPriority);
    };
  }, "ui-theme: DPR-aware hairline width");
}
