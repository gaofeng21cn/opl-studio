import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { OplCodexNative } from "../../plugins/core/opl-codex-native/src/service.mjs";
import { sharedAppsMcpArgs } from "../../plugins/core/opl-codex-native/src/shared-apps-mcp.mjs";
import { CodexAppServerTransport } from "../../plugins/core/opl-codex-native/src/app-server-transport.mjs";

const shellQuote = value => `'${String(value).replace(/'/g, "'\\''")}'`;

async function writeFakeCodexWrapper(commandPath, scriptPath, scriptBody) {
  await writeFile(scriptPath, scriptBody);
  await writeFile(
    commandPath,
    `#!/bin/sh\nexec ${shellQuote(process.execPath)} ${shellQuote(scriptPath)} "$@"\n`,
    { mode: 0o755 }
  );
}

test("a running native Host finds a new managed Codex for the catalog and app server", { skip: process.platform === "win32" }, async t => {
  const home = await mkdtemp(path.join(await realpath(os.tmpdir()), "studio-managed-codex-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const fixture = new URL("./fixtures/fake-app-server.mjs", import.meta.url).href;
  for (const custom of [false, true]) {
    const root = custom ? path.join(home, "custom") : path.join(home, "Library", "Application Support", "OPL", "runtime");
    const runtimeBin = path.join(root, "current", "bin");
    const pathBin = path.join(root, "external");
    const stateDir = path.join(root, "state");
    const log = path.join(root, "calls.jsonl");
    const env = { HOME: home, PATH: pathBin, OPL_STATE_DIR: stateDir, ...(custom ? { OPL_RUNTIME_ROOT: root } : {}) };
    const host = new OplCodexNative({ env, stateDir, workspaceRoot: home, channelBindingFile: path.join(home, "bindings.json") });
    try {
      await host.start();
      assert.equal(host.capabilities().available, false);
      // Managed-First: external PATH acts as cold-boot fallback until managed current/bin is installed,
      // after which managed current/bin takes priority; toggling engine_source="external" switches back cleanly.
      for (const directory of [pathBin, runtimeBin]) {
        await mkdir(directory, { recursive: true });
        const codexPath = path.join(directory, "codex");
        await writeFakeCodexWrapper(codexPath, path.join(directory, "codex.cjs"), `const { appendFileSync } = require("node:fs");
const mode = process.argv[2];
appendFileSync(${JSON.stringify(log)}, JSON.stringify([${JSON.stringify(codexPath)}, mode]) + "\\n");
if (mode === "mcp") process.stdout.write("[]");
else if (mode === "app-server") import(${JSON.stringify(fixture)});
`);
        await host.start();
        assert.equal(host.capabilities().available, true);
        assert.deepEqual((await readFile(log, "utf8")).trim().split("\n").slice(-2).map(line => JSON.parse(line)), [
          [codexPath, "mcp"], [codexPath, "app-server"],
        ]);
        await host.transport.stop();
      }
      await mkdir(stateDir, { recursive: true });
      await writeFile(path.join(stateDir, "engine-preferences.json"), JSON.stringify({
        schema: "opl_engine_preferences.v1",
        engine_source: "external",
        auto_update_engines: false
      }));
      await host.start();
      assert.equal(host.capabilities().available, true);
      const externalCodexPath = path.join(pathBin, "codex");
      assert.deepEqual((await readFile(log, "utf8")).trim().split("\n").slice(-2).map(line => JSON.parse(line)), [
        [externalCodexPath, "mcp"], [externalCodexPath, "app-server"],
      ]);
      await host.transport.stop();
    } finally {
      await host.close();
    }
  }
});

test("uses scoped Codex overrides for clean workbenches and honors user MCP transports", { skip: process.platform === "win32" }, async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "studio-catalog-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const command = path.join(dir, "codex");
  await writeFakeCodexWrapper(
    command,
    path.join(dir, "codex.cjs"),
    `if (JSON.stringify(process.argv.slice(2)) !== JSON.stringify(["mcp","list","--json"])) process.exit(2);\nprocess.stdout.write(process.env.TEST_CATALOG);`
  );
  const configured = { name: "opl-apps", enabled: true, transport: {
    type: "stdio", command: "/installed/bin/opl", args: ["connect", "mcp-app-stdio"], env: { OPL_DATA_DIR: "/chosen/data" }
  }};
  const probe = (catalog, options = {}) => sharedAppsMcpArgs({
    command, cwd: dir, stateDir: dir,
    env: { TEST_CATALOG: JSON.stringify(catalog), OPL_APP_OPL_BIN: "/bundled/bin/opl",
      OPL_STATE_DIR: "/env/state", ...options }
  });
  assert.deepEqual(await probe([{ name: "another-server" }]), [
    "-c", 'mcp_servers.opl-apps.command="/bundled/bin/opl"',
    "-c", 'mcp_servers.opl-apps.args=["connect","mcp-app-stdio"]',
    "-c", `mcp_servers.opl-apps.env.OPL_STATE_DIR=${JSON.stringify(dir)}`
  ]);
  assert.deepEqual(await probe([configured]), []);
  assert.deepEqual(await probe([configured], { OPL_NATIVE_WORKBENCH_READ_ONLY: "1" }), [
    "-c", 'mcp_servers.opl-apps.args=["connect","mcp-app-stdio","--read-only"]'
  ]);
  const nodeTransport = { ...configured.transport, command: "/installed/bin/node",
    args: ["/installed/bin/opl", "connect", "mcp-app-stdio"] };
  assert.deepEqual(await probe([{ ...configured, transport: nodeTransport }], { OPL_STUDIO_READ_ONLY: "1" }), [
    "-c", 'mcp_servers.opl-apps.args=["/installed/bin/opl","connect","mcp-app-stdio","--read-only"]'
  ]);
  for (const entry of [
    { ...configured, enabled: false },
    { ...configured, transport: { type: "streamable_http", url: "http://localhost/custom" } },
    { ...configured, transport: { ...configured.transport, args: ["custom"] } }
  ]) assert.deepEqual(await probe([entry], { OPL_STUDIO_READ_ONLY: "1" }), []);
  assert.deepEqual(await probe([], { TEST_CATALOG: "invalid" }), []);
});

test("closing during optional MCP discovery cancels the pending app server spawn", async () => {
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  const transport = new CodexAppServerTransport({ command: "missing-codex", extraLaunchArgs: () => pending });
  const start = transport.start();
  await transport.close();
  release([]);
  await assert.rejects(start, error => error.code === "app_server_stopping");
  assert.equal(transport.process, null);
});
