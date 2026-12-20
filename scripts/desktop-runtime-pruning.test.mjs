import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { parse } from "yaml";
import { getConfig } from "app-builder-lib/out/util/config/config.js";
import { FileMatcher, getFileMatchers, getMainFileMatchers, getNodeModuleFileMatcher } from "app-builder-lib/out/fileMatcher.js";
import { Platform } from "app-builder-lib";
import { isPackagerExcludedNodeModulesEntry } from "./desktop/prepare-wsl-host-payload.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));

for (const name of ["electron-builder.yml", "electron-builder.stable.yml"]) {
  test(`${name} preserves executable YAML document modules and prunes non-runtime/cross-OS bloat`, async t => {
    const temp = await fs.mkdtemp(path.join(os.tmpdir(), "opl-runtime-pruning-"));
    t.after(() => fs.rm(temp, { recursive: true, force: true }));
    const config = parse(await fs.readFile(path.join(root, name), "utf8"));
    const filter = new FileMatcher(root, temp, value => value,
      ["**/*", ...config.files.filter(pattern => pattern.startsWith("!node_modules/"))]).createFilter();
    await fs.cp(path.join(root, "node_modules/yaml"), path.join(temp, "yaml"), {
      recursive: true, dereference: true,
      filter: async source => filter(source, await fs.stat(source))
    });
    const require = createRequire(path.join(temp, "package.json"));
    const yaml = require("./yaml/dist/index.js");
    assert.deepEqual(yaml.parse("plugins:\n  - codex\n"), { plugins: ["codex"] });

    for (const relative of [
      "node_modules/yaml/docs/guide.md",
      "node_modules/@example/plugin/tests/test.js",
      "node_modules/openai/index.d.mts",
      "node_modules/openai/index.d.cts",
      "node_modules/node-pty/prebuilds/win32-x64/conpty.pdb",
      "node_modules/node-pty/prebuilds/win32-x64/conpty.lib",
      "node_modules/node-pty/src/unix/pty.cc",
      "node_modules/cytoscape-fcose/demo/demo.gif",
      "node_modules/mermaid/dist/mermaid.js",
      "node_modules/pdfjs-dist/legacy/build/pdf.mjs",
      "node_modules/simple-icons/index.mjs",
    ]) {
      assert.equal(filter(path.join(root, relative), { isDirectory: () => false }), false, `${name} should prune ${relative}`);
    }
    // Non-declaration .cts runtime files and package manifests must remain intact
    assert.equal(
      filter(path.join(root, "node_modules/openai/src/internal/auth/x509-transport-state.cts"), { isDirectory: () => false }),
      true
    );
    assert.equal(
      filter(path.join(root, "node_modules/mermaid/package.json"), { isDirectory: () => false }),
      true
    );

    const macFilter = new FileMatcher(root, temp, value => value, [
      "**/*",
      ...(config.mac?.files ?? []),
    ]).createFilter();
    assert.equal(macFilter(path.join(root, "node_modules/node-pty/prebuilds/win32-x64/conpty.node"), { isDirectory: () => false }), false);
    assert.equal(macFilter(path.join(root, "node_modules/node-pty/prebuilds/darwin-arm64/pty.node"), { isDirectory: () => false }), true);
    for (const pruned of [
      "node_modules/pnpm/pnpm",
      "node_modules/pnpm/pn",
      "node_modules/pnpm/pnpx",
      "node_modules/pnpm/pnx",
      "node_modules/pnpm/pnpm.cmd",
      "node_modules/@deepseek-ai/dsh-experimental-inspector/lib/devtools/entrypoints/lighthouse_worker/lighthouse_worker.js",
      "node_modules/es-toolkit/dist/index.js",
      "node_modules/react-dom/cjs/react-dom.production.js",
      "node_modules/@roamhq/wrtc-darwin-arm64/wrtc.node",
      "node_modules/@mermaid-js/parser/dist/index.js",
    ]) {
      assert.equal(macFilter(path.join(root, pruned), { isDirectory: () => false }), false, `${name} mac must prune ${pruned}`);
    }
    for (const kept of [
      "node_modules/pnpm/bin/pnpm.mjs",
      "node_modules/pnpm/native-binary.mjs",
      "node_modules/@pnpm/exe.darwin-arm64/pnpm",
      "node_modules/@img/sharp-libvips-darwin-arm64/lib/libvips-cpp.8.17.3.dylib",
      "node_modules/@deepseek-ai/dsh-client-ui-sidebar-documentpreview/lib/client.pdf.js",
    ]) {
      assert.equal(macFilter(path.join(root, kept), { isDirectory: () => false }), true, `${name} mac must keep ${kept}`);
    }

    const builderCfg = await getConfig(root, path.join(root, name), null);
    assert.deepEqual(builderCfg.electronLanguages, ["en", "zh-CN", "zh-TW"], `${name} must trim unused Chromium locales`);
    for (const plat of [Platform.MAC, Platform.WINDOWS, Platform.LINUX]) {
      const platKey = plat.buildConfigurationKey;
      const packagerInfo = {
        info: {
          projectDir: root,
          buildResourcesDir: path.join(root, "assets"),
          config: builderCfg,
          debugLogger: { isEnabled: false }
        }
      };
      const mainMatchers = getMainFileMatchers(
        root,
        temp,
        value => value,
        builderCfg[platKey],
        packagerInfo,
        path.join(root, "out"),
        false
      );
      const mainFilter = mainMatchers[0].createFilter();
      assert.equal(mainMatchers[0].patterns.includes("**/*"), false, `${name} [${platKey}] must not fall back to **/*`);
      assert.equal(mainFilter(path.join(root, "resources/opl-wsl-host/manifest.json"), { isDirectory: () => false }), false, `${name} [${platKey}] must exclude resources/opl-wsl-host`);
      assert.equal(mainFilter(path.join(root, "tests/desktop/stable-build-plan.test.mjs"), { isDirectory: () => false }), false, `${name} [${platKey}] must exclude tests/`);
      assert.equal(mainFilter(path.join(root, "docs/README.md"), { isDirectory: () => false }), false, `${name} [${platKey}] must exclude docs/`);
      assert.equal(mainFilter(path.join(root, "dist/desktop/index.html"), { isDirectory: () => false }), true, `${name} [${platKey}] must include dist/desktop`);
      assert.equal(mainFilter(path.join(root, "desktop/main.mjs"), { isDirectory: () => false }), true, `${name} [${platKey}] must include desktop/`);
      assert.equal(mainFilter(path.join(root, "package.json"), { isDirectory: () => false }), true, `${name} [${platKey}] must include package.json`);
      const nmFilter = getNodeModuleFileMatcher(root, temp, value => value, builderCfg[platKey], packagerInfo.info).createFilter();
      assert.equal(nmFilter(path.join(root, "node_modules/mermaid/dist/mermaid.js"), { isDirectory: () => false }), false, `${name} [${platKey}] nm must prune mermaid/dist`);
      assert.equal(nmFilter(path.join(root, "node_modules/zod/package.json"), { isDirectory: () => false }), true, `${name} [${platKey}] nm must keep zod`);
    }
  });
}

test("WSL host node_modules pruning keeps nested runtime dirs like yaml/dist/doc while pruning top-level non-runtime dirs", () => {
  for (const kept of [
    "node_modules/yaml/dist/doc/directives.js",
    "node_modules/yaml/browser/dist/doc/directives.js",
    "node_modules/@deepseek-ai/dsh-agent-preset/skills/dsh-doc/templates/mcp/docs/index.md",
    "node_modules/@iconify/utils/lib/emoji/test/find.mjs"
  ]) {
    assert.equal(isPackagerExcludedNodeModulesEntry(kept), false, `must keep runtime path: ${kept}`);
  }
  for (const pruned of [
    "node_modules/undici/docs/index.md",
    "node_modules/foo/tests/unit.js",
    "node_modules/a/node_modules/b/examples/demo.js",
    "node_modules/mermaid/dist/mermaid.js",
    "node_modules/foo/lib/index.d.ts",
    "node_modules/foo/lib/index.js.map",
    "node_modules/pnpm/pnpm",
    "node_modules/pnpm/pn",
    "node_modules/pnpm/pnpx",
    "node_modules/pnpm/pnx",
    "node_modules/@deepseek-ai/dsh-experimental-inspector/lib/index.js",
    "node_modules/es-toolkit/dist/index.js",
    "node_modules/react-dom/index.js",
    "node_modules/@roamhq/wrtc-linux-x64/wrtc.node",
    "node_modules/@mermaid-js/parser/dist/index.js",
  ]) {
    assert.equal(isPackagerExcludedNodeModulesEntry(pruned), true, `must prune non-runtime path: ${pruned}`);
  }
  for (const kept of [
    "node_modules/pnpm/bin/pnpm.mjs",
    "node_modules/@pnpm/exe.linux-x64/pnpm",
  ]) {
    assert.equal(isPackagerExcludedNodeModulesEntry(kept), false, `must keep runtime path: ${kept}`);
  }
});

test("electron-builder.stable.yml keeps Windows Electron thin inside app.asar while preserving macOS/Linux unpacked hosts", async t => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), "opl-win-asar-pruning-"));
  t.after(() => fs.rm(temp, { recursive: true, force: true }));
  const builderCfg = await getConfig(root, path.join(root, "electron-builder.stable.yml"), null);
  const packagerInfo = {
    info: {
      projectDir: root,
      buildResourcesDir: path.join(root, "assets"),
      config: builderCfg,
      debugLogger: { isEnabled: false }
    }
  };
  const winOpts = builderCfg.win;
  assert.equal(winOpts.asar.smartUnpack, false);
  const winUnpackMatchers = getFileMatchers(builderCfg, "asarUnpack", temp, {
    defaultSrc: root,
    globalOutDir: path.join(root, "out"),
    customBuildOptions: winOpts,
    macroExpander: v => v
  });
  assert.ok(winUnpackMatchers && winUnpackMatchers.length > 0);
  const winUnpackFilter = winUnpackMatchers[0].createFilter();
  assert.equal(winUnpackFilter(path.join(root, "node_modules/zod/package.json"), { isDirectory: () => false }), false);
  assert.equal(winUnpackFilter(path.join(root, "desktop/main.mjs"), { isDirectory: () => false }), false);

  const winNmFilter = getNodeModuleFileMatcher(root, temp, v => v, winOpts, packagerInfo.info).createFilter();
  assert.equal(winNmFilter(path.join(root, "node_modules/pnpm/dist/pnpm.cjs"), { isDirectory: () => false }), false);
  assert.equal(winNmFilter(path.join(root, "node_modules/@pnpm/exe/package.json"), { isDirectory: () => false }), false);
  assert.equal(winNmFilter(path.join(root, "node_modules/electron-updater/package.json"), { isDirectory: () => false }), true);
  assert.equal(winNmFilter(path.join(root, "node_modules/semver/package.json"), { isDirectory: () => false }), true);
  assert.equal(winNmFilter(path.join(root, "node_modules/zod/package.json"), { isDirectory: () => false }), true);
  assert.equal(winNmFilter(path.join(root, "node_modules/@gaofeng21cn/opl-framework-bridge/package.json"), { isDirectory: () => false }), true);

  for (const plat of [Platform.MAC, Platform.LINUX]) {
    const platOpts = builderCfg[plat.buildConfigurationKey];
    const platUnpackMatchers = getFileMatchers(builderCfg, "asarUnpack", temp, {
      defaultSrc: root,
      globalOutDir: path.join(root, "out"),
      customBuildOptions: platOpts,
      macroExpander: v => v
    });
    const platUnpackFilter = platUnpackMatchers[0].createFilter();
    assert.equal(platUnpackFilter(path.join(root, "node_modules/zod/package.json"), { isDirectory: () => false }), true);
  }
});
