import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { parse } from "yaml";
import { FileMatcher } from "app-builder-lib/out/fileMatcher.js";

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
  });
}
