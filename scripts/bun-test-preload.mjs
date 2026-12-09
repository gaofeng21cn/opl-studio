import { plugin } from "bun";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const CLIENT_VENDOR_BY_PACKAGE = {
  "dsh-client-ui-primitives": path.join(root, "vendor/deepseek-harness/packages/client/ui-primitives/src/client/index.ts"),
  "dsh-client-ui-slots": path.join(root, "vendor/deepseek-harness/packages/client/ui-slots/src/client/index.ts"),
  "dsh-client-ui-dockkit": path.join(root, "vendor/deepseek-harness/packages/client/ui-dockkit/src/client/index.ts"),
};

const SPECIFIER_TARGETS = Object.fromEntries(
  Object.entries(CLIENT_VENDOR_BY_PACKAGE).flatMap(([pkg, target]) => [
    [`@deepseek-ai/${pkg}`, target],
    [`@deepseek-ai/${pkg}/client`, target],
  ])
);

const BUNDLE_PATTERN = /\/@deepseek-ai\/(dsh-client-ui-(?:primitives|slots|dockkit))\/lib\/client\.js$/;

plugin({
  name: "opl-studio-dsh-client-vendor",
  setup(build) {
    build.onResolve({ filter: /^@deepseek-ai\/dsh-client-ui-(?:primitives|slots|dockkit)(?:\/client)?$/ }, (args) => {
      const target = SPECIFIER_TARGETS[args.path];
      return target ? { path: target } : undefined;
    });
    build.onLoad({ filter: BUNDLE_PATTERN }, (args) => {
      const match = args.path.match(BUNDLE_PATTERN);
      const target = match ? CLIENT_VENDOR_BY_PACKAGE[match[1]] : undefined;
      if (!target) return undefined;
      return {
        contents: `export * from ${JSON.stringify(target)};`,
        loader: "ts",
      };
    });
  },
});

if (typeof globalThis.requestAnimationFrame !== "function") {
  globalThis.requestAnimationFrame = (callback) => {
    const handle = setTimeout(() => callback(Date.now()), 16);
    handle.unref?.();
    return handle;
  };
}
if (typeof globalThis.cancelAnimationFrame !== "function") {
  globalThis.cancelAnimationFrame = (handle) => clearTimeout(handle);
}
