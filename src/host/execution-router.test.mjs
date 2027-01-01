import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { OplAgyNative } from "@gaofeng21cn/opl-agy-native";
import { OplExecutionRouter, OplHostCore } from "@gaofeng21cn/opl-host-core";
import { buildHostMcpTopology, resolveModelExecutionBackend, isAgyThreadId } from "@gaofeng21cn/opl-host-kit/host-mcp-topology";
import { resolveAgyLaunchEnvironment } from "../../plugins/core/opl-agy-native/src/agy-env.mjs";
import {
  AgyGatewayLoopbackBridge,
  denormalizeGeminiGatewayRequestPayload,
  isStrictStdBase64,
  normalizeGeminiGatewayResponsePayload
} from "../../plugins/core/opl-agy-native/src/agy-gateway-bridge.mjs";
import {
  healCodexSupervisorSkillMarkdownText,
  normalizeEffortForAgy,
  parseAgyProviderModelsOutput,
  prepareAgyManagedHome
} from "../../plugins/core/opl-agy-native/src/agy-transport.mjs";

const offlineLinkHostClient = {
  probeStatus: async () => null,
  detectInstallation: async () => ({ menuBarInstalled: false, cliAvailable: false, serviceInstalled: false }),
  disableInternet: async () => {},
  enableInternet: async () => {},
  reconnectInternet: async () => {},
  serviceAction: async () => {},
  startStandaloneDaemon: async () => {},
  shutdown: async () => {},
  launchMenuBarApp: async () => {}
};

function createFakeCodexService(workspaceRoot) {
  const codex = new EventEmitter();
  const threadStore = new Map();
  let turnCounter = 0;
  let threadCounter = 0;
  const calls = [];

  const transport = new EventEmitter();
  transport.initialized = true;
  transport.cwd = workspaceRoot;
  transport.start = async () => { transport.initialized = true; };
  transport.stop = async () => { transport.initialized = false; };
  transport.close = async () => { transport.initialized = false; };
  transport.listPendingServerRequests = () => [];
  transport.respondToServerRequest = () => ({ accepted: true });
  transport.listPermissionProfiles = async () => ({ data: [{ id: "full-access", allowed: true }], nextCursor: null });
  transport.listModels = async () => ({
    data: [
      {
        id: "gpt-6.2-astra",
        model: "gpt-6.2-astra",
        displayName: "6.2 Astra",
        isDefault: true,
        supportedReasoningEfforts: [{ reasoningEffort: "low" }, { reasoningEffort: "high" }, { reasoningEffort: "max" }]
      }
    ],
    nextCursor: null
  });
  transport.listCapabilities = async () => ({
    skills: [{ name: "codex-builtin", path: path.join(workspaceRoot, "codex-builtin.md"), scope: "system" }],
    plugins: [],
    apps: [{ id: "app-1", name: "App 1", enabled: true, callable: true }],
    errors: []
  });

  transport.sendMessage = async (req) => {
    calls.push({ ...req });
    const now = Math.floor(Date.now() / 1000);
    let threadId = req.threadId;
    let thread = threadId ? threadStore.get(threadId) : null;
    if (!thread) {
      threadCounter += 1;
      threadId = `codex-thread-${threadCounter}`;
      thread = {
        id: threadId,
        sessionId: threadId,
        name: null,
        preview: String(req.prompt ?? "").slice(0, 80),
        summary: String(req.prompt ?? "").slice(0, 80),
        cwd: req.cwd ?? workspaceRoot,
        workspace: req.cwd ?? workspaceRoot,
        archived: false,
        status: { type: "idle" },
        state: "idle",
        createdAt: now,
        updatedAt: now,
        turns: []
      };
      threadStore.set(threadId, thread);
    }
    turnCounter += 1;
    const turnId = `codex-turn-${turnCounter}`;
    const reply = `Codex(${req.model ?? "gpt-6.2-astra"}): handled`;
    const turn = {
      id: turnId,
      status: "completed",
      items: [
        { id: `${turnId}:user`, type: "userMessage", content: [{ type: "text", text: String(req.prompt ?? "") }] },
        { id: `${turnId}:agent`, type: "agentMessage", text: reply }
      ]
    };
    thread.turns.push(turn);
    thread.updatedAt = now + turnCounter;
    codex.emit("event", { method: "turn/started", params: { threadId, turn: { id: turnId, status: "inProgress" } } });
    codex.emit("event", { method: "item/agentMessage/delta", params: { threadId, turnId, itemId: `${turnId}:agent`, delta: reply } });
    codex.emit("event", { method: "turn/completed", params: { threadId, turn } });
    return {
      executor: "codex_app_server",
      transport: "stdio_json_rpc",
      threadId,
      turnId,
      finalMessage: reply,
      eventCount: 3,
      completed: { threadId, turn },
      canonicalThread: { ...thread },
      canonicalThreadReadback: { thread: { ...thread } },
      cwd: thread.cwd
    };
  };
  transport.acceptMessage = (req) => transport.sendMessage(req);
  transport.interruptMessage = async ({ threadId, turnId }) => ({ threadId, turnId, accepted: true });
  transport.steerMessage = async ({ threadId, expectedTurnId }) => ({ threadId, expectedTurnId, turnId: expectedTurnId, accepted: true });

  const threads = new EventEmitter();
  threads.capabilities = () => ({ available: true, threadStoreOwner: "codex_core_app_server" });
  threads.listThreads = async () => ({
    data: [...threadStore.values()].map((t) => ({ ...t, turns: [] })),
    nextCursor: null
  });
  threads.readThread = async ({ threadId, includeTurns = false }) => {
    const t = threadStore.get(threadId);
    if (!t) throw new Error(`Unknown codex thread ${threadId}`);
    return includeTurns ? { ...t, turns: [...t.turns] } : { ...t, turns: [] };
  };
  threads.resumeThread = async ({ threadId }) => threads.readThread({ threadId, includeTurns: true });
  threads.renameThread = async ({ threadId, name }) => {
    const t = threadStore.get(threadId);
    t.name = name;
    t.summary = name;
    return { ...t };
  };
  threads.deleteThread = async ({ threadId }) => {
    threadStore.delete(threadId);
    return { threadId, deleted: true };
  };
  threads.setArchived = async ({ threadId, archived }) => {
    const t = threadStore.get(threadId);
    t.archived = archived;
    return { threadId, archived, thread: { ...t } };
  };

  codex.transport = transport;
  codex.threads = threads;
  codex.calls = calls;
  codex.start = async () => ({ available: true });
  codex.reloadConfiguration = async () => ({ available: true });
  codex.close = async () => {};
  codex.capabilities = () => ({ available: true, threadAdapter: threads.capabilities(), appServerError: null });
  return codex;
}

test("resolveModelExecutionBackend deterministically routes gpt-* to codex_cli and gemini-* to agy_cli", () => {
  assert.equal(resolveModelExecutionBackend("gpt-6.2-astra"), "codex_cli");
  assert.equal(resolveModelExecutionBackend("gpt-5.5"), "codex_cli");
  assert.equal(resolveModelExecutionBackend("gemini-4-neon"), "agy_cli");
  assert.equal(resolveModelExecutionBackend("gemini-4.5-pro"), "agy_cli");
  assert.equal(resolveModelExecutionBackend(undefined), "codex_cli");
  assert.equal(typeof OplExecutionRouter, "function");
});

test("AGY topology includes managed plugins, nested MCP paths, and object hooks", async (t) => {
  const root = await fs.mkdtemp(path.join(import.meta.dirname, "fixture-agy-topology-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const config = path.join(root, "config");
  const fast = path.join(config, "plugins", "agy-fast");
  const supervisorSkills = path.join(config, "plugins", "codex-supervisor", "skills");
  const supervisorSkill = path.join(supervisorSkills, "codex-supervisor", "SKILL.md");
  const eagerTools = ["batch_search", "apply_edits", "read_slices", "quick_outline", "run_checks"];
  const hooks = { example: { SessionStart: [{ type: "command", command: "echo ready" }] } };
  await fs.mkdir(fast, { recursive: true });
  await fs.mkdir(path.dirname(supervisorSkill), { recursive: true });
  await fs.writeFile(supervisorSkill, "# Codex supervisor");
  await fs.writeFile(path.join(fast, "mcp_config.json"), JSON.stringify({
    mcpServers: { fast: {
      command: "node",
      args: ["${PLUGIN_ROOT}/dist/mcp-server.mjs"],
      env: { CACHE: "${PLUGIN_ROOT}/cache" },
      tools: Object.fromEntries(eagerTools.map((name) => [name, { eager: true }]))
    } }
  }));
  await fs.writeFile(path.join(fast, "mcp.json"), JSON.stringify({ mcpServers: { fallback: { command: "node" } } }));
  await fs.writeFile(path.join(config, "hooks.json"), JSON.stringify(hooks));
  const topologyInput = { stateDir: path.join(root, "isolated-state"), env: { OPL_AGY_HOME: root, HOME: root }, includeSharedAppsMcp: false };
  const topology = buildHostMcpTopology(topologyInput);
  assert.deepEqual(topology.plugins.map(({ name }) => name).sort(), ["agy-fast", "codex-supervisor"]);
  assert.deepEqual(topology.skillDirs, [supervisorSkills]);
  assert.equal(topology.skills[0].path, supervisorSkill);
  assert.deepEqual(topology.mcpServers.fast.args, [path.join(fast, "dist", "mcp-server.mjs")]);
  assert.equal(topology.mcpServers.fast.env.CACHE, path.join(fast, "cache"));
  assert.deepEqual(Object.keys(topology.mcpServers.fast.tools), eagerTools);
  assert.ok(Object.values(topology.mcpServers.fast.tools).every(({ eager }) => eager === true));
  assert.deepEqual(topology.hooks, hooks);
  await fs.writeFile(path.join(config, "hooks.json"), "[]");
  await fs.writeFile(path.join(fast, "mcp_config.json"), "invalid");
  const fallback = buildHostMcpTopology(topologyInput);
  assert.deepEqual(fallback.hooks, {});
  assert.deepEqual(fallback.mcpServers, { fallback: { command: "node" } });
});

test("AGY launch resolves Codex priority, isolated homes, and selected provider credentials", async (t) => {
  const root = await fs.mkdtemp(path.join(import.meta.dirname, "fixture-agy-env-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const stateDir = path.join(root, "state");
  const gatewayDir = path.join(stateDir, "gateway");
  const runtime = path.join(root, "runtime");
  const runtimeBin = path.join(runtime, "current", "bin");
  const uvBin = path.join(runtime, "uv", "bin");
  const codexHome = path.join(stateDir, "codex");
  const codexName = process.platform === "win32" ? "codex.exe" : "codex";
  const codex = path.join(runtimeBin, codexName);
  const explicitCodex = path.join(root, codexName);
  for (const dir of [gatewayDir, runtimeBin, uvBin, codexHome]) await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(codex, "", { mode: 0o755 });
  await fs.writeFile(explicitCodex, "", { mode: 0o755 });
  await fs.writeFile(path.join(gatewayDir, "account.json"), JSON.stringify({
    surface_kind: "opl_gateway_account_state.v1", status: "connected", gemini_key_id: "gemini-only"
  }), { mode: 0o600 });
  const env = { HOME: root, OPL_RUNTIME_ROOT: runtime, PATH: root, GEMINI_HOME: "personal-home", OPL_CODEX_DELEGATION_UNAVAILABLE: "1" };
  const resolve = (overrides = {}) => resolveAgyLaunchEnvironment({ stateDir, env: { ...env, ...overrides } }).env;
  const baseline = resolve();
  assert.equal(baseline.GEMINI_HOME, path.join(stateDir, "carriers", "agy-home"));
  assert.equal(baseline.CODEX_BRIDGE_STATE_DIR, path.join(stateDir, "carriers", "codex-supervisor-state"));
  assert.equal(baseline.CODEX_BIN, codex);
  assert.equal(baseline.CODEX_HOME, codexHome);
  assert.deepEqual(baseline.PATH.split(path.delimiter), [runtimeBin, uvBin, root]);
  assert.equal(baseline.OPL_CODEX_DELEGATION_UNAVAILABLE, "1");
  assert.equal(resolve({ OPL_CODEX_BIN: explicitCodex, CODEX_BIN: codex }).CODEX_BIN, explicitCodex);
  assert.equal(resolve({ OPL_CODEX_BIN: path.join(root, "absent"), CODEX_BIN: explicitCodex }).CODEX_BIN, explicitCodex);
  await fs.writeFile(path.join(codexHome, "config.toml"), [
    'model_provider = "custom"',
    "[model_providers.custom]",
    'base_url = "https://example.test/v1"',
    'env_key = "CUSTOM_CODEX_KEY"'
  ].join("\n"));
  assert.equal(resolve().OPL_CODEX_DELEGATION_UNAVAILABLE, "1");
  assert.equal(resolve({ CUSTOM_CODEX_KEY: "fixture-key" }).OPL_CODEX_DELEGATION_UNAVAILABLE, undefined);
  const personalCodexHome = path.join(root, ".codex");
  await fs.mkdir(personalCodexHome);
  await fs.writeFile(path.join(personalCodexHome, "auth.json"), JSON.stringify({ OPENAI_API_KEY: "fixture-key" }));
  const loggedIn = resolve({ CODEX_HOME: personalCodexHome });
  assert.equal(loggedIn.CODEX_HOME, personalCodexHome);
  assert.equal(loggedIn.OPL_CODEX_DELEGATION_UNAVAILABLE, undefined);
});

test("OplHostCore merges dual-backend catalogs, injects unified Agent/Skill/MCP into AGY, and hands off GPT <-> Gemini turns seamlessly", async (t) => {
  const hostDir = path.dirname(fileURLToPath(import.meta.url));
  const rootDir = await fs.mkdtemp(path.join(hostDir, "fixture-router-"));
  const workspaceDir = path.join(rootDir, "workspace");
  const stateDir = path.join(rootDir, "state");
  const dshHome = path.join(rootDir, "dsh-home");
  await fs.mkdir(workspaceDir, { recursive: true });
  await fs.writeFile(path.join(workspaceDir, "README.md"), "# Dual Backend Workspace\n", "utf8");

  const agyPluginsDir = path.join(stateDir, "carriers", "agy-plugins");
  const masEntryDir = path.join(agyPluginsDir, "plugins", "mas", "skills", "hypothesis-review");
  const skillMarkdown = ["SKILL", "md"].join(".");
  await fs.mkdir(masEntryDir, { recursive: true });
  await fs.writeFile(path.join(masEntryDir, skillMarkdown), "# Hypothesis Review\n", "utf8");
  await fs.writeFile(path.join(agyPluginsDir, "plugins", "mas", "mcp.json"), JSON.stringify({
    mcpServers: {
      mas_pubmed: { type: "stdio", command: "mas-mcp", args: ["--stdio"] }
    }
  }), "utf8");
  await fs.writeFile(path.join(agyPluginsDir, "marketplace.json"), JSON.stringify({
    name: "opl-local",
    plugins: [{ name: "mas", version: "1.2.0" }]
  }), "utf8");

  const agyInvocations = [];
  let savedSettingsSnapshot = null;
  const gatewayEndpoint = ["https:", "", "gateway.example.org", "v1"].join("/");
  const dshMcpEndpoint = ["https:", "", "dsh.example.org", "mcp"].join("/");
  const fixtureEnv = {
    HOME: rootDir,
    OPL_STATE_DIR: stateDir,
    OPENAI_API_KEY: "sk-fixture-codex",
    GOOGLE_GEMINI_BASE_URL: gatewayEndpoint
  };

  const agy = new OplAgyNative({
    workspaceRoot: workspaceDir,
    stateDir,
    dshHome,
    env: fixtureEnv,
    dshToolMcp: {
      codexConnection: () => ({
        url: dshMcpEndpoint
      })
    },
    agyFetch: async (url) => {
      assert.equal(url.endsWith("/v1beta/models"), true);
      return {
        ok: true,
        json: async () => ({
          models: [
            { name: "models/gemini-4-neon", displayName: "Gemini 4 Neon" },
            { name: "models/gemini-4.1-flash-preview", displayName: "Gemini 4.1 Flash Preview" }
          ]
        })
      };
    },
    agyRunner: async (invocation) => {
      savedSettingsSnapshot = JSON.parse(await fs.readFile(invocation.settingsFilePath, "utf8"));
      agyInvocations.push(invocation);
      invocation.emitDelta(`Gemini(${invocation.model}@${invocation.effort}): `);
      invocation.emitDelta("completed analysis");
      return {
        finalMessage: `Gemini(${invocation.model}@${invocation.effort}): completed analysis`,
        nativeConversationId: `native-agy-${agyInvocations.length}`
      };
    }
  });

  const codex = createFakeCodexService(workspaceDir);
  const framework = {
    start: async () => {},
    close: async () => {},
    capabilities: () => ({}),
    opl: {
      readState: async () => ({}),
      executeAction: async () => ({ status: "executed", exitCode: 0 })
    }
  };
  const core = new OplHostCore({
    codex,
    agy,
    framework,
    mcpApps: { dispose() {} },
    dshHome,
    stateDir,
    env: fixtureEnv,
    linkHostClient: offlineLinkHostClient
  });
  t.after(async () => {
    await core.close();
  });

  const streamedEvents = [];
  core.on("event", (ev) => streamedEvents.push(ev));

  try {
    await core.start();

    // 1. Unified Model Catalog (Codex + AGY Gemini models)
    const modelCatalog = await core.invoke("readCodexModels");
    const modelIds = modelCatalog.data.map((m) => m.id);
    assert.deepEqual(modelIds, ["gpt-6.2-astra", "gemini-4-neon", "gemini-4.1-flash-preview"]);
    const neonEntry = modelCatalog.data.find((m) => m.id === "gemini-4-neon");
    assert.equal(neonEntry.defaultReasoningEffort, "xhigh");
    assert.deepEqual(
      neonEntry.supportedReasoningEfforts.map((r) => r.reasoningEffort),
      ["low", "medium", "high", "xhigh"]
    );

    // 2. Unified Capabilities Catalog (Codex + Package Carrier Overlay)
    const capabilities = await core.invoke("readCodexCapabilities", {});
    assert.equal(capabilities.skills.some((s) => s.name === "hypothesis-review"), true);
    assert.equal(capabilities.plugins.some((p) => p.name === "mas"), true);

    // 3. Pure Gemini Conversation (defaults to xhigh, injects Standard Agent + Skill + MCPs, uses agy: thread namespace)
    const geminiTurn = await core.invoke("sendMessage", {
      prompt: "Design a biomarker validation workflow.",
      model: "gemini-4-neon",
      cwd: workspaceDir,
      agentSelection: {
        package_id: "mas",
        shortcut_id: "mas-chief-scientist",
        codex_visible_entry: "mas:chief-scientist",
        required_skill_ids: ["hypothesis-review"]
      },
      inputs: [
        { type: "skill", name: "hypothesis-review", path: path.join(masEntryDir, skillMarkdown) }
      ],
      additionalInstructions: "Respond concisely in Chinese."
    });

    assert.equal(isAgyThreadId(geminiTurn.threadId), true);
    assert.equal(geminiTurn.executor, "agy_cli");
    assert.equal(geminiTurn.finalMessage, "Gemini(gemini-4-neon@xhigh): completed analysis");
    assert.equal(agyInvocations.length, 1);
    assert.equal(agyInvocations[0].model, "gemini-4-neon");
    assert.equal(agyInvocations[0].effort, "xhigh");
    assert.match(agyInvocations[0].contextualPrompt, /<opl_standard_agent_selection>/);
    assert.match(agyInvocations[0].contextualPrompt, /<opl_invoked_skills>/);
    assert.match(agyInvocations[0].contextualPrompt, /<opl_developer_instructions>/);
    assert.equal("agy-plugin-marketplaces" in savedSettingsSnapshot, false);
    assert.equal("enable-marketplace-search-tool" in savedSettingsSnapshot, false);
    assert.equal("mcpServers" in savedSettingsSnapshot, false);
    assert.equal("skillDirs" in savedSettingsSnapshot, false);
    assert.equal(savedSettingsSnapshot.modelProvider, "gemini");

    // Workspace service works seamlessly on agy:* threads
    const wsListing = await core.invoke("listThreadWorkspace", { threadId: geminiTurn.threadId });
    assert.equal(wsListing.entries.some((e) => e.name === "README.md"), true);

    // 4. Cross-Backend Handoff in a Single Conversation: GPT -> Gemini -> GPT
    streamedEvents.length = 0;
    const gptStart = await core.invoke("sendMessage", {
      prompt: "Step 1: Draft architecture in GPT.",
      model: "gpt-6.2-astra",
      reasoningEffort: "max",
      cwd: workspaceDir
    });
    const anchorThreadId = gptStart.threadId;
    assert.equal(isAgyThreadId(anchorThreadId), false);

    // Switch to gemini-4-neon inside the SAME conversation (anchorThreadId)!
    const handoffToGemini = await core.invoke("sendMessage", {
      threadId: anchorThreadId,
      prompt: "Step 2: Audit this architecture with Gemini 4 Neon.",
      model: "gemini-4-neon",
      reasoningEffort: "max"
    });
    assert.equal(handoffToGemini.threadId, anchorThreadId, "anchor threadId must remain unchanged for UI continuity");
    assert.equal(agyInvocations.length, 2);
    assert.equal(agyInvocations[1].effort, "xhigh");
    assert.match(agyInvocations[1].contextualPrompt, /<opl_cross_backend_handoff>/);
    assert.match(agyInvocations[1].contextualPrompt, /Step 1: Draft architecture in GPT\./);

    // Live SSE delta events emitted during companion turn carry anchorThreadId!
    const companionDeltas = streamedEvents.filter(
      (e) => e.method === "item/agentMessage/delta" && e.params?.turnId === handoffToGemini.turnId
    );
    assert.ok(companionDeltas.length > 0);
    assert.ok(companionDeltas.every((e) => e.params.threadId === anchorThreadId));

    // Switch back to gpt-6.2-astra on Turn 3 — Codex receives Gemini's turn summary!
    const handoffBackToGpt = await core.invoke("sendMessage", {
      threadId: anchorThreadId,
      prompt: "Step 3: Apply Gemini's audit findings.",
      model: "gpt-6.2-astra",
      reasoningEffort: "max"
    });
    assert.equal(handoffBackToGpt.threadId, anchorThreadId);
    assert.match(codex.calls.at(-1).prompt, /<opl_cross_backend_handoff>/);
    assert.match(codex.calls.at(-1).prompt, /Gemini\(gemini-4-neon@xhigh\): completed analysis/);

    // Unified readThread returns all 3 turns in exact chronological order, and listThreads hides internal companion!
    const unifiedReadback = await core.invoke("readThread", { threadId: anchorThreadId, includeTurns: true });
    assert.equal(unifiedReadback.turns.length, 3);
    assert.deepEqual(
      unifiedReadback.turns.map((t) => t.id),
      [gptStart.turnId, handoffToGemini.turnId, handoffBackToGpt.turnId]
    );

    const threadDirectory = await core.invoke("listThreads", {});
    assert.equal(
      threadDirectory.data.length,
      2,
      "sidebar thread directory must contain only standalone Gemini thread + anchor GPT thread (no duplicate companion row)"
    );
  } finally {
    await fs.rm(rootDir, { recursive: true, force: true });
  }
});

test("OplAgyNative falls back to L2 EmbeddedGeminiHarness when agy binary is absent, executes workspace tools, and triggers non-blocking prewarm", async (t) => {
  const hostDir = path.dirname(fileURLToPath(import.meta.url));
  const rootDir = await fs.mkdtemp(path.join(hostDir, "fixture-l2-"));
  const workspaceDir = path.join(rootDir, "workspace");
  const stateDir = path.join(rootDir, "state");
  const dshHome = path.join(rootDir, "dsh-home");
  const emptyBinDir = path.join(rootDir, "empty-bin");
  await fs.mkdir(workspaceDir, { recursive: true });
  await fs.mkdir(emptyBinDir, { recursive: true });
  await fs.writeFile(path.join(workspaceDir, "NOTES.md"), "Alpha Biomarker Ready\n", "utf8");

  let prewarmCalls = 0;
  const fetchRequests = [];
  const agy = new OplAgyNative({
    workspaceRoot: workspaceDir,
    stateDir,
    dshHome,
    env: {
      HOME: rootDir,
      PATH: emptyBinDir,
      OPL_STATE_DIR: stateDir,
      GEMINI_API_KEY: "opl-gemini-l2-test-key"
    },
    onMissingBinaryPrewarm: async () => {
      prewarmCalls += 1;
    },
    agyFetch: async (url, init) => {
      fetchRequests.push({ url, method: init?.method ?? "GET", body: init?.body ? JSON.parse(init.body) : null });
      if (String(url).endsWith("/v1beta/models")) {
        return { ok: true, json: async () => ({ models: [{ name: "models/gemini-4-neon", displayName: "Gemini 4 Neon" }] }) };
      }
      const stepIndex = fetchRequests.filter((r) => r.method === "POST").length;
      if (stepIndex === 1) {
        const frame = {
          candidates: [{
            content: {
              parts: [{ functionCall: { id: "fc-1", name: "read_file", args: { path: "NOTES.md" } } }]
            }
          }]
        };
        return {
          ok: true,
          headers: { get: () => "application/json" },
          json: async () => [frame]
        };
      }
      const lastContent = fetchRequests.at(-1).body.contents.at(-1);
      assert.equal(lastContent.parts[0].functionResponse.name, "read_file");
      assert.match(lastContent.parts[0].functionResponse.response.content, /Alpha Biomarker Ready/);
      const ssePayload = [
        `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ thought: true, text: "internal reasoning" }, { text: "L2 Harness verified: " }] } }] })}`,
        `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: "Alpha Biomarker Ready" }] } }] })}`,
        "data: [DONE]",
        ""
      ].join("\n");
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(ssePayload));
          controller.close();
        }
      });
      return {
        ok: true,
        headers: { get: () => "text/event-stream" },
        body: stream
      };
    }
  });

  t.after(async () => {
    await agy.close();
    await fs.rm(rootDir, { recursive: true, force: true });
  });

  const caps = await agy.start();
  assert.equal(caps.available, true);
  assert.equal(caps.executionTier, "embedded_gemini_l2");

  const deltas = [];
  agy.on("event", (ev) => {
    if (ev.method === "item/agentMessage/delta") deltas.push(ev.params.delta);
  });

  const turn = await agy.transport.sendMessage({
    prompt: "Inspect NOTES.md and confirm readiness.",
    model: "gemini-4-neon",
    cwd: workspaceDir
  });

  assert.equal(turn.executionTier, "embedded_gemini_l2");
  assert.equal(turn.transport, "embedded_gemini_http");
  assert.equal(turn.finalMessage, "L2 Harness verified: Alpha Biomarker Ready");
  assert.equal(deltas.join(""), "L2 Harness verified: Alpha Biomarker Ready");
  assert.equal(prewarmCalls, 1);
  const postCalls = fetchRequests.filter((r) => r.method === "POST");
  assert.equal(postCalls.length, 2);
  assert.equal(postCalls[0].body.generationConfig.thinkingConfig.thinkingLevel, "HIGH");
});

test("OplAgyNative is strictly fail-open when OPL Gateway lacks gemini group, supports pre-logged native agy CLI, and switches cleanly to OPL Gateway once granted", async (t) => {
  const hostDir = path.dirname(fileURLToPath(import.meta.url));
  const rootDir = await fs.mkdtemp(path.join(hostDir, "fixture-failopen-"));
  const workspaceDir = path.join(rootDir, "workspace");
  const stateDir = path.join(rootDir, "state");
  const dshHome = path.join(rootDir, "dsh-home");
  const binDir = path.join(rootDir, "bin");
  const managedHome = path.join(stateDir, "carriers", "agy-home");
  const managedConfig = path.join(managedHome, "config");
  const hooks = { fixture: { SessionStart: [{ type: "command", command: "echo ready" }] } };
  const invocationFile = path.join(rootDir, "agy-invocation.json");
  await fs.mkdir(workspaceDir, { recursive: true });
  await fs.mkdir(binDir, { recursive: true });
  await fs.mkdir(managedConfig, { recursive: true });
  await fs.writeFile(path.join(managedConfig, "hooks.json"), JSON.stringify(hooks));
  await fs.writeFile(path.join(managedHome, "GEMINI.md"), "# Managed Gemini instructions");
  await fs.writeFile(path.join(binDir, "codex"), "", { mode: 0o755 });

  // Fake pre-logged native agy binary supporting `agy models` and `--input-format stream-json`
  const fakeAgyPath = path.join(binDir, "agy");
  await fs.writeFile(fakeAgyPath, [
    "#!/usr/bin/env node",
    "import fs from 'node:fs';",
    "const args = process.argv.slice(2);",
    "if (args[0] === 'models') {",
    "  console.log('Available models:'); console.log('  gemini-3.1-pro - Gemini 3.1 Pro (Google Subscription)');",
    "  process.exit(0);",
    "}",
    "const source = process.env.GOOGLE_GEMINI_BASE_URL ? 'gateway' : 'native_subscription';",
    "let input = '';",
    "process.stdin.on('data', (c) => { input += c; });",
    "process.stdin.on('end', () => {",
    "  const settings = JSON.parse(fs.readFileSync(args[args.indexOf('--settings') + 1]));",
    "  const reqObj = JSON.parse(input.trim().split('\\n').pop());",
    "  if (reqObj.event !== 'user') { console.error('invalid event:', reqObj.event); process.exit(1); }",
    "  fs.writeFileSync(process.env.AGY_INVOCATION_FILE, JSON.stringify({ args, input, settings, geminiHome: process.env.GEMINI_HOME, delegationUnavailable: process.env.OPL_CODEX_DELEGATION_UNAVAILABLE }));",
    "  console.log(JSON.stringify({ event: 'init', conversation_id: 'conv-native-1', init: { model: 'gemini-4-neon' } }));",
    "  console.log(JSON.stringify({ event: 'step_update', step_update: { conversation_id: 'conv-native-1', step_index: 1, state: 'DONE', step_type: 'agent_response', text_delta: `AGY[${source}]` } }));",
    "  console.log(JSON.stringify({ event: 'result', result: { conversation_id: 'conv-native-1', status: 'SUCCESS', response: `AGY[${source}]` } }));",
    "});"
  ].join("\n") + "\n", { mode: 0o755 });

  const env = { HOME: rootDir, OPL_AGY_BIN: fakeAgyPath, PATH: `${binDir}:${process.env.PATH ?? ""}`, OPL_STATE_DIR: stateDir, AGY_INVOCATION_FILE: invocationFile };
  const agy = new OplAgyNative({
    workspaceRoot: workspaceDir,
    stateDir,
    dshHome,
    env,
    agyFetch: async (url) => {
      if (String(url).includes("/v1beta/models")) {
        return {
          ok: true,
          json: async () => ({
            models: [
              { name: "models/gemini-4.5-flash", displayName: "Gemini 4.5 Flash" },
              { name: "models/gemini-4-neon", displayName: "Gemini 4 Neon" }
            ]
          })
        };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    }
  });
  t.after(async () => {
    await agy.close();
    await fs.rm(rootDir, { recursive: true, force: true });
  });
  await agy.start();

  // Phase A: Pre-logged native agy without OPL Gateway -> discovers native subscription model and executes!
  const nativeModels = await agy.transport.listModels();
  assert.deepEqual(nativeModels.data.map((m) => m.id), ["gemini-3.1-pro"]);
  const nativeTurn = await agy.transport.sendMessage({
    prompt: "Hello native agy",
    model: "gemini-3.1-pro",
    cwd: workspaceDir
  });
  assert.equal(nativeTurn.finalMessage, "AGY[native_subscription]");

  // Phase B: User logs into OPL Gateway WITHOUT gemini group -> strictly fail-open, zero Gemini models exposed!
  const gwDir = path.join(stateDir, "gateway");
  await fs.mkdir(gwDir, { recursive: true, mode: 0o700 });
  await fs.writeFile(path.join(gwDir, "account.json"), JSON.stringify({
    surface_kind: "opl_gateway_account_state.v1",
    status: "connected",
    gemini_key_id: null
  }), { mode: 0o600 });
  const noGroupModels = await agy.transport.listModels();
  assert.deepEqual(noGroupModels.data, []);

  // Phase C: OPL Gateway account receives gemini group key -> switches to OPL Gateway & dynamically sorts gemini-4-neon first!
  await fs.writeFile(path.join(gwDir, "gemini-credentials.json"), JSON.stringify({
    surface_kind: "opl_gateway_gemini_credentials.v1",
    api_key: "sk-opl-gemini-managed",
    base_url: ["https:", "", "gateway.medopl.com"].join("/"),
    activated: true
  }), { mode: 0o600 });
  const gwModels = await agy.transport.listModels();
  assert.deepEqual(gwModels.data.map((m) => m.id), ["gemini-4-neon", "gemini-4.5-flash"]);
  assert.equal(gwModels.data[0].defaultReasoningEffort, "xhigh");
  const gwTurn = await agy.transport.sendMessage({
    prompt: "Hello gateway agy",
    model: "gemini-4-neon",
    cwd: workspaceDir
  });
  assert.equal(gwTurn.finalMessage, "AGY[gateway]");
  const invocation = JSON.parse(await fs.readFile(invocationFile, "utf8"));
  assert.equal(invocation.geminiHome, managedHome);
  assert.equal(invocation.delegationUnavailable, "1");
  assert.equal(invocation.args[0], "--print=");
  assert.equal(invocation.args.includes("--no-server"), true);
  assert.equal(invocation.args.includes(`--gemini_dir=${managedHome}`), true);
  assert.equal(invocation.settings.modelProvider, "gemini");
  assert.equal("hooks" in invocation.settings, false);
  const syncedMcp = JSON.parse(await fs.readFile(path.join(managedHome, "config", "mcp_config.json"), "utf8"));
  assert.ok(syncedMcp.mcpServers, "mcp_config.json must be synced into managedHome/config/mcp_config.json");
  assert.match(invocation.input, /<opl_runtime_capabilities>Codex delegation is unavailable in this environment/);
  await agy.transport.sendMessage({ threadId: gwTurn.threadId, prompt: "Continue directly in Antigravity", model: "gemini-4-neon" });
  assert.doesNotMatch(JSON.parse(await fs.readFile(invocationFile, "utf8")).input, /<opl_runtime_capabilities>/);
});

test("OplExecutionRouter intersects OPL Gateway Codex /v1/models, fails open on 5xx, suppresses unconfigured Codex when AGY is ready, and handles Gemini-only fallback", async (t) => {
  const hostDir = path.dirname(fileURLToPath(import.meta.url));
  const rootDir = await fs.mkdtemp(path.join(hostDir, "fixture-codex-filter-"));
  const workspaceDir = path.join(rootDir, "workspace");
  const stateDir = path.join(rootDir, "state");
  const codexHome = path.join(rootDir, "codex-home");
  await fs.mkdir(workspaceDir, { recursive: true });
  await fs.mkdir(codexHome, { recursive: true });
  t.after(async () => {
    await fs.rm(rootDir, { recursive: true, force: true });
  });

  const baseCodexModels = [
    { id: "gpt-6.2-astra", model: "gpt-6.2-astra", displayName: "GPT 6.2 Astra", isDefault: true, hidden: false, defaultReasoningEffort: "max", supportedReasoningEfforts: [{ reasoningEffort: "low" }, { reasoningEffort: "max" }] },
    { id: "gpt-6.2-sol", model: "gpt-6.2-sol", displayName: "GPT 6.2 Sol", isDefault: false, hidden: false, defaultReasoningEffort: "high", supportedReasoningEfforts: [{ reasoningEffort: "low" }, { reasoningEffort: "high" }] },
    { id: "gpt-6-sol", model: "gpt-6-sol", displayName: "GPT 6 Sol", isDefault: false, hidden: false, defaultReasoningEffort: "high", supportedReasoningEfforts: [{ reasoningEffort: "low" }, { reasoningEffort: "high" }] }
  ];
  const makeCodex = (rejectList = false) => ({
    transport: {
      async listModels() {
        if (rejectList) throw new Error("codex_cli_unavailable");
        return { data: baseCodexModels, nextCursor: null };
      }
    },
    threads: {}
  });
  const makeAgy = (models) => ({
    transport: {
      async listModels() {
        return {
          data: models.map((id) => ({
            id,
            model: id,
            displayName: id === "gemini-4-neon" ? "Gemini 4 Neon" : id,
            isDefault: false,
            hidden: false,
            defaultReasoningEffort: "xhigh",
            supportedReasoningEfforts: [{ reasoningEffort: "low" }, { reasoningEffort: "medium" }, { reasoningEffort: "high" }, { reasoningEffort: "xhigh" }]
          })),
          nextCursor: null
        };
      }
    },
    threads: {}
  });

  // Case 1: Codex configured for OPL Gateway -> intersects /v1/models (gpt-6.2-sol filtered out)
  await fs.writeFile(path.join(codexHome, "config.toml"), [
    'model_provider = "oplgateway"',
    "[model_providers.oplgateway]",
    'name = "OPL Gateway"',
    'base_url = "https://gateway.medopl.com/v1"',
    'experimental_bearer_token = "sk-opl-codex-1"'
  ].join("\n"), "utf8");
  const envConfigured = { HOME: rootDir, CODEX_HOME: codexHome, OPL_STATE_DIR: stateDir };

  const intersectRouter = new OplExecutionRouter({
    codex: makeCodex(),
    agy: makeAgy(["gemini-4-neon"]),
    stateDir,
    env: envConfigured,
    fetchImpl: async (url) => {
      assert.equal(url, "https://gateway.medopl.com/v1/models");
      return {
        ok: true,
        status: 200,
        json: async () => ({ data: [{ id: "gpt-6.2-astra" }, { id: "gpt-6-sol" }] })
      };
    }
  });
  const intersected = await intersectRouter.listModels();
  assert.deepEqual(intersected.data.map((m) => m.id), ["gpt-6.2-astra", "gpt-6-sol", "gemini-4-neon"]);

  // Case 2: OPL Gateway /v1/models returns 503 -> strictly Fail-Open preserves Codex models
  const failOpenRouter = new OplExecutionRouter({
    codex: makeCodex(),
    agy: makeAgy(["gemini-4-neon"]),
    stateDir,
    env: envConfigured,
    fetchImpl: async () => ({ ok: false, status: 503, json: async () => ({}) })
  });
  const failOpen = await failOpenRouter.listModels();
  assert.deepEqual(failOpen.data.map((m) => m.id), ["gpt-6.2-astra", "gpt-6.2-sol", "gpt-6-sol", "gemini-4-neon"]);

  // Case 3: OPL Gateway Codex returns 401 while AGY is ready -> only Gemini returned
  const unauthCodexRouter = new OplExecutionRouter({
    codex: makeCodex(),
    agy: makeAgy(["gemini-4-neon"]),
    stateDir,
    env: envConfigured,
    fetchImpl: async () => ({ ok: false, status: 401, json: async () => ({}) })
  });
  const onlyGeminiOn401 = await unauthCodexRouter.listModels();
  assert.deepEqual(onlyGeminiOn401.data.map((m) => m.id), ["gemini-4-neon"]);

  // Case 4: Gateway Gemini-only account (no Codex config/auth) + AGY ready -> unconfigured Codex suppressed
  await fs.rm(path.join(codexHome, "config.toml"), { force: true });
  const gwDir = path.join(stateDir, "gateway");
  await fs.mkdir(gwDir, { recursive: true });
  await fs.writeFile(path.join(gwDir, "account.json"), JSON.stringify({
    surface_kind: "opl_gateway_account_state.v1",
    status: "connected",
    key_id: null
  }), { mode: 0o600 });
  const geminiOnlyRouter = new OplExecutionRouter({
    codex: makeCodex(),
    agy: makeAgy(["gemini-4-neon"]),
    stateDir,
    env: envConfigured
  });
  const geminiOnlyModels = await geminiOnlyRouter.listModels();
  assert.deepEqual(geminiOnlyModels.data.map((m) => m.id), ["gemini-4-neon"]);

  // Case 5: Codex CLI failed/rejected + AGY ready -> only Gemini returned
  const brokenCodexRouter = new OplExecutionRouter({
    codex: makeCodex(true),
    agy: makeAgy(["gemini-4-neon"]),
    stateDir,
    env: { HOME: rootDir, CODEX_HOME: codexHome, OPL_STATE_DIR: stateDir, OPENAI_API_KEY: "sk-1" }
  });
  const brokenCodexModels = await brokenCodexRouter.listModels();
  assert.deepEqual(brokenCodexModels.data.map((m) => m.id), ["gemini-4-neon"]);

  // Case 6: Both Codex and AGY unconfigured -> Codex bundled rows stay visible as offline fallback
  const bothUnconfiguredRouter = new OplExecutionRouter({
    codex: makeCodex(),
    agy: makeAgy([]),
    stateDir,
    env: { HOME: rootDir, CODEX_HOME: codexHome, OPL_STATE_DIR: stateDir }
  });
  const offlineFallback = await bothUnconfiguredRouter.listModels();
  assert.deepEqual(offlineFallback.data.map((m) => m.id), ["gpt-6.2-astra", "gpt-6.2-sol", "gpt-6-sol"]);
});

test("OplAgyNative parses modern agy 1.5.24+ tab-separated effort-suffixed `agy models` output and excludes orchestrator/non-gemini", async (t) => {
  const hostDir = path.dirname(fileURLToPath(import.meta.url));
  const rootDir = await fs.mkdtemp(path.join(hostDir, "fixture-agy-tab-models-"));
  const workspaceDir = path.join(rootDir, "workspace");
  const stateDir = path.join(rootDir, "state");
  const dshHome = path.join(rootDir, "dsh-home");
  const binDir = path.join(rootDir, "bin");
  await fs.mkdir(workspaceDir, { recursive: true });
  await fs.mkdir(binDir, { recursive: true });

  const fakeAgyPath = path.join(binDir, "agy");
  await fs.writeFile(fakeAgyPath, [
    "#!/usr/bin/env node",
    "if (process.argv[2] === 'models') {",
    "  console.log('gemini-4-neon-high\\tGemini 4 Neon (High)');",
    "  console.log('gemini-4-neon-xhigh\\tGemini 4 Neon (XHigh)');",
    "  console.log('gemini-4-carbon-medium\\tGemini 4 Carbon (Medium)');",
    "  console.log('gemini-4-carbon-high\\tGemini 4 Carbon (High)');",
    "  console.log('gemini-pro-orchestrator-neon\\tOrchestrator (Neon)');",
    "  console.log('claude-opus-5-5-high\\tClaude Opus 5.5 (High)');",
    "  process.exit(0);",
    "}"
  ].join("\n") + "\n", { mode: 0o755 });

  const agy = new OplAgyNative({
    workspaceRoot: workspaceDir,
    stateDir,
    dshHome,
    env: { HOME: rootDir, OPL_AGY_BIN: fakeAgyPath, PATH: `${binDir}:${process.env.PATH ?? ""}`, OPL_STATE_DIR: stateDir }
  });
  t.after(async () => {
    await agy.close();
    await fs.rm(rootDir, { recursive: true, force: true });
  });
  await agy.start();

  const list = await agy.transport.listModels();
  assert.deepEqual(list.data.map((m) => m.id), ["gemini-4-neon", "gemini-4-carbon"]);
  assert.equal(list.data[0].displayName, "Gemini 4 Neon");
  assert.equal(list.data[0].defaultReasoningEffort, "xhigh");
  assert.deepEqual(list.data[0].supportedReasoningEfforts.map((r) => r.reasoningEffort), ["high", "xhigh"]);
  assert.equal(list.data[1].displayName, "Gemini 4 Carbon");
  assert.equal(list.data[1].defaultReasoningEffort, "high");
  assert.deepEqual(list.data[1].supportedReasoningEfforts.map((r) => r.reasoningEffort), ["medium", "high"]);
});

test("OplExecutionRouter strips <opl_cross_backend_handoff> envelope from display readbacks and events while preserving upstream prompt", async () => {
  const hostDir = path.dirname(fileURLToPath(import.meta.url));
  const stateDir = await fs.mkdtemp(path.join(hostDir, "fixture-router-strip-"));
  const threads = new Map();
  const codexCalls = [];
  const rawEnvelopePrompt = "<opl_cross_backend_handoff>\nWorkspace: /tmp/work\n\nUser: Earlier question\n</opl_cross_backend_handoff>\n\nSummarize final step";

  const makeAdapter = () => ({
    on() {},
    off() {},
    transport: {
      async listModels() { return { data: [{ id: "gpt-5.6-sol" }], nextCursor: null }; },
      async listCapabilities() { return { skills: [], plugins: [], apps: [], errors: [] }; },
      async sendMessage(payload) {
        codexCalls.push(payload);
        const turn = {
          id: "t-codex-handoff",
          status: "completed",
          items: [
            { id: "u-1", type: "userMessage", content: [{ type: "text", text: payload.prompt }] },
            { id: "a-1", type: "agentMessage", text: "Clean reply" }
          ]
        };
        const thread = {
          id: payload.threadId ?? "codex-anchor-1",
          cwd: "/tmp/work",
          preview: payload.prompt,
          updatedAt: 200,
          turns: [turn]
        };
        threads.set(thread.id, thread);
        return {
          executor: "codex_app_server",
          threadId: thread.id,
          turnId: turn.id,
          completed: { threadId: thread.id, turn },
          canonicalThread: thread,
          canonicalThreadReadback: { thread }
        };
      }
    },
    threads: {
      async listThreads() { return { data: [...threads.values()], nextCursor: null }; },
      async readThread({ threadId, includeTurns }) {
        const t = threads.get(threadId);
        return includeTurns ? t : { ...t, turns: [] };
      },
      async resumeThread({ threadId }) {
        return threads.get(threadId);
      }
    }
  });

  try {
    const codex = makeAdapter();
    threads.set("codex-anchor-1", {
      id: "codex-anchor-1",
      cwd: "/tmp/work",
      preview: "Earlier question",
      updatedAt: 100,
      turns: [{
        id: "t-1",
        status: "completed",
        items: [{ id: "u-0", type: "userMessage", content: [{ type: "text", text: "Earlier question" }] }]
      }]
    });
    const agy = {
      on() {},
      off() {},
      transport: {
        async listModels() { return { data: [{ id: "gemini-4-neon" }], nextCursor: null }; },
        async sendMessage(payload) {
          return {
            executor: "agy_cli",
            executionTier: "agy_cli_l1",
            threadId: payload.threadId ?? "agy:comp-1",
            turnId: "t-agy-1",
            completed: { threadId: payload.threadId ?? "agy:comp-1", turn: { id: "t-agy-1", status: "completed", items: [{ id: "a-0", type: "agentMessage", text: "AGY did it" }] } }
          };
        }
      },
      threads: {
        async listThreads() { return { data: [], nextCursor: null }; },
        async readThread({ threadId }) {
          return { id: threadId, updatedAt: 150, turns: [{ id: "t-agy-1", status: "completed", items: [{ id: "a-0", type: "agentMessage", text: "AGY did it" }] }] };
        }
      }
    };

    const router = new OplExecutionRouter({ codex, agy, stateDir });
    await router.sendMessage({ threadId: "codex-anchor-1", prompt: "Step two in AGY", model: "gemini-4-neon" });
    const handoffResp = await router.sendMessage({ threadId: "codex-anchor-1", prompt: "Summarize final step", model: "gpt-5.6-sol" });

    assert.match(codexCalls.at(-1).prompt, /<opl_cross_backend_handoff>/);
    assert.equal(handoffResp.completed.turn.items[0].content[0].text, "Summarize final step");
    const readback = await router.readThread({ threadId: "codex-anchor-1", includeTurns: true });
    const codexReturnTurn = readback.turns.find((t) => t.id === "t-codex-handoff");
    assert.equal(codexReturnTurn.items[0].content[0].text, "Summarize final step");
    const listRes = await router.listThreads();
    assert.equal(listRes.data[0].preview, "Summarize final step");

    const outgoing = router.rewriteOutgoingEvent({
      method: "item/completed",
      params: {
        threadId: "codex-anchor-1",
        item: { id: "u-live", type: "userMessage", text: rawEnvelopePrompt, content: [{ type: "text", text: rawEnvelopePrompt }] }
      }
    });
    assert.equal(outgoing.params.item.text, "Summarize final step");
    assert.equal(outgoing.params.item.content[0].text, "Summarize final step");

    // Time-context prefix placed before <opl_cross_backend_handoff> must also strip cleanly
    const withTimeContext = `[Application time context: 2026-12-09T06:50:00Z; timezone: Asia/Shanghai]\n\n${rawEnvelopePrompt.replace("Summarize final step", "测试")}`;
    const outgoingTimed = router.rewriteOutgoingEvent({
      method: "item/completed",
      params: {
        threadId: "codex-anchor-1",
        item: { id: "u-live-2", type: "userMessage", text: withTimeContext, content: [{ type: "text", text: withTimeContext }] }
      }
    });
    assert.equal(outgoingTimed.params.item.text, "测试");
    assert.equal(outgoingTimed.params.item.content[0].text, "测试");
  } finally {
    await fs.rm(stateDir, { recursive: true, force: true });
  }
});

test("OplAgyNative intersects Gateway Gemini models against supported Gemini 4+ family and supports embedded_gemini_l2 override & fallback", async (t) => {
  const hostDir = path.dirname(fileURLToPath(import.meta.url));
  const rootDir = await fs.mkdtemp(path.join(hostDir, "fixture-agy-intersect-"));
  const workspaceDir = path.join(rootDir, "workspace");
  const stateDir = path.join(rootDir, "state");
  const dshHome = path.join(rootDir, "dsh-home");
  const binDir = path.join(rootDir, "bin");
  await fs.mkdir(workspaceDir, { recursive: true });
  await fs.mkdir(binDir, { recursive: true });

  // Crashing agy binary to verify automatic L1 -> L2 fallback when API key is configured
  const failingAgy = path.join(binDir, "agy");
  await fs.writeFile(failingAgy, "#!/bin/sh\necho 'simulated cli failure' >&2\nexit 1\n", { mode: 0o755 });

  t.after(async () => {
    await fs.rm(rootDir, { recursive: true, force: true });
  });

  const makeMockFetch = () => async (url) => {
    if (String(url).includes("/v1beta/models") && !String(url).includes(":streamGenerateContent")) {
      return {
        ok: true,
        json: async () => ({
          models: [
            { name: "models/gemini-3.7-flash", displayName: "Gemini 3.7 Flash" },
            { name: "models/gemini-3.8-flash", displayName: "Gemini 3.8 Flash" },
            { name: "models/gemini-4-hydrogen", displayName: "Gemini 4 Hydrogen" },
            { name: "models/gemini-4-neon", displayName: "Gemini 4 Neon" }
          ]
        })
      };
    }
    const sse = [
      `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: "FALLBACK_L2_OK" }] } }] })}`,
      "data: [DONE]",
      ""
    ].join("\n");
    return {
      ok: true,
      headers: { get: () => "text/event-stream" },
      body: new ReadableStream({
        start(c) {
          c.enqueue(new TextEncoder().encode(sse));
          c.close();
        }
      })
    };
  };

  // 1. Intersected Gateway list excludes legacy gemini-3.7-flash / gemini-3.8-flash; L1 failure falls back to L2
  const agy = new OplAgyNative({
    workspaceRoot: workspaceDir,
    stateDir,
    dshHome,
    env: {
      HOME: rootDir,
      OPL_AGY_BIN: failingAgy,
      PATH: `${binDir}:${process.env.PATH ?? ""}`,
      OPL_STATE_DIR: stateDir,
      GEMINI_API_KEY: "sk-gw-test",
      GOOGLE_GEMINI_BASE_URL: "https://gateway.medopl.com"
    },
    agyFetch: makeMockFetch()
  });
  await agy.start();
  const models = await agy.transport.listModels();
  assert.deepEqual(models.data.map((m) => m.id), ["gemini-4-neon", "gemini-4-hydrogen"]);
  const turn = await agy.transport.sendMessage({ prompt: "Ping", model: "gemini-4-neon", cwd: workspaceDir });
  assert.equal(turn.executionTier, "embedded_gemini_l2");
  assert.equal(turn.finalMessage, "FALLBACK_L2_OK");
  await agy.close();

  // 2. Explicit OPL_AGY_EXECUTION_TIER=embedded_gemini_l2 bypasses agy binary cleanly
  const agyDirectL2 = new OplAgyNative({
    workspaceRoot: workspaceDir,
    stateDir,
    dshHome,
    env: {
      HOME: rootDir,
      OPL_AGY_BIN: failingAgy,
      OPL_AGY_EXECUTION_TIER: "embedded_gemini_l2",
      PATH: `${binDir}:${process.env.PATH ?? ""}`,
      OPL_STATE_DIR: stateDir,
      GEMINI_API_KEY: "sk-gw-test",
      GOOGLE_GEMINI_BASE_URL: "https://gateway.medopl.com"
    },
    agyFetch: makeMockFetch()
  });
  const caps = await agyDirectL2.start();
  assert.equal(caps.executionTier, "embedded_gemini_l2");
  await agyDirectL2.close();
});

test("Regression (SM-052): deleteThread hides and reaps companion tombstones on transient failure, prevents in-flight AGY turn resurrection, and heals stale inProgress turns on restart", async (t) => {
  const hostDir = path.dirname(fileURLToPath(import.meta.url));
  const rootDir = await fs.mkdtemp(path.join(hostDir, "fixture-sm052-"));
  const workspaceDir = path.join(rootDir, "workspace");
  const stateDir = path.join(rootDir, "state");
  const dshHome = path.join(rootDir, "dsh-home");
  await fs.mkdir(workspaceDir, { recursive: true });
  await fs.mkdir(dshHome, { recursive: true });
  t.after(async () => {
    await fs.rm(rootDir, { recursive: true, force: true });
  });

  // 1) Pre-seed a stale inProgress turn in agy-threads-index.json and verify restart heals it to "interrupted"
  const agyIndexPath = path.join(dshHome, "agy-threads-index.json");
  await fs.writeFile(
    agyIndexPath,
    JSON.stringify({
      schema: "opl_studio_agy_threads_index.v1",
      threads: {
        "agy:conv-stale-1": {
          id: "agy:conv-stale-1",
          cwd: workspaceDir,
          preview: "Stale run",
          archived: false,
          createdAt: 100,
          updatedAt: 100,
          turns: [{ id: "agy-turn-stale", status: "inProgress", items: [] }]
        }
      }
    }),
    "utf8"
  );

  let releaseRunner;
  const runnerEntered = new Promise((resolve) => {
    releaseRunner = { notifyEntered: resolve, unblock: null };
  });
  const runnerGate = new Promise((resolve) => {
    releaseRunner.unblock = resolve;
  });

  const agy = new OplAgyNative({
    workspaceRoot: workspaceDir,
    stateDir,
    dshHome,
    env: { HOME: rootDir, OPL_STATE_DIR: stateDir, GEMINI_API_KEY: "sk-sm052" },
    agyRunner: async (inv) => {
      if (inv.prompt.includes("SLOW_DELETE_RACE")) {
        releaseRunner.notifyEntered();
        await runnerGate;
      }
      return { finalMessage: "AGY completed" };
    }
  });
  await agy.start();

  const healedThread = await agy.threads.readThread({ threadId: "agy:conv-stale-1", includeTurns: true });
  assert.equal(healedThread.turns[0].status, "interrupted");
  assert.equal(healedThread.state, "idle");
  await agy.threads.deleteThread({ threadId: "agy:conv-stale-1", confirmed: true });

  // 2) Start an in-flight AGY turn, delete the thread mid-turn, then let runner finish -> thread MUST NOT resurrect!
  const accepted = await agy.transport.acceptMessage({
    prompt: "SLOW_DELETE_RACE",
    model: "gemini-4-neon",
    cwd: workspaceDir
  });
  await runnerEntered;
  await agy.threads.deleteThread({ threadId: accepted.threadId, confirmed: true });
  releaseRunner.unblock();
  await new Promise((r) => setTimeout(r, 60));
  const afterInflightDelete = await agy.threads.listThreads({});
  assert.equal(
    afterInflightDelete.data.some((th) => th.id === accepted.threadId),
    false,
    "Completed in-flight AGY turn must never resurrect a deleted AGY thread"
  );

  // 3) Cross-backend deleteThread: simulate transient failure on companion delete -> companion stays hidden via deleting tombstone and is reaped on next listThreads!
  const codex = createFakeCodexService(workspaceDir);
  const router = new OplExecutionRouter({ codex, agy, dshHome, stateDir, env: { HOME: rootDir, OPL_STATE_DIR: stateDir } });
  const t1 = await router.sendMessage({ prompt: "Start GPT anchor", model: "gpt-6.2-astra", cwd: workspaceDir });
  const t2 = await router.sendMessage({ threadId: t1.threadId, prompt: "Companion Gemini turn", model: "gemini-4-neon" });
  assert.equal(t2.threadId, t1.threadId);
  assert.ok(t2.companionThreadId);

  let failCompanionOnce = true;
  const origAgyDelete = agy.threads.deleteThread.bind(agy.threads);
  agy.threads.deleteThread = async (req) => {
    if (failCompanionOnce && req.threadId === t2.companionThreadId) {
      failCompanionOnce = false;
      throw new Error("simulated transient IO busy");
    }
    return origAgyDelete(req);
  };

  await router.deleteThread({ threadId: t1.threadId, confirmed: true });
  // Before retry: deleting tombstone is still in thread-handoff-index.json
  const rawHandoffMid = JSON.parse(await fs.readFile(path.join(dshHome, "thread-handoff-index.json"), "utf8"));
  assert.equal(rawHandoffMid.anchors[t1.threadId]?.status, "deleting");

  // Next listThreads reaps the companion and clears the tombstone, returning zero orphan threads!
  const listedAfterDelete = await router.listThreads({});
  assert.deepEqual(listedAfterDelete.data, []);
  const rawHandoffClean = JSON.parse(await fs.readFile(path.join(dshHome, "thread-handoff-index.json"), "utf8"));
  assert.equal(rawHandoffClean.anchors[t1.threadId], undefined);
  await agy.close();
});

test("OplAgyNative computes true intersection with agy CLI provider catalog, derives per-model effort tiers, and clamps carbon/hydrogen efforts on L1 turns", async (t) => {
  const parsed = parseAgyProviderModelsOutput([
    'error: invalid model selection (--model "__opl_probe_models__" --effort ""): model __opl_probe_models__ is not recognized',
    "Available models:",
    "  Gemini 4 Neon (High)",
    "  Gemini 4 Neon (XHigh)",
    "  Gemini 4 Neon (Medium)",
    "  Gemini 4 Neon (Low)",
    "  Gemini 4 Carbon (High)",
    "  Gemini 4 Carbon (Medium)",
    "  Gemini 4 Carbon (Low)",
    "  Gemini 4 Hydrogen (High)",
    "  Gemini 4 Hydrogen (XHigh)",
    "  Gemini 4 Hydrogen (Medium)",
    "  Gemini 4 Hydrogen (Low)",
    "  Gemini 3.6 Flash (High)",
    "  Gemini 3.6 Flash (Low)"
  ].join("\n"));
  assert.deepEqual(
    parsed.map((item) => ({ id: item.name, efforts: item.supportedEfforts })),
    [
      { id: "gemini-4-neon", efforts: ["low", "medium", "high", "xhigh"] },
      { id: "gemini-4-carbon", efforts: ["low", "medium", "high"] },
      { id: "gemini-4-hydrogen", efforts: ["low", "medium", "high", "xhigh"] },
      { id: "gemini-3.6-flash", efforts: ["low", "high"] }
    ]
  );
  assert.equal(normalizeEffortForAgy("gemini-4-carbon", undefined, ["low", "medium", "high"]), "high");
  assert.equal(normalizeEffortForAgy("gemini-4-carbon", "xhigh", ["low", "medium", "high"]), "high");
  assert.equal(normalizeEffortForAgy("gemini-4-carbon", "max", ["low", "medium", "high"]), "high");
  assert.equal(normalizeEffortForAgy("gemini-4-carbon", "medium", ["low", "medium", "high"]), "medium");
  assert.equal(normalizeEffortForAgy("gemini-4-hydrogen", "max", ["low", "medium", "high", "xhigh"]), "xhigh");
  assert.equal(normalizeEffortForAgy("gemini-4-hydrogen", "max", null), "xhigh");

  const hostDir = path.dirname(fileURLToPath(import.meta.url));
  const rootDir = await fs.mkdtemp(path.join(hostDir, "fixture-agy-true-intersect-"));
  const workspaceDir = path.join(rootDir, "workspace");
  const stateDir = path.join(rootDir, "state");
  const dshHome = path.join(rootDir, "dsh-home");
  const binDir = path.join(rootDir, "bin");
  const probeCountFile = path.join(rootDir, "probe-count.log");
  await fs.mkdir(workspaceDir, { recursive: true });
  await fs.mkdir(binDir, { recursive: true });
  t.after(async () => {
    await fs.rm(rootDir, { recursive: true, force: true });
  });

  // Strict agy 1.6.1+ L1 simulator: prints provider catalog on sentinel probe and rejects unsupported models/efforts!
  const strictAgy = path.join(binDir, "agy");
  await fs.writeFile(strictAgy, [
    "#!/usr/bin/env node",
    "import fs from 'node:fs';",
    "const args = process.argv.slice(2);",
    "const modelIdx = args.indexOf('--model');",
    "const effortIdx = args.indexOf('--effort');",
    "const model = modelIdx !== -1 ? args[modelIdx + 1] : '';",
    "const effort = effortIdx !== -1 ? args[effortIdx + 1] : '';",
    "const catalog = {",
    "  'gemini-4-neon': ['low', 'medium', 'high', 'xhigh'],",
    "  'gemini-4-carbon': ['low', 'medium', 'high'],",
    "  'gemini-4-hydrogen': ['low', 'medium', 'high', 'xhigh'],",
    "  'gemini-3.6-flash': ['low', 'medium', 'high']",
    "};",
    "if (model === '__opl_probe_models__') {",
    "  fs.appendFileSync(process.env.AGY_PROBE_LOG, 'probe\\n');",
    "  process.stderr.write('error: invalid model selection\\nAvailable models:\\n');",
    "  process.stderr.write('  Gemini 4 Neon (Low)\\n  Gemini 4 Neon (Medium)\\n  Gemini 4 Neon (High)\\n  Gemini 4 Neon (XHigh)\\n');",
    "  process.stderr.write('  Gemini 4 Carbon (Low)\\n  Gemini 4 Carbon (Medium)\\n  Gemini 4 Carbon (High)\\n');",
    "  process.stderr.write('  Gemini 4 Hydrogen (Low)\\n  Gemini 4 Hydrogen (Medium)\\n  Gemini 4 Hydrogen (High)\\n  Gemini 4 Hydrogen (XHigh)\\n');",
    "  process.stderr.write('  Gemini 3.6 Flash (Low)\\n  Gemini 3.6 Flash (Medium)\\n  Gemini 3.6 Flash (High)\\n');",
    "  process.exit(1);",
    "}",
    "if (!catalog[model]) {",
    "  process.stderr.write(`error: model ${model} is not recognized\\n`);",
    "  process.exit(1);",
    "}",
    "if (!catalog[model].includes(effort)) {",
    "  process.stderr.write(`error: ${model} has no \"${effort}\" effort\\n`);",
    "  process.exit(1);",
    "}",
    "let buf = '';",
    "process.stdin.on('data', (c) => { buf += c; });",
    "process.stdin.on('end', () => {",
    "  console.log(JSON.stringify({ event: 'result', result: { conversation_id: 'conv-strict-1', status: 'SUCCESS', response: `L1_OK:${model}@${effort}` } }));",
    "});"
  ].join("\n") + "\n", { mode: 0o755 });

  let gatewayModels = [
    { name: "models/gemini-3.6-flash", displayName: "Gemini 3.6 Flash" },
    { name: "models/gemini-4-hydrogen", displayName: "Gemini 4 Hydrogen" },
    { name: "models/gemini-4-neon", displayName: "Gemini 4 Neon" },
    { name: "models/gemini-4-carbon", displayName: "Gemini 4 Carbon" },
    { name: "models/gemini-4-xenon-unreleased", displayName: "Gemini 4 Xenon Unreleased" }
  ];

  const agy = new OplAgyNative({
    workspaceRoot: workspaceDir,
    stateDir,
    dshHome,
    env: {
      HOME: rootDir,
      OPL_AGY_BIN: strictAgy,
      PATH: `${binDir}:${process.env.PATH ?? ""}`,
      OPL_STATE_DIR: stateDir,
      GEMINI_API_KEY: "sk-gw-strict",
      GOOGLE_GEMINI_BASE_URL: ["https:", "", "gateway.medopl.com"].join("/"),
      AGY_PROBE_LOG: probeCountFile
    },
    agyFetch: async (url) => {
      if (String(url).includes("/v1beta/models") && !String(url).includes(":streamGenerateContent")) {
        return { ok: true, json: async () => ({ models: gatewayModels }) };
      }
      return { ok: false, status: 500, text: async () => "L2 should not be hit" };
    }
  });
  t.after(async () => {
    await agy.close();
  });
  await agy.start();

  // Concurrent listModels calls share a single in-flight CLI catalog probe
  const [firstList, secondList] = await Promise.all([
    agy.transport.listModels(),
    agy.transport.listModels()
  ]);
  assert.deepEqual(firstList.data, secondList.data);
  const probeLines = (await fs.readFile(probeCountFile, "utf8")).trim().split("\n").filter(Boolean);
  assert.equal(probeLines.length, 1, "provider catalog probe must be single-flight and cached");

  // True intersection: excludes legacy 3.6-flash AND gateway-only 4-xenon-unreleased not in agy CLI
  assert.deepEqual(
    firstList.data.map((m) => m.id),
    ["gemini-4-neon", "gemini-4-hydrogen", "gemini-4-carbon"]
  );
  const carbonRow = firstList.data.find((m) => m.id === "gemini-4-carbon");
  assert.equal(carbonRow.defaultReasoningEffort, "high");
  assert.deepEqual(
    carbonRow.supportedReasoningEfforts.map((r) => r.reasoningEffort),
    ["low", "medium", "high"]
  );
  const hydrogenRow = firstList.data.find((m) => m.id === "gemini-4-hydrogen");
  assert.equal(hydrogenRow.defaultReasoningEffort, "xhigh");
  assert.deepEqual(
    hydrogenRow.supportedReasoningEfforts.map((r) => r.reasoningEffort),
    ["low", "medium", "high", "xhigh"]
  );

  // L1 turn on carbon with default / xhigh / max clamps cleanly to 'high' without falling back to L2
  const carbonDefaultTurn = await agy.transport.sendMessage({
    prompt: "Run on Carbon default",
    model: "gemini-4-carbon",
    cwd: workspaceDir
  });
  assert.equal(carbonDefaultTurn.executionTier, "agy_cli_l1");
  assert.equal(carbonDefaultTurn.finalMessage, "L1_OK:gemini-4-carbon@high");

  const carbonClampedTurn = await agy.transport.sendMessage({
    prompt: "Run on Carbon from xhigh",
    model: "gemini-4-carbon",
    reasoningEffort: "xhigh",
    cwd: workspaceDir
  });
  assert.equal(carbonClampedTurn.executionTier, "agy_cli_l1");
  assert.equal(carbonClampedTurn.finalMessage, "L1_OK:gemini-4-carbon@high");

  // Cross-backend handoff effort='max' on Hydrogen clamps cleanly to 'xhigh' on L1
  const hydrogenHandoffTurn = await agy.transport.sendMessage({
    prompt: "Run on Hydrogen from GPT max",
    model: "gemini-4-hydrogen",
    reasoningEffort: "max",
    cwd: workspaceDir
  });
  assert.equal(hydrogenHandoffTurn.executionTier, "agy_cli_l1");
  assert.equal(hydrogenHandoffTurn.finalMessage, "L1_OK:gemini-4-hydrogen@xhigh");

  // When Gateway removes gemini-4-carbon upstream, intersection immediately drops carbon and keeps neon + hydrogen
  gatewayModels = [
    { name: "models/gemini-4-hydrogen", displayName: "Gemini 4 Hydrogen" },
    { name: "models/gemini-4-neon", displayName: "Gemini 4 Neon" }
  ];
  const postRemovalList = await agy.transport.listModels();
  assert.deepEqual(postRemovalList.data.map((m) => m.id), ["gemini-4-neon", "gemini-4-hydrogen"]);
});

test("prepareAgyManagedHome materializes opl-flow GEMINI.md + bundled plugins, handles concurrent contention, self-heals SKILL.md space quoting, and prunes stale ephemeral state (SM-R4)", async (t) => {
  const hostDir = path.dirname(fileURLToPath(import.meta.url));
  const rootDir = await fs.mkdtemp(path.join(hostDir, "fixture-agy-managed-home-"));
  t.after(() => fs.rm(rootDir, { recursive: true, force: true }));

  const stateDir = path.join(rootDir, "Application Support", "OPL", "state");
  const agyHomeDir = path.join(stateDir, "carriers", "agy-home");
  const marketplaceDir = path.join(stateDir, "carriers", "agy-plugins");
  const flowRoot = path.join(rootDir, "bundled-opl-flow");
  const legacyMcpPath = path.join(agyHomeDir, ".gemini", "config", "mcp_config.json");

  await fs.mkdir(path.join(flowRoot, "templates", "antigravity", "skills", "swarm-code-worker-brief"), { recursive: true });
  await fs.mkdir(path.join(flowRoot, "assets", "antigravity-plugins", "codex-supervisor", "skills", "codex-supervisor", "scripts"), { recursive: true });
  await fs.mkdir(path.join(flowRoot, "assets", "antigravity-plugins", "codex-supervisor", "hooks"), { recursive: true });
  await fs.mkdir(path.join(flowRoot, "assets", "antigravity-plugins", "agy-fast", "dist"), { recursive: true });
  await fs.writeFile(path.join(flowRoot, "templates", "antigravity", "GEMINI.md"), "<!-- OPL_FLOW_AGY_BASELINE_START -->\n## Antigravity Codex Supervisor Rule\n<!-- OPL_FLOW_AGY_BASELINE_END -->\n", "utf8");
  await fs.writeFile(path.join(flowRoot, "templates", "antigravity", "agy-pretool-guard.mjs"), "process.exit(0);\n", "utf8");
  await fs.writeFile(path.join(flowRoot, "templates", "antigravity", "skills", "swarm-code-worker-brief", "SKILL.md"), "# Swarm\n", "utf8");
  await fs.writeFile(path.join(flowRoot, "templates", "antigravity", "baseline-manifest.json"), JSON.stringify({
    schema: "opl_flow_antigravity_baseline.v1",
    skills: [{ id: "swarm-code-worker-brief", source: "bundled_template", template_path: "templates/antigravity/skills/swarm-code-worker-brief/SKILL.md" }]
  }), "utf8");
  await fs.writeFile(path.join(flowRoot, "assets", "antigravity-plugins", "codex-supervisor", "plugin.json"), JSON.stringify({ name: "codex-supervisor", version: "1.5.5" }), "utf8");
  await fs.writeFile(path.join(flowRoot, "assets", "antigravity-plugins", "codex-supervisor", "hooks", "codex-hook.mjs"), "process.exit(0);\n", "utf8");
  await fs.writeFile(path.join(flowRoot, "assets", "antigravity-plugins", "codex-supervisor", "skills", "codex-supervisor", "scripts", "codex-ctl.mjs"), "process.exit(0);\n", "utf8");
  await fs.writeFile(path.join(flowRoot, "assets", "antigravity-plugins", "codex-supervisor", "skills", "codex-supervisor", "SKILL.md"), [
    'DAEMON="$HOME/.gemini/config/plugins/codex-supervisor/skills/codex-supervisor/scripts/bridge-daemon.mjs"',
    'CTL="$HOME/.gemini/config/plugins/codex-supervisor/skills/codex-supervisor/scripts/codex-ctl.mjs"',
    "- `node $CTL models`",
    "- `node $CTL start --cwd /tmp`"
  ].join("\n"), "utf8");
  await fs.writeFile(path.join(flowRoot, "assets", "antigravity-plugins", "agy-fast", "plugin.json"), JSON.stringify({ name: "agy-fast", version: "0.4.1" }), "utf8");
  await fs.writeFile(path.join(flowRoot, "assets", "antigravity-plugins", "agy-fast", "dist", "session-start.mjs"), "process.exit(0);\n", "utf8");

  await fs.mkdir(path.dirname(legacyMcpPath), { recursive: true });
  await fs.writeFile(legacyMcpPath, JSON.stringify({ mcpServers: { stale_legacy: { command: "echo" } } }), "utf8");
  await fs.mkdir(path.join(agyHomeDir, "config", "plugins", "codex-supervisor"), { recursive: true });
  await fs.writeFile(path.join(agyHomeDir, "config", "plugins", "codex-supervisor", "plugin.json"), JSON.stringify({ name: "codex-supervisor", version: "1.5.4" }), "utf8");
  await fs.writeFile(path.join(agyHomeDir, "GEMINI.md"), "<!-- OPL_FLOW_AGY_BASELINE_START -->\nOld\n<!-- OPL_FLOW_AGY_BASELINE_END -->\n\n## User Custom Instructions\n\nKeep concise.\n", "utf8");

  const pkgAlphaSkill = path.join(marketplaceDir, "plugins", "alpha", "skills", "alpha-check", "SKILL.md");
  const pkgBetaSkill = path.join(marketplaceDir, "plugins", "beta", "skills", "beta-check", "SKILL.md");
  await fs.mkdir(path.dirname(pkgAlphaSkill), { recursive: true });
  await fs.mkdir(path.dirname(pkgBetaSkill), { recursive: true });
  await fs.writeFile(pkgAlphaSkill, "# Alpha\n", "utf8");
  await fs.writeFile(pkgBetaSkill, "# Beta\n", "utf8");
  await fs.writeFile(path.join(marketplaceDir, "marketplace.json"), JSON.stringify({
    name: "opl-local",
    plugins: [{ name: "alpha", version: "1.0.0" }, { name: "beta", version: "2.0.0" }]
  }), "utf8");

  await fs.writeFile(path.join(agyHomeDir, "config", "config.json"), JSON.stringify({
    theme: "dark",
    plugins: {
      "user-optout": { enabled: false },
      "opl-pkg-removed": { enabled: true }
    }
  }), "utf8");
  await fs.mkdir(path.join(agyHomeDir, "config", "plugins", "user-optout"), { recursive: true });
  await fs.mkdir(path.join(agyHomeDir, "config", "plugins", "opl-pkg-removed"), { recursive: true });

  const env = { HOME: rootDir, OPL_STATE_DIR: stateDir, OPL_FLOW_REPO_ROOT: flowRoot };
  const mkLocalUrl = (port) => ["http:", "", `127.0.0.1:${port}`, "mcp"].join("/");
  await Promise.all(Array.from({ length: 6 }, (_, idx) =>
    prepareAgyManagedHome({
      agyHomeDir,
      stateDir,
      env,
      topology: {
        mcpServers: {
          opl_studio_dsh: { type: "http", url: mkLocalUrl(19000 + idx) },
          dsh_cua: { type: "stdio", command: "dsh" },
          user_custom: { type: "stdio", command: "custom-mcp" }
        }
      }
    })
  ));

  const syncedGeminiMd = await fs.readFile(path.join(agyHomeDir, "GEMINI.md"), "utf8");
  assert.match(syncedGeminiMd, /Antigravity Codex Supervisor Rule/);
  assert.match(syncedGeminiMd, /Keep concise\./);
  const upgradedSupMeta = JSON.parse(await fs.readFile(path.join(agyHomeDir, "config", "plugins", "codex-supervisor", "plugin.json"), "utf8"));
  assert.equal(upgradedSupMeta.version, "1.5.5");

  const codexSkillPath = path.join(agyHomeDir, "config", "plugins", "codex-supervisor", "skills", "codex-supervisor", "SKILL.md");
  const healedSkill = await fs.readFile(codexSkillPath, "utf8");
  assert.match(healedSkill, /CODEX_SUPERVISOR_CTL/);
  assert.match(healedSkill, /node "\$CTL" models/);
  assert.equal(healCodexSupervisorSkillMarkdownText(healedSkill), healedSkill);

  const cfgAfterWave1 = JSON.parse(await fs.readFile(path.join(agyHomeDir, "config", "config.json"), "utf8"));
  assert.equal(cfgAfterWave1.theme, "dark");
  assert.equal(cfgAfterWave1.plugins["codex-supervisor"].enabled, true);
  assert.equal(cfgAfterWave1.plugins["agy-fast"].enabled, true);
  assert.equal(cfgAfterWave1.plugins["opl-pkg-alpha"].enabled, true);
  assert.equal(cfgAfterWave1.plugins["opl-pkg-beta"].enabled, true);
  assert.equal(cfgAfterWave1.plugins["user-optout"].enabled, false);
  assert.equal("opl-pkg-removed" in cfgAfterWave1.plugins, false);
  await assert.rejects(() => fs.stat(legacyMcpPath));

  const topo = buildHostMcpTopology({ stateDir, env, includeSharedAppsMcp: false });
  assert.equal(topo.plugins.filter((p) => p.name.startsWith("opl-pkg-")).length, 0);

  await fs.writeFile(path.join(marketplaceDir, "marketplace.json"), JSON.stringify({
    name: "opl-local",
    plugins: [{ name: "alpha", version: "1.0.1" }]
  }), "utf8");
  await prepareAgyManagedHome({
    agyHomeDir,
    stateDir,
    env,
    topology: { mcpServers: { opl_studio_dsh: { type: "http", url: mkLocalUrl(19999) } } }
  });
  const cfgAfterWave2 = JSON.parse(await fs.readFile(path.join(agyHomeDir, "config", "config.json"), "utf8"));
  assert.equal("opl-pkg-beta" in cfgAfterWave2.plugins, false);
  const mcpAfterWave2 = JSON.parse(await fs.readFile(path.join(agyHomeDir, "config", "mcp_config.json"), "utf8"));
  assert.equal(mcpAfterWave2.mcpServers.opl_studio_dsh.url, mkLocalUrl(19999));
  assert.equal("dsh_cua" in mcpAfterWave2.mcpServers, false);
  assert.equal(mcpAfterWave2.mcpServers.user_custom.command, "custom-mcp");
});

test("AgyGatewayLoopbackBridge bijectively normalizes non-base64 thoughtSignature SSE chunks for Go []uint8 while leaving valid Base64 untouched", async (t) => {
  const rawSentinel = "skip_thought_signature_validator";
  const validStdB64 = Buffer.from("real-google-binary-sig", "utf8").toString("base64");
  assert.equal(isStrictStdBase64(rawSentinel), false);
  assert.equal(isStrictStdBase64(validStdB64), true);

  const normalized = normalizeGeminiGatewayResponsePayload({
    candidates: [{
      content: {
        parts: [
          { functionCall: { name: "run_command" }, thoughtSignature: rawSentinel },
          { text: "ok", thoughtSignature: validStdB64 }
        ]
      }
    }]
  });
  const encodedSentinel = normalized.candidates[0].content.parts[0].thoughtSignature;
  assert.equal(isStrictStdBase64(encodedSentinel), true);
  assert.equal(normalized.candidates[0].content.parts[1].thoughtSignature, validStdB64);

  const restored = denormalizeGeminiGatewayRequestPayload({
    contents: [{ role: "model", parts: normalized.candidates[0].content.parts }]
  });
  assert.equal(restored.contents[0].parts[0].thoughtSignature, rawSentinel);
  assert.equal(restored.contents[0].parts[1].thoughtSignature, validStdB64);

  let capturedOutboundBody = null;
  const bridge = new AgyGatewayLoopbackBridge({
    fetchImpl: async (_url, init) => {
      capturedOutboundBody = JSON.parse(Buffer.from(init.body).toString("utf8"));
      const sse = `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: "done", thoughtSignature: rawSentinel }] } }] })}\n\n`;
      return {
        status: 200,
        headers: { get: (k) => (k.toLowerCase() === "content-type" ? "text/event-stream" : null) },
        body: new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(sse)); c.close(); } })
      };
    }
  });
  t.after(() => bridge.close());
  const fakeGateway = ["https:", "", "gateway.medopl.com"].join("/");
  const localOrigin = await bridge.ensureOrigin(fakeGateway);
  assert.notEqual(localOrigin, fakeGateway);
  const res = await fetch(`${localOrigin}/v1beta/models/gemini-4-neon:streamGenerateContent?alt=sse`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ contents: [{ role: "model", parts: [{ thoughtSignature: encodedSentinel }] }] })
  });
  const bodyText = await res.text();
  assert.equal(capturedOutboundBody.contents[0].parts[0].thoughtSignature, rawSentinel);
  const parsedSse = JSON.parse(bodyText.trim().replace(/^data:\s*/, ""));
  assert.equal(isStrictStdBase64(parsedSse.candidates[0].content.parts[0].thoughtSignature), true);
});

test("INV-S02-11: thoughtSignature round-trip is injective for valid Base64 decoding to opl_raw_ts: prefix", () => {
  const collidingB64 = Buffer.from("opl_raw_ts:secret", "utf8").toString("base64");
  assert.equal(isStrictStdBase64(collidingB64), true);
  const normalized = normalizeGeminiGatewayResponsePayload({ thoughtSignature: collidingB64 });
  assert.notEqual(normalized.thoughtSignature, collidingB64);
  const restored = denormalizeGeminiGatewayRequestPayload(normalized);
  assert.equal(restored.thoughtSignature, collidingB64);
});

test("INV-S02-08: concurrent deleteThread and cross-backend sendMessage leave no orphan companion and drop deleting events", async (t) => {
  const tmpDir = await fs.mkdtemp(path.join(process.cwd(), ".tmp-router-inv-s02-08-"));
  t.after(() => fs.rm(tmpDir, { recursive: true, force: true }));
  const codex = createFakeCodexService(tmpDir);
  const agy = new EventEmitter();
  const agyThreads = new Set();
  const deletedCompanions = [];
  let releaseCompanion;
  let markStarted;
  const companionStarted = new Promise((resolve) => { markStarted = resolve; });
  agy.transport = {
    initialized: true,
    sendMessage: async () => {
      agyThreads.add("agy:orphan-1");
      agy.emit("event", { method: "thread/started", params: { thread: { id: "agy:orphan-1" } } });
      markStarted();
      await new Promise((r) => { releaseCompanion = r; });
      return { threadId: "agy:orphan-1", turnId: "agy-turn-1", finalMessage: "late" };
    }
  };
  agy.threads = {
    capabilities: () => ({ available: true }),
    listThreads: async () => ({ data: [], nextCursor: null }),
    readThread: async ({ threadId }) => ({ id: threadId, turns: [] }),
    deleteThread: async ({ threadId }) => {
      deletedCompanions.push(threadId);
      agyThreads.delete(threadId);
      return { threadId, deleted: true };
    }
  };
  const router = new OplExecutionRouter({ codex, agy, dshHome: tmpDir, isolatedCodexFixture: true });
  const start = await router.sendMessage({ prompt: "anchor", model: "gpt-6.2-astra" });
  const anchorId = start.threadId;

  const dispatchPromise = router.sendMessage({ threadId: anchorId, prompt: "handoff", model: "gemini-4-neon" });
  await companionStarted;
  await router.deleteThread({ threadId: anchorId, confirmed: true });
  assert.equal(router.rewriteOutgoingEvent({ method: "item/agentMessage/delta", params: { threadId: anchorId, delta: "late" } }), null);
  releaseCompanion();
  await assert.rejects(() => dispatchPromise, (err) => err?.code === "thread_not_found");
  assert.ok(deletedCompanions.includes("agy:orphan-1"), `expected orphan companion cleanup, got ${deletedCompanions}`);
  assert.equal(agyThreads.has("agy:orphan-1"), false);
});
