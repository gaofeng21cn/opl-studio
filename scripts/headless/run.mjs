import { closeWithin, resolveHeadlessConfig, startHeadlessHost } from "./server.mjs";

const RESTART_EXIT_CODE = 75;

function write(stream, value) {
  stream.write(`${JSON.stringify(value)}\n`);
}

let service;
let stopping;
const stop = (signal, exitCode = 0) => {
  if (!service) return;
  stopping ??= (async () => {
    try {
      const result = await closeWithin(service.host, service.config.shutdownTimeoutMs);
      const isRestart = exitCode === RESTART_EXIT_CODE;
      write(result.timedOut ? process.stderr : process.stdout, {
        status: result.timedOut
          ? "headless_server_shutdown_timed_out"
          : (isRestart ? "headless_server_restarting" : "headless_server_stopped"),
        signal,
        ...(isRestart ? { exitCode } : {}),
        timeoutMs: service.config.shutdownTimeoutMs
      });
      process.exit(result.timedOut ? 1 : exitCode);
    } catch (error) {
      write(process.stderr, {
        status: "headless_server_shutdown_failed",
        signal,
        message: error.message ?? String(error)
      });
      process.exit(1);
    }
  })();
};

try {
  service = await startHeadlessHost({
    config: resolveHeadlessConfig(),
    onRequestRestart: () => stop("RESTART", RESTART_EXIT_CODE)
  });
  write(process.stdout, {
    status: "headless_server_listening",
    address: service.address,
    port: service.port,
    appServerAvailable: service.host.transport.initialized === true,
    renderer: "shared_webui"
  });
} catch (error) {
  write(process.stderr, {
    status: "headless_server_start_failed",
    code: error.code ?? "start_failed",
    message: error.message ?? String(error)
  });
  process.exitCode = 1;
}

if (service) {
  process.once("SIGINT", () => stop("SIGINT"));
  process.once("SIGTERM", () => stop("SIGTERM"));
}
