import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  SHELL_FINGERPRINT_SCHEMA,
  computeDesktopShellFingerprint,
  isValidShellFingerprint
} from "./shell-fingerprint.mjs";

function createSyntheticStudioFixture(root) {
  const files = {
    "package.json": JSON.stringify({
      name: "opl-studio",
      version: "0.1.19",
      type: "module",
      main: "desktop/main.mjs",
      engines: { node: "^24.22.3" },
      dependencies: {
        "@deepseek-ai/dsh": "0.2.3-alpha.3",
        "@gaofeng21cn/opl-studio-client": "file:plugins/core/opl-studio-client",
        "@gaofeng21cn/opl-host-core": "file:plugins/core/opl-host-core",
        "dsh-superagent": "file:plugins/extensions/opl-superagent-engine",
        "electron-updater": "6.8.11"
      },
      optionalDependencies: {
        "@deepseek-ai/dsh-cua-macos": "0.2.3-alpha.3"
      },
      devDependencies: {
        electron: "45.2.3",
        "electron-builder": "26.18.0",
        vite: "6.4.6",
        "happy-dom": "21.0.4"
      }
    }, null, 2),
    "package-lock.json": JSON.stringify({
      lockfileVersion: 3,
      packages: {
        "": { name: "opl-studio", version: "0.1.19" },
        "plugins/core/opl-studio-client": { version: "0.4.1" },
        "node_modules/@gaofeng21cn/opl-studio-client": { resolved: "plugins/core/opl-studio-client", link: true },
        "node_modules/@deepseek-ai/dsh": { version: "0.2.3-alpha.3", integrity: "digest-dsh" },
        "node_modules/electron": { version: "45.2.3", integrity: "digest-electron" }
      }
    }, null, 2),
    "desktop/main.mjs": "export const boot = 1;\n",
    "desktop/main.test.mjs": "export const ignoredTest = 1;\n",
    "src/main.tsx": "export const shell = true;\n",
    "packages/host-kit/index.mjs": "export const kit = true;\n",
    "plugins/core/opl-studio-client/package.json": JSON.stringify({
      name: "@gaofeng21cn/opl-studio-client",
      version: "0.4.1"
    }),
    "plugins/core/opl-studio-client/src/App.tsx": "export const ui = 'v1';\n",
    "plugins/core/opl-host-core/package.json": JSON.stringify({
      name: "@gaofeng21cn/opl-host-core",
      version: "0.2.0"
    }),
    "plugins/extensions/opl-superagent-engine/package.json": JSON.stringify({
      name: "dsh-superagent",
      version: "0.1.0"
    }),
    "plugins/extensions/opl-superagent-engine/src/index.mjs": "export const engine = 1;\n",
    "electron-builder.stable.yml": "appId: cn.onepersonlab.opl\n"
  };
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(root, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, "utf8");
  }
}

test("shell fingerprint stays invariant across DSH plugin source edits and Track 2 composition rewrites", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "opl-shell-fp-"));
  try {
    createSyntheticStudioFixture(root);
    const baseline = computeDesktopShellFingerprint({ studioRoot: root });
    assert.equal(baseline.schema, SHELL_FINGERPRINT_SCHEMA);
    assert.equal(isValidShellFingerprint(baseline.fingerprint), true);
    assert.deepEqual(baseline.excludedPlugins, [
      "@gaofeng21cn/opl-host-core",
      "@gaofeng21cn/opl-studio-client"
    ]);

    fs.writeFileSync(path.join(root, "plugins/core/opl-studio-client/src/App.tsx"), "export const ui = 'v2-redesigned';\n");
    fs.writeFileSync(path.join(root, "plugins/core/opl-studio-client/package.json"), JSON.stringify({
      name: "@gaofeng21cn/opl-studio-client",
      version: "0.5.0"
    }));
    assert.equal(computeDesktopShellFingerprint({ studioRoot: root }).fingerprint, baseline.fingerprint);

    const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
    pkg.dependencies["@gaofeng21cn/opl-studio-client"] = "0.5.0";
    pkg.dependencies["@gaofeng21cn/opl-host-core"] = "0.2.4";
    fs.writeFileSync(path.join(root, "package.json"), JSON.stringify(pkg, null, 2));
    const lock = JSON.parse(fs.readFileSync(path.join(root, "package-lock.json"), "utf8"));
    lock.packages["node_modules/@gaofeng21cn/opl-studio-client"] = {
      version: "0.5.0",
      integrity: "digest-reg"
    };
    fs.writeFileSync(path.join(root, "package-lock.json"), JSON.stringify(lock, null, 2));
    assert.equal(computeDesktopShellFingerprint({ studioRoot: root }).fingerprint, baseline.fingerprint);

    fs.writeFileSync(path.join(root, "desktop/main.test.mjs"), "export const ignoredTest = 2;\n");
    assert.equal(computeDesktopShellFingerprint({ studioRoot: root }).fingerprint, baseline.fingerprint);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("shell fingerprint changes immediately when Electron, DSH cohort, or desktop carrier code changes", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "opl-shell-fp-change-"));
  try {
    createSyntheticStudioFixture(root);
    const baseline = computeDesktopShellFingerprint({ studioRoot: root }).fingerprint;

    fs.writeFileSync(path.join(root, "desktop/main.mjs"), "export const boot = 2;\n");
    const afterDesktopEdit = computeDesktopShellFingerprint({ studioRoot: root }).fingerprint;
    assert.notEqual(afterDesktopEdit, baseline);

    const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
    pkg.devDependencies.electron = "45.3.0";
    fs.writeFileSync(path.join(root, "package.json"), JSON.stringify(pkg, null, 2));
    const afterElectronBump = computeDesktopShellFingerprint({ studioRoot: root }).fingerprint;
    assert.notEqual(afterElectronBump, afterDesktopEdit);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
