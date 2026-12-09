#!/usr/bin/env node

import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";

const studioRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const fakeAppServer = path.join(studioRoot, "src", "host", "fixtures", "fake-app-server.mjs");

export async function runHeadlessHealthzSmoke({
  command = process.execPath,
  args = ["scripts/headless/run.mjs"],
  cwd = studioRoot,
  env = process.env,
  timeoutMs = 45_000,
  useFakeCodexServer = true
} = {}) {
  const sandbox = await fs.mkdtemp(path.join(os.tmpdir(), "opl-healthz-smoke-"));
  const dataDir = path.join(sandbox, "data");
  const projectsDir = path.join(sandbox, "projects");
  const webRoot = path.join(sandbox, "webui");
  const secretsDir = path.join(dataDir, ".opl-studio");
  await fs.mkdir(secretsDir, { recursive: true, mode: 0o700 });
  await fs.mkdir(path.join(dataDir, "codex"), { recursive: true });
  await fs.mkdir(projectsDir, { recursive: true });
  await fs.mkdir(webRoot, { recursive: true });
  await fs.writeFile(path.join(webRoot, "index.html"), '<!doctype html><div id="root"></div>\n', "utf8");

  const passwordPath = path.join(secretsDir, "webui-password");
  const sessionSecretPath = path.join(secretsDir, "webui-session-secret");
  await fs.writeFile(passwordPath, `${crypto.randomBytes(48).toString("base64url")}\n`, { mode: 0o600 });
  await fs.writeFile(sessionSecretPath, `${crypto.randomBytes(48).toString("base64url")}\n`, { mode: 0o600 });

  const childEnv = {
    ...env,
    HOME: dataDir,
    OPL_DATA_DIR: dataDir,
    XDG_CONFIG_HOME: path.join(dataDir, ".config"),
    XDG_DATA_HOME: path.join(dataDir, ".local", "share"),
    XDG_STATE_HOME: path.join(dataDir, ".local", "state"),
    XDG_CACHE_HOME: path.join(dataDir, ".cache"),
    DSH_HOME: path.join(dataDir, ".dsh"),
    OPL_RUNTIME_ROOT: path.join(dataDir, ".local", "state", "opl", "runtime"),
    OPL_PROJECTS_DIR: projectsDir,
    OPL_WORKSPACE_ROOT: projectsDir,
    OPL_STUDIO_CODEX_CWD: projectsDir,
    OPL_WEBUI_ROOT: env.OPL_WEBUI_ROOT || webRoot,
    OPL_HEADLESS_HOST: "127.0.0.1",
    OPL_HEADLESS_PORT: "0",
    OPL_HEADLESS_SHUTDOWN_TIMEOUT_MS: "3000",
    OPL_WEBUI_PASSWORD_FILE: passwordPath,
    OPL_WEBUI_SESSION_SECRET_FILE: sessionSecretPath,
    ...(useFakeCodexServer
      ? {
          CODEX_APP_SERVER_COMMAND: process.execPath,
          CODEX_APP_SERVER_ARGS: fakeAppServer
        }
      : {})
  };

  const child = spawn(command, args, {
    cwd,
    env: childEnv,
    stdio: ["ignore", "pipe", "pipe"]
  });

  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => {
    stderr = `${stderr}${chunk}`.slice(-6000);
  });

  try {
    const lines = readline.createInterface({ input: child.stdout });
    const listening = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`Headless smoke timed out after ${timeoutMs}ms: ${stderr}`));
      }, timeoutMs);
      child.once("error", (err) => {
        clearTimeout(timer);
        reject(err);
      });
      child.once("exit", (code, signal) => {
        clearTimeout(timer);
        reject(new Error(`Headless smoke exited before listening (code=${code}, signal=${signal}): ${stderr}`));
      });
      lines.on("line", (line) => {
        const trimmed = line.trim();
        if (!trimmed.startsWith("{")) return;
        try {
          const parsed = JSON.parse(trimmed);
          if (parsed.status === "headless_server_listening") {
            clearTimeout(timer);
            resolve(parsed);
          }
        } catch {
          // Ignore non-JSON log lines.
        }
      });
    });

    const baseUrl = `http://127.0.0.1:${listening.port}`;
    const healthRes = await fetch(`${baseUrl}/healthz`);
    if (!healthRes.ok) {
      throw new Error(`/healthz returned HTTP ${healthRes.status}`);
    }
    const healthBody = await healthRes.json();
    if (healthBody?.status !== "ok") {
      throw new Error(`/healthz returned unexpected status payload: ${JSON.stringify(healthBody)}`);
    }

    child.kill("SIGTERM");
    const exit = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Headless smoke process did not stop on SIGTERM")), 6_000);
      child.once("exit", (code, signal) => {
        clearTimeout(timer);
        resolve({ code, signal });
      });
    });
    if (exit.code !== 0) {
      throw new Error(`Headless smoke exited with non-zero code ${exit.code} (signal=${exit.signal}): ${stderr}`);
    }

    return {
      schema: "opl_headless_healthz_smoke.v1",
      status: "passed",
      port: listening.port,
      healthz: healthBody,
      renderer: listening.renderer ?? null
    };
  } finally {
    if (child.exitCode === null) {
      child.kill("SIGKILL");
    }
    await fs.rm(sandbox, { recursive: true, force: true }).catch(() => {});
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const realCodex = process.argv.includes("--real-codex");
  const result = await runHeadlessHealthzSmoke({ useFakeCodexServer: !realCodex });
  process.stdout.write(`${JSON.stringify(result)}\n`);
}
