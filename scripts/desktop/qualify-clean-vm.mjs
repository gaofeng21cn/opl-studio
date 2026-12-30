import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { spawn, spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import tls from "node:tls";
import { fileURLToPath } from "node:url";
import { parseArgs as parseCliArgs } from "node:util";
import { capturePageScreenshot, evaluatePage, evaluatePageStable, waitForPageReady } from "./cdp.mjs";
import { collectFullDaemonProof } from "./full-daemon-proof.mjs";
export { collectFullDaemonProof };
import {
  PREVIEW_PRODUCT,
  loadPreviewSmokeInputs,
  parsePreviewSmokeArgs,
  redactSecrets,
  runPreviewSmoke,
  verifyPreviewIdentity
} from "./preview-smoke.mjs";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const studioVersion = JSON.parse(await readFile(path.join(repositoryRoot, "package.json"), "utf8")).version;
const defaultSourceVm = process.env.OPL_STUDIO_CLEAN_VM_SOURCE || "opl-first-run-no-clt-clean-base-26-5-18";
const defaultGuestUser = process.env.OPL_STUDIO_CLEAN_VM_USER || "admin";
const defaultSshKey = process.env.OPL_STUDIO_CLEAN_VM_SSH_KEY || path.join(os.homedir(), ".ssh", "opl_first_run_tart_ed25519");
const delay = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

export const FULL_OFFLINE_NETWORK_POLICY = 'VM IPv4 and IPv6 public routes rejected; host SSH, loopback, and Electron sandbox preserved';

export function buildFullOfflineReadinessExpression(timeoutMs = 90_000) {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1) throw new Error("Full readiness timeout must be positive");
  return `(async () => {
    const deadline = Date.now() + ${timeoutMs};
    const isMounted = () => Boolean(document.querySelector('[data-testid=opl-studio-root]'));
    while (!isMounted() && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    const appVisible = isMounted();
    const bridgeReady = typeof window.oplStudio?.listThreads === 'function';
    const threads = appVisible && bridgeReady ? await window.oplStudio.listThreads({ limit: 1 }) : null;
    return { appVisible, bridgeReady, threadListValid: Array.isArray(threads?.data), simulated: threads?.simulated === true };
  })()`;
}

export function buildGuestNetworkCommand(isolate) {
  const verb = isolate ? 'add' : 'delete';
  const routes = [['-inet', '0.0.0.0/1', '127.0.0.1'], ['-inet', '128.0.0.0/1', '127.0.0.1'],
    ['-inet6', '::/1', '::1'], ['-inet6', '8000::/1', '::1']];
  return ['set -eu', ...routes.map(([family, network, gateway]) =>
    `sudo -n /sbin/route -n ${verb} ${family} -net ${network}${isolate ? ` ${gateway} -reject` : ''} >/dev/null`),
    ...(isolate ? ['if /usr/bin/nc -G 3 -z 1.1.1.1 443; then exit 1; fi'] : []),
  ].join(' && ');
}

/** Whether Gatekeeper clean-VM runs should pre-admit the quarantined DMG carrier. */
export function shouldAdmitQuarantinedDmg(options) {
  return Boolean(options?.requireGatekeeper);
}

export function buildGuestDmgAdmissionCommand(guestDmg) {
  const dmg = shellQuote(guestDmg);
  return `/usr/bin/xattr -w com.apple.quarantine '0083;00000000;OPL-Release-Qualification;' ${dmg} && /usr/sbin/spctl --assess --type open --context context:primary-signature --verbose=2 ${dmg}`;
}

export function buildGuestFleetBridgeVerifyCommand(guestApp) {
  const manifest = shellQuote(`${guestApp}/Contents/Resources/opl-fleet-bridge/manifest.json`);
  const requirement = shellQuote(
    '=anchor apple generic and identifier "io.github.gaofeng21cn.opl-fleet-bridge" and certificate leaf[subject.OU] = "SVVC4TA784" and certificate leaf[field.1.2.840.113635.100.6.1.13] exists'
  );
  return [
    'set -eu',
    `if [ ! -f ${manifest} ]; then printf '{"status":"not_bundled"}'; exit 0; fi`,
    'receipt="$HOME/Library/Application Support/OPL/state/fleet-bridge-bootstrap-receipt.json"',
    'target="/Applications/OPL Fleet Bridge.app"',
    'ready=0',
    'for _ in $(seq 1 60); do if [ -f "$receipt" ] && [ -d "$target" ]; then ready=1; break; fi; sleep 1; done',
    'test "$ready" = 1',
    `/usr/bin/codesign --verify --deep --strict -R ${requirement} "$target"`,
    '! /usr/bin/pgrep -f "opl-agent-daemon" >/dev/null 2>&1',
    'build="$(/usr/libexec/PlistBuddy -c "Print :CFBundleVersion" "$target/Contents/Info.plist")"',
    'printf \'{"status":"passed","build":"%s","fleetHostDefaultOff":true}\' "$build"'
  ].join(' && ');
}

function invariant(condition, message) {
  if (!condition) throw new Error(message);
}

export function parseInstalledIdentityOutput(value) {
  return JSON.parse(String(value).replace(/\r?\n/g, ""));
}

function shellQuote(value) {
  return `'${String(value).replaceAll("'", "'\"'\"'")}'`;
}

function sha256File(filePath) {
  return createHash("sha256").update(readFileSync(filePath)).digest("hex");
}

export async function prepareRunnerTrustBundle(directory, getCertificates = tls.getCACertificates) {
  const system = getCertificates("system");
  if (system.length === 0) return null;
  const certificates = [...new Set([...getCertificates("default"), ...system])];
  const contents = certificates.join("\n");
  const file = path.join(directory, "runner-system-ca.pem");
  await writeFile(file, contents, { mode: 0o600 });
  return {
    file,
    source: "runner_node_system_and_default_trust",
    certificateCount: certificates.length,
    sha256: createHash("sha256").update(contents).digest("hex"),
    tlsVerificationDisabled: false,
    scope: "transient_guest_process_environment"
  };
}

// Framework already supports `gh api` as its read-only release metadata
// transport. Supply verified public responses, never runner credentials, to
// guests sharing a rate-limited anonymous GitHub egress. Archive downloads and
// digest/version verification still execute through the real guest installer.
export async function preparePublicReleaseMetadata(directory, frameworkArchive, fetchRelease = (endpoint) => {
  const result = spawnSync("gh", ["api", endpoint], { encoding: "utf8", timeout: 60_000, maxBuffer: 24 * 1024 * 1024 });
  invariant(result.status === 0, `Public dependency metadata read failed: ${endpoint}`);
  return JSON.parse(result.stdout);
}) {
  const policy = JSON.parse(run("tar", ["-xOf", frameworkArchive, "one-person-lab/contracts/opl-framework/dependency-release-sources.json"]).stdout);
  const releases = Object.create(null);
  for (const source of Object.values(policy.sources ?? {})) {
    if (source.kind !== "github-release") continue;
    invariant(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(source.repository ?? ""), "Invalid public dependency repository");
    const endpoint = `repos/${source.repository}/releases/latest`;
    const release = await fetchRelease(endpoint);
    // GitHub can redirect a repository to its canonical owner (for example,
    // facebook/zstd -> meta/zstd) while keeping the requested API endpoint.
    // Validate the returned release as an official GitHub release without
    // pinning the response to the pre-redirect repository path.
    invariant(release?.draft === false && release?.prerelease === false && typeof release?.tag_name === "string"
      && /^https:\/\/api\.github\.com\/repos\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/releases\/[1-9][0-9]*$/.test(String(release.url ?? "")), `Invalid stable public dependency metadata: ${endpoint}`);
    releases[endpoint] = release;
  }
  const contents = JSON.stringify({ schema: "opl_clean_vm_public_release_metadata.v1", releases });
  const metadataFile = path.join(directory, "public-release-metadata.json");
  const readerFile = path.join(directory, "public-release-metadata.mjs");
  await writeFile(metadataFile, contents, { mode: 0o600 });
  await writeFile(readerFile, `import fs from "node:fs";
const [method, endpoint, ...extra] = process.argv.slice(2);
const { releases } = JSON.parse(fs.readFileSync(new URL("./public-release-metadata.json", import.meta.url), "utf8"));
if (method !== "api" || extra.length || !Object.hasOwn(releases, endpoint)) process.exit(1);
process.stdout.write(JSON.stringify(releases[endpoint]));
`, { mode: 0o600 });
  return { metadataFile, readerFile, sha256: createHash("sha256").update(contents).digest("hex"),
    endpoints: Object.keys(releases), source: "runner_read_only_public_github_release_metadata", credentialsCopiedToGuest: false,
    guestArchiveDownloadAndDigestVerification: true };
}

export function parseCurrentFirstInstallAttempt(text, appProcessId) {
  try {
    const attempt = JSON.parse(text);
    return attempt.schema === "opl_official_profile_first_install_terminal.v1" && attempt.app_process_id === appProcessId ? attempt : null;
  } catch { return null; }
}

export function buildGuestLaunchCommand({
  appExecutable,
  logPath,
  codexBinary = null,
  frameworkInstallerScript = null,
  frameworkSourceArchive = null,
  frameworkRef = null,
  caBundle = null,
  publicMetadataBin = null,
  managedNodeBin = null,
  managedUpdates = true,
  allowActions = false
}) {
  const extraPath = [publicMetadataBin, managedNodeBin].filter(Boolean).map(shellQuote);
  return [
    extraPath.length > 0 ? `PATH=${extraPath.join(":")}:"$PATH"` : null,
    caBundle ? `NODE_EXTRA_CA_CERTS=${shellQuote(caBundle)}` : null,
    caBundle ? `SSL_CERT_FILE=${shellQuote(caBundle)}` : null,
    codexBinary ? `OPL_CODEX_BIN=${shellQuote(codexBinary)}` : null,
    frameworkInstallerScript ? `OPL_INSTALL_SCRIPT_URL=${shellQuote(`file://${frameworkInstallerScript}`)}` : null,
    frameworkSourceArchive ? `OPL_SOURCE_ARCHIVE_URL=${shellQuote(`file://${frameworkSourceArchive}`)}` : null,
    frameworkRef ? `OPL_FRAMEWORK_SOURCE_COMMIT=${shellQuote(frameworkRef)}` : null,
    allowActions ? "OPL_NATIVE_WORKBENCH_READ_ONLY=0" : null,
    managedUpdates ? null : 'OPL_STUDIO_MANAGED_UPDATES=0',
    "nohup",
    shellQuote(appExecutable),
    "--disable-gpu",
    "--remote-debugging-port=9222",
    "--remote-debugging-address=127.0.0.1",
    `>${shellQuote(logPath)}`,
    "2>&1",
    "& echo $!"
  ].filter(Boolean).join(" ");
}

export function parseArgs(argv) {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const cleanOptions = {
    sourceVm: defaultSourceVm,
    dmg: path.join(repositoryRoot, "out", `one-person-lab-preview-${studioVersion}-mac-arm64.dmg`),
    guestUser: defaultGuestUser,
    sshKey: defaultSshKey,
    vmName: `opl-studio-clean-${stamp}`,
    outPath: path.join(repositoryRoot, "out", "studio-clean-vm-qualification.json"),
    keepVm: false,
    skipClone: false,
    attach: false,
    allowActions: false,
    codexPlatformPackageTarball: null,
    codexVersion: null,
    frameworkSourceArchive: null,
    frameworkRef: null
  };
  const smokeBooleanFlags = new Set(["require-gateway-setup", "require-codex-turn"]);
  const smokeValueFlags = new Set([
    "carrier", "product-name", "bundle-id", "cdp-port", "runtime-profiles",
    "gateway-credentials-file", "codex-turn-hook-file", "codex-turn-prompt",
    "timeout-ms", "app-path", "screenshots-dir"
  ]);
  let parsed;
  try {
    parsed = parseCliArgs({
      args: argv,
      strict: true,
      allowPositionals: false,
      tokens: true,
      options: {
        "keep-vm": { type: "boolean" },
        "skip-clone": { type: "boolean" },
        attach: { type: "boolean" },
        "allow-actions": { type: "boolean" },
        "source-vm": { type: "string" },
        dmg: { type: "string" },
        "guest-user": { type: "string" },
        "ssh-key": { type: "string" },
        "vm-name": { type: "string" },
        out: { type: "string" },
        "codex-platform-package-tarball": { type: "string" },
        "codex-version": { type: "string" },
        "framework-source-archive": { type: "string" },
        "framework-ref": { type: "string" },
        "require-gateway-setup": { type: "boolean" },
        "require-codex-turn": { type: "boolean" },
        carrier: { type: "string" },
        "product-name": { type: "string" },
        "bundle-id": { type: "string" },
        "cdp-port": { type: "string" },
        "runtime-profiles": { type: "string" },
        "gateway-credentials-file": { type: "string" },
        "codex-turn-hook-file": { type: "string" },
        "codex-turn-prompt": { type: "string" },
        "timeout-ms": { type: "string" },
        "app-path": { type: "string" },
        "screenshots-dir": { type: "string" }
      }
    });
  } catch (error) {
    const token = error.message.match(/'([^']+)'/)?.[1]?.split(" ")[0] ?? argv[0];
    if (error.code === "ERR_PARSE_ARGS_INVALID_OPTION_VALUE") throw new Error(`missing value for ${token}`);
    throw new Error(`unsupported argument: ${token}`);
  }
  const smokeArgv = [];
  const requireValue = (token) => {
    invariant(token.value, `missing value for ${token.rawName}`);
    return token.value;
  };
  for (const token of parsed.tokens) {
    if (token.kind !== "option") throw new Error(`unsupported argument: ${token.value ?? "--"}`);
    if (token.name === "keep-vm") cleanOptions.keepVm = true;
    else if (token.name === "skip-clone") cleanOptions.skipClone = true;
    else if (token.name === "attach") cleanOptions.attach = true;
    else if (token.name === "allow-actions") cleanOptions.allowActions = true;
    else if (token.name === "source-vm") cleanOptions.sourceVm = requireValue(token);
    else if (token.name === "dmg") cleanOptions.dmg = path.resolve(requireValue(token));
    else if (token.name === "guest-user") cleanOptions.guestUser = requireValue(token);
    else if (token.name === "ssh-key") cleanOptions.sshKey = path.resolve(requireValue(token));
    else if (token.name === "vm-name") cleanOptions.vmName = requireValue(token);
    else if (token.name === "out") cleanOptions.outPath = path.resolve(requireValue(token));
    else if (token.name === "codex-platform-package-tarball") cleanOptions.codexPlatformPackageTarball = path.resolve(requireValue(token));
    else if (token.name === "codex-version") {
      cleanOptions.codexVersion = requireValue(token).trim();
      invariant(/^[A-Za-z0-9][A-Za-z0-9._+-]*$/.test(cleanOptions.codexVersion), "--codex-version must be a package version");
    } else if (token.name === "framework-source-archive") cleanOptions.frameworkSourceArchive = path.resolve(requireValue(token));
    else if (token.name === "framework-ref") {
      cleanOptions.frameworkRef = requireValue(token).trim();
      invariant(/^[0-9a-f]{40}$/.test(cleanOptions.frameworkRef), "--framework-ref must be an exact lowercase 40-character SHA");
    } else if (smokeBooleanFlags.has(token.name)) smokeArgv.push(token.rawName);
    else if (smokeValueFlags.has(token.name)) smokeArgv.push(token.rawName, requireValue(token));
  }
  const smokeOptions = parsePreviewSmokeArgs(smokeArgv, {
    env: {
      ...process.env,
      OPL_STUDIO_CDP_PORT: process.env.OPL_STUDIO_CDP_PORT || String(19222 + (process.pid % 500))
    }
  });
  invariant(
    Boolean(cleanOptions.codexPlatformPackageTarball) === Boolean(cleanOptions.codexVersion),
    "--codex-platform-package-tarball and --codex-version must be provided together"
  );
  invariant(
    Boolean(cleanOptions.frameworkSourceArchive) === Boolean(cleanOptions.frameworkRef),
    "--framework-source-archive and --framework-ref must be provided together"
  );
  invariant(!cleanOptions.attach || !cleanOptions.allowActions, "--allow-actions cannot be used with --attach");
  invariant(!cleanOptions.attach || !cleanOptions.frameworkSourceArchive, "Framework source preparation cannot be used with --attach");
  return {
    ...cleanOptions,
    ...smokeOptions,
    outPath: smokeOptions.outPath ?? cleanOptions.outPath
  };
}

function run(executable, args, { allowFailure = false, input } = {}) {
  const result = spawnSync(executable, args, { encoding: "utf8", input, maxBuffer: 16 * 1024 * 1024 });
  if (!allowFailure && result.status !== 0) {
    throw new Error(`${path.basename(executable)} failed: ${(result.stderr || result.stdout || "").trim()}`);
  }
  return result;
}

function sshArgs(options, ip, command) {
  return ["-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=no", "-o", "UserKnownHostsFile=/dev/null", "-o", "IdentitiesOnly=yes", "-o", "ConnectTimeout=8", "-i", options.sshKey, `${options.guestUser}@${ip}`, command];
}

function guestRun(options, ip, command, { allowFailure = false } = {}) {
  return run("ssh", sshArgs(options, ip, command), { allowFailure });
}

function scpToGuest(options, ip, source, target) {
  return run("scp", ["-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=no", "-o", "UserKnownHostsFile=/dev/null", "-o", "IdentitiesOnly=yes", "-i", options.sshKey, source, `${options.guestUser}@${ip}:${target}`]);
}

export function buildGuestProcessStopCommand(pid) {
  invariant(Number.isSafeInteger(pid) && pid > 0, "Guest process ID must be a positive integer");
  return `kill -TERM ${pid} 2>/dev/null || true; for attempt in $(seq 1 30); do kill -0 ${pid} 2>/dev/null || exit 0; sleep 1; done; kill -KILL ${pid} 2>/dev/null || true; for attempt in $(seq 1 5); do kill -0 ${pid} 2>/dev/null || exit 0; sleep 1; done; exit 0`;
}

export async function waitForVmIp(vmName, { vmProcess, timeoutMs = 120_000, pollMs = 2_000,
  readIp = () => run("tart", ["ip", vmName], { allowFailure: true }) } = {}) {
  let diagnostics = "";
  let spawnError;
  vmProcess?.stderr?.on("data", (chunk) => { diagnostics = (diagnostics + String(chunk)).slice(-4096); });
  vmProcess?.once("error", (error) => { spawnError = error; });
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (spawnError || (vmProcess && (vmProcess.exitCode !== null || vmProcess.signalCode !== null))) {
      throw new Error(`Tart failed to start ${vmName}: ${spawnError?.message || diagnostics.trim() || `exit=${vmProcess.exitCode}, signal=${vmProcess.signalCode}`}`);
    }
    const result = readIp();
    const ip = result.stdout.trim();
    if (result.status === 0 && ip) return ip;
    await delay(pollMs);
  }
  throw new Error(`timed out waiting for Tart IP for ${vmName}${diagnostics.trim() ? `: ${diagnostics.trim()}` : ""}`);
}

export async function qualifyCleanVm(options, qualifyGuest = qualifyCleanGuest) {
  let receipt;
  if (!options.attach && options.runtimeProfiles?.includes("full")) {
    // Exercise first install independently on the offline and connected guests.
    const offline = await qualifyGuest({
      ...options,
      vmName: options.skipClone ? `${options.vmName}-offline` : options.vmName,
      keepVm: false,
      skipClone: false
    }, true);
    receipt = offline;
    if (offline.status === "passed") {
      const online = await qualifyGuest(options);
      receipt = {
        ...online,
        checks: {
          ...online.checks,
          codex: offline.checks.codex,
          offlineVm: offline.checks.vm,
          offlineInstall: offline.checks.install,
          offlineDistribution: offline.checks.distribution,
          offlineNetwork: offline.checks.offlineNetwork,
          ...(offline.checks.framework_daemon_proof ? { framework_daemon_proof: offline.checks.framework_daemon_proof } : {}),
          ...(offline.checks.fleetBridge ? { offlineFleetBridge: offline.checks.fleetBridge } : {}),
          offlineDmgAdmission: offline.checks.offlineDmgAdmission
        },
        progressEvents: [...offline.progressEvents, ...online.progressEvents]
      };
    }
  } else {
    receipt = await qualifyGuest(options);
  }
  await mkdir(path.dirname(options.outPath), { recursive: true });
  await writeFile(options.outPath, `${JSON.stringify(receipt, null, 2)}\n`);
  return receipt;
}

async function qualifyCleanGuest(options, offline = false) {
  invariant(options.attach || process.platform === "darwin", "Studio clean VM qualification requires macOS host");
  invariant(Number.isInteger(options.cdpPort) && options.cdpPort > 1024, "CDP port must be a valid host port");
  if (!options.attach) {
    await stat(options.dmg);
    await stat(options.sshKey);
    if (options.codexPlatformPackageTarball) await stat(options.codexPlatformPackageTarball);
    if (options.frameworkSourceArchive) await stat(options.frameworkSourceArchive);
  }
  const runRoot = await mkdtemp(path.join(os.tmpdir(), "opl-studio-clean-vm-"));
  const productName = options.productName || PREVIEW_PRODUCT.productName;
  const bundleId = options.bundleId || PREVIEW_PRODUCT.bundleId;
  const fullRuntime = options.runtimeProfiles?.includes("full") === true;
  const externalCodex = !fullRuntime && options.codexPlatformPackageTarball;
  const guestDmg = `/tmp/opl-studio-clean-${process.pid}.dmg`;
  const guestCodexTarball = `/tmp/opl-studio-clean-${process.pid}-codex.tgz`;
  const guestCodexRoot = `/tmp/opl-studio-clean-${process.pid}-codex`;
  const guestCodexBinary = `${guestCodexRoot}/package/vendor/aarch64-apple-darwin/bin/codex`;
  const guestFrameworkArchive = `/tmp/opl-studio-clean-${process.pid}-framework.tar.gz`;
  const guestFrameworkInstaller = `/tmp/opl-studio-clean-${process.pid}-framework-install.sh`;
  const guestCaBundle = `/tmp/opl-studio-clean-${process.pid}-system-ca.pem`;
  const guestMetadataRoot = `/tmp/opl-studio-clean-${process.pid}-public-metadata`;
  const guestApp = `/Applications/${productName}.app`;
  const guestLog = `/tmp/opl-studio-clean-${process.pid}.log`;
  let tartProcess;
  let tunnel;
  let ip = null;
  let guestAppProcessId = null;
  const readFirstInstallAttempt = () => {
    if (!ip || !guestAppProcessId) return null;
    const output = guestRun(options, ip, 'cat "$HOME/Library/Application Support/OPL/state/.official-profile-first-install-attempt.json"', { allowFailure: true });
    return parseCurrentFirstInstallAttempt(output.stdout, guestAppProcessId);
  };
  let smokeInputs = { credentials: null, turnRequest: null };
  const phaseTimeoutMs = Math.min(
    Number.isFinite(options.phaseTimeoutMs) && options.phaseTimeoutMs > 0 ? options.phaseTimeoutMs : 120_000,
    options.timeoutMs
  );
  const progressEvents = [];
  const progress = (event) => {
    const value = { ...event, networkMode: offline ? "offline" : "connected", at: event?.at ?? new Date().toISOString() };
    progressEvents.push(value);
    try { options.progress?.(value); } catch {}
    process.stderr.write(`[opl-studio-clean-vm] ${JSON.stringify(value)}\n`);
  };
  let guestFullRuntimeRoot = null;
  async function collectGuestProof(collector, proofKey, phase) {
    const guestDriver = `/tmp/opl-framework-proof-${process.pid}.mjs`;
    const localDriver = path.join(runRoot, "framework-proof.mjs");
    const resource = `${guestApp}/Contents/Resources/opl-studio-full-runtime`;
    const runtime = guestFullRuntimeRoot ?? `${resource}/runtime/current`;
    const args = { runtime, manifestPath: `${resource}/manifest/full-package-manifest.json`, expectedRootPackageIds: options.expectedRootPackageIds };
    await writeFile(localDriver, `const collect = ${collector.toString()};\nprocess.stdout.write(JSON.stringify(await collect(${JSON.stringify(args)})));\n`);
    scpToGuest(options, ip, localDriver, guestDriver);
    progress({ phase, status: "started" });
    const result = guestRun(options, ip, `${shellQuote(runtime + "/node/bin/node")} ${shellQuote(guestDriver)}`);
    checks[proofKey] = JSON.parse(result.stdout);
    invariant(checks[proofKey].status === "passed", "Full Framework lifecycle did not pass");
    progress({ phase, status: "passed" });
  }

  const checks = {
    codex: options.codexPlatformPackageTarball
      ? {
        status: options.attach ? "skipped" : "pending",
        reason: options.attach ? "attach_mode_does_not_prepare_guest_codex" : null,
        platform: "darwin-arm64",
        package: "@openai/codex-darwin-arm64",
        expectedVersion: options.codexVersion,
        source: path.basename(options.codexPlatformPackageTarball),
        binary: "<guest-temp>/package/vendor/aarch64-apple-darwin/bin/codex",
        injectedVia: "OPL_CODEX_BIN",
        bundleIncluded: false
      }
      : {
        status: "skipped",
        reason: "external_codex_not_provided",
        platform: null,
        package: null,
        expectedVersion: null,
        source: null,
        binary: null,
        injectedVia: null,
        bundleIncluded: false
      },
    framework: options.frameworkSourceArchive
      ? {
        status: "pending",
        expectedRef: options.frameworkRef,
        archive: path.basename(options.frameworkSourceArchive),
        archiveSha256: sha256File(options.frameworkSourceArchive),
        source: "exact_runner_checkout_archive",
        guestInjection: "OPL_SOURCE_ARCHIVE_URL_and_OPL_FRAMEWORK_SOURCE_COMMIT",
        bundleIncluded: false
      }
      : {
        status: "skipped",
        reason: "packaged_full_runtime_or_external_framework_not_provided",
        expectedRef: null,
        bundleIncluded: false
      }
  };
  try {
    if (!options.attach) {
      progress({ phase: "clone_vm", status: "started", vm_name: options.vmName });
      if (!options.skipClone) run("tart", ["clone", options.sourceVm, options.vmName]);
      progress({ phase: "start_vm", status: "started", vm_name: options.vmName });
      tartProcess = spawn("tart", ["run", "--no-graphics", options.vmName], { stdio: ["ignore", "ignore", "pipe"] });
      ip = await waitForVmIp(options.vmName, { vmProcess: tartProcess });
      progress({ phase: "wait_for_ip", status: "passed", vm_name: options.vmName, guest_ip: ip });
      checks.vm = { source: options.sourceVm, clone: options.vmName, ip, started: true };

      scpToGuest(options, ip, options.dmg, guestDmg);
      if (offline) {
        guestRun(options, ip, buildGuestNetworkCommand(true));
        checks.offlineNetwork = { status: 'passed', policy: FULL_OFFLINE_NETWORK_POLICY, publicIpv4Probe: 'blocked' };
      }
      if (shouldAdmitQuarantinedDmg(options)) {
        // Consume the stapled DMG ticket as a downloaded disk image would in
        // both offline and connected guests so freshly notarized apps do not
        // flake on Apple CloudKit online ticket propagation.
        guestRun(options, ip, buildGuestDmgAdmissionCommand(guestDmg));
        const admission = {
          status: 'passed',
          network: offline ? 'public_routes_rejected' : 'connected',
          quarantinePreserved: true
        };
        if (offline) {
          checks.offlineDmgAdmission = admission;
        } else {
          checks.dmgAdmission = admission;
        }
      }
      const install = guestRun(options, ip, [
        "set -e",
        `test ! -e ${JSON.stringify(guestApp)}`,
        `mkdir -p /tmp/opl-studio-clean-${process.pid}/mount`,
        `hdiutil attach -nobrowse -readonly -mountpoint /tmp/opl-studio-clean-${process.pid}/mount ${JSON.stringify(guestDmg)} >/dev/null`,
        `ditto "/tmp/opl-studio-clean-${process.pid}/mount/${productName}.app" ${JSON.stringify(guestApp)}`,
        `hdiutil detach /tmp/opl-studio-clean-${process.pid}/mount >/dev/null`,
        `printf '{"version":"' && plutil -extract CFBundleShortVersionString raw -o - ${JSON.stringify(`${guestApp}/Contents/Info.plist`)} && printf '\",\"productName\":\"' && (plutil -extract CFBundleDisplayName raw -o - ${JSON.stringify(`${guestApp}/Contents/Info.plist`)} || plutil -extract CFBundleName raw -o - ${JSON.stringify(`${guestApp}/Contents/Info.plist`)} ) && printf '\",\"bundleId\":\"' && plutil -extract CFBundleIdentifier raw -o - ${JSON.stringify(`${guestApp}/Contents/Info.plist`)} && printf '\"}'`
      ].join(" && "));
      let installIdentity;
      try { installIdentity = parseInstalledIdentityOutput(install.stdout); } catch { installIdentity = null; }
      checks.install = {
        passed: installIdentity?.productName === productName && installIdentity?.bundleId === bundleId,
        version: installIdentity?.version ?? null,
        app: guestApp,
        identity: installIdentity
      };
      invariant(checks.install.passed, `installed Preview identity mismatch: ${JSON.stringify(installIdentity)}`);
      if (typeof options.verifyInstalledApp === "function") {
        checks.distribution = await options.verifyInstalledApp({
          guestRun: (command) => guestRun(options, ip, command),
          guestApp,
          identity: installIdentity
        });
      }

      if (fullRuntime) {
        const resource = `${guestApp}/Contents/Resources/opl-studio-full-runtime`;
        const manifest = `${resource}/manifest/full-package-manifest.json`;
        const fullManifest = JSON.parse(guestRun(options, ip, [
          "set -eu",
          `test -f ${shellQuote(manifest)}`,
          `test "$(plutil -extract carrier.carrier_id raw -o - ${shellQuote(manifest)})" = opl-studio`,
          `test "$(plutil -extract carrier.runtime_resource_dir raw -o - ${shellQuote(manifest)})" = opl-studio-full-runtime`,
          `cat ${shellQuote(manifest)}`
        ].join(" && ")).stdout);
        if (fullManifest.offline_seed !== undefined) {
          const seed = fullManifest.offline_seed;
          invariant(
            seed && typeof seed === "object" && !Array.isArray(seed)
              && seed.schema === "opl_full_offline_seed.v1"
              && seed.format === "tar.zst"
              && seed.relative_path === "opl-offline-seed.tar.zst"
              && Number.isSafeInteger(seed.size_bytes) && seed.size_bytes > 0
              && typeof seed.sha256 === "string" && /^[0-9a-f]{64}$/i.test(seed.sha256),
            `Invalid Full offline_seed manifest metadata: ${JSON.stringify(seed)}`
          );
          const seedPath = `${resource}/${seed.relative_path}`;
          const guestHome = guestRun(options, ip, [
            "set -eu",
            `test -f ${shellQuote(seedPath)}`,
            `test ! -e ${shellQuote(`${resource}/runtime`)}`,
            `test "$(stat -f %z ${shellQuote(seedPath)})" = ${shellQuote(String(seed.size_bytes))}`,
            `test "$(shasum -a 256 ${shellQuote(seedPath)} | awk '{print $1}')" = ${shellQuote(seed.sha256.toLowerCase())}`,
            'printf "%s" "$HOME"'
          ].join(" && ")).stdout.trim();
          invariant(guestHome.startsWith("/"), "Guest HOME must be an absolute path");
          const installTemplate = String(fullManifest.carrier?.runtime_install_root_template ?? "");
          invariant(installTemplate.startsWith("~/"), "Full manifest runtime_install_root_template must be home-relative");
          guestFullRuntimeRoot = path.posix.join(guestHome, installTemplate.slice(2));
        } else {
          guestRun(options, ip, `test -x ${shellQuote(`${resource}/runtime/current/bin/opl`)}`);
          guestFullRuntimeRoot = `${resource}/runtime/current`;
        }
        const frameworkRef = fullManifest.resolved_refs?.opl_framework?.resolved_commit;
        invariant(/^[0-9a-f]{40}$/.test(frameworkRef), "Full Framework manifest is missing its source commit");
        const api = fullManifest.components?.opl?.framework_api_version ?? "1.0";
        invariant(["1.0", "2.0"].includes(api), "Unsupported Full Framework API version");
        invariant(!options.frameworkRef || frameworkRef === options.frameworkRef, "Packaged Full Framework differs from the frozen source");
        checks.framework = { ...checks.framework, status: "prepared", expectedRef: frameworkRef,
          apiVersion: api, source: "packaged_full_runtime", guestInjection: null, bundleIncluded: true,
          packagedFullManifestValidated: true, archiveCopiedToGuest: false };
      } else if (options.frameworkSourceArchive) {
        scpToGuest(options, ip, options.frameworkSourceArchive, guestFrameworkArchive);
        const packagedManifest = `${guestApp}/Contents/Resources/opl-framework-bootstrap/manifest.json`;
        const packagedInstaller = `${guestApp}/Contents/Resources/opl-framework-bootstrap/opl-install.sh`;
        const packagedRefOut = guestRun(options, ip, [
          "set -eu",
          `test -f ${shellQuote(packagedManifest)}`,
          `test -f ${shellQuote(packagedInstaller)}`,
          `test -f ${shellQuote(guestFrameworkArchive)}`,
          `test "$(plutil -extract schema raw -o - ${shellQuote(packagedManifest)})" = opl_studio_standard_framework_bootstrap.v1`,
          `test "$(plutil -extract installer_sha256 raw -o - ${shellQuote(packagedManifest)})" = "$(shasum -a 256 ${shellQuote(packagedInstaller)} | awk '{print $1}')"`,
          `test "$(plutil -extract installer_size_bytes raw -o - ${shellQuote(packagedManifest)})" = "$(stat -f %z ${shellQuote(packagedInstaller)})"`,
          `test "$(shasum -a 256 ${shellQuote(guestFrameworkArchive)} | awk '{print $1}')" = ${shellQuote(checks.framework.archiveSha256)}`,
          `tar -xOf ${shellQuote(guestFrameworkArchive)} one-person-lab/install.sh > ${shellQuote(guestFrameworkInstaller)}`,
          `chmod 755 ${shellQuote(guestFrameworkInstaller)}`,
          `(plutil -extract framework_ref raw -o - ${shellQuote(packagedManifest)} 2>/dev/null || printf '')`
        ].join(" && "));
        const packagedBootstrapRef = packagedRefOut.stdout.trim() || null;
        checks.framework = {
          ...checks.framework,
          status: "prepared",
          packagedBootstrapRef,
          compositionMode: packagedBootstrapRef === options.frameworkRef ? "same_cohort" : "open_composition",
          packagedInstallerManifestValidated: true,
          archiveCopiedToGuest: true
        };
      }

      if (externalCodex) {
        scpToGuest(options, ip, options.codexPlatformPackageTarball, guestCodexTarball);
        const expectedVersion = `codex-cli ${options.codexVersion}`;
        const verifyCodex = guestRun(options, ip, [
          "set -eu",
          `rm -rf ${shellQuote(guestCodexRoot)}`,
          `mkdir -p ${shellQuote(guestCodexRoot)}`,
          `tar -xzf ${shellQuote(guestCodexTarball)} -C ${shellQuote(guestCodexRoot)}`,
          `codex_bin=${shellQuote(guestCodexBinary)}`,
          'test -x "$codex_bin"',
          'actual_version="$($codex_bin --version)"',
          `test "$actual_version" = ${shellQuote(expectedVersion)}`,
          'printf "%s" "$actual_version"'
        ].join(" && "));
        const actualVersion = verifyCodex.stdout.trim();
        checks.codex = {
          ...checks.codex,
          status: actualVersion === expectedVersion ? "passed" : "partial",
          verifiedVersion: actualVersion,
          preparation: "scp_tarball_tar_extract_guest_temp",
          binaryExecutable: true
        };
        invariant(actualVersion === expectedVersion, `external Codex version mismatch: expected ${expectedVersion}, got ${actualVersion || "<empty>"}`);
      }

      const trust = await prepareRunnerTrustBundle(runRoot);
      if (trust) {
        scpToGuest(options, ip, trust.file, guestCaBundle);
        guestRun(options, ip, `test "$(shasum -a 256 ${shellQuote(guestCaBundle)} | awk '{print $1}')" = ${shellQuote(trust.sha256)}`);
        const { file, ...receipt } = trust;
        checks.trust = { ...receipt, guestCopyVerified: true };
      }
      let metadata;
      if (!fullRuntime && options.frameworkSourceArchive) {
        progress({ phase: "public-dependency-metadata", status: "started" });
        metadata = await preparePublicReleaseMetadata(runRoot, options.frameworkSourceArchive);
        guestRun(options, ip, `mkdir -p ${shellQuote(guestMetadataRoot)}`);
        scpToGuest(options, ip, metadata.metadataFile, `${guestMetadataRoot}/public-release-metadata.json`);
        scpToGuest(options, ip, metadata.readerFile, `${guestMetadataRoot}/public-release-metadata.mjs`);
        const shim = path.join(runRoot, "gh");
        const guestElectronBinary = `${guestApp}/Contents/MacOS/${productName}`;
        await writeFile(
          shim,
          `#!/bin/sh\nif command -v node >/dev/null 2>&1; then\n  exec node ${shellQuote(`${guestMetadataRoot}/public-release-metadata.mjs`)} "$@"\nfi\nELECTRON_RUN_AS_NODE=1 NODE_OPTIONS='' NODE_PATH='' exec ${shellQuote(guestElectronBinary)} ${shellQuote(`${guestMetadataRoot}/public-release-metadata.mjs`)} "$@"\n`,
          { mode: 0o700 }
        );
        scpToGuest(options, ip, shim, `${guestMetadataRoot}/gh`);
        guestRun(options, ip, `test "$(shasum -a 256 ${shellQuote(`${guestMetadataRoot}/public-release-metadata.json`)} | awk '{print $1}')" = ${shellQuote(metadata.sha256)} && chmod 755 ${shellQuote(`${guestMetadataRoot}/gh`)}`);
        const { metadataFile, readerFile, ...receipt } = metadata;
        checks.publicDependencyMetadata = { ...receipt, guestCopyVerified: true };
        progress({ phase: "public-dependency-metadata", status: "passed", endpoints: metadata.endpoints });
      }
      let guestManagedNodeBin = null;
      const legacyPinnedCarrier = !fullRuntime
        && Boolean(options.frameworkSourceArchive)
        && /^[0-9a-f]{40}$/.test(checks.framework?.packagedBootstrapRef ?? "")
        && checks.framework.packagedBootstrapRef !== options.frameworkRef;
      if (legacyPinnedCarrier) {
        progress({
          phase: "open-framework-prebootstrap",
          status: "started",
          packagedBootstrapRef: checks.framework.packagedBootstrapRef,
          candidateFrameworkRef: options.frameworkRef
        });
        const packagedInstaller = `${guestApp}/Contents/Resources/opl-framework-bootstrap/opl-install.sh`;
        guestRun(options, ip, [
          "set -eu",
          ...(bundleId === "cn.onepersonlab.opl" ? [
            'state_dir="$HOME/Library/Application Support/OPL/state"',
            'intent_file="$state_dir/.official-profile-first-install-intent.json"',
            'if [ ! -e "$intent_file" ] && [ ! -e "$state_dir/.official-profile-first-install-attempt.json" ] && [ ! -e "$state_dir/.official-profile-first-install-complete" ] && [ ! -e "$HOME/.opl/one-person-lab" ]; then',
            '  mkdir -p "$state_dir" && chmod 700 "$state_dir"',
            '  (umask 077 && printf \'{"schema":"opl_studio_official_profile_first_install_intent.v1","intent":"first_install","captured_before_runtime_bootstrap":true,"recorded_at":"%s"}\\n\' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$intent_file")',
            'fi'
          ] : []),
          [
            metadata ? `PATH=${shellQuote(guestMetadataRoot)}:"$PATH"` : null,
            trust ? `NODE_EXTRA_CA_CERTS=${shellQuote(guestCaBundle)}` : null,
            trust ? `SSL_CERT_FILE=${shellQuote(guestCaBundle)}` : null,
            externalCodex ? `OPL_CODEX_BIN=${shellQuote(guestCodexBinary)}` : null,
            `OPL_INSTALL_SCRIPT_URL=${shellQuote(`file://${guestFrameworkInstaller}`)}`,
            `OPL_SOURCE_ARCHIVE_URL=${shellQuote(`file://${guestFrameworkArchive}`)}`,
            `OPL_FRAMEWORK_SOURCE_COMMIT=${shellQuote(options.frameworkRef)}`,
            `OPL_FRAMEWORK_SOURCE_REF=${shellQuote(options.frameworkRef)}`,
            `OPL_INSTALL_BRANCH=${shellQuote(options.frameworkRef)}`,
            "OPL_INSTALL_SOURCE_MODE=archive",
            "/bin/bash",
            shellQuote(packagedInstaller),
            "--headless",
            "--skip-packages"
          ].filter(Boolean).join(" ")
        ].join("\n"));
        guestManagedNodeBin = guestRun(
          options,
          ip,
          'ls -d "$HOME/.opl/toolchain"/node-*/bin 2>/dev/null | sort -r | head -n 1 || true'
        ).stdout.trim() || null;
        checks.framework.prebootstrappedForLegacyCarrier = true;
        checks.framework.prebootstrappedManagedNodeBin = guestManagedNodeBin;
        progress({ phase: "open-framework-prebootstrap", status: "passed", candidateFrameworkRef: options.frameworkRef });
      }
      const launchOptions = {
        appExecutable: `${guestApp}/Contents/MacOS/${productName}`,
        logPath: guestLog,
        codexBinary: externalCodex ? guestCodexBinary : null,
        frameworkInstallerScript: !fullRuntime && options.frameworkSourceArchive ? guestFrameworkInstaller : null,
        frameworkSourceArchive: !fullRuntime && options.frameworkSourceArchive ? guestFrameworkArchive : null,
        frameworkRef: fullRuntime ? null : options.frameworkRef,
        caBundle: trust ? guestCaBundle : null,
        publicMetadataBin: metadata ? guestMetadataRoot : null,
        managedNodeBin: guestManagedNodeBin,
        allowActions: options.allowActions
      };
      // Keep the frozen release candidate immutable during clean-VM qualification;
      // offlineRelaunch below explicitly verifies relaunch with automatic updates enabled.
      const launch = buildGuestLaunchCommand({ ...launchOptions, managedUpdates: false });
      progress({ phase: "guest-launch", status: "started" });
      guestAppProcessId = Number(guestRun(options, ip, launch).stdout.trim());
      invariant(Number.isSafeInteger(guestAppProcessId) && guestAppProcessId > 0, "Guest App launch did not return its process ID");
      tunnel = spawn("ssh", ["-N", "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=no", "-o", "UserKnownHostsFile=/dev/null", "-o", "IdentitiesOnly=yes", "-i", options.sshKey, "-L", `${options.cdpPort}:127.0.0.1:9222`, `${options.guestUser}@${ip}`], { stdio: "ignore" });
      if (offline) {
        progress({ phase: "full-offline-first-launch", status: "started" });
        await waitForPageReady({ port: options.cdpPort, timeoutMs: 120_000 });
        const protocol = await evaluatePageStable({ port: options.cdpPort, timeoutMs: 120_000,
          expression: buildFullOfflineReadinessExpression() });
        invariant(protocol?.appVisible === true && protocol.threadListValid === true && protocol.simulated === false,
          `Full offline App Server handshake failed: ${JSON.stringify(protocol)}`);
        const version = guestRun(options, ip, '"$HOME/Library/Application Support/OPL/runtime/current/bin/codex" --version').stdout.trim();
        invariant(!options.codexVersion || version === `codex-cli ${options.codexVersion}`, "Full offline Codex differs from its resolved release identity");
        checks.codex = { status: "passed", expectedVersion: options.codexVersion, verifiedVersion: version,
          source: "packaged_full_offline_seed", bundleIncluded: true, injectedVia: null,
          offlineFirstLaunch: { status: "passed", networkPolicy: FULL_OFFLINE_NETWORK_POLICY,
            gatewayConfigured: false, automaticUpdatesEnabled: false, appVisible: true,
            protocolCalls: ["thread/list"], generationRequested: false } };
        if (checks.framework.apiVersion === "2.0" && options.expectedRootPackageIds?.length) {
          const deadline = Date.now() + options.timeoutMs;
          let attempt = readFirstInstallAttempt();
          while (attempt?.status !== "completed" && attempt?.status !== "failed" && Date.now() < deadline) {
            await delay(Math.min(1000, deadline - Date.now()));
            attempt = readFirstInstallAttempt();
          }
          invariant(attempt?.status === "completed", `Offline Official Profile installation did not complete: ${attempt?.status ?? "missing"}`);
          await collectGuestProof(collectFullDaemonProof, "framework_daemon_proof", "full-offline-daemon-restart");
          checks.framework_daemon_proof.network_mode = "offline";
        }
        const offlineFleetBridge = JSON.parse(guestRun(options, ip, buildGuestFleetBridgeVerifyCommand(guestApp)).stdout);
        progress({ phase: "full-offline-first-launch", status: "passed", version });
        guestRun(options, ip, buildGuestProcessStopCommand(guestAppProcessId));
        if (offlineFleetBridge.status === "passed") {
          guestRun(options, ip, "pkill -TERM -f 'OPL Fleet Bridge.app/Contents/MacOS' 2>/dev/null || true; rm -rf '/Applications/OPL Fleet Bridge.app'");
        }
        guestAppProcessId = Number(guestRun(options, ip, buildGuestLaunchCommand(launchOptions)).stdout.trim());
        invariant(Number.isSafeInteger(guestAppProcessId) && guestAppProcessId > 0, 'Guest offline relaunch did not return its process ID');
        await waitForPageReady({ port: options.cdpPort, timeoutMs: 120_000 });
        const offlineRelaunch = await evaluatePageStable({ port: options.cdpPort, timeoutMs: 120_000,
          expression: buildFullOfflineReadinessExpression() });
        invariant(offlineRelaunch?.appVisible === true && offlineRelaunch.threadListValid === true && offlineRelaunch.simulated === false,
          `Full offline relaunch failed: ${JSON.stringify(offlineRelaunch)}`);
        if (offlineFleetBridge.status === "passed") {
          guestRun(options, ip, 'sleep 3 && test ! -e "/Applications/OPL Fleet Bridge.app" && test -f "$HOME/Library/Application Support/OPL/state/fleet-bridge-bootstrap-receipt.json"');
          checks.fleetBridge = { ...offlineFleetBridge, optOutRespectedOnRelaunch: true };
        } else {
          checks.fleetBridge = offlineFleetBridge;
        }
        checks.codex.offlineRelaunch = { status: 'passed', automaticUpdatesEnabled: true,
          networkPolicy: FULL_OFFLINE_NETWORK_POLICY, gatewayConfigured: false, appVisible: true,
          protocolCalls: ['thread/list'], generationRequested: false };
        progress({ phase: 'full-offline-relaunch', status: 'passed', version });
      }
    }
    if (!offline) {
      progress({ phase: "page-ready", status: "started" });
      await waitForPageReady({ port: options.cdpPort, timeoutMs: 45_000 });
      progress({ phase: "page-ready", status: "passed" });
      smokeInputs = await loadPreviewSmokeInputs(options);
      const identity = options.attach
        ? (options.appPath
          ? await verifyPreviewIdentity({ appPath: options.appPath, productName: options.productName, bundleId: options.bundleId })
          : {
            status: "unavailable",
            reason: "app_path_not_provided",
            expected: { productName: options.productName, bundleId: options.bundleId },
            actual: { productName: null, bundleId: null }
          })
        : {
          status: checks.install?.passed === true ? "passed" : "partial",
          expected: { productName: options.productName, bundleId: options.bundleId },
          actual: checks.install?.identity ?? null,
          app: guestApp
        };
      const smoke = await (options.runSmoke ?? runPreviewSmoke)({
        readFirstInstallAttempt,
        evaluate: (expression, timeoutMs = phaseTimeoutMs) => evaluatePageStable({ port: options.cdpPort, expression, timeoutMs }),
        waitForReady: () => waitForPageReady({ port: options.cdpPort, timeoutMs: phaseTimeoutMs }),
        options: {
          ...options,
          captureScreenshot: options.screenshotsDir
            ? async (name) => {
              await mkdir(options.screenshotsDir, { recursive: true });
              await writeFile(path.join(options.screenshotsDir, `${name}.png`), await capturePageScreenshot({ port: options.cdpPort, timeoutMs: options.timeoutMs }));
            }
            : null
        },
        credentials: smokeInputs.credentials,
        turnRequest: smokeInputs.turnRequest,
        identity,
        progress
      });
      checks.smoke = smoke;
      progress({ phase: "smoke", status: smoke.status, phaseTimeoutMs, blockers: smoke.blockers });
      checks.startup = smoke.checks.startup;
      checks.runtime = smoke.checks.runtime;
      if (!fullRuntime && options.frameworkSourceArchive && ip) {
        const identityResult = guestRun(options, ip, "cat \"$HOME/.opl/one-person-lab/.opl-framework-installed-source-identity.json\"");
        const installedIdentity = JSON.parse(identityResult.stdout);
        const identityPassed = installedIdentity?.schema === "opl_framework_installed_source_identity.v1"
          && installedIdentity.framework_sha === options.frameworkRef
          && installedIdentity.install_mode === "archive";
        checks.framework = {
          ...checks.framework,
          status: identityPassed ? "passed" : "partial",
          installedIdentity
        };
        invariant(identityPassed, "Studio Standard Framework bootstrap did not install the exact injected Framework archive");
      }
      if (fullRuntime && checks.framework.packagedFullManifestValidated && smoke.checks.runtime?.full?.status === 'passed') {
        checks.framework.status = 'passed';
      }
      checks.gateway = smoke.checks.gateway;
      if (!options.attach && ip) {
        const connectedFleetBridge = JSON.parse(guestRun(options, ip, buildGuestFleetBridgeVerifyCommand(guestApp)).stdout);
        if (connectedFleetBridge.status === "passed") {
          const linkDevices = await evaluatePage({
            port: options.cdpPort,
            expression: "window.oplStudio.linkCompanion.readDevices()",
            timeoutMs: options.timeoutMs
          });
          invariant(
            linkDevices?.hostMode !== "embedded",
            `Desktop packaged app unexpectedly retained embedded linkInternet: ${JSON.stringify(linkDevices)}`
          );
          checks.fleetBridge = {
            ...connectedFleetBridge,
            desktopEmbeddedLinkRetired: true,
            desktopLinkManaged: linkDevices?.desktopLinkManaged === true
          };
        } else {
          checks.fleetBridge = connectedFleetBridge;
        }
      }
      checks.update = {
        status: await evaluatePage({ port: options.cdpPort, expression: "window.oplStudio.readNativeAppUpdateStatus()", timeoutMs: options.timeoutMs }),
        publicFeedChecked: false,
        reason: "clean_vm_harness_does_not_mutate_or_require_public_release"
      };
    }
  } catch (error) {
    progress({ phase: "clean-vm", status: "failed", error: redactSecrets(error instanceof Error ? error.message : String(error), [smokeInputs?.credentials?.email, smokeInputs?.credentials?.password].filter(Boolean)) });
    const secretValues = [smokeInputs?.credentials?.email, smokeInputs?.credentials?.password, smokeInputs?.turnRequest?.prompt].filter(Boolean);
    checks.failure = { detail: redactSecrets(error instanceof Error ? error.message : String(error), secretValues) };
    if (ip) checks.guestLog = redactSecrets(guestRun(options, ip, `tail -120 ${guestLog}`, { allowFailure: true }).stdout, secretValues);
  } finally {
    if (ip && (checks.failure || (!offline && checks.smoke?.status !== "passed"))) {
      const secretValues = [smokeInputs?.credentials?.email, smokeInputs?.credentials?.password, smokeInputs?.turnRequest?.prompt].filter(Boolean);
      try {
        checks.guestLog = redactSecrets(guestRun(options, ip, `tail -120 ${shellQuote(guestLog)}`, { allowFailure: true }).stdout, secretValues);
        const attempt = guestRun(options, ip, 'cat "$HOME/Library/Application Support/OPL/state/.official-profile-first-install-attempt.json"', { allowFailure: true });
        if (attempt.stdout.trim()) checks.officialProfileAttempt = JSON.parse(redactSecrets(attempt.stdout, secretValues));
      } catch {
        checks.officialProfileDiagnosticsUnavailable = true;
      }
    }
    if (tunnel && tunnel.exitCode === null) tunnel.kill("SIGTERM");
    if (!options.keepVm && tartProcess && tartProcess.exitCode === null) tartProcess.kill("SIGTERM");
    if (!options.attach && !options.keepVm) run("tart", ["stop", options.vmName], { allowFailure: true });
    if (!options.attach && !options.keepVm) run("tart", ["delete", options.vmName], { allowFailure: true });
    await rm(runRoot, { recursive: true, force: true });
  }
  const frameworkPassed = !options.frameworkSourceArchive || checks.framework?.status === "passed";
  const guestPassed = offline ? checks.codex.offlineRelaunch?.status === "passed" : checks.smoke?.status === "passed" && frameworkPassed;
  const status = !checks.failure && guestPassed ? "passed" : "partial";
  return {
    schema: "opl_studio_macos_clean_vm_qualification.v1",
    status,
    candidate: "opl-studio",
    carrier: options.carrier,
    package: { dmg: options.dmg, bundleIdentifier: bundleId, productName },
    checks,
    phaseTimeoutMs,
    progressEvents,
    cleanVmReady: false,
    releaseReady: false,
    activeShellAdopted: false,
    blockers: [
      ...(checks.failure ? ["clean_vm_execution_incomplete"] : []),
      ...(checks.smoke?.blockers ?? []),
      "App_owner_clean_VM_release_admission_is_separate_from_Studio_candidate_qualification"
    ]
  };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const receipt = await qualifyCleanVm(parseArgs(process.argv.slice(2)));
  process.stdout.write(`${JSON.stringify(receipt, null, 2)}\n`);
  if (receipt.status !== "passed") process.exitCode = 2;
}
