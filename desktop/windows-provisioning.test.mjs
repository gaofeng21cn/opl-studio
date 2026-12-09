import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { createWindowsProvisioner } from "./windows-provisioning.mjs";

function scenario(context, { foreign = false, featureMissing = false, restart = false, bootstrapError = "" } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "opl-wsl-provision-test-"));
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const userDataPath = path.join(root, "data"), resourcesPath = path.join(root, "resources");
  fs.mkdirSync(path.join(resourcesPath, "opl-wsl-host"), { recursive: true });
  fs.writeFileSync(path.join(resourcesPath, "opl-wsl-host/manifest.json"), JSON.stringify({ files: [], bootstrap: { framework_ref: "a".repeat(40) } }));
  let installed = foreign, enabled = !featureMissing;
  const calls = [], progress = [];
  const identity = { schema: "opl_studio_linux_runtime_inspection.v1", protocol_version: 1,
    logical_distribution: "OPL-Linux", physical_distribution: "OPL-Linux", distribution_generation: 1, guest_install_id: "fresh",
    architecture: "x86_64", guest_user: "opl", wsl2: true, codex_home: "/home/opl/.codex", workspace_root: "/home/opl/code",
    native_windows_executor_fallback_allowed: false, active_operation_count: 0,
    codex_path: "/opt/opl/studio-runtime/codex-root/vendor/x86_64-unknown-linux-musl/bin/codex",
    codex_realpath: "/opt/opl/studio-runtime/codex-root/vendor/x86_64-unknown-linux-musl/bin/codex", codex_command_path: "/usr/local/bin/codex",
    framework_path: "/home/opl/.opl/one-person-lab/bin/opl", framework_ref: "a".repeat(40),
    ...Object.fromEntries(["carrier_activation_digest", "bootstrap_digest", "codex_digest", "codex_command_digest", "framework_digest"].map(key => [key, `sha256:${"b".repeat(64)}`])) };
  const spawnImpl = (command, args, options) => {
    calls.push({ command, args, options });
    const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(), kill() {} });
    queueMicrotask(() => {
      let code = 0, out = "";
      const script = args.at(-1);
      if (args.includes("--status")) code = enabled ? 0 : 1;
      else if (script.includes("-Verb RunAs")) { enabled = !restart; }
      else if (script.includes("CurrentVersion\\Lxss")) {
        if (!installed) code = 3;
        else out = JSON.stringify({ name: "OPL-Linux", basePath: foreign ? "C:\\Foreign" : path.win32.join(userDataPath, "wsl/OPL-Linux"), version: 2 });
      }
      else if (args.includes("--install")) installed = true;
      else if (args.includes("/usr/bin/wslpath")) out = "/mnt/c/opl-wsl-host";
      else if (args.includes("/opt/opl/studio-bootstrap/inspect.mjs")) out = JSON.stringify(identity);
      if (args.includes("/bin/bash") && bootstrapError) { code = 17; child.stderr.end(bootstrapError); }
      child.stdout.end(out); child.emit("close", code);
    });
    return child;
  };
  return { calls, progress, userDataPath, provisioner: createWindowsProvisioner({ userDataPath, resourcesPath, platform: "win32", spawnImpl,
    resumeExecutable: "C:\\Apps\\One Person Lab.exe", onProgress: value => progress.push(value), verifyPayload: () => {} }) };
}

test("Windows first install provisions only its owned WSL2 namespace and writes a fresh inspection receipt", async context => {
  const fx = scenario(context);
  const identity = await fx.provisioner.ensureReady();
  assert.equal(identity.schema, "opl_studio_linux_runtime_inspection.v1");
  const install = fx.calls.find(call => call.args.includes("--install"));
  assert.deepEqual(install.args.slice(0, 4), ["--install", "Ubuntu-24.04", "--name", "OPL-Linux"]);
  assert.equal(fx.calls.every(call => call.options.shell === false), true);
  assert.equal(fx.calls.some(call => call.args.includes("--shutdown") || call.args.includes("--unregister") || call.args.includes("--set-default")), false);
  assert.equal(fx.progress.at(-1).stage, "ready");
  assert.equal(JSON.parse(fs.readFileSync(path.join(fx.userDataPath, "installer/receipts/windows-wsl2-ready.json"), "utf8")).identity.guest_install_id, "fresh");
});

test("Windows first install refuses a same-name foreign distribution without running guest bootstrap", async context => {
  const fx = scenario(context, { foreign: true });
  await assert.rejects(fx.provisioner.ensureReady(), { code: "wsl_foreign_distribution" });
  assert.equal(fx.calls.some(call => call.args.includes("/bin/bash")), false);
});

test("guest bootstrap failure preserves the exact safe stage and exit code without raw output", async context => {
  const fx = scenario(context, { bootstrapError: "OPL_BOOTSTRAP_STAGE=framework_install\nprivate-password user@example.invalid https://private.invalid\nOPL_BOOTSTRAP_FAILURE=framework_install:17\n" });
  await assert.rejects(fx.provisioner.ensureReady(), error => {
    assert.equal(error.code, "wsl_guest_bootstrap_failed");
    assert.deepEqual(error.bootstrapFailure, { stage: "framework_install", exitCode: 17, timedOut: false });
    assert.match(error.message, /Stage: framework_install; exit: 17/);
    return true;
  });
  const bytes = fs.readFileSync(path.join(fx.userDataPath, "installer/receipts/windows-wsl2-bootstrap-failed.json"), "utf8");
  assert.doesNotMatch(bytes, /private-password|user@example|private.invalid/);
  assert.deepEqual(JSON.parse(bytes).failure, { stage: "framework_install", exitCode: 17, timedOut: false });
  assert.equal(fs.existsSync(path.join(fx.userDataPath, "installer/receipts/windows-wsl2-ready.json")), false);
});

test("unrecognized guest output cannot become a persisted stage and DNS classification remains intact", async context => {
  const fx = scenario(context, { bootstrapError: "OPL_BOOTSTRAP_STAGE=private_password\nTemporary failure resolving\n" });
  await assert.rejects(fx.provisioner.ensureReady(), error => {
    assert.equal(error.code, "wsl_guest_dns_unavailable");
    assert.equal(error.bootstrapFailure.stage, "unknown");
    return true;
  });
});

test("the packaged Bash error trap reports the failing bootstrap stage and original exit code", () => {
  const script = fs.readFileSync(new URL("./windows-bootstrap.sh", import.meta.url), "utf8");
  const setup = script.slice(0, script.indexOf("payload=${1:"));
  const result = spawnSync("bash", ["-c", `${setup}\nstage framework_install\n(exit 17)\n`], { encoding: "utf8" });
  assert.equal(result.status, 17);
  assert.match(result.stderr, /^OPL_BOOTSTRAP_FAILURE=framework_install:17$/m);
});

test("Windows feature enablement preserves UAC and an explicit restart-resume state", async context => {
  const fx = scenario(context, { featureMissing: true, restart: true });
  await assert.rejects(fx.provisioner.ensureReady(), { code: "wsl_restart_required", restartRequired: true });
  assert.ok(fx.calls.some(call => call.args.at(-1).includes("-Verb RunAs")));
  assert.ok(fx.calls.some(call => call.args.at(-1).includes("RunOnce")));
  assert.equal(fx.calls.some(call => call.args.includes("--install")), false);
});

test("bootstrap installs libatomic1 before payload_validation when packaged Node fails shared-lib preflight", context => {
  const script = fs.readFileSync(new URL("./windows-bootstrap.sh", import.meta.url), "utf8");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "opl-bootstrap-libatomic-"));
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const bin = path.join(root, "bin");
  const payload = path.join(root, "mnt", "c", "opl-wsl-host");
  const nodeStage = path.join(root, "node-stage");
  const optRuntime = path.join(root, "opt-runtime");
  const marker = path.join(root, "libatomic-installed");
  const callsLog = path.join(root, "apt-calls.log");
  fs.mkdirSync(bin, { recursive: true });
  fs.mkdirSync(path.join(nodeStage, "bin"), { recursive: true });
  fs.mkdirSync(path.join(payload, "runtime"), { recursive: true });
  fs.writeFileSync(path.join(bin, "id"), "#!/bin/sh\necho 0\n", { mode: 0o755 });
  fs.writeFileSync(path.join(bin, "apt-get"), `#!/bin/sh\necho "$*" >> "${callsLog}"\ncase "$*" in *libatomic1*) touch "${marker}";; esac\nexit 0\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(nodeStage, "bin", "node"), `#!/bin/sh\n[ -f "${marker}" ] || exit 127\necho "v26.14.0"\n`, { mode: 0o755 });
  assert.equal(spawnSync("tar", ["-czf", path.join(payload, "runtime", "node.tar.gz"), "-C", nodeStage, "bin"], {
    env: { ...process.env, COPYFILE_DISABLE: "1" },
    encoding: "utf8"
  }).status, 0);
  fs.writeFileSync(path.join(payload, "runtime", "codex.tar.gz"), "dummy-codex-tarball");
  const preflight = script.slice(0, script.indexOf("# The host already verifies"));
  const harness = preflight
    .replace('payload=${1:?Missing packaged Linux payload}', `payload="${payload}"`)
    .replace('[[ "$payload" == /mnt/*/opl-wsl-host ]]', '[[ "$payload" == */mnt/*/opl-wsl-host ]]');
  const res = spawnSync("bash", ["-c", harness], {
    env: { ...process.env, PATH: `${bin}:${process.env.PATH ?? ""}`, OPL_STUDIO_RUNTIME_ROOT: optRuntime },
    encoding: "utf8"
  });
  assert.equal(res.status, 0, res.stderr);
  assert.equal(fs.existsSync(marker), true);
  assert.match(fs.readFileSync(callsLog, "utf8"), /install -y --no-install-recommends libatomic1/);
  const bootstrapSource = fs.readFileSync(new URL("./windows-bootstrap.sh", import.meta.url), "utf8");
  assert.match(
    bootstrapSource,
    /install -d -m 0700 -o opl -g opl \/home\/opl\/\.local \/home\/opl\/\.local\/state \/home\/opl\/\.local\/state\/opl/
  );
  assert.match(
    bootstrapSource,
    /chown opl:opl \/home\/opl\/\.local \/home\/opl\/\.local\/state \/home\/opl\/\.local\/state\/opl/
  );
});

test("Windows provisioning prefers pre-baked wsl --import base over Ubuntu web-download and falls back safely", async context => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "opl-wsl-base-test-"));
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const userDataPath = path.join(root, "data");
  const resourcesPath = path.join(root, "resources");
  fs.mkdirSync(path.join(resourcesPath, "opl-wsl-host/runtime"), { recursive: true });
  const rawTar = Buffer.from("fake-rootfs-tar-payload-bytes");
  const expectedSha = crypto.createHash("sha256").update(rawTar).digest("hex");
  const wslBaseArchive = path.join(resourcesPath, "opl-wsl-host/runtime/opl-wsl-base-x64.tar");
  fs.writeFileSync(wslBaseArchive, rawTar);
  fs.writeFileSync(path.join(resourcesPath, "opl-wsl-host/manifest.json"), JSON.stringify({
    files: [{ path: "runtime/opl-wsl-base-x64.tar", sha256: expectedSha }],
    bootstrap: {
      framework_ref: "a".repeat(40),
      wsl_base: { schema: "opl_windows_wsl_base.v1", path: "runtime/opl-wsl-base-x64.tar", sha256: expectedSha, size_bytes: rawTar.length }
    }
  }));

  let registered = false;
  const calls = [];
  const identity = { schema: "opl_studio_linux_runtime_inspection.v1", protocol_version: 1,
    logical_distribution: "OPL-Linux", physical_distribution: "OPL-Linux", distribution_generation: 1, guest_install_id: "base-import",
    architecture: "x86_64", guest_user: "opl", wsl2: true, codex_home: "/home/opl/.codex", workspace_root: "/home/opl/code",
    native_windows_executor_fallback_allowed: false, active_operation_count: 0,
    codex_path: "/opt/opl/studio-runtime/codex-root/vendor/x86_64-unknown-linux-musl/bin/codex",
    codex_realpath: "/opt/opl/studio-runtime/codex-root/vendor/x86_64-unknown-linux-musl/bin/codex", codex_command_path: "/usr/local/bin/codex",
    framework_path: "/home/opl/.opl/one-person-lab/bin/opl", framework_ref: "a".repeat(40),
    ...Object.fromEntries(["carrier_activation_digest", "bootstrap_digest", "codex_digest", "codex_command_digest", "framework_digest"].map(key => [key, `sha256:${"b".repeat(64)}`])) };

  const spawnImpl = (_cmd, args) => {
    calls.push(args);
    const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(), kill() {} });
    queueMicrotask(() => {
      let code = 0, out = "";
      const last = args.at(-1);
      if (last.includes("CurrentVersion\\Lxss")) {
        if (!registered) code = 3;
        else out = JSON.stringify({ name: "OPL-Linux", basePath: path.win32.join(userDataPath, "wsl/OPL-Linux"), version: 2 });
      } else if (args.includes("--import")) {
        registered = true;
      } else if (args.includes("/usr/bin/wslpath")) {
        out = "/mnt/c/opl-wsl-host";
      } else if (args.includes("/opt/opl/studio-bootstrap/inspect.mjs")) {
        out = JSON.stringify(identity);
      }
      child.stdout.end(out);
      child.emit("close", code);
    });
    return child;
  };
  const prov = createWindowsProvisioner({ userDataPath, resourcesPath, platform: "win32", spawnImpl, verifyPayload: () => {} });
  const res = await prov.ensureReady();
  assert.equal(res.guest_install_id, "base-import");
  assert.equal(calls.some(a => a[0] === "--import" && a[1] === "OPL-Linux" && a.includes("--version")), true);
  assert.equal(calls.some(a => a.includes("--install")), false);

  // Also check CDN mirror fallback to default Ubuntu-24.04 when mirror fails.
  const root2 = fs.mkdtempSync(path.join(os.tmpdir(), "opl-wsl-base-fallback-"));
  context.after(() => fs.rmSync(root2, { recursive: true, force: true }));
  const data2 = path.join(root2, "data"), res2 = path.join(root2, "resources");
  fs.mkdirSync(path.join(res2, "opl-wsl-host"), { recursive: true });
  fs.writeFileSync(path.join(res2, "opl-wsl-host/manifest.json"), JSON.stringify({
    files: [],
    bootstrap: {
      framework_ref: "a".repeat(40),
      wsl_base: { schema: "opl_windows_wsl_base.v1", urls: ["https://mirror.invalid/base.tar.zst"], sha256: "f".repeat(64), size_bytes: 128 }
    }
  }));
  let reg2 = false;
  const calls2 = [];
  const spawn2 = (_cmd, args) => {
    calls2.push(args);
    const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(), kill() {} });
    queueMicrotask(() => {
      let code = 0, out = "";
      const last = args.at(-1);
      if (last.includes("CurrentVersion\\Lxss")) {
        if (!reg2) code = 3;
        else out = JSON.stringify({ name: "OPL-Linux", basePath: path.win32.join(data2, "wsl/OPL-Linux"), version: 2 });
      } else if (args.includes("--install")) {
        reg2 = true;
      } else if (args.includes("/usr/bin/wslpath")) {
        out = "/mnt/c/opl-wsl-host";
      } else if (args.includes("/opt/opl/studio-bootstrap/inspect.mjs")) {
        out = JSON.stringify(identity);
      }
      child.stdout.end(out);
      child.emit("close", code);
    });
    return child;
  };
  const prov2 = createWindowsProvisioner({
    userDataPath: data2, resourcesPath: res2, platform: "win32", spawnImpl: spawn2,
    fetchImpl: async () => ({ ok: false, status: 503 }), verifyPayload: () => {}
  });
  await prov2.ensureReady();
  assert.equal(calls2.some(a => a.includes("--install") && a.includes("Ubuntu-24.04")), true);
});
