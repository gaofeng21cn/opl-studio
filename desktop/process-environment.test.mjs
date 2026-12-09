import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { resolveDesktopRuntimeEnvironment } from "./process-environment.mjs";

test("Finder launches resolve existing Codex and OPL executables outside the system PATH", () => {
  const homeDir = "/Users/opl";
  const codex = path.join(homeDir, ".local", "bin", "codex");
  const opl = "/opt/homebrew/bin/opl";
  const resolved = resolveDesktopRuntimeEnvironment({
    env: { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", PRESERVED: "yes" },
    homeDir,
    readDirectory: () => [],
    executable: (candidate) => candidate === codex || candidate === opl
  });

  assert.equal(resolved.OPL_CODEX_BIN, codex);
  assert.equal(resolved.OPL_APP_OPL_BIN, opl);
  assert.equal(resolved.PRESERVED, "yes");
  assert.ok(resolved.PATH.split(path.delimiter).includes(path.join(homeDir, ".local", "bin")));
  assert.ok(resolved.PATH.split(path.delimiter).includes("/opt/homebrew/bin"));
});

test("Finder launches resolve a Codex CLI installed under the npm global prefix", () => {
  const homeDir = "/Users/opl";
  // `npm install -g` with prefix=~/.npm-global puts the launcher here. Without
  // this directory the transport falls back to the bare name "codex" and a
  // Finder-launched App fails with `spawn codex ENOENT`.
  const codex = path.join(homeDir, ".npm-global", "bin", "codex");
  const resolved = resolveDesktopRuntimeEnvironment({
    env: { PATH: "/usr/bin:/bin:/usr/sbin:/sbin" },
    homeDir,
    readDirectory: () => [],
    executable: (candidate) => candidate === codex
  });

  assert.equal(resolved.OPL_CODEX_BIN, codex);
  assert.equal(resolved.OPL_CODEX_PLUGIN_BIN, codex);
  assert.ok(resolved.PATH.split(path.delimiter).includes(path.join(homeDir, ".npm-global", "bin")));
});

test("desktop runtime resolution preserves explicit executable overrides", () => {
  const resolved = resolveDesktopRuntimeEnvironment({
    env: {
      PATH: "/usr/bin",
      OPL_CODEX_BIN: "/managed/codex",
      OPL_APP_OPL_BIN: "/managed/opl"
    },
    homeDir: "/Users/opl",
    readDirectory: () => [],
    executable: () => true
  });

  assert.equal(resolved.OPL_CODEX_BIN, "/managed/codex");
  assert.equal(resolved.OPL_CODEX_PLUGIN_BIN, "/managed/codex");
  assert.equal(resolved.OPL_APP_OPL_BIN, "/managed/opl");
});
test("Aion standalone Codex remains discoverable with the same custom CODEX_HOME", () => {
  const codexHome = "/Users/opl/custom-codex";
  const binary = path.join(codexHome, "packages", "standalone", "current", "codex");
  const env = resolveDesktopRuntimeEnvironment({ env: { PATH: "/usr/bin", CODEX_HOME: codexHome }, homeDir: "/Users/opl", readDirectory: () => [], executable: candidate => candidate === binary });
  assert.equal(env.OPL_CODEX_BIN, binary);
  assert.equal(env.OPL_CODEX_PLUGIN_BIN, binary);
  assert.equal(env.CODEX_HOME, codexHome);
});

test("desktop launches preserve mixed-case Path entries on canonical PATH", () => {
  const sysDir = path.join(path.sep, "win", "System32");
  const extraDir = path.join(path.sep, "win", "root");
  const resolved = resolveDesktopRuntimeEnvironment({
    env: { Path: `${sysDir}${path.delimiter}${extraDir}` },
    homeDir: path.join(path.sep, "Users", "gaofe"),
    readDirectory: () => [],
    executable: () => false
  });
  assert.equal(resolved.Path, undefined);
  assert.ok(resolved.PATH.split(path.delimiter).includes(sysDir));
});

test("Finder launches prefer the Homebrew Framework OPL over an older Node-version shim", () => {
  const homeDir = "/Users/opl";
  const homebrewOpl = "/opt/homebrew/bin/opl";
  const nodeVersionOpl = path.join(homeDir, ".nvm", "versions", "node", "v22.16.0", "bin", "opl");
  const resolved = resolveDesktopRuntimeEnvironment({
    env: { PATH: "/usr/bin:/bin:/usr/sbin:/sbin" },
    homeDir,
    readDirectory: () => [{ name: "v22.16.0", isDirectory: () => true }],
    executable: (candidate) => candidate === homebrewOpl || candidate === nodeVersionOpl
  });

  assert.equal(resolved.OPL_APP_OPL_BIN, homebrewOpl);
});

test("Finder launches resolve Framework-managed Codex and OPL toolchain Node", () => {
  const homeDir = "/Users/opl";
  const managedCodex = path.join(homeDir, "Library", "Application Support", "OPL", "runtime", "current", "bin", "codex");
  const managedNode = path.join(homeDir, ".opl", "toolchain", "node-v22.21.1-darwin-arm64", "bin", "node");
  const managedOpl = path.join(homeDir, ".opl", "toolchain", "node-v22.21.1-darwin-arm64", "bin", "opl");
  const resolved = resolveDesktopRuntimeEnvironment({
    env: { PATH: "/usr/bin:/bin:/usr/sbin:/sbin" },
    homeDir,
    readDirectory: (directory) => directory.endsWith(path.join(".opl", "toolchain"))
      ? [{ name: "node-v22.21.1-darwin-arm64", isDirectory: () => true }]
      : [],
    executable: (candidate) => [managedCodex, managedNode, managedOpl].includes(candidate)
  });

  assert.equal(resolved.OPL_CODEX_BIN, managedCodex);
  assert.equal(resolved.OPL_APP_OPL_BIN, managedOpl);
  assert.ok(resolved.PATH.split(path.delimiter).includes(path.dirname(managedCodex)));
  assert.ok(resolved.PATH.split(path.delimiter).includes(path.dirname(managedNode)));
});

test("Finder launches resolve an already installed Studio Full runtime", () => {
  const homeDir = "/Users/opl";
  const studioOpl = path.join(homeDir, "Library", "Application Support", "opl-studio", "runtime", "current", "bin", "opl");
  const resolved = resolveDesktopRuntimeEnvironment({
    env: { PATH: "/usr/bin:/bin:/usr/sbin:/sbin" },
    homeDir,
    readDirectory: () => [],
    executable: (candidate) => candidate === studioOpl
  });

  assert.equal(resolved.OPL_APP_OPL_BIN, studioOpl);
  assert.ok(resolved.PATH.split(path.delimiter).includes(path.dirname(studioOpl)));
});

test("packaged Studio Full resolves only its bundled OPL runtime, never a bundled Codex", () => {
  const resourcesPath = "/Applications/One Person Lab Preview.app/Contents/Resources";
  const bundledOpl = path.join(resourcesPath, "opl-studio-full-runtime", "runtime", "current", "bin", "opl");
  const bundledCodex = path.join(resourcesPath, "opl-studio-full-runtime", "runtime", "current", "bin", "codex");
  const resolved = resolveDesktopRuntimeEnvironment({
    env: { PATH: "/usr/bin:/bin" },
    homeDir: "/Users/opl",
    resourcesPath,
    readDirectory: () => [],
    executable: (candidate) => candidate === bundledOpl || candidate === bundledCodex
  });

  assert.equal(resolved.OPL_APP_OPL_BIN, bundledOpl);
  assert.equal(resolved.OPL_CODEX_BIN, undefined);
  assert.equal(resolved.PATH.includes(path.dirname(bundledOpl)), false);
});

test("explicit OPL executable overrides a packaged Studio Full runtime", () => {
  const resolved = resolveDesktopRuntimeEnvironment({
    env: {
      PATH: "/usr/bin",
      OPL_APP_OPL_BIN: "/managed/opl"
    },
    homeDir: "/Users/opl",
    resourcesPath: "/Applications/One Person Lab Preview.app/Contents/Resources",
    readDirectory: () => [],
    executable: () => true
  });

  assert.equal(resolved.OPL_APP_OPL_BIN, "/managed/opl");
});

test("Framework managed Codex supersedes an App bundle seed after activation", () => {
  const seed = "/Applications/One Person Lab.app/Contents/Resources/opl-studio-full-runtime/runtime/current/bin/codex";
  const managed = "/Users/opl/Library/Application Support/OPL/runtime/current/bin/codex";
  const resolved = resolveDesktopRuntimeEnvironment({
    env: { PATH: "/usr/bin", OPL_CODEX_BIN: seed, OPL_CODEX_RUNTIME_SOURCE: "opl_bundle_seed" },
    resourcesPath: "/Applications/One Person Lab.app/Contents/Resources",
    homeDir: "/Users/opl", activatedCodexPath: managed,
    readDirectory: () => [], executable: candidate => candidate === managed || candidate === seed
  });
  assert.equal(resolved.OPL_CODEX_BIN, managed);
  assert.equal(resolved.OPL_CODEX_RUNTIME_SOURCE, "opl_managed_current");
});

test("explicit external Codex remains authoritative over Framework activation", () => {
  const resolved = resolveDesktopRuntimeEnvironment({
    env: { PATH: "/usr/bin", OPL_CODEX_BIN: "/Users/opl/bin/codex" },
    homeDir: "/Users/opl", activatedCodexPath: "/managed/codex",
    readDirectory: () => [], executable: () => true
  });
  assert.equal(resolved.OPL_CODEX_BIN, "/Users/opl/bin/codex");
});
