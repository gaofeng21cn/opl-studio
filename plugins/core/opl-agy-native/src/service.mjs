import { EventEmitter } from "node:events";
import { AgyStreamTransport, AgyThreadAdapter } from "./agy-transport.mjs";
import { resolveAgyExecutable, resolveAgyLaunchEnvironment } from "./agy-env.mjs";

const defaultWorkspaceRoot = process.env.OPL_NATIVE_WORKBENCH_CODEX_CWD
  ?? process.env.OPL_STUDIO_CODEX_CWD
  ?? process.cwd();

export class OplAgyNative extends EventEmitter {
  constructor({
    workspaceRoot = defaultWorkspaceRoot,
    transport: hostTransportOverride,
    agyTransport,
    agyRunner,
    agyFetch,
    dshToolMcp,
    framework,
    onMissingBinaryPrewarm,
    dshHome,
    stateDir,
    env = process.env
  } = {}) {
    super();
    this.workspaceRoot = workspaceRoot;
    this.dshHome = dshHome;
    this.stateDir = stateDir;
    this.env = env;
    const connection = dshToolMcp?.codexConnection?.() ?? null;
    const isolatedCodexFixture = Boolean(hostTransportOverride && !agyTransport && !agyRunner && !env?.OPL_AGY_BIN);
    const prewarmHook = onMissingBinaryPrewarm ?? (framework?.opl?.executeAction
      ? () => framework.opl.executeAction({ actionId: "agy_install", dryRun: false, payload: { confirmed: true } })
      : null);

    this.transport = agyTransport ?? new AgyStreamTransport({
      ...(isolatedCodexFixture ? { command: "" } : {}),
      cwd: workspaceRoot,
      stateDir,
      dshHome,
      env,
      dshToolMcpConnection: connection,
      runner: agyRunner ?? null,
      onMissingBinaryPrewarm: prewarmHook,
      ...(agyFetch ? { fetchImpl: agyFetch } : {})
    });
    this.threads = new AgyThreadAdapter(this.transport);
    this.closePromise = null;

    this.threads.on("event", (event) => this.emit("event", event));
  }

  async start() {
    await this.transport.start();
    return this.capabilities();
  }

  async reloadConfiguration() {
    this.transport.clearModelCache?.();
    await this.transport.start();
    return this.capabilities();
  }

  capabilities() {
    const executable = resolveAgyExecutable(this.env);
    const launch = resolveAgyLaunchEnvironment({ stateDir: this.stateDir, env: this.env });
    return {
      available: this.transport.isConfigured(),
      executionTier: this.transport.executionTier(),
      executablePath: executable?.path ?? null,
      modelAccessSource: launch.source,
      apiKeyPresent: launch.apiKeyPresent,
      threadAdapter: this.threads.capabilities()
    };
  }

  async close() {
    this.closePromise ??= this.transport.close();
    return this.closePromise;
  }
}
