// src/companion.ts
import { randomBytes as randomBytes2, randomUUID as randomUUID4 } from "node:crypto";
import { realpath as realpath3 } from "node:fs/promises";
import { hostname as hostname2 } from "node:os";
import { join as join9 } from "node:path";
import { pipeline } from "node:stream/promises";
import { promisify as promisify6 } from "node:util";
import { gzip } from "node:zlib";

// src/push.ts
import { join as join2 } from "node:path";

// src/push-crypto.ts
import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  createPrivateKey,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync
} from "node:crypto";
var KEM_ID = Buffer.from([0, 32]), KDF_ID = Buffer.from([0, 1]), AEAD_KEY_BYTES = 32, NONCE_BYTES = 12, INFO = Buffer.from("opl-link-push-v1", "utf8"), KEM_SUITE = Buffer.concat([Buffer.from("KEM"), KEM_ID]), HPKE_SUITE = Buffer.concat([Buffer.from("HPKE"), KEM_ID, KDF_ID, Buffer.from([0, 2])]), X25519_PUBLIC_PREFIX = Buffer.from("302a300506032b656e032100", "hex"), X25519_PRIVATE_PREFIX = Buffer.from("302e020100300506032b656e04220420", "hex");
function rawPublicKey(key) {
  let der = key.export({ type: "spki", format: "der" });
  if (!der.subarray(0, X25519_PUBLIC_PREFIX.length).equals(X25519_PUBLIC_PREFIX)) throw new Error("Invalid X25519 public key");
  return der.subarray(X25519_PUBLIC_PREFIX.length);
}
function publicKey(raw) {
  if (raw.length !== 32) throw new Error("X25519 public key must be 32 bytes");
  return createPublicKey({ key: Buffer.concat([X25519_PUBLIC_PREFIX, raw]), type: "spki", format: "der" });
}
function privateKey(raw) {
  if (raw.length !== 32) throw new Error("X25519 private key must be 32 bytes");
  return createPrivateKey({ key: Buffer.concat([X25519_PRIVATE_PREFIX, raw]), type: "pkcs8", format: "der" });
}
function labeledExtract(salt, suite, label, ikm) {
  return createHmac("sha256", salt.length ? salt : Buffer.alloc(32)).update(Buffer.concat([Buffer.from("HPKE-v1"), suite, Buffer.from(label), ikm])).digest();
}
function labeledExtractExpand(salt, suite, extractLabel, ikm, expandLabel, context, length) {
  let labeledIKM = Buffer.concat([Buffer.from("HPKE-v1"), suite, Buffer.from(extractLabel), ikm]), size = Buffer.alloc(2);
  size.writeUInt16BE(length);
  let labeledInfo = Buffer.concat([size, Buffer.from("HPKE-v1"), suite, Buffer.from(expandLabel), context]);
  return Buffer.from(hkdfSync("sha256", labeledIKM, salt, labeledInfo, length));
}
function keySchedule(sharedSecret, info) {
  let pskIDHash = labeledExtract(Buffer.alloc(0), HPKE_SUITE, "psk_id_hash", Buffer.alloc(0)), infoHash = labeledExtract(Buffer.alloc(0), HPKE_SUITE, "info_hash", info), context = Buffer.concat([Buffer.from([0]), pskIDHash, infoHash]);
  return {
    key: labeledExtractExpand(sharedSecret, HPKE_SUITE, "secret", Buffer.alloc(0), "key", context, AEAD_KEY_BYTES),
    nonce: labeledExtractExpand(sharedSecret, HPKE_SUITE, "secret", Buffer.alloc(0), "base_nonce", context, NONCE_BYTES)
  };
}
function decode(value) {
  if (Buffer.isBuffer(value)) return value;
  let bytes = Buffer.from(value, "base64");
  if (bytes.toString("base64") !== value && bytes.toString("base64url") !== value) throw new Error("Invalid base64");
  return bytes;
}
function sealPushPayload(plaintext, recipientPublicKey, options = {}) {
  let recipient = decode(recipientPublicKey), ephemeral = options.encapsulatedPrivateKey ? privateKey(options.encapsulatedPrivateKey) : generateKeyPairSync("x25519").privateKey, enc = rawPublicKey(createPublicKey(ephemeral)), dh = diffieHellman({ privateKey: ephemeral, publicKey: publicKey(recipient) }), sharedSecret = labeledExtractExpand(Buffer.alloc(0), KEM_SUITE, "eae_prk", dh, "shared_secret", Buffer.concat([enc, recipient]), 32), { key, nonce } = keySchedule(sharedSecret, INFO), cipher = createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(options.aad ?? Buffer.alloc(0));
  let ciphertext = Buffer.concat([cipher.update(typeof plaintext == "string" ? Buffer.from(plaintext, "utf8") : plaintext), cipher.final(), cipher.getAuthTag()]);
  return { encapsulatedKey: enc, ciphertext, enc: enc.toString("base64url"), ct: ciphertext.toString("base64url") };
}

// src/runtime.ts
import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { access, lstat, mkdir, open, rename, rm, stat } from "node:fs/promises";
import { delimiter, dirname, isAbsolute, join, resolve } from "node:path";

// src/types.ts
var LinkError = class extends Error {
  constructor(code, message, httpStatus = 400) {
    super(message);
    this.code = code;
    this.httpStatus = httpStatus;
  }
  code;
  httpStatus;
}, isRecord = (value) => value !== null && typeof value == "object" && !Array.isArray(value), fields = (value) => isRecord(value) ? value : {}, string = (value) => typeof value == "string" ? value : "", array = (value) => Array.isArray(value) ? value : [];
function required(value, name2, max = 200) {
  if (typeof value != "string" || !value.trim() || value.length > max || value.includes("\0"))
    throw new LinkError("invalid_link_request", name2 + " is invalid");
  return value;
}
function threadNotFound() {
  return new LinkError("link_thread_not_found", "Conversation is unavailable", 404);
}

// src/runtime.ts
var sha256 = (value) => createHash("sha256").update(value).digest("hex");
function stableJson(value) {
  return JSON.stringify(value, (_, field) => isRecord(field) ? Object.fromEntries(Object.keys(field).sort().map((key) => [key, field[key]])) : field);
}
async function findBinary(command, env = process.env) {
  let candidates = isAbsolute(command) || /[/\\]/.test(command) ? [resolve(command)] : (env.PATH ?? "").split(delimiter).filter(Boolean).map((directory2) => resolve(directory2, command)), suffixes = process.platform === "win32" && !/\.\w+$/.test(command) ? (env.PATHEXT ?? ".EXE;.CMD;.BAT").split(";") : [""];
  for (let candidate of candidates)
    for (let suffix of suffixes) {
      let file = candidate + suffix;
      try {
        if (!(await stat(file)).isFile()) continue;
        return await access(file, constants.X_OK), file;
      } catch {
      }
    }
}
async function privateDirectory(path2) {
  await mkdir(path2, { recursive: !0, mode: 448 });
  let info = await lstat(path2);
  if (!info.isDirectory() || process.platform !== "win32" && (info.uid !== process.getuid?.() || (info.mode & 63) !== 0))
    throw new LinkError("link_private_directory_required", "Use an owner-only data directory: " + path2);
}
async function readPrivateJson(path2, maxBytes = 4 * 1024 * 1024) {
  let file = await open(path2, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    let info = await file.stat();
    if (!info.isFile() || info.size > maxBytes || process.platform !== "win32" && (info.uid !== process.getuid?.() || (info.mode & 4095) !== 384))
      throw new LinkError("link_private_file_required", "Invalid private data file");
    return JSON.parse(await file.readFile("utf8"));
  } finally {
    await file.close();
  }
}
async function writePrivateJson(path2, value) {
  let temporary = path2 + "." + randomUUID() + ".tmp";
  try {
    let file = await open(temporary, "wx", 384);
    try {
      await file.writeFile(JSON.stringify(value)), await file.sync();
    } finally {
      await file.close();
    }
    if (await rename(temporary, path2), process.platform !== "win32") {
      let directory2 = await open(dirname(path2), "r");
      try {
        await directory2.sync();
      } finally {
        await directory2.close();
      }
    }
  } finally {
    await rm(temporary, { force: !0 });
  }
}
function errorCode(error) {
  return isRecord(error) && typeof error.code == "string" ? error.code : void 0;
}

// src/push.ts
var PUSH_STATE = "link-host-push.json", MAX_PLAINTEXT_BYTES = 2800;
function invalidRegistration() {
  return new LinkError("invalid_link_push_registration", "Invalid push registration");
}
function parsePushRegistration(value) {
  let { apnsToken, publicKey: publicKey2, sandbox, bundleId } = value;
  if (Object.keys(value).some((key2) => !["apnsToken", "publicKey", "sandbox", "bundleId"].includes(key2)) || typeof apnsToken != "string" || !/^(?:[0-9a-fA-F]{2}){1,256}$/.test(apnsToken) || typeof publicKey2 != "string" || !/^[A-Za-z0-9+/_-]{43}=?$/.test(publicKey2) || sandbox !== void 0 && typeof sandbox != "boolean" || bundleId !== void 0 && (typeof bundleId != "string" || !/^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/.test(bundleId) || bundleId.length > 255))
    throw invalidRegistration();
  let key = Buffer.from(publicKey2, "base64");
  if (key.length !== 32 || key.toString("base64") !== publicKey2 && key.toString("base64url") !== publicKey2)
    throw invalidRegistration();
  return {
    apnsToken: apnsToken.toLowerCase(),
    publicKey: key.toString("base64url"),
    ...sandbox === void 0 ? {} : { sandbox },
    ...bundleId === void 0 ? {} : { bundleId }
  };
}
var PushRegistrations = class _PushRegistrations {
  constructor(file, registrations) {
    this.file = file;
    this.registrations = registrations;
  }
  file;
  registrations;
  writes = Promise.resolve();
  static async open(dataDir) {
    let file = join2(dataDir, PUSH_STATE), value = await readPrivateJson(file).catch((error) => {
      if (errorCode(error) === "ENOENT") return { version: 1, devices: {} };
      throw error;
    });
    if (!isRecord(value) || value.version !== 1 || !isRecord(value.devices)) throw invalidRegistration();
    let entries = Object.entries(value.devices).map(([id, registration]) => {
      if (!isRecord(registration)) throw invalidRegistration();
      return [id, parsePushRegistration(registration)];
    });
    return new _PushRegistrations(file, new Map(entries));
  }
  entries() {
    return this.registrations.entries();
  }
  update(deviceId, registration, verify) {
    let write = this.writes.then(async () => {
      if (verify?.(), !registration && !this.registrations.has(deviceId)) return;
      let next = new Map(this.registrations);
      registration ? next.set(deviceId, registration) : next.delete(deviceId), await writePrivateJson(this.file, { version: 1, devices: Object.fromEntries(next) }), this.registrations = next;
    });
    return this.writes = write.catch(() => {
    }), write;
  }
  close() {
    return this.writes;
  }
};
function pushPlaintext(event, hostId, threadId, turnId) {
  if (!threadId) return;
  let body;
  switch (event.method) {
    case "turn/completed":
      body = event.params.failure || string(fields(event.params.turn).status) === "failed" ? "\u4EFB\u52A1\u6267\u884C\u5931\u8D25" : "\u4EFB\u52A1\u5DF2\u5B8C\u6210";
      break;
    case "turn/stalled":
      body = "\u4EFB\u52A1\u957F\u65F6\u95F4\u65E0\u8FDB\u5C55";
      break;
    case "codex/server-request":
      body = "\u4EFB\u52A1\u7B49\u5F85\u4F60\u7684\u786E\u8BA4";
      break;
    default:
      return;
  }
  let requestId = event.method === "codex/server-request" ? event.params.id : void 0, plaintext = Buffer.from(JSON.stringify({
    v: 1,
    type: event.method,
    hostId,
    threadId,
    ...turnId ? { turnId } : {},
    ...typeof requestId == "string" || typeof requestId == "number" ? { requestId } : {},
    title: "OPL Link",
    body
  }));
  return plaintext.length <= MAX_PLAINTEXT_BYTES ? plaintext : void 0;
}
function sealPushDelivery(plaintext, { apnsToken, publicKey: publicKey2, sandbox }) {
  let { enc, ct } = sealPushPayload(plaintext, publicKey2);
  return { apnsToken, enc, ct, v: 1, ...sandbox === void 0 ? {} : { sandbox } };
}

// src/desktop.ts
import { execFile as execFileCallback3 } from "node:child_process";
import { randomBytes, randomUUID as randomUUID2 } from "node:crypto";
import { existsSync as existsSync2 } from "node:fs";
import { mkdir as mkdir4, open as open4, readFile as readFile3, rename as rename4, rm as rm4, stat as stat4 } from "node:fs/promises";
import { homedir as homedir2, hostname, tmpdir } from "node:os";
import { dirname as dirname4, join as join5, posix as posixPath3 } from "node:path";
import { promisify as promisify3 } from "node:util";

// src/crossdesk-sidecar.ts
import { execFile as execFileCallback2, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir as mkdir3, open as open3, readFile as readFile2, rename as rename3, rm as rm3, stat as stat3 } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname as dirname3, join as join4, posix as posixPath2, resolve as resolve3 } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify as promisify2 } from "node:util";

// src/crossdesk-installer.ts
import { execFile as execFileCallback } from "node:child_process";
import { chmod, mkdir as mkdir2, open as open2, readdir, readFile, rename as rename2, rm as rm2, stat as stat2 } from "node:fs/promises";
import { dirname as dirname2, join as join3, posix as posixPath, resolve as resolve2, sep } from "node:path";
import { promisify } from "node:util";
var execFile = promisify(execFileCallback), CROSSDESK_INSTALL_RECEIPT_SCHEMA = "opl_crossdesk_install_receipt.v1";
var DEFAULT_OPL_MIRROR_BASE = ["https:", "", "dl.medopl.com"].join("/"), GITHUB_OPL_ORG_BASE = ["https:", "", "github.com", "gaofeng21cn"].join("/"), MAX_ARCHIVE_BYTES = 96 * 1024 * 1024, MAX_UNCOMPRESSED_BYTES = 192 * 1024 * 1024;
var SHA256_HEX_RE = /^[0-9a-f]{64}$/i;
function cleanStr(value) {
  if (typeof value != "string") return;
  let trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : void 0;
}
function resolveCrossDeskPlatformKey(platform = process.platform, arch = process.arch) {
  if (platform === "darwin")
    return arch === "arm64" ? "darwin-arm64" : arch === "x64" ? "darwin-x64" : void 0;
  if (platform === "win32")
    return arch === "x64" || arch === "arm64" ? "win32-x64" : void 0;
}
function sanitizeArchiveEntryPath(rawName) {
  let cleaned = rawName.replace(/\\/g, "/").replace(/^\.\/+/, "").trim();
  if (!cleaned || cleaned.startsWith("/") || /^[A-Za-z]:/.test(cleaned)) return;
  let norm = posixPath.normalize(cleaned);
  if (!(!norm || norm === "." || norm.startsWith("../") || norm === ".." || norm.includes("/../")) && !norm.split("/").some((seg) => seg === ".DS_Store" || seg.startsWith("._")))
    return norm;
}
function resolveCrossDeskInstallReceiptPath(sidecarDir) {
  return join3(sidecarDir, "install-receipt.json");
}
function resolveCrossDeskRuntimeRoot(sidecarDir) {
  return join3(sidecarDir, "runtime");
}
async function readVerifiedCrossDeskInstallReceipt(sidecarDir, options = {}) {
  let receiptPath = resolveCrossDeskInstallReceiptPath(sidecarDir), raw;
  try {
    raw = await readPrivateJson(receiptPath, 32 * 1024);
  } catch {
    return;
  }
  if (!isRecord(raw) || raw.schema !== CROSSDESK_INSTALL_RECEIPT_SCHEMA) return;
  let platformKey = cleanStr(raw.platformKey);
  if (!platformKey || options.platformKey && platformKey !== options.platformKey) return;
  let slotId = cleanStr(raw.slotId), binaryRelPath = cleanStr(raw.binaryRelPath), sha2562 = cleanStr(raw.sha256), version = cleanStr(raw.version) ?? "unknown", asset = cleanStr(raw.asset) ?? "", sourceUrl = cleanStr(raw.sourceUrl) ?? "", installedAt = cleanStr(raw.installedAt) ?? "";
  if (!slotId || !/^[0-9a-f]{12,64}$/i.test(slotId) || !binaryRelPath || !sha2562 || !SHA256_HEX_RE.test(sha2562))
    return;
  let safeRel = sanitizeArchiveEntryPath(binaryRelPath);
  if (!safeRel) return;
  let slotDir = join3(resolveCrossDeskRuntimeRoot(sidecarDir), slotId), binaryPath = resolve2(slotDir, ...safeRel.split("/"));
  if (binaryPath.startsWith(resolve2(slotDir) + sep)) {
    try {
      let info = await stat2(binaryPath);
      if (!info.isFile() || info.size <= 0) return;
    } catch {
      return;
    }
    return {
      receipt: {
        schema: CROSSDESK_INSTALL_RECEIPT_SCHEMA,
        platformKey,
        version,
        asset,
        sha256: sha2562.toLowerCase(),
        slotId,
        binaryRelPath: safeRel,
        sourceUrl,
        installedAt
      },
      binaryPath
    };
  }
}

// src/crossdesk-sidecar.ts
var execFile2 = promisify2(execFileCallback2), DEFAULT_CROSSDESK_HOST = "desk.medopl.com", DEFAULT_CROSSDESK_PORT = 443;
var CROSSDESK_PASSWORD_RE = /^[A-Za-z0-9]{6}$/, DEVICE_ID_RE = /^[A-Za-z0-9_-]{6,32}$/;
function cleanString(value) {
  if (typeof value != "string") return;
  let trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : void 0;
}
function windowsPathToWsl(rawPath) {
  let normalized = rawPath.trim().replace(/\\/g, "/"), match = /^([a-zA-Z]):\/(.*)$/.exec(normalized);
  if (match) return posixPath2.join("/mnt", match[1].toLowerCase(), match[2]);
  if (normalized.startsWith("/")) return normalized;
}
function isWsl(platform = process.platform, env = process.env) {
  if (platform !== "linux") return !1;
  if (cleanString(env.WSL_DISTRO_NAME) || cleanString(env.WSL_INTEROP)) return !0;
  if (env.OPL_DISABLE_WSL_PROBE === "1") return !1;
  try {
    return existsSync("/proc/sys/fs/binfmt_misc/WSLInterop");
  } catch {
    return !1;
  }
}
function normalizeCrossDeskDeviceId(raw) {
  let cleaned = cleanString(raw);
  if (!cleaned) return;
  let compact = cleaned.replace(/\s+/g, "");
  return DEVICE_ID_RE.test(compact) ? compact : void 0;
}
function isValidCrossDeskPassword(value) {
  return typeof value == "string" && CROSSDESK_PASSWORD_RE.test(value);
}
async function resolveCrossDeskConfigPath(options = {}) {
  let platform = options.platform ?? process.platform, env = options.env ?? process.env, resolvedHome = options.home ?? (cleanString(env.HOME) || homedir());
  if (platform === "win32") {
    let localAppData = cleanString(env.LOCALAPPDATA) ?? join4(resolvedHome, "AppData", "Local");
    return join4(localAppData, "CrossDesk", "config.ini");
  }
  if (isWsl(platform, env)) {
    let overrideLocal = cleanString(env.OPL_WINDOWS_LOCALAPPDATA), convertedOverride = overrideLocal ? windowsPathToWsl(overrideLocal) : void 0;
    if (convertedOverride)
      return posixPath2.join(convertedOverride, "CrossDesk", "config.ini");
    try {
      let { stdout } = await execFile2("cmd.exe", ["/c", "echo", "%LOCALAPPDATA%"], { timeout: 3e3, windowsHide: !0, env }), rawLocal = cleanString(stdout.split(/\r?\n/)[0]);
      if (rawLocal && !rawLocal.includes("%LOCALAPPDATA%")) {
        let wslLocal = windowsPathToWsl(rawLocal);
        if (wslLocal && existsSync(posixPath2.dirname(wslLocal)))
          return posixPath2.join(wslLocal, "CrossDesk", "config.ini");
      }
    } catch {
    }
  }
  let cacheHome = cleanString(env.XDG_CACHE_HOME) ?? join4(resolvedHome, ".cache");
  return join4(cacheHome, "CrossDesk", "config.ini");
}
async function findCrossDeskBinary(options = {}) {
  let env = options.env ?? process.env, platform = options.platform ?? process.platform, explicit = cleanString(env.OPL_CROSSDESK_BIN);
  if (explicit) return findBinary(explicit, env);
  if (platform === "darwin") {
    let macBinary = await findBinary("/Applications/CrossDesk.app/Contents/MacOS/CrossDesk", env);
    if (macBinary) return macBinary;
  } else if (platform === "win32") {
    let winBinary = await findBinary("C:\\Program Files\\CrossDesk\\CrossDesk.exe", env);
    if (winBinary) return winBinary;
  } else if (isWsl(platform, env)) {
    let wslWinBin = "/mnt/c/Program Files/CrossDesk/CrossDesk.exe";
    try {
      if ((await stat3(wslWinBin)).isFile()) return wslWinBin;
    } catch {
    }
  }
  return findBinary("crossdesk", env);
}
async function readCrossDeskIni(filePath) {
  let content;
  try {
    content = await readFile2(filePath, "utf8");
  } catch {
    return;
  }
  let cleanContent = content.replace(/^\uFEFF/, ""), out = {}, section = "";
  for (let rawLine of cleanContent.split(/\r?\n/)) {
    let trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#") || trimmed.startsWith(";")) continue;
    let secMatch = /^\[([^\]]+)\]$/.exec(trimmed);
    if (secMatch) {
      section = secMatch[1].trim().toLowerCase();
      continue;
    }
    if (section && section !== "settings") continue;
    let eqIdx = trimmed.indexOf("=");
    if (eqIdx === -1) continue;
    let key = trimmed.slice(0, eqIdx).trim(), val = trimmed.slice(eqIdx + 1).trim();
    if (key === "enable_self_hosted")
      out.enableSelfHosted = /^(true|1|yes)$/i.test(val);
    else if (key === "signal_server_host" && val)
      out.signalServerHost = val;
    else if (key === "signal_server_port") {
      let parsedPort = Number.parseInt(val, 10);
      Number.isInteger(parsedPort) && parsedPort > 0 && parsedPort <= 65535 && (out.signalServerPort = parsedPort);
    }
  }
  return out;
}
function resolveCrossDeskSidecarDir(dataDir) {
  return join4(dataDir, "crossdesk-host");
}
var WINDOWS_UNATTENDED_STATUS_MAX_AGE_MS = 6e4;
function resolveWindowsUnattendedHostDir(options = {}) {
  let platform = options.platform ?? process.platform, env = options.env ?? process.env;
  if (platform === "win32") {
    let programData = cleanString(env.OPL_WINDOWS_PROGRAMDATA) ?? cleanString(env.PROGRAMDATA) ?? "C:\\ProgramData";
    return join4(programData, "CrossDeskUnattended", "host");
  }
  if (isWsl(platform, env)) {
    let override = cleanString(env.OPL_WINDOWS_PROGRAMDATA), converted = override ? windowsPathToWsl(override) : void 0;
    if (converted) return posixPath2.join(converted, "CrossDeskUnattended", "host");
    if (existsSync("/mnt/c/ProgramData"))
      return "/mnt/c/ProgramData/CrossDeskUnattended/host";
  }
}
async function readActiveWindowsServiceStatus(options = {}) {
  let platform = options.platform ?? process.platform, dir = resolveWindowsUnattendedHostDir({ platform, env: options.env });
  if (!dir) return;
  let parsed = await readCrossDeskSidecarStatusFile(dir, { checkPid: platform === "win32" });
  if (!(!parsed || parsed.unattendedService !== !0 || parsed.running !== !0)) {
    if (parsed.updatedAt) {
      let updatedMs = Date.parse(parsed.updatedAt), nowMs = options.nowMs ?? Date.now();
      if (Number.isFinite(updatedMs) && nowMs - updatedMs > WINDOWS_UNATTENDED_STATUS_MAX_AGE_MS)
        return;
    }
    return { dir, status: parsed };
  }
}
function ancestorDirs(startDir, depth = 6) {
  let dirs = [], current = resolve3(startDir);
  for (let i = 0; i < depth; i += 1) {
    dirs.push(current);
    let parent = dirname3(current);
    if (parent === current) break;
    current = parent;
  }
  return dirs;
}
async function findBundledCrossDeskHostBinary(options = {}) {
  let env = options.env ?? process.env, platform = options.platform ?? process.platform, exeName = platform === "win32" ? "opl-crossdesk-host.exe" : "opl-crossdesk-host", explicit = cleanString(env.OPL_CROSSDESK_HOST_BIN);
  if (explicit) {
    let found = await findBinary(explicit, env);
    if (found) return found;
  }
  if (options.dataDir) {
    let platformKey = resolveCrossDeskPlatformKey(platform, options.arch ?? process.arch), verified = await readVerifiedCrossDeskInstallReceipt(
      resolveCrossDeskSidecarDir(options.dataDir),
      { ...platformKey ? { platformKey } : {} }
    );
    if (verified?.binaryPath) {
      let found = await findBinary(verified.binaryPath, env);
      if (found) return found;
    }
  }
  let startDirs = options.hostDir ? [options.hostDir] : [
    dirname3(process.execPath),
    dirname3(fileURLToPath(import.meta.url))
  ], candidateRelatives = platform === "win32" ? [
    join4("helpers", "crossdesk-host", exeName),
    join4("Helpers", "crossdesk-host", exeName),
    join4("Helpers", exeName)
  ] : [
    join4("Helpers", exeName),
    join4("Contents", "Helpers", exeName),
    join4("helpers", "crossdesk-host", exeName)
  ], seen = /* @__PURE__ */ new Set();
  for (let base of startDirs)
    for (let dir of ancestorDirs(base))
      for (let rel of candidateRelatives) {
        let candidate = join4(dir, rel);
        if (seen.has(candidate)) continue;
        seen.add(candidate);
        let found = await findBinary(candidate, env);
        if (found) return found;
      }
  return findBinary(exeName, env);
}
async function detectLegacyCrossDesk(options = {}) {
  let env = options.env ?? process.env, platform = options.platform ?? process.platform, [configPath, binary] = await Promise.all([
    resolveCrossDeskConfigPath({ platform, env, home: options.home }),
    options.binaryOverride !== void 0 ? Promise.resolve(cleanString(options.binaryOverride)) : findCrossDeskBinary({ env, platform })
  ]), stockDir = dirname3(configPath), [ini, directCache, nestedCache] = await Promise.all([
    readCrossDeskIni(configPath),
    stat3(join4(stockDir, "secure_cache_v3.enc")).then((info) => info.isFile()).catch(() => !1),
    stat3(join4(stockDir, "cache", "secure_cache_v3.enc")).then((info) => info.isFile()).catch(() => !1)
  ]), hasCache = directCache || nestedCache, selfHosted = ini?.enableSelfHosted === !0;
  return {
    detected: !!(binary || hasCache || selfHosted),
    binaryFound: !!binary,
    hasCache,
    selfHosted,
    configPath,
    ...binary ? { binaryPath: binary } : {},
    ...ini?.signalServerHost ? { serverHost: ini.signalServerHost } : {},
    ...ini?.signalServerPort ? { serverPort: ini.signalServerPort } : {}
  };
}
function isPidAlive(pid) {
  try {
    return process.kill(pid, 0), !0;
  } catch (error) {
    return errorCode(error) === "EPERM";
  }
}
async function readCrossDeskSidecarStatusFile(sidecarDir, options = {}) {
  let statusFile = join4(sidecarDir, "status.json"), raw;
  try {
    let info = await stat3(statusFile);
    if (!info.isFile() || info.size > 64 * 1024) return;
    raw = await readFile2(statusFile, "utf8");
  } catch {
    return;
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return;
  }
  if (!parsed || typeof parsed != "object" || Array.isArray(parsed)) return;
  let record = parsed, pid = typeof record.pid == "number" && Number.isInteger(record.pid) && record.pid > 0 ? record.pid : void 0, running = typeof record.running == "boolean" ? record.running : void 0, connected = typeof record.connected == "boolean" ? record.connected : void 0;
  options.checkPid !== !1 && running && pid !== void 0 && !isPidAlive(pid) && (running = !1, connected = !1);
  let permissions;
  if (record.permissions && typeof record.permissions == "object" && !Array.isArray(record.permissions)) {
    let p = record.permissions;
    permissions = {
      ...typeof p.screenRecording == "boolean" ? { screenRecording: p.screenRecording } : {},
      ...typeof p.accessibility == "boolean" ? { accessibility: p.accessibility } : {}
    };
  }
  let serverPort = typeof record.serverPort == "number" && Number.isInteger(record.serverPort) && record.serverPort > 0 && record.serverPort <= 65535 ? record.serverPort : void 0;
  return {
    ...running !== void 0 ? { running } : {},
    ...connected !== void 0 ? { connected } : {},
    ...typeof record.unattendedService == "boolean" ? { unattendedService: record.unattendedService } : {},
    ...normalizeCrossDeskDeviceId(record.deviceId) ? { deviceId: normalizeCrossDeskDeviceId(record.deviceId) } : {},
    ...cleanString(record.serverHost) ? { serverHost: cleanString(record.serverHost) } : {},
    ...serverPort !== void 0 ? { serverPort } : {},
    ...typeof record.hasPassword == "boolean" ? { hasPassword: record.hasPassword } : {},
    ...typeof record.passwordApplied == "boolean" ? { passwordApplied: record.passwordApplied } : {},
    ...permissions ? { permissions } : {},
    ...pid !== void 0 ? { pid } : {},
    ...cleanString(record.lastError) ? { lastError: cleanString(record.lastError) } : {},
    ...cleanString(record.updatedAt) ? { updatedAt: cleanString(record.updatedAt) } : {}
  };
}

// src/desktop.ts
var execFile3 = promisify3(execFileCallback3), DESKTOP_STATE_SCHEMA = "opl_link_desktop.v1", DESKTOP_STATE_FILE = "desktop.json", DEFAULT_DESK_ORIGIN = "https://desk.medopl.com", DEFAULT_DESK_URL = DEFAULT_DESK_ORIGIN, DEVICE_ID_RE2 = /^[A-Za-z0-9_-]{6,32}$/, PASSWORD_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789", ADMIN_REFUSAL_RE = /administrative privileges required|requires elevation|permission denied|access is denied/i;
function cleanString2(value) {
  if (typeof value != "string") return;
  let trimmed = value.trim();
  return trimmed || void 0;
}
function normalizeDeviceId(raw) {
  let value = cleanString2(raw);
  if (!value) return;
  let candidate = value.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).at(-1);
  return candidate && DEVICE_ID_RE2.test(candidate) ? candidate : void 0;
}
function generateSafePassword(length = 16) {
  let bytes = randomBytes(length * 2), out = "", limit = 256 - 256 % PASSWORD_ALPHABET.length;
  for (let i = 0; i < bytes.length && out.length < length; i++) {
    let byte = bytes[i];
    byte < limit && (out += PASSWORD_ALPHABET[byte % PASSWORD_ALPHABET.length]);
  }
  for (; out.length < length; )
    out += PASSWORD_ALPHABET[randomBytes(1)[0] % PASSWORD_ALPHABET.length];
  return out;
}
function sanitizeTomlSingleQuoted(value) {
  return value.replace(/['\r\n\0]/g, "");
}
function stripTomlQuotes(raw) {
  let trimmed = raw.trim();
  return trimmed.startsWith("'") && trimmed.endsWith("'") || trimmed.startsWith('"') && trimmed.endsWith('"') ? trimmed.slice(1, -1) : trimmed;
}
async function resolveRustDeskConfigDir(options = {}) {
  let platform = options.platform ?? process.platform, env = options.env ?? process.env, resolvedHome = options.home ?? (cleanString2(env.HOME) || homedir2());
  if (platform === "darwin")
    return join5(resolvedHome, "Library", "Preferences", "com.carriez.RustDesk");
  if (platform === "win32") {
    let appData = cleanString2(env.APPDATA) ?? join5(resolvedHome, "AppData", "Roaming");
    return join5(appData, "RustDesk", "config");
  }
  if (isWsl(platform, env)) {
    let overrideAppData = cleanString2(env.OPL_WINDOWS_APPDATA), convertedOverride = overrideAppData ? windowsPathToWsl(overrideAppData) : void 0;
    if (convertedOverride)
      return posixPath3.join(convertedOverride, "RustDesk", "config");
    try {
      let { stdout } = await execFile3("cmd.exe", ["/c", "echo", "%APPDATA%"], { timeout: 3e3, windowsHide: !0, env }), rawAppData = cleanString2(stdout.split(/\r?\n/)[0]);
      if (rawAppData && !rawAppData.includes("%APPDATA%")) {
        let wslAppData = windowsPathToWsl(rawAppData);
        if (wslAppData && existsSync2(posixPath3.dirname(wslAppData)))
          return posixPath3.join(wslAppData, "RustDesk", "config");
      }
    } catch {
    }
  }
  let configHome = cleanString2(env.XDG_CONFIG_HOME) ?? join5(resolvedHome, ".config");
  return join5(configHome, "rustdesk");
}
async function resolveTomlPaths(options = {}) {
  let configDir = await resolveRustDeskConfigDir(options);
  return {
    configDir,
    primaryToml: join5(configDir, "RustDesk.toml"),
    networkToml: join5(configDir, "RustDesk2.toml")
  };
}
async function readRustDesk2Config(filePath) {
  let content;
  try {
    content = await readFile3(filePath, "utf8");
  } catch {
    return;
  }
  let result = {}, section = "";
  for (let rawLine of content.split(/\r?\n/)) {
    let trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    let secMatch = /^\[([^\]]+)\]$/.exec(trimmed);
    if (secMatch) {
      section = secMatch[1].trim().toLowerCase();
      continue;
    }
    let kv = /^([A-Za-z0-9_-]+)\s*=\s*(.+)$/.exec(trimmed);
    if (!kv) continue;
    let key = kv[1], value = stripTomlQuotes(kv[2]);
    !section && key === "rendezvous_server" ? result.rendezvousServer = value : section === "options" && (key === "custom-rendezvous-server" ? result.customRendezvousServer = value : key === "relay-server" ? result.relayServer = value : key === "api-server" ? result.apiServer = value : key === "key" ? result.key = value : key === "verification-method" && (result.verificationMethod = value));
  }
  return result;
}
async function writeRustDesk2Config(filePath, {
  serverHost,
  relayHost,
  apiServer,
  key,
  verificationMethod = "use-both-passwords"
}) {
  let existing = await readFile3(filePath, "utf8").catch(() => ""), cleanHost = sanitizeTomlSingleQuoted(serverHost.trim()), cleanRelay = sanitizeTomlSingleQuoted((relayHost || serverHost).trim()), cleanApi = sanitizeTomlSingleQuoted(apiServer.trim()), cleanKey = sanitizeTomlSingleQuoted(key.trim()), cleanVerif = sanitizeTomlSingleQuoted(verificationMethod.trim() || "use-both-passwords"), lines2 = existing ? existing.replace(/\r\n/g, `
`).split(`
`) : [];
  for (; lines2.length > 0 && lines2.at(-1) === ""; ) lines2.pop();
  let firstSectionIdx = lines2.findIndex((line) => /^\[[^\]]+\]\s*$/.test(line.trim())), topLines = firstSectionIdx === -1 ? [...lines2] : lines2.slice(0, firstSectionIdx), restLines = firstSectionIdx === -1 ? [] : lines2.slice(firstSectionIdx), foundRendezvous = !1, hasNatType = !1, hasSerial = !1, nextTopLines = topLines.map((line) => {
    let trimmed = line.trim(), kv = /^([A-Za-z0-9_-]+)\s*=/.exec(trimmed);
    return kv ? kv[1] === "rendezvous_server" ? (foundRendezvous = !0, `rendezvous_server = '${cleanHost}:21116'`) : (kv[1] === "nat_type" && (hasNatType = !0), kv[1] === "serial" && (hasSerial = !0), line) : line;
  });
  foundRendezvous || nextTopLines.unshift(`rendezvous_server = '${cleanHost}:21116'`), hasNatType || nextTopLines.push("nat_type = 1"), hasSerial || nextTopLines.push("serial = 0");
  let managedOptions = [
    ["custom-rendezvous-server", `'${cleanHost}'`],
    ["relay-server", `'${cleanRelay}'`],
    ["api-server", `'${cleanApi}'`],
    ["key", `'${cleanKey}'`],
    ["verification-method", `'${cleanVerif}'`]
  ], managedMap = new Map(managedOptions), optionsStart = restLines.findIndex((line) => line.trim().toLowerCase() === "[options]"), nextRestLines;
  if (optionsStart === -1)
    nextRestLines = [
      ...restLines,
      ...restLines.length > 0 ? [""] : [],
      "[options]",
      ...managedOptions.map(([k, v]) => `${k} = ${v}`)
    ];
  else {
    let optionsEnd = restLines.findIndex((line, idx) => idx > optionsStart && /^\[[^\]]+\]\s*$/.test(line.trim()));
    optionsEnd === -1 && (optionsEnd = restLines.length);
    let seen = /* @__PURE__ */ new Set(), before = restLines.slice(0, optionsStart + 1), body = restLines.slice(optionsStart + 1, optionsEnd).map((line) => {
      let kv = /^([A-Za-z0-9_-]+)\s*=/.exec(line.trim());
      return kv && managedMap.has(kv[1]) ? (seen.add(kv[1]), `${kv[1]} = ${managedMap.get(kv[1])}`) : line;
    });
    for (; body.length > 0 && body.at(-1) === ""; ) body.pop();
    for (let [k, v] of managedOptions)
      seen.has(k) || body.push(`${k} = ${v}`);
    let after = restLines.slice(optionsEnd);
    nextRestLines = [...before, ...body, ...after.length > 0 ? ["", ...after] : []];
  }
  let output = [...nextTopLines, "", ...nextRestLines].join(`
`) + `
`;
  await mkdir4(dirname4(filePath), { recursive: !0, mode: 448 });
  let tempPath = `${filePath}.${randomUUID2()}.tmp`;
  try {
    let file = await open4(tempPath, "wx", 384);
    try {
      await file.writeFile(output, "utf8"), await file.sync();
    } finally {
      await file.close();
    }
    await rename4(tempPath, filePath);
  } finally {
    await rm4(tempPath, { force: !0 });
  }
}
function encodeRustDeskConfig({
  host,
  relayHost,
  apiServer,
  key
}) {
  let cleanHost = required(host, "host", 253).trim(), cleanRelay = cleanString2(relayHost) ?? cleanHost, cleanApi = cleanString2(apiServer) ?? `https://${cleanHost}`, cleanKey = cleanString2(key), payload = {
    host: cleanHost,
    relay: cleanRelay,
    api: cleanApi,
    ...cleanKey ? { key: cleanKey } : {}
  }, b64 = Buffer.from(JSON.stringify(payload), "utf8").toString("base64").replace(/=+$/g, "");
  return Array.from(b64).reverse().join("");
}
async function findRustDeskBinary(options = {}) {
  let env = options.env ?? process.env, platform = options.platform ?? process.platform, explicit = cleanString2(env.OPL_RUSTDESK_BIN);
  if (explicit) return findBinary(explicit, env);
  if (platform === "darwin") {
    let macBinary = await findBinary("/Applications/RustDesk.app/Contents/MacOS/RustDesk", env);
    if (macBinary) return macBinary;
  } else if (platform === "win32") {
    let winBinary = await findBinary("C:\\Program Files\\RustDesk\\rustdesk.exe", env);
    if (winBinary) return winBinary;
  } else if (isWsl(platform, env)) {
    let wslWinBin = "/mnt/c/Program Files/RustDesk/rustdesk.exe";
    try {
      if ((await stat4(wslWinBin)).isFile()) return wslWinBin;
    } catch {
    }
  }
  return findBinary("rustdesk", env);
}
async function runRustDeskCli(binary, args, env) {
  try {
    let { stdout, stderr } = await execFile3(binary, args, { timeout: 8e3, windowsHide: !0, env }), combined = `${stdout ?? ""}
${stderr ?? ""}`;
    return ADMIN_REFUSAL_RE.test(combined) ? { ok: !1, requiresAdmin: !0, stdout: stdout ?? "", code: "EACCES" } : { ok: !0, requiresAdmin: !1, stdout: stdout ?? "" };
  } catch (error) {
    let errRec = isRecord(error) ? error : {}, combined = `${typeof errRec.stdout == "string" ? errRec.stdout : ""}
${typeof errRec.stderr == "string" ? errRec.stderr : ""}`, requiresAdmin = ADMIN_REFUSAL_RE.test(combined), code = typeof errRec.code == "string" || typeof errRec.code == "number" ? String(errRec.code) : "unknown";
    return { ok: !1, requiresAdmin, stdout: "", code };
  }
}
async function applyRustDeskPasswordElevated({
  binary,
  password,
  env = process.env,
  platform = process.platform
}) {
  if (platform !== "darwin")
    return {
      ok: !1,
      warning: "Interactive password elevation is only supported on macOS; set permanent password in RustDesk Settings -> Security"
    };
  let tmpPath = join5(tmpdir(), `opl-rd-pwd-${randomUUID2()}.tmp`), script = [
    "on run argv",
    "  set tmpFile to item 1 of argv",
    "  set rdBin to item 2 of argv",
    '  set innerCmd to "pwd=$(cat \\"$1\\") && rm -f \\"$1\\" && exec \\"$2\\" --password \\"$pwd\\""',
    '  set shellCmd to "/bin/sh -c " & quoted form of innerCmd & " _ " & quoted form of tmpFile & " " & quoted form of rdBin',
    '  do shell script shellCmd with administrator privileges with prompt "OPL Fleet Link \u9700\u8981\u4E00\u6B21\u6027\u7BA1\u7406\u5458\u6388\u6743\uFF0C\u4EE5\u5C06\u6258\u7BA1\u8FDE\u63A5\u7801\u5199\u5165\u672C\u673A RustDesk \u56FA\u5B9A\u5BC6\u7801\u3002"',
    "end run"
  ].join(`
`);
  try {
    let file = await open4(tmpPath, "wx", 384);
    try {
      await file.writeFile(password, "utf8"), await file.sync();
    } finally {
      await file.close();
    }
    let { stdout, stderr } = await execFile3("/usr/bin/osascript", ["-e", script, tmpPath, binary], {
      timeout: 6e4,
      env
    }), combined = `${stdout ?? ""}
${stderr ?? ""}`;
    return ADMIN_REFUSAL_RE.test(combined) ? {
      ok: !1,
      warning: "RustDesk CLI still requires administrator privileges; confirm permanent password in RustDesk Settings -> Security"
    } : { ok: !0 };
  } catch (error) {
    let errRec = isRecord(error) ? error : {}, combined = `${typeof errRec.message == "string" ? errRec.message : ""}
${typeof errRec.stderr == "string" ? errRec.stderr : ""}`;
    return /-128\b|user cancel|canceled/i.test(combined) ? {
      ok: !1,
      cancelled: !0,
      warning: "Administrator authorization was cancelled; server config is active via RustDesk2.toml, permanent password remains pending"
    } : {
      ok: !1,
      warning: "Elevated RustDesk password update failed; set/confirm permanent password in RustDesk Settings -> Security"
    };
  } finally {
    await rm4(tmpPath, { force: !0 });
  }
}
async function readRustDeskDeviceId(binary, options = {}) {
  let env = options.env ?? process.env, platform = options.platform ?? process.platform;
  if (binary)
    try {
      let { stdout } = await execFile3(binary, ["--get-id"], { timeout: 4e3, windowsHide: !0, env }), parsed = normalizeDeviceId(stdout);
      if (parsed) return parsed;
    } catch {
    }
  let tomlPath = options.primaryToml ?? (await resolveTomlPaths({ platform, env, home: options.home })).primaryToml;
  try {
    let content = await readFile3(tomlPath, "utf8"), match = /(?:^|\r?\n)\s*id\s*=\s*['"]([A-Za-z0-9_-]{6,32})['"]/.exec(content);
    if (match?.[1]) return match[1];
  } catch {
  }
}
async function readStoredDesktopState(dataDir) {
  try {
    let raw = await readPrivateJson(join5(dataDir, DESKTOP_STATE_FILE), 65536);
    if (isRecord(raw)) return raw;
  } catch {
  }
}
async function fetchDeskPublicConfig(deskOrigin = DEFAULT_DESK_ORIGIN, fetchImplementation = fetch) {
  let parsed;
  try {
    parsed = new URL(deskOrigin);
  } catch {
    throw new LinkError("invalid_desk_origin", "Desk origin must be a valid HTTPS URL");
  }
  let isLoopback = parsed.protocol === "http:" && ["127.0.0.1", "localhost"].includes(parsed.hostname);
  if (parsed.protocol !== "https:" && !isLoopback)
    throw new LinkError("invalid_desk_origin", "Desk origin must use HTTPS");
  let endpoint = new URL("/api/rustdesk/public-config", parsed.origin).href, response;
  try {
    response = await fetchImplementation(endpoint, {
      method: "GET",
      redirect: "error",
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(8e3)
    });
  } catch {
    throw new LinkError("desk_public_config_unreachable", "Failed to reach OPL Desk public config endpoint", 503);
  }
  if (!response.ok)
    throw await response.body?.cancel().catch(() => {
    }), new LinkError("desk_public_config_unavailable", `OPL Desk public config returned HTTP ${response.status}`, 503);
  let data = fields(await response.json().catch(() => {
  })), host = cleanString2(data.host), key = cleanString2(data.key);
  if (data.ok !== !0 || data.configured !== !0 || !host || !key)
    throw new LinkError("desk_public_config_unconfigured", "OPL Desk RustDesk server is not configured", 503);
  let relayHost = cleanString2(data.relay) ?? host, apiServer = cleanString2(data.api_server) ?? parsed.origin, encodedConfig = cleanString2(data.encoded_config) ?? encodeRustDeskConfig({ host, relayHost, apiServer, key }), deskUrl = parsed.origin;
  return { host, relayHost, apiServer, key, encodedConfig, deskUrl };
}
async function installRustDeskBinary(options = {}) {
  let env = options.env ?? process.env, platform = options.platform ?? process.platform;
  if (platform === "darwin") {
    let brew = await findBinary("brew", env) ?? await findBinary("/opt/homebrew/bin/brew", env) ?? await findBinary("/usr/local/bin/brew", env);
    if (!brew)
      return { installed: !1, warning: "Homebrew is unavailable; install RustDesk manually from https://rustdesk.com" };
    try {
      return await execFile3(brew, ["install", "--cask", "rustdesk"], {
        timeout: 18e4,
        env: { ...env, HOMEBREW_NO_AUTO_UPDATE: "1" }
      }), { installed: !0 };
    } catch {
      return { installed: !1, warning: "Homebrew could not install RustDesk automatically" };
    }
  }
  if (platform === "win32" || isWsl(platform, env)) {
    let winget = await findBinary(platform === "win32" ? "winget" : "winget.exe", env);
    if (!winget)
      return { installed: !1, warning: "winget is unavailable; install RustDesk manually from https://rustdesk.com" };
    try {
      return await execFile3(
        winget,
        ["install", "--id", "RustDesk.RustDesk", "-e", "--silent", "--accept-package-agreements", "--accept-source-agreements"],
        { timeout: 18e4, windowsHide: !0, env }
      ), { installed: !0 };
    } catch {
      return { installed: !1, warning: "winget could not install RustDesk automatically" };
    }
  }
  return { installed: !1, warning: "Automatic RustDesk installation is unavailable on this Linux distribution" };
}
async function readCrossDeskStatus({
  dataDir,
  includeSecret = !1,
  sidecarStatus,
  sidecarPassword,
  env = process.env,
  platform = process.platform,
  home,
  binaryOverride,
  sidecarBinaryOverride
} = {}) {
  let [configPath, binary, bundledBinary, stored, rawDiskSidecar, winService] = await Promise.all([
    resolveCrossDeskConfigPath({ platform, env, home }),
    binaryOverride !== void 0 ? Promise.resolve(cleanString2(binaryOverride)) : findCrossDeskBinary({ env, platform }),
    sidecarBinaryOverride !== void 0 ? Promise.resolve(cleanString2(sidecarBinaryOverride)) : findBundledCrossDeskHostBinary({ env, platform, dataDir }),
    dataDir ? readStoredDesktopState(dataDir) : Promise.resolve(void 0),
    !sidecarStatus && dataDir ? readCrossDeskSidecarStatusFile(resolveCrossDeskSidecarDir(dataDir)) : Promise.resolve(void 0),
    sidecarStatus ? Promise.resolve(void 0) : readActiveWindowsServiceStatus({ platform, env })
  ]), diskSidecar = rawDiskSidecar ?? winService?.status, [ini, legacy] = await Promise.all([
    readCrossDeskIni(configPath),
    detectLegacyCrossDesk({ env, platform, home, binaryOverride })
  ]), storedPassword = isValidCrossDeskPassword(sidecarPassword) ? sidecarPassword : isValidCrossDeskPassword(stored?.crossdeskPassword) ? stored.crossdeskPassword : void 0, hasManagedPassword = !!(sidecarStatus?.hasManagedPassword || diskSidecar?.hasPassword || storedPassword), storedDeviceId = normalizeDeviceId(stored?.crossdeskDeviceId), storedEnabled = typeof stored?.crossdeskEnabled == "boolean" ? stored.crossdeskEnabled : void 0, resolvedInstallState = sidecarStatus?.installState ?? (binary || bundledBinary || winService ? "installed" : "not_installed");
  if (!!(sidecarStatus?.managed || !sidecarStatus?.legacyPreserved && diskSidecar && (diskSidecar.running || diskSidecar.deviceId))) {
    let running = sidecarStatus ? sidecarStatus.running : !!diskSidecar?.running, connected = sidecarStatus ? sidecarStatus.connected : !!(diskSidecar?.running && diskSidecar?.connected), unattendedService = !!(sidecarStatus?.unattendedService || diskSidecar?.unattendedService), deviceId = normalizeDeviceId(sidecarStatus?.deviceId ?? diskSidecar?.deviceId) ?? storedDeviceId, serverHost = sidecarStatus?.serverHost ?? diskSidecar?.serverHost ?? DEFAULT_CROSSDESK_HOST, serverPort = sidecarStatus?.serverPort ?? diskSidecar?.serverPort ?? DEFAULT_CROSSDESK_PORT, permissions = sidecarStatus?.permissions ?? diskSidecar?.permissions, sidecarConfigPath = sidecarStatus?.configPath ?? (winService ? join5(winService.dir, "config.ini") : void 0) ?? (dataDir ? join5(resolveCrossDeskSidecarDir(dataDir), "config.ini") : void 0);
    return {
      installed: !0,
      selfHosted: !0,
      enabled: storedEnabled ?? !0,
      managed: !0,
      running,
      connected,
      legacyPreserved: !1,
      ...unattendedService ? { unattendedService: !0 } : {},
      installState: "installed",
      ...sidecarStatus?.installProgress !== void 0 ? { installProgress: sidecarStatus.installProgress } : {},
      ...sidecarStatus?.installError ? { installError: sidecarStatus.installError } : {},
      hasManagedPassword,
      ...includeSecret && storedPassword ? { password: storedPassword } : {},
      ...permissions ? { permissions } : {},
      serverHost,
      serverPort,
      ...sidecarConfigPath ? { configPath: sidecarConfigPath } : {},
      ...deviceId ? { deviceId } : {}
    };
  }
  let legacyPreserved = !!(sidecarStatus?.legacyPreserved || legacy.detected);
  return {
    installed: !!(binary || bundledBinary),
    selfHosted: ini?.enableSelfHosted === !0,
    ...storedEnabled !== void 0 ? { enabled: storedEnabled } : {},
    managed: !1,
    ...sidecarStatus?.running !== void 0 ? { running: sidecarStatus.running } : {},
    ...sidecarStatus?.connected !== void 0 ? { connected: sidecarStatus.connected } : {},
    ...legacyPreserved ? { legacyPreserved: !0 } : {},
    installState: resolvedInstallState,
    ...sidecarStatus?.installProgress !== void 0 ? { installProgress: sidecarStatus.installProgress } : {},
    ...sidecarStatus?.installError ? { installError: sidecarStatus.installError } : {},
    hasManagedPassword,
    ...includeSecret && storedPassword ? { password: storedPassword } : {},
    ...sidecarStatus?.permissions ?? diskSidecar?.permissions ? { permissions: sidecarStatus?.permissions ?? diskSidecar?.permissions } : {},
    ...ini?.signalServerHost ? { serverHost: ini.signalServerHost } : {},
    ...ini?.signalServerPort ? { serverPort: ini.signalServerPort } : {},
    ...ini ? { configPath } : {},
    ...storedDeviceId ? { deviceId: storedDeviceId } : {}
  };
}
async function readDesktopInfo({
  dataDir,
  includeSecret = !1,
  hostName = hostname(),
  linkHostId,
  sidecarStatus,
  sidecarPassword,
  env = process.env,
  platform = process.platform,
  binaryOverride,
  home
}) {
  let [stored, paths, binary, crossdesk] = await Promise.all([
    readStoredDesktopState(dataDir),
    resolveTomlPaths({ platform, env, home }),
    binaryOverride !== void 0 ? Promise.resolve(cleanString2(binaryOverride)) : findRustDeskBinary({ env, platform }),
    readCrossDeskStatus({ dataDir, includeSecret, sidecarStatus, sidecarPassword, env, platform, home })
  ]), [liveId, liveToml] = await Promise.all([
    readRustDeskDeviceId(binary, { env, platform, home, primaryToml: paths.primaryToml }),
    readRustDesk2Config(paths.networkToml)
  ]), deviceId = liveId ?? normalizeDeviceId(stored?.deviceId), resolvedLinkHostId = cleanString2(linkHostId) ?? cleanString2(stored?.linkHostId), available = !!(binary || deviceId), serverHost = cleanString2(liveToml?.customRendezvousServer) ?? cleanString2(stored?.serverHost), relayHost = cleanString2(liveToml?.relayServer) ?? cleanString2(stored?.relayHost), apiServer = cleanString2(liveToml?.apiServer) ?? cleanString2(stored?.apiServer), key = cleanString2(liveToml?.key) ?? cleanString2(stored?.key), deskUrl = cleanString2(stored?.deskUrl) ?? DEFAULT_DESK_URL, configString = serverHost && key ? encodeRustDeskConfig({ host: serverHost, relayHost, apiServer, key }) : cleanString2(stored?.configString), tomlApplied = !!(liveToml?.customRendezvousServer && liveToml?.key), cliApplied = stored?.cliApplied === !0, passwordApplied = stored?.passwordApplied === !0, configApplied = tomlApplied || cliApplied || stored?.configApplied === !0, autoConfigured = stored?.autoConfigured === !0, storedPassword = typeof stored?.password == "string" && stored.password.length > 0 ? stored.password : void 0;
  return {
    available,
    protocol: "rustdesk",
    ...resolvedLinkHostId ? { linkHostId: resolvedLinkHostId } : {},
    crossdesk,
    ...deviceId ? { deviceId } : {},
    hostname: hostName,
    platform,
    ...serverHost ? { serverHost } : {},
    ...relayHost ? { relayHost } : {},
    ...apiServer ? { apiServer } : {},
    ...key ? { serverKey: key } : {},
    deskUrl,
    ...configString ? { configString } : {},
    hasManagedPassword: !!storedPassword,
    ...includeSecret && storedPassword ? { password: storedPassword } : {},
    configApplied,
    tomlApplied,
    passwordApplied,
    autoConfigured,
    ...tomlApplied || stored?.rustdeskConfigPath ? { rustdeskConfigPath: paths.networkToml } : {},
    ...available ? {} : { reason: "RustDesk is not installed on this host" }
  };
}
async function configureRustDesk({
  dataDir,
  host: hostInput,
  relayHost: relayHostInput,
  apiServer: apiServerInput,
  key: keyInput,
  password: passwordInput,
  generatePassword = !1,
  autoConfigured = !1,
  installed = !1,
  elevatePassword = !1,
  env = process.env,
  platform = process.platform,
  binaryOverride,
  home,
  elevateImplementation
}) {
  let serverHost = required(hostInput, "host", 253).trim(), key = required(keyInput, "key", 256).trim(), relayHost = cleanString2(relayHostInput) ?? serverHost, apiServer = cleanString2(apiServerInput) ?? `https://${serverHost}`, parsedApi;
  try {
    parsedApi = new URL(apiServer);
  } catch {
    throw new LinkError("invalid_link_request", "api must be a valid HTTP or HTTPS URL");
  }
  if (parsedApi.protocol !== "https:" && parsedApi.protocol !== "http:")
    throw new LinkError("invalid_link_request", "api must use http or https");
  let requestedPassword;
  if (passwordInput !== void 0) {
    if (typeof passwordInput != "string" || passwordInput.length < 6 || passwordInput.length > 64 || /[\r\n\0]/.test(passwordInput))
      throw new LinkError("invalid_link_request", "password must be 6-64 characters without control characters");
    requestedPassword = passwordInput;
  } else generatePassword && (requestedPassword = generateSafePassword(16));
  let stored = await readStoredDesktopState(dataDir), existingPassword = typeof stored?.password == "string" && stored.password.length >= 6 ? stored.password : void 0, finalPassword = requestedPassword ?? existingPassword, configString = encodeRustDeskConfig({ host: serverHost, relayHost, apiServer, key }), paths = await resolveTomlPaths({ platform, env, home }), binary = binaryOverride !== void 0 ? cleanString2(binaryOverride) : await findRustDeskBinary({ env, platform }), warnings = [], tomlApplied = !1, cliApplied = !1, passwordApplied = stored?.passwordApplied === !0 && !requestedPassword;
  try {
    await writeRustDesk2Config(paths.networkToml, { serverHost, relayHost, apiServer, key }), tomlApplied = !0;
  } catch {
    warnings.push("Failed to write user RustDesk2.toml configuration file");
  }
  if (!binary)
    warnings.push("RustDesk binary not found; saved OPL Link desktop configuration only");
  else {
    let cfgRes = await runRustDeskCli(binary, ["--config", configString], env);
    cliApplied = cfgRes.ok, !cfgRes.ok && !tomlApplied && warnings.push(
      cfgRes.requiresAdmin ? "RustDesk CLI requires administrator privileges and RustDesk2.toml could not be written" : `Failed to apply RustDesk server config via CLI (code: ${cfgRes.code ?? "unknown"})`
    );
    let passwordToApply = requestedPassword ?? (elevatePassword && !passwordApplied ? finalPassword : void 0);
    if (passwordToApply) {
      let pwdRes = await runRustDeskCli(binary, ["--password", passwordToApply], env);
      if (pwdRes.ok)
        passwordApplied = !0;
      else if (pwdRes.requiresAdmin && elevatePassword && platform === "darwin") {
        let elev = await (elevateImplementation ?? applyRustDeskPasswordElevated)({ binary, password: passwordToApply, env, platform });
        elev.ok ? passwordApplied = !0 : (passwordApplied = !1, warnings.push(elev.warning ?? "Failed to apply elevated RustDesk password"));
      } else requestedPassword && (passwordApplied = !1, warnings.push(
        pwdRes.requiresAdmin ? "RustDesk CLI requires administrator privileges to apply permanent password; server config is active via RustDesk2.toml, set/confirm permanent password in RustDesk Settings -> Security or login with OPL Cloud" : `Failed to apply RustDesk password via CLI (code: ${pwdRes.code ?? "unknown"})`
      ));
    }
  }
  let deviceId = await readRustDeskDeviceId(binary, { env, platform, home, primaryToml: paths.primaryToml }) ?? normalizeDeviceId(stored?.deviceId);
  binary && !deviceId && warnings.push("RustDesk device ID is not available yet; open RustDesk once to initialize its local ID");
  let configApplied = tomlApplied || cliApplied, stateFile = join5(dataDir, DESKTOP_STATE_FILE), nextState = {
    schema: DESKTOP_STATE_SCHEMA,
    protocol: "rustdesk",
    serverHost,
    relayHost,
    apiServer,
    key,
    configString,
    deskUrl: DEFAULT_DESK_URL,
    ...deviceId ? { deviceId } : {},
    ...finalPassword ? { password: finalPassword } : {},
    cliApplied,
    tomlApplied,
    passwordApplied,
    configApplied,
    autoConfigured,
    ...tomlApplied ? { rustdeskConfigPath: paths.networkToml } : {},
    ...stored?.linkHostId ? { linkHostId: stored.linkHostId } : {},
    ...typeof stored?.crossdeskEnabled == "boolean" ? { crossdeskEnabled: stored.crossdeskEnabled } : {},
    ...stored?.crossdeskDeviceId ? { crossdeskDeviceId: stored.crossdeskDeviceId } : {},
    ...isValidCrossDeskPassword(stored?.crossdeskPassword) ? { crossdeskPassword: stored.crossdeskPassword } : {},
    ...stored?.crossdeskSidecarMode ? { crossdeskSidecarMode: stored.crossdeskSidecarMode } : {},
    ...cleanString2(stored?.deskSyncToken) ? { deskSyncToken: cleanString2(stored?.deskSyncToken) } : {},
    ...cleanString2(stored?.deskSyncTokenExpiresAt) ? { deskSyncTokenExpiresAt: cleanString2(stored?.deskSyncTokenExpiresAt) } : {},
    updatedAt: (/* @__PURE__ */ new Date()).toISOString()
  };
  return await privateDirectory(dataDir), await writePrivateJson(stateFile, nextState), {
    configured: !0,
    ...installed ? { installed: !0 } : {},
    protocol: "rustdesk",
    binaryFound: !!binary,
    cliApplied,
    tomlApplied,
    passwordApplied,
    configApplied,
    hasManagedPassword: !!finalPassword,
    ...deviceId ? { deviceId } : {},
    serverHost,
    relayHost,
    apiServer,
    serverKey: key,
    deskUrl: DEFAULT_DESK_URL,
    configString,
    stateFile,
    ...tomlApplied ? { rustdeskConfigPath: paths.networkToml } : {},
    warnings
  };
}
async function autoConfigureRustDesk({
  dataDir,
  deskOrigin = DEFAULT_DESK_ORIGIN,
  installIfMissing = !1,
  rotatePassword = !1,
  elevatePassword = !1,
  env = process.env,
  platform = process.platform,
  home,
  binaryOverride,
  fetchImplementation = fetch,
  installImplementation,
  elevateImplementation
}) {
  let discovered = await fetchDeskPublicConfig(deskOrigin, fetchImplementation), paths = await resolveTomlPaths({ platform, env, home }), binary = binaryOverride !== void 0 ? cleanString2(binaryOverride) : await findRustDeskBinary({ env, platform }), installed = !1, preWarnings = [];
  if (!binary && installIfMissing) {
    let outcome = await (installImplementation ?? ((opts) => installRustDeskBinary(opts)))({ env, platform });
    installed = outcome.installed, outcome.warning && preWarnings.push(outcome.warning), binaryOverride === void 0 && (binary = await findRustDeskBinary({ env, platform }));
  }
  let [stored, liveToml, liveId] = await Promise.all([
    readStoredDesktopState(dataDir),
    readRustDesk2Config(paths.networkToml),
    readRustDeskDeviceId(binary, { env, platform, home, primaryToml: paths.primaryToml })
  ]), tomlMatches = !!(liveToml && liveToml.customRendezvousServer === discovered.host && liveToml.relayServer === discovered.relayHost && liveToml.apiServer === discovered.apiServer && liveToml.key === discovered.key), hasStoredPassword = typeof stored?.password == "string" && stored.password.length >= 6, deviceId = liveId ?? normalizeDeviceId(stored?.deviceId);
  if (binary && deviceId && tomlMatches && stored?.configString === discovered.encodedConfig && hasStoredPassword && !rotatePassword && (!elevatePassword || stored?.passwordApplied === !0))
    return {
      configured: !0,
      alreadyConfigured: !0,
      installed: !1,
      protocol: "rustdesk",
      binaryFound: !0,
      cliApplied: stored?.cliApplied === !0,
      tomlApplied: !0,
      passwordApplied: stored?.passwordApplied === !0,
      configApplied: !0,
      hasManagedPassword: !0,
      deviceId,
      serverHost: discovered.host,
      relayHost: discovered.relayHost,
      apiServer: discovered.apiServer,
      serverKey: discovered.key,
      deskUrl: DEFAULT_DESK_URL,
      configString: discovered.encodedConfig,
      stateFile: join5(dataDir, DESKTOP_STATE_FILE),
      rustdeskConfigPath: paths.networkToml,
      warnings: preWarnings
    };
  let result = await configureRustDesk({
    dataDir,
    host: discovered.host,
    relayHost: discovered.relayHost,
    apiServer: discovered.apiServer,
    key: discovered.key,
    generatePassword: rotatePassword || !hasStoredPassword,
    autoConfigured: !0,
    installed,
    elevatePassword,
    env,
    platform,
    binaryOverride: binary ?? null,
    home,
    elevateImplementation
  });
  return preWarnings.length > 0 ? { ...result, warnings: [...preWarnings, ...result.warnings] } : result;
}

// src/router.ts
import { EventEmitter as EventEmitter2 } from "node:events";
import { realpath as realpath2, stat as stat6 } from "node:fs/promises";
import { isAbsolute as isAbsolute5, resolve as resolve5 } from "node:path";

// src/adapters/antigravity-desktop.ts
import { dirname as dirname5, isAbsolute as isAbsolute4, join as join7, normalize as normalize2 } from "node:path";

// src/workspace.ts
import { execFile as execFile4 } from "node:child_process";
import { constants as constants2 } from "node:fs";
import { lstat as lstat2, open as open5, opendir, realpath, stat as stat5 } from "node:fs/promises";
import { basename, isAbsolute as isAbsolute2, join as join6, relative, resolve as resolve4, sep as sep2 } from "node:path";
import { Readable } from "node:stream";
import { promisify as promisify4 } from "node:util";
var CHUNK_BYTES = 512 * 1024, MAX_DOWNLOAD = 256 * 1024 * 1024, MAX_PREVIEW = 256 * 1024, MAX_ENTRIES = 500, run = promisify4(execFile4);
function isInside(root, target) {
  let rel = relative(root, target);
  return rel !== ".." && !rel.startsWith(".." + sep2) && !isAbsolute2(rel);
}
function normalizeRelativePath(value = "") {
  if (typeof value != "string" || value.length > 4096 || /[\\\0:]/.test(value) || value.startsWith("/") || value.split("/").includes(".."))
    throw new LinkError("workspace_path_invalid", "Invalid relative workspace path");
  return value.split("/").filter((part) => part && part !== ".").join("/");
}
async function directory(workspace) {
  if (!isAbsolute2(workspace)) throw new LinkError("thread_workspace_unavailable", "Conversation has no known workspace", 409);
  let root = await realpath(workspace).catch(() => "");
  if (!root || !(await stat5(root)).isDirectory())
    throw new LinkError("thread_workspace_unavailable", "Conversation workspace is unavailable", 409);
  return root;
}
async function contained(root, name2) {
  let target = await realpath(resolve4(root, name2)).catch(() => {
    throw new LinkError("workspace_path_not_found", "Workspace path is unavailable", 404);
  });
  if (!isInside(root, target)) throw new LinkError("workspace_path_outside_root", "Path leaves the workspace", 403);
  return target;
}
async function openFile(root, name2) {
  let target = await contained(root, name2), file = await open5(target, constants2.O_RDONLY | constants2.O_NOFOLLOW | constants2.O_NONBLOCK);
  try {
    let info = await file.stat(), current = await realpath(target), pathInfo = await lstat2(current);
    if (!info.isFile() || !isInside(root, current) || info.dev !== pathInfo.dev || info.ino !== pathInfo.ino)
      throw new LinkError("workspace_file_unavailable", "Workspace file changed or is unavailable", 409);
    return { file, info };
  } catch (error) {
    throw await file.close(), error;
  }
}
function etag(info) {
  return '"' + sha256([info.dev, info.ino, info.size, info.mtimeMs, info.ctimeMs].join(":")) + '"';
}
var Workspace = class {
  constructor(root, threadId) {
    this.root = root;
    this.threadId = threadId;
  }
  root;
  threadId;
  async list(path2) {
    let relativePath = normalizeRelativePath(path2), root = await directory(this.root), target = await contained(root, relativePath), entries = [], truncated = !1, listing = await opendir(target);
    for await (let entry of listing) {
      if (!entry.isFile() && !entry.isDirectory()) continue;
      if (entries.length === MAX_ENTRIES) {
        truncated = !0;
        break;
      }
      let rel = [relativePath, entry.name].filter(Boolean).join("/"), info = entry.isFile() ? await lstat2(join6(target, entry.name)).catch(() => {
      }) : void 0;
      entries.push({ name: entry.name, relativePath: rel, kind: entry.isDirectory() ? "directory" : "file", sizeBytes: info?.size });
    }
    return entries.sort((a, b) => b.kind.localeCompare(a.kind) || a.name.localeCompare(b.name)), { schema: "opl_thread_workspace_listing.v1", threadId: this.threadId, relativePath, entries, truncated };
  }
  async preview(path2) {
    let relativePath = normalizeRelativePath(path2), { file, info } = await openFile(await directory(this.root), relativePath);
    try {
      let buffer = Buffer.alloc(Math.min(info.size, MAX_PREVIEW)), { bytesRead } = await file.read(buffer, 0, buffer.length, 0), text = "", binary = buffer.subarray(0, bytesRead).includes(0);
      if (!binary)
        try {
          text = new TextDecoder("utf-8", { fatal: !0 }).decode(buffer.subarray(0, bytesRead), { stream: info.size > bytesRead });
        } catch {
          binary = !0;
        }
      return {
        schema: "opl_thread_workspace_file.v1",
        threadId: this.threadId,
        relativePath,
        sizeBytes: info.size,
        name: basename(relativePath),
        content: text,
        encoding: binary ? "binary" : "utf-8",
        binary,
        truncated: info.size > bytesRead
      };
    } finally {
      await file.close();
    }
  }
  async readBytes(path2, offset, length, ifMatch) {
    if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(length) || length < 1 || length > CHUNK_BYTES)
      throw new LinkError("invalid_link_download", "Invalid download range");
    if (offset > 0 && !ifMatch) throw new LinkError("workspace_file_version_required", "Continue the download with its ETag", 412);
    let { file, info } = await openFile(await directory(this.root), normalizeRelativePath(path2));
    try {
      if (info.size > MAX_DOWNLOAD) throw new LinkError("workspace_download_too_large", "File exceeds 256 MiB", 413);
      let tag = etag(info);
      if (ifMatch && ifMatch !== tag) throw new LinkError("workspace_file_changed", "File changed during download", 412);
      if (offset > info.size) throw new LinkError("invalid_link_download", "Range exceeds the file", 416);
      let bytes = Buffer.alloc(Math.min(length, info.size - offset)), { bytesRead } = await file.read(bytes, 0, bytes.length, offset);
      if (tag !== etag(await file.stat()) || bytesRead !== bytes.length)
        throw new LinkError("workspace_file_changed", "File changed during download", 412);
      return { data: bytes, etag: tag, offset, sizeBytes: info.size, eof: offset + bytesRead === info.size };
    } finally {
      await file.close();
    }
  }
  async download(path2) {
    let relativePath = normalizeRelativePath(path2), { file, info } = await openFile(await directory(this.root), relativePath);
    if (info.size > MAX_DOWNLOAD)
      throw await file.close(), new LinkError("workspace_download_too_large", "File exceeds 256 MiB", 413);
    let stream = info.size ? file.createReadStream({ start: 0, end: info.size - 1 }) : Readable.from([]);
    return { name: basename(relativePath), sizeBytes: info.size, stream, close: () => file.close() };
  }
  async git() {
    let threadId = this.threadId, root = await directory(this.root), env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_"))), git = async (...args) => (await run("git", [
      "--no-pager",
      "-c",
      "core.fsmonitor=false",
      "-c",
      "core.hooksPath=" + (process.platform === "win32" ? "NUL" : "/dev/null"),
      ...args
    ], {
      cwd: root,
      env: { ...env, GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0" },
      timeout: 5e3,
      maxBuffer: 1024 * 1024
    })).stdout;
    try {
      let top = (await git("rev-parse", "--show-toplevel")).trim();
      if (await realpath(top) !== root) return { threadId, status: "unavailable", reason: "workspace_is_not_repository_root" };
      let diff = ["--no-ext-diff", "--no-textconv", "--no-color", "--no-renames", "--", "."], [status, branch, stagedDiff, unstagedDiff] = await Promise.all([
        git("status", "--porcelain=v1", "-z", "--untracked-files=normal", "--ignore-submodules=all"),
        git("branch", "--show-current"),
        git("diff", "--cached", ...diff),
        git("diff", ...diff)
      ]), records = status.split("\0"), files = [];
      for (let i = 0; i < records.length && files.length < MAX_ENTRIES; i++) {
        let row = records[i];
        row && files.push({
          path: row.slice(3),
          index: row[0],
          workingTree: row[1],
          originalPath: /^[RC]/.test(row) ? records[++i] : void 0
        });
      }
      return { threadId, status: "available", branch: branch.trim() || "(detached HEAD)", files, stagedDiff, unstagedDiff };
    } catch (error) {
      return { threadId, status: "unavailable", reason: errorCode(error) === "ENOENT" ? "git_not_installed" : "git_read_failed_or_not_repository" };
    }
  }
};

// src/adapters/common.ts
import { EventEmitter } from "node:events";
import { isAbsolute as isAbsolute3, normalize } from "node:path";
var WORKSPACE_CAPABILITIES = ["listThreadWorkspace", "readThreadWorkspaceFile", "readThreadWorkspaceGit", "download"];
function timestamp(value, fallback = 0) {
  if (typeof value == "number" && Number.isFinite(value)) return value > 1e11 ? Math.floor(value / 1e3) : value;
  if (typeof value == "string") {
    let parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed / 1e3;
  }
  return fallback;
}
function threadFields(raw, descriptor) {
  let value = fields(raw), id = string(value.id), cwd = string(value.workspace) || string(value.cwd), name2 = string(value.name) || string(value.title), status = typeof value.status == "string" ? { type: value.status } : fields(value.status), createdAt = timestamp(value.createdAt);
  return {
    ...value,
    id,
    cwd,
    workspace: cwd,
    name: name2,
    preview: string(value.preview),
    createdAt,
    updatedAt: timestamp(value.updatedAt, createdAt),
    archived: value.archived === !0,
    status: { ...status, type: string(status.type) || "idle" },
    turns: Array.isArray(value.turns) ? value.turns : [],
    harnessId: descriptor.id,
    harnessKind: descriptor.kind,
    harnessName: descriptor.name,
    readOnly: descriptor.mode === "readonly"
  };
}
function preferCanonicalThread(existing, candidate) {
  let sameTime = candidate.updatedAt === existing.updatedAt, candidateWins = candidate.updatedAt > existing.updatedAt || sameTime && (existing.archived && !candidate.archived || existing.archived === candidate.archived && existing.status?.type === "notLoaded" && candidate.status?.type !== "notLoaded" || existing.archived === candidate.archived && !existing.name && !!candidate.name), winner = candidateWins ? candidate : existing, loser = candidateWins ? existing : candidate, name2 = winner.name || loser.name, preview = winner.preview || loser.preview, workspace = winner.workspace || loser.workspace, cwd = winner.cwd || loser.cwd;
  return name2 === winner.name && preview === winner.preview && workspace === winner.workspace && cwd === winner.cwd ? winner : { ...winner, name: name2, preview, workspace, cwd };
}
function dedupeThreads(threads) {
  let groups = /* @__PURE__ */ new Map();
  for (let i = 0; i < threads.length; i++) {
    let thread = threads[i], key = thread.id ? `${thread.harnessId || ""}\0${thread.id}` : `__empty:${i}`, list = groups.get(key);
    list ? list.push(thread) : groups.set(key, [thread]);
  }
  let result = [];
  for (let list of groups.values()) {
    if (list.length === 1) {
      result.push(list[0]);
      continue;
    }
    let ordered = [...list].sort((a, b) => b.updatedAt - a.updatedAt || Number(a.archived) - Number(b.archived)), winner = ordered[0];
    for (let i = 1; i < ordered.length; i++) winner = preferCanonicalThread(winner, ordered[i]);
    result.push(winner);
  }
  return result;
}
function queryThreads(threads, query = {}) {
  let term = query.searchTerm?.toLowerCase();
  return dedupeThreads(threads).filter((thread) => (query.archived === void 0 || thread.archived === query.archived) && (!query.workspace || thread.workspace && normalize(thread.workspace) === normalize(query.workspace)) && (!term || [thread.name, thread.preview, thread.id].some((value) => value.toLowerCase().includes(term)))).sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id)).slice(0, query.limit ?? 100);
}
var AdapterEvents = class extends EventEmitter {
  publish(method, params) {
    this.emit("event", { method, params });
  }
};

// src/adapters/process.ts
import { spawn as spawn2, execFile as execFile5 } from "node:child_process";
import { promisify as promisify5 } from "node:util";
var run2 = promisify5(execFile5);

// src/adapters/antigravity-desktop.ts
var RECENT = 10 * 6e4;
var MAX_TRANSCRIPT = 128 * 1024 * 1024;
function isTemporaryWorkspacePath(cwd) {
  if (!cwd) return !1;
  let lower = normalize2(cwd).replace(/\\/g, "/").toLowerCase();
  return lower === "/tmp" || lower.startsWith("/tmp/") || lower === "/private/tmp" || lower.startsWith("/private/tmp/") || lower === "/var/folders" || lower.startsWith("/var/folders/") || lower === "/private/var/folders" || lower.startsWith("/private/var/folders/") || lower.includes("/.opl-scratch") || lower.includes("/antigravity-probe-") || lower.includes("/antigravity-real-chain-") || lower.includes("/antigravity-chain-smoke-") || lower.includes("/antigravity-installed-recovery-") || lower.includes("/agy-route-check") || /^\/(?:users|home)\/[^/]+\/documents\/codex(?:\/|$)/.test(lower);
}

// src/projection.ts
import { createHash as createHash2 } from "node:crypto";
import path from "node:path";
var DEFAULT_TAIL_TURNS = 15, MAX_ARTIFACTS = 500, MAX_MESSAGE_CHARS = 524288, MAX_APPROVAL_DIFF_BYTES = 65536, MAX_ITEM_BYTES = 8 * 1024 * 1024, fail = (code, message, status = 400) => new LinkError(code, message, status), array2 = (value) => Array.isArray(value) ? value : [];
function hashPart(hash, value) {
  let json = stableJson(value ?? null);
  hash.update(String(Buffer.byteLength(json))).update(":").update(json);
}
function computeThreadRevision(thread) {
  let turns = array2(thread?.turns), hash = createHash2("sha256");
  hashPart(hash, [thread?.id, thread?.updatedAt, thread?.status, turns.length]);
  for (let turn of turns) {
    let items = array2(turn?.items);
    hashPart(hash, [turn?.id, turn?.status, items.length]);
    for (let item of items) hashPart(hash, item);
  }
  return hash.digest("hex").slice(0, 24);
}
function safeRelativeArtifactPath(candidate, workspace) {
  if (typeof candidate != "string" || !candidate.trim()) return null;
  let target;
  try {
    target = decodeURIComponent(candidate.trim());
  } catch {
    return null;
  }
  if (/[\\\0:]/.test(target) || target.startsWith("//") || target.split("/").includes("..")) return null;
  if (path.isAbsolute(target)) {
    if (typeof workspace != "string" || !path.isAbsolute(workspace) || !isInside(workspace, target)) return null;
    target = path.relative(workspace, target);
  }
  return normalizeRelativePath(target) || null;
}
function collectThreadArtifactsSummary(thread) {
  let turns = array2(thread?.turns), workspace = thread?.workspace || thread?.cwd, artifacts = /* @__PURE__ */ new Map();
  function add(candidate, kind) {
    let relativePath = safeRelativeArtifactPath(candidate, workspace);
    return relativePath && !artifacts.has(relativePath) && artifacts.set(relativePath, { relativePath, kind }), artifacts.size === MAX_ARTIFACTS;
  }
  for (let turn of turns)
    for (let item of array2(turn?.items))
      if (item?.type === "fileChange") {
        for (let change of array2(item.changes))
          if (add(change?.path, "changed")) return [...artifacts.values()];
      }
  for (let turn of turns)
    for (let item of array2(turn?.items)) {
      if (item?.type !== "agentMessage" || typeof item.text != "string") continue;
      let links = item.text.matchAll(/\[[^[\]\n]*\]\(\s*(?:<([^<>\n]+)>|((?:[^\s()]|\([^()\s]*\))+))(?:[ \t]+(?:"[^"\n]*"|'[^'\n]*'|\([^()\n]*\)))?[ \t]*\)/g);
      for (let [, bracketed, plain] of links)
        if (add((bracketed ?? plain).split("#", 1)[0], "referenced")) return [...artifacts.values()];
    }
  return [...artifacts.values()];
}
function previewText(value, limit, explainOmission = !0) {
  if (value.length <= limit) return value;
  if (limit === 0) return "";
  let retainedChars = explainOmission ? limit : limit - 1, headChars = Math.floor(retainedChars * 0.4), tailChars = retainedChars - headChars, head = value.slice(0, headChars).replace(/[\uD800-\uDBFF]$/, ""), tail = tailChars > 0 ? value.slice(-tailChars).replace(/^[\uDC00-\uDFFF]/, "") : "";
  if (!explainOmission) return head + "\u2026" + tail;
  let omittedBytes = Buffer.byteLength(value) - Buffer.byteLength(head) - Buffer.byteLength(tail);
  return `${head}
\u2026 [\u5DF2\u7701\u7565 ${omittedBytes} \u5B57\u8282\uFF0C\u70B9\u6309\u53EF\u67E5\u770B\u5B8C\u6574\u5185\u5BB9] \u2026
${tail}`;
}
function trimTexts(values, maxChars, explainOmission = !0) {
  if (values.reduce((sum, value) => sum + value.length, 0) <= maxChars) return null;
  let remaining = maxChars, indices = [...values.keys()].filter((index) => values[index]).sort((a, b) => values[a].length - values[b].length), limits = new Array(values.length).fill(0);
  for (let [offset, index] of indices.entries())
    limits[index] = Math.min(values[index].length, Math.floor(remaining / (indices.length - offset))), remaining -= limits[index];
  return {
    fullBytes: values.reduce((sum, value) => sum + Buffer.byteLength(value), 0),
    previews: values.map((value, index) => previewText(value, limits[index], explainOmission && (indices.length === 1 || limits[index] >= 100)))
  };
}
function slimToolItem(item, maxChars) {
  let fields2 = ["text", "arguments", "plan", "output", "aggregatedOutput", "output_text", "diff", "command", "content", "contentItems", "message", "query", "input", "error"], previewFields = (value, keys) => keys.filter((key) => value[key] != null).map((key) => [value, key]), entries = previewFields(item, fields2);
  isRecord(item.result) ? entries.push(...previewFields(item.result, Object.keys(item.result))) : entries.push(...previewFields(item, ["result"]));
  let values = entries.map(([source, key]) => {
    let value = source[key];
    return typeof value == "string" ? value : Array.isArray(value) && value.length === 1 && value[0]?.type === "text" ? string(value[0].text) : JSON.stringify(value) ?? "";
  }), trimmed = trimTexts(values, maxChars);
  if (!trimmed) return item;
  let result = { ...item, truncated: !0, fullBytes: trimmed.fullBytes }, resultFields;
  for (let [index, [source, key]] of entries.entries()) {
    let preview = trimmed.previews[index];
    if (preview === values[index]) continue;
    let target = source === item ? result : resultFields ??= { ...isRecord(item.result) ? item.result : {} }, original = source[key];
    target[key] = Array.isArray(original) && ["content", "contentItems"].includes(key) ? [{ type: original[0]?.type === "inputText" ? "inputText" : "text", text: preview }] : preview;
  }
  return resultFields && (result.result = resultFields), result;
}
function commandActionsRemoved(original, rest) {
  return Object.hasOwn(original, "commandActions") ? rest : original;
}
function slimTimelineItem(item, { maxPreviewChars = 1500, turnStatus } = {}) {
  if (!isRecord(item)) return item;
  let values, maxChars = maxPreviewChars, withPreviews, retainedBytes = 0, explainOmission = !0;
  switch (item.type) {
    case "agentMessage":
    case "userMessage": {
      if (maxChars = MAX_MESSAGE_CHARS, explainOmission = !1, typeof item.text == "string")
        values = [item.text], withPreviews = ([preview]) => ({ ...item, text: preview });
      else {
        let content = array2(item.content);
        values = content.map((entry) => string(entry?.text)), withPreviews = (previews) => ({ ...item, content: content.map((entry, i) => typeof entry?.text == "string" ? { ...entry, text: previews[i] } : entry) });
      }
      break;
    }
    case "commandExecution": {
      let { commandActions: _droppedActions, ...rest } = item, command = string(item.command), output = string(item.aggregatedOutput);
      if (command.length <= 400 && output.length <= maxPreviewChars)
        return commandActionsRemoved(item, rest);
      command.length <= 400 ? (values = [output], withPreviews = ([preview]) => ({ ...rest, aggregatedOutput: preview })) : (values = [command, output], withPreviews = ([cmdPreview, outPreview]) => ({ ...rest, command: cmdPreview, aggregatedOutput: outPreview }));
      break;
    }
    case "fileChange": {
      let changes = array2(item.changes), pending = turnStatus === "inProgress" || item.status === "inProgress" || item.status === "pending";
      values = changes.map((change) => {
        let diff = string(change?.diff);
        if (!pending) return diff;
        let bytes = Buffer.byteLength(diff);
        return bytes > MAX_APPROVAL_DIFF_BYTES ? diff : (retainedBytes += bytes, "");
      }), withPreviews = (previews) => ({ ...item, changes: changes.map((change, i) => values[i] ? { ...change, diff: previews[i] } : change) });
      break;
    }
    case "reasoning": {
      let content = array2(item.content);
      values = content.map(string), withPreviews = (previews) => ({ ...item, content: content.map((entry, i) => typeof entry == "string" ? previews[i] : entry) });
      break;
    }
    default:
      return slimToolItem(item, maxPreviewChars);
  }
  let trimmed = trimTexts(values, maxChars, explainOmission);
  if (trimmed) return { ...withPreviews(trimmed.previews), truncated: !0, fullBytes: trimmed.fullBytes + retainedBytes };
  if (item.type === "commandExecution") {
    let { commandActions: _droppedActions, ...rest } = item;
    return commandActionsRemoved(item, rest);
  }
  return item;
}
function validateThreadProjectionOptions(options) {
  if (!isRecord(options)) throw fail("invalid_link_request", "Thread projection options are invalid");
  let { slim, tailTurns, beforeTurnId, afterTurnId, ifRevision } = options;
  if (slim !== void 0 && typeof slim != "boolean") throw fail("invalid_link_request", "slim is invalid");
  if (tailTurns !== void 0 && (typeof tailTurns != "number" || !Number.isSafeInteger(tailTurns) || tailTurns < 1 || tailTurns > 200))
    throw fail("invalid_link_request", "tailTurns is invalid");
  for (let [key, value, max] of [["beforeTurnId", beforeTurnId, 200], ["afterTurnId", afterTurnId, 200], ["ifRevision", ifRevision, 128]])
    if (value !== void 0 && (typeof value != "string" || !value.trim() || value.length > max || value.includes("\0")))
      throw fail("invalid_link_request", `${key} is invalid`);
  if (beforeTurnId !== void 0 && afterTurnId !== void 0)
    throw fail("invalid_link_request", "beforeTurnId and afterTurnId are mutually exclusive");
}
function projectThreadForLink(thread, options = {}) {
  validateThreadProjectionOptions(options);
  let { slim, tailTurns, beforeTurnId, afterTurnId, ifRevision } = options, turns = array2(thread?.turns), revision = computeThreadRevision(thread), totalTurns = turns.length;
  if (ifRevision === revision && !beforeTurnId)
    return { id: thread.id, threadId: thread.id, revision, unchanged: !0, totalTurns };
  if (!slim && tailTurns === void 0 && !beforeTurnId && !afterTurnId) return { ...thread, revision };
  let start = 0, end = totalTurns, limit = tailTurns ?? DEFAULT_TAIL_TURNS;
  if (beforeTurnId) {
    if (end = turns.findIndex((turn) => turn?.id === beforeTurnId), end < 0) throw fail("link_turn_not_found", "Conversation history changed; refresh the thread", 409);
    start = Math.max(0, end - limit);
  } else if (afterTurnId) {
    let index = turns.findIndex((turn) => turn?.id === afterTurnId);
    start = index >= 0 ? index : Math.max(0, totalTurns - limit);
  } else tailTurns !== void 0 && (start = Math.max(0, totalTurns - limit));
  let window = turns.slice(start, end);
  return {
    ...thread,
    turns: slim ? window.map((turn) => Array.isArray(turn?.items) ? { ...turn, items: turn.items.map((item) => slimTimelineItem(item, { turnStatus: turn.status })) } : turn) : window,
    revision,
    totalTurns,
    hasOlderTurns: start > 0,
    oldestTurnId: window[0]?.id ?? null,
    artifactsSummary: collectThreadArtifactsSummary(thread)
  };
}
function readSingleThreadItem(thread, { turnId, itemId }) {
  let turn = array2(thread?.turns).find((turn2) => turn2?.id === turnId), item = array2(turn?.items).find((item2) => item2?.id === itemId);
  if (!item) throw fail("link_item_not_found", "Requested item is no longer available", 404);
  let json = JSON.stringify(item), fullBytes = Buffer.byteLength(json);
  if (fullBytes <= MAX_ITEM_BYTES) return { threadId: thread.id, turnId, item, fullBytes, truncated: !1 };
  let previewChars = Math.floor(MAX_ITEM_BYTES / 8), preview = slimTimelineItem(item, { maxPreviewChars: previewChars }), capped = Buffer.byteLength(JSON.stringify(preview)) <= MAX_ITEM_BYTES ? preview : { id: itemId, type: string(item.type).slice(0, 200), text: previewText(json, previewChars) };
  return { threadId: thread.id, turnId, item: capped, fullBytes, truncated: !0 };
}

// src/router.ts
var ORDER = ["codex", "antigravity-cli", "antigravity-desktop", "dsh", "claude", "opencode", "cursor", "copilot", "kimi", "qwen", "gemini"], NOT_FOUND = /* @__PURE__ */ new Set(["link_thread_not_found", "thread_not_found"]), DISALLOWED_WORKSPACES = /* @__PURE__ */ new Set([
  "/",
  "/etc",
  "/private",
  "/private/etc",
  "/private/var",
  "/system",
  "/usr",
  "/bin",
  "/sbin",
  "/var",
  "/dev",
  "/proc",
  "/sys",
  "/library",
  "/applications",
  "/volumes"
]), READ_METHODS = [
  "listThreads",
  "readThread",
  "readThreadItem",
  "releaseThread",
  "listPendingServerRequests",
  "readCodexModels",
  "listThreadWorkspace",
  "readThreadWorkspaceFile",
  "readThreadWorkspaceGit",
  "readDesktopInfo"
], MUTATIONS = ["startTurn", "steerTurn", "interruptTurn", "respondToServerRequest", "renameThread", "setArchived", "configureDesktop"], LINK_METHODS = [...READ_METHODS, ...MUTATIONS];
function ownerEventThreadId(event) {
  let { params } = event;
  return string(params.threadId) || string(fields(params.params).threadId) || string(fields(params.turn).threadId);
}
var payloadKeys = {
  listThreads: ["archived", "limit", "searchTerm", "workspace", "projectKey"],
  readThread: ["threadId", "includeTurns", "slim", "tailTurns", "beforeTurnId", "afterTurnId", "ifRevision"],
  readThreadItem: ["threadId", "turnId", "itemId"],
  releaseThread: ["threadId"],
  startTurn: ["threadId", "forkFromThreadId", "cwd", "prompt", "model", "reasoningEffort", "attachments", "handoffFrom"],
  steerTurn: ["threadId", "expectedTurnId", "prompt", "attachments"],
  interruptTurn: ["threadId", "turnId"],
  listPendingServerRequests: [],
  respondToServerRequest: ["id", "response"],
  readCodexModels: [],
  listThreadWorkspace: ["threadId", "relativePath"],
  readThreadWorkspaceFile: ["threadId", "relativePath"],
  readThreadWorkspaceGit: ["threadId"],
  readDesktopInfo: ["includeSecret"],
  configureDesktop: ["installIfMissing", "rotatePassword"],
  renameThread: ["threadId", "name"],
  setArchived: ["threadId", "archived", "confirmed"]
}, unsupported = () => new LinkError("link_harness_capability_unavailable", "This action is unavailable for the selected Harness", 403);
function validatePayload(method, payload) {
  if (Object.keys(payload).some((key) => key !== "harnessId" && !payloadKeys[method].includes(key)))
    throw new LinkError("link_method_payload_rejected", "Unsupported method payload");
  for (let key of ["harnessId", "threadId", "forkFromThreadId", "turnId", "itemId", "expectedTurnId", "name", "model", "reasoningEffort"])
    payload[key] !== void 0 && required(payload[key], key);
  for (let key of ["cwd", "workspace", "relativePath", "searchTerm", "projectKey"])
    payload[key] !== void 0 && !(key === "relativePath" && payload[key] === "") && required(payload[key], key, 4096);
  for (let key of ["includeTurns", "archived", "confirmed", "includeSecret", "installIfMissing", "rotatePassword"])
    if (payload[key] !== void 0 && typeof payload[key] != "boolean") throw new LinkError("invalid_link_request", key + " is invalid");
  if (payload.limit !== void 0 && (typeof payload.limit != "number" || !Number.isSafeInteger(payload.limit) || payload.limit < 1 || payload.limit > 200))
    throw new LinkError("invalid_link_request", "limit is invalid");
  if (payload.prompt !== void 0 && (typeof payload.prompt != "string" || payload.prompt.length > 2e5))
    throw new LinkError("invalid_link_prompt", "Message is too large");
  if (method === "startTurn" && payload.threadId !== void 0 && payload.forkFromThreadId !== void 0)
    throw new LinkError("invalid_link_request", "Provide either threadId or forkFromThreadId");
  if (method === "startTurn" && payload.handoffFrom !== void 0 && (payload.threadId !== void 0 || payload.forkFromThreadId !== void 0))
    throw new LinkError("invalid_link_handoff", "A handoff creates a new conversation");
  method === "readThread" && validateThreadProjectionOptions(payload);
}
var MultiHarnessRouter = class extends EventEmitter2 {
  constructor(adapters = [], cwd = process.cwd(), enabledIds, options = {}) {
    super();
    this.cwd = cwd;
    this.isTemporaryWorkspace = options.isTemporaryWorkspace ?? isTemporaryWorkspacePath, this.customIsAllowedWorkspace = options.isAllowedWorkspace;
    for (let adapter of adapters) this.register(adapter);
    enabledIds !== void 0 && (this.enabledIds = this.validateEnabledIds(enabledIds));
  }
  cwd;
  adapters = /* @__PURE__ */ new Map();
  owners = /* @__PURE__ */ new Map();
  requests = /* @__PURE__ */ new Map();
  isTemporaryWorkspace;
  customIsAllowedWorkspace;
  enabledIds;
  activeClientCount;
  lifecycle = Promise.resolve();
  register(adapter) {
    let { id } = adapter.descriptor();
    if (this.adapters.has(id)) throw new Error("Duplicate Harness: " + id);
    this.adapters.set(id, adapter), this.activeClientCount !== void 0 && adapter.setActiveClientCount?.(this.activeClientCount), adapter.on("event", (event) => {
      if (!this.isEnabled(id)) return;
      let threadId = ownerEventThreadId(event);
      if (threadId && this.remember(threadId, id), event.method === "codex/server-request" && this.rememberRequest(event.params.id, id), event.method === "codex/server-requests-cleared")
        for (let requestId of array(event.params.requestIds)) this.requests.get(this.requestKey(requestId)) === id && this.requests.delete(this.requestKey(requestId));
      this.emit("event", { method: event.method, params: { ...event.params, ...threadId ? { threadId } : {}, harnessId: id } });
    });
  }
  setActiveClientCount(count) {
    this.activeClientCount = Math.max(0, Math.trunc(count));
    for (let adapter of this.adapters.values())
      adapter.setActiveClientCount?.(this.activeClientCount);
  }
  requestKey(id) {
    return typeof id + ":" + String(id);
  }
  rememberRequest(id, owner) {
    this.isEnabled(owner) && (typeof id == "string" || typeof id == "number") && this.requests.set(this.requestKey(id), owner);
  }
  ordered() {
    return [...this.adapters.values()].sort((a, b) => this.priority(a.descriptor().id) - this.priority(b.descriptor().id));
  }
  priority(id) {
    let rank = ORDER.indexOf(id);
    return rank < 0 ? ORDER.length : rank;
  }
  remember(id, owner) {
    if (!this.isEnabled(owner)) return;
    let current = this.owners.get(id);
    (current === void 0 || this.priority(owner) < this.priority(current)) && this.owners.set(id, owner), this.owners.size > 2e4 && this.owners.delete(this.owners.keys().next().value);
  }
  isEnabled(id) {
    return this.enabledIds?.has(id) ?? !0;
  }
  requireEnabled(id) {
    if (!this.isEnabled(id)) throw new LinkError("link_harness_disabled", "Enable this Harness in OPL Link settings", 403);
  }
  enabledAdapters() {
    return this.ordered().filter((adapter) => this.isEnabled(adapter.descriptor().id));
  }
  validateEnabledIds(ids) {
    if (ids.some((id) => !this.adapters.has(id))) throw new LinkError("invalid_link_harness", "Choose registered Harness IDs");
    return new Set(ids);
  }
  transition(run3) {
    let result = this.lifecycle.then(run3);
    return this.lifecycle = result.catch(() => {
    }), result;
  }
  harnesses() {
    return this.ordered().filter((adapter) => {
      let descriptor = adapter.descriptor();
      return !descriptor.optional || descriptor.online && (this.enabledIds === void 0 || this.enabledIds.size > 0) || this.enabledIds?.has(descriptor.id) === !0;
    }).map((adapter) => {
      let descriptor = adapter.descriptor(), enabled = this.isEnabled(descriptor.id);
      return { ...descriptor, enabled, ...enabled ? {} : { online: !1, statusDetail: "Disabled in host settings" } };
    });
  }
  start() {
    return this.transition(async () => {
      await Promise.allSettled(this.enabledAdapters().map((adapter) => adapter.start()));
    });
  }
  stop() {
    return this.transition(async () => {
      await Promise.allSettled(this.enabledAdapters().map((adapter) => adapter.stop()));
    });
  }
  notifyHarnessesChanged() {
    this.emit("event", { method: "harnesses/changed", params: { harnesses: this.harnesses() } });
  }
  async setEnabledHarnesses(ids) {
    let next = this.validateEnabledIds(ids);
    await this.transition(async () => {
      let previous = new Set(this.enabledAdapters().map((adapter) => adapter.descriptor().id));
      this.enabledIds = next;
      for (let [id, owner] of this.owners) next.has(owner) || this.owners.delete(id);
      for (let [id, owner] of this.requests) next.has(owner) || this.requests.delete(id);
      await Promise.allSettled(this.ordered().map(async (adapter) => {
        let { id } = adapter.descriptor();
        next.has(id) && !previous.has(id) ? await adapter.start() : !next.has(id) && previous.has(id) && await adapter.stop();
      })), this.notifyHarnessesChanged();
    });
  }
  adapter(id) {
    let adapter = this.adapters.get(id);
    if (!adapter) throw new LinkError("link_harness_not_found", "Unknown Harness", 404);
    return this.requireEnabled(id), adapter;
  }
  online(adapter) {
    let descriptor = adapter.descriptor();
    if (this.requireEnabled(descriptor.id), !descriptor.online) throw new LinkError("link_harness_offline", descriptor.statusDetail ?? "Harness is offline", 503);
    return adapter;
  }
  writable(adapter) {
    if (this.requireEnabled(adapter.descriptor().id), adapter.descriptor().mode === "readonly") throw new LinkError("link_harness_readonly", "This Harness is read-only", 403);
    return this.online(adapter);
  }
  archivable(adapter) {
    let descriptor = adapter.descriptor();
    return this.requireEnabled(descriptor.id), descriptor.capabilities.includes("setArchived") || descriptor.id === "dsh" ? this.online(adapter) : this.writable(adapter);
  }
  async isAllowedWorkspace(candidate) {
    if (this.customIsAllowedWorkspace) return this.customIsAllowedWorkspace(candidate);
    if (!candidate || !isAbsolute5(candidate)) return null;
    let realCandidate = await realpath2(candidate).catch(() => "");
    if (!realCandidate || !(await stat6(realCandidate).catch(() => {
    }))?.isDirectory()) return null;
    let hostRoot = await realpath2(this.cwd).catch(() => resolve5(this.cwd));
    return realCandidate === hostRoot ? realCandidate : DISALLOWED_WORKSPACES.has(realCandidate.toLowerCase()) || this.isTemporaryWorkspace(realCandidate) ? null : realCandidate;
  }
  async listThreads(query = {}) {
    let adapters = query.harnessId ? [this.adapter(query.harnessId)] : this.enabledAdapters(), results = await Promise.allSettled(adapters.filter((adapter) => adapter.descriptor().online).map(async (adapter) => (await adapter.listThreads(query)).data.map((thread) => this.tag(thread, adapter))));
    query.harnessId && this.requireEnabled(query.harnessId);
    let threads = results.flatMap((result) => result.status === "fulfilled" ? result.value : []).filter((thread) => this.isEnabled(thread.harnessId));
    return { data: queryThreads(threads, query) };
  }
  tag(thread, adapter) {
    let { id, kind, name: name2, mode } = adapter.descriptor();
    return this.requireEnabled(id), this.remember(thread.id, id), { ...thread, harnessId: id, harnessKind: kind, harnessName: name2, readOnly: mode === "readonly" };
  }
  async resolveThread(threadId, explicit) {
    if (explicit) return { adapter: this.adapter(explicit) };
    let cached = this.owners.get(threadId);
    if (cached) return { adapter: this.adapter(cached) };
    let failure;
    for (let adapter of this.enabledAdapters())
      if (!(!this.isEnabled(adapter.descriptor().id) || !adapter.descriptor().online))
        try {
          let thread = this.tag(await adapter.readThread(threadId), adapter);
          return { adapter, thread };
        } catch (error) {
          this.isEnabled(adapter.descriptor().id) && !NOT_FOUND.has(string(fields(error).code)) && (failure ??= error);
        }
    throw failure || threadNotFound();
  }
  async readThread(threadId, harnessId) {
    let { adapter, thread } = await this.resolveThread(threadId, harnessId);
    return this.requireEnabled(adapter.descriptor().id), thread ?? this.tag(await this.online(adapter).readThread(threadId), adapter);
  }
  async workspace(threadId, harnessId) {
    let thread = await this.readThread(threadId, harnessId), root = isAbsolute5(thread.workspace) ? thread.workspace : thread.cwd;
    return { adapter: this.adapter(thread.harnessId), workspace: new Workspace(root, thread.id), thread };
  }
  async download(threadId, path2, harnessId) {
    let { adapter, workspace } = await this.workspace(threadId, harnessId);
    return this.requireEnabled(adapter.descriptor().id), adapter.downloadWorkspaceFile ? adapter.downloadWorkspaceFile(threadId, path2) : workspace.download(path2);
  }
  async approveTarget(method, payload) {
    let harnessId = string(payload.harnessId), threadId = string(payload.threadId), forkFromThreadId = string(payload.forkFromThreadId), requestOwner = this.requests.get(this.requestKey(payload.id));
    if (payload.handoffFrom !== void 0) {
      if (threadId || forkFromThreadId) throw new LinkError("invalid_link_handoff", "A handoff creates a new conversation");
      let adapter = this.writable(this.adapter(harnessId || "antigravity-cli"));
      if (!adapter.handoffFromReadOnly || adapter.descriptor().id !== "antigravity-cli") throw unsupported();
      return adapter;
    }
    if (harnessId) return method === "setArchived" ? this.archivable(this.adapter(harnessId)) : this.writable(this.adapter(harnessId));
    if (threadId) return method === "setArchived" ? this.archivable((await this.resolveThread(threadId)).adapter) : this.writable((await this.resolveThread(threadId)).adapter);
    if (forkFromThreadId) return this.writable((await this.resolveThread(forkFromThreadId)).adapter);
    if (method === "startTurn") {
      let candidate = this.enabledAdapters().find((adapter) => adapter.descriptor().online && adapter.descriptor().mode === "readwrite" && adapter.startTurn);
      if (candidate) return candidate;
      throw unsupported();
    }
    if (method === "respondToServerRequest") return this.writable(this.adapter(requestOwner || "codex"));
    throw new LinkError("invalid_link_request", "threadId is required");
  }
  async handoff(adapter, source, input) {
    if (!isRecord(source) || Object.keys(source).some((key) => !["harnessId", "threadId"].includes(key)))
      throw new LinkError("invalid_link_handoff", "A source Harness and conversation are required");
    if (source.harnessId !== "antigravity-desktop") throw new LinkError("invalid_link_handoff", "Choose an Antigravity Desktop conversation");
    let thread = await this.readThread(required(source.threadId, "threadId"), source.harnessId);
    if (!thread.readOnly || !isAbsolute5(thread.workspace || thread.cwd))
      throw new LinkError("invalid_link_handoff", "The source conversation has no available workspace", 409);
    let summary = thread.turns.slice(-8).flatMap((turn) => turn.items.filter((item) => ["userMessage", "agentMessage"].includes(item.type))).map((item) => (item.type === "userMessage" ? "User: " : "Assistant: ") + (string(item.text) || array(item.content).map((value) => string(fields(value).text)).join(`
`)).slice(0, 3e3)).slice(-16).join(`

`).slice(-24e3), handoff = adapter.handoffFromReadOnly;
    if (!handoff) throw unsupported();
    this.writable(adapter);
    let result = await handoff.call(adapter, { threadId: thread.id, title: thread.name, workspace: thread.workspace || thread.cwd, summary }, input);
    return this.remember(result.threadId, adapter.descriptor().id), { ...result, accepted: !0 };
  }
  async releaseThreads(threadId, harnessId) {
    let candidates = harnessId ? [this.adapter(harnessId)] : threadId && this.owners.has(threadId) ? [this.adapter(this.owners.get(threadId))] : this.enabledAdapters(), released = (await Promise.allSettled(
      candidates.filter((adapter) => adapter.descriptor().online && adapter.releaseThread).map((adapter) => adapter.releaseThread(threadId))
    )).flatMap((res) => res.status === "fulfilled" ? res.value.released : []);
    return { released: [...new Set(released)] };
  }
  async invoke(method, payload = {}, inputs, admitted) {
    validatePayload(method, payload);
    let harnessId = string(payload.harnessId) || void 0;
    harnessId && this.adapter(harnessId);
    let threadId = () => required(payload.threadId, "threadId");
    switch (method) {
      case "listThreads":
        return this.listThreads(payload);
      case "readThread":
        return validateThreadProjectionOptions(payload), projectThreadForLink(await this.readThread(threadId(), harnessId), payload);
      case "readThreadItem":
        return readSingleThreadItem(await this.readThread(threadId(), harnessId), {
          turnId: required(payload.turnId, "turnId"),
          itemId: required(payload.itemId, "itemId")
        });
      case "releaseThread":
        return this.releaseThreads(string(payload.threadId) || void 0, harnessId);
      case "listPendingServerRequests":
        return this.pendingRequests(harnessId);
      case "readCodexModels": {
        let adapter2;
        if (harnessId ? adapter2 = this.online(this.adapter(harnessId)) : adapter2 = this.enabledAdapters().find((item) => item.descriptor().online && item.readModels) ?? this.online(this.adapter("codex")), !adapter2.readModels) throw unsupported();
        let models = await adapter2.readModels();
        return this.requireEnabled(adapter2.descriptor().id), models;
      }
      case "listThreadWorkspace":
      case "readThreadWorkspaceFile":
      case "readThreadWorkspaceGit": {
        let id = threadId(), { adapter: adapter2, workspace } = await this.workspace(id, harnessId);
        if (this.requireEnabled(adapter2.descriptor().id), method === "listThreadWorkspace") {
          let relativePath = string(payload.relativePath);
          return adapter2.listWorkspace ? adapter2.listWorkspace(id, relativePath) : workspace.list(relativePath);
        }
        if (method === "readThreadWorkspaceFile") {
          let relativePath = required(payload.relativePath, "relativePath", 4096);
          return adapter2.readWorkspaceFile ? adapter2.readWorkspaceFile(id, relativePath) : workspace.preview(relativePath);
        }
        return adapter2.readWorkspaceGit ? adapter2.readWorkspaceGit(id) : workspace.git();
      }
    }
    let target = admitted ?? await this.approveTarget(method, payload), adapter = method === "setArchived" ? this.archivable(target) : this.writable(target), forkFromThreadId = string(payload.forkFromThreadId) || void 0, input = {
      threadId: string(payload.threadId) || void 0,
      ...forkFromThreadId ? { forkFromThreadId } : {},
      cwd: string(payload.cwd) || this.cwd,
      prompt: string(payload.prompt),
      model: string(payload.model) || void 0,
      reasoningEffort: string(payload.reasoningEffort) || void 0,
      inputs
    };
    switch (method) {
      case "startTurn": {
        if (payload.handoffFrom !== void 0) return this.handoff(adapter, payload.handoffFrom, input);
        if (!adapter.startTurn || input.forkFromThreadId && !adapter.descriptor().capabilities.includes("forkThread") && adapter.descriptor().id !== "codex")
          throw unsupported();
        if (!input.threadId && !input.forkFromThreadId) {
          let allowedCwd = await this.isAllowedWorkspace(input.cwd ?? this.cwd);
          if (!allowedCwd) throw new LinkError("invalid_link_workspace", "Choose an existing project workspace or the host workspace", 403);
          input.cwd = allowedCwd;
        }
        (input.threadId || input.forkFromThreadId) && (input.cwd = void 0);
        let result = await adapter.startTurn(input);
        return this.remember(result.threadId, adapter.descriptor().id), result;
      }
      case "steerTurn":
        if (!adapter.steerTurn) throw unsupported();
        return adapter.steerTurn({ ...input, threadId: threadId(), expectedTurnId: required(payload.expectedTurnId, "expectedTurnId") });
      case "interruptTurn":
        if (!adapter.interruptTurn) throw unsupported();
        return adapter.interruptTurn(threadId(), required(payload.turnId, "turnId"));
      case "renameThread":
        if (!adapter.renameThread) throw unsupported();
        return adapter.renameThread(threadId(), required(payload.name, "name"));
      case "setArchived":
        if (!adapter.setArchived) throw unsupported();
        if (typeof payload.archived != "boolean" || payload.confirmed !== !0) throw new LinkError("link_archive_confirmation_required", "Confirm the archive change");
        return adapter.setArchived(threadId(), payload.archived);
      case "respondToServerRequest":
        return this.respond(adapter, payload);
    }
  }
  async pendingRequests(harnessId) {
    let candidates = harnessId ? [this.adapter(harnessId)] : this.enabledAdapters(), results = await Promise.allSettled(candidates.filter((adapter) => adapter.descriptor().online && adapter.listPendingServerRequests).map(async (adapter) => (await adapter.listPendingServerRequests()).map((request) => {
      let id = adapter.descriptor().id;
      return this.rememberRequest(request.id, id), { ...request, harnessId: id };
    })));
    return harnessId && this.requireEnabled(harnessId), results.flatMap((result) => result.status === "fulfilled" ? result.value : []).filter((request) => this.isEnabled(request.harnessId));
  }
  async respond(adapter, payload) {
    if (!adapter.listPendingServerRequests || !adapter.respondToServerRequest) throw unsupported();
    let request = (await adapter.listPendingServerRequests()).find((request2) => request2.id === payload.id);
    if (!request) throw new LinkError("link_request_expired", "This request was answered or expired", 409);
    let wrapper = fields(payload.response);
    if (Object.keys(wrapper).length !== 1 || !isRecord(wrapper.result)) throw new LinkError("invalid_link_response", "A typed result is required");
    let result = wrapper.result;
    return this.validateResponse(request, result), this.writable(adapter), adapter.respondToServerRequest(request.id, result);
  }
  validateResponse(request, result) {
    if (request.method === "session/request_permission") {
      if (Object.keys(result).length !== 1 || !["accept", "allow", "decline", "cancel"].includes(string(result.decision)))
        throw new LinkError("link_approval_scope_rejected", "Only an offered allow, deny, or cancel decision is available", 403);
      return;
    }
    if (["item/commandExecution/requestApproval", "item/fileChange/requestApproval"].includes(request.method)) {
      let offered = request.params.availableDecisions;
      if (Object.keys(result).length !== 1 || !["accept", "decline"].includes(string(result.decision)) || Array.isArray(offered) && !offered.includes(result.decision))
        throw new LinkError("link_approval_scope_rejected", "Only an offered allow-once or deny decision is available", 403);
      return;
    }
    if (request.method !== "item/tool/requestUserInput") throw unsupported();
    let ids = new Set(array(request.params.questions).map((question) => fields(question).id));
    if (Object.keys(result).length !== 1 || !isRecord(result.answers) || Object.entries(result.answers).some(([id, raw]) => {
      let answer = fields(raw);
      return !ids.has(id) || Object.keys(answer).length !== 1 || !Array.isArray(answer.answers) || answer.answers.length > 20 || answer.answers.some((value) => typeof value != "string" || value.length > 2e4);
    })) throw new LinkError("invalid_link_response", "Invalid answer or unknown question");
  }
};

// src/uploads.ts
import { randomUUID as randomUUID3 } from "node:crypto";
import { mkdir as mkdir5, open as open6, readFile as readFile4, readdir as readdir2, rename as rename5, rm as rm5, stat as stat7 } from "node:fs/promises";
import { basename as basename2, extname, join as join8 } from "node:path";
var TTL = 6e5, MAX_FILE = 10 * 1024 * 1024, MAX_ATTACHMENTS = 5, STAGED_TTL = 1440 * 6e4, invalidUpload = () => new LinkError("invalid_link_upload", "Invalid upload metadata or bytes"), projection = ({ id, size, expiresAt, receivedBytes, status }) => ({ id, size, receivedBytes, status, expiresAt: new Date(expiresAt).toISOString() });
function name(value) {
  let filename = required(value, "name", 180);
  if (filename.startsWith(".") || /[\\/:]/.test(filename) || basename2(filename) !== filename) throw invalidUpload();
  return filename;
}
function decode2(value, limit = CHUNK_BYTES) {
  if (typeof value != "string" || value.length > Math.ceil(limit / 3) * 4) throw invalidUpload();
  let bytes = Buffer.from(value, "base64");
  if (!bytes.length || bytes.length > limit || bytes.toString("base64") !== value) throw invalidUpload();
  return bytes;
}
var LinkUploads = class _LinkUploads {
  constructor(root, now) {
    this.root = root;
    this.now = now;
    this.timer = setInterval(() => {
      this.serial(() => this.sweep()).catch(() => {
      });
    }, 3e4), this.timer.unref();
  }
  root;
  now;
  uploads = /* @__PURE__ */ new Map();
  requests = /* @__PURE__ */ new Map();
  queue = Promise.resolve();
  timer;
  closed = !1;
  static async open(root, now) {
    await privateDirectory(root), await privateDirectory(join8(root, "staged"));
    for (let item of await readdir2(root)) /^[a-f0-9-]{36}\.part$/.test(item) && await rm5(join8(root, item), { force: !0 });
    return new _LinkUploads(root, now);
  }
  serial(action) {
    if (this.closed) return Promise.reject(new LinkError("link_host_closed", "Host is closing", 503));
    let operation = this.queue.then(action);
    return this.queue = operation.catch(() => {
    }), operation;
  }
  get(deviceId, id) {
    let upload = this.uploads.get(id);
    if (!upload || upload.deviceId !== deviceId || upload.expiresAt <= this.now())
      throw new LinkError("link_upload_not_found", "Upload expired or is unavailable", 404);
    return upload;
  }
  async delete(upload) {
    await rm5(upload.path, { force: !0 }), this.uploads.delete(upload.id), this.requests.delete(upload.requestKey);
  }
  async sweep() {
    for (let upload of this.uploads.values()) upload.expiresAt <= this.now() && await this.delete(upload);
    for (let entry of await readdir2(join8(this.root, "staged"), { withFileTypes: !0 })) {
      if (!entry.isDirectory() || !/^[a-f0-9-]{36}$/.test(entry.name)) continue;
      let path2 = join8(this.root, "staged", entry.name), info = await stat7(path2).catch(() => {
      });
      info && this.now() - info.mtimeMs > STAGED_TTL && await rm5(path2, { recursive: !0, force: !0 });
    }
  }
  create(deviceId, payload, scope) {
    return this.serial(async () => {
      if (Object.keys(payload).some((key) => !["requestId", "harnessId", "threadId", "forkFromThreadId", "cwd", "name", "mimeType", "size", "sha256"].includes(key))) throw invalidUpload();
      let requestId = required(payload.requestId, "requestId", 128);
      if (!/^[A-Za-z0-9_-]{16,128}$/.test(requestId)) throw invalidUpload();
      let filename = name(payload.name), mimeType = required(payload.mimeType, "mimeType", 160), size = payload.size, digest = string(payload.sha256).toLowerCase();
      if (typeof size != "number" || !Number.isSafeInteger(size) || size < 1 || size > MAX_FILE || !/^[a-f0-9]{64}$/.test(digest)) throw invalidUpload();
      let requestKey = deviceId + ":" + requestId, signature = sha256(stableJson({ filename, mimeType, size, digest, scope })), previous = this.requests.get(requestKey);
      if (previous) {
        let item = this.get(deviceId, previous);
        if (item.signature !== signature) throw new LinkError("link_request_conflict", "Upload request ID was reused", 409);
        return projection(item);
      }
      if (this.uploads.size >= 64 || [...this.uploads.values()].filter((item) => item.deviceId === deviceId).length >= 10)
        throw new LinkError("link_upload_limit", "Finish or remove existing uploads", 429);
      let id = randomUUID3(), path2 = join8(this.root, id + ".part");
      await (await open6(path2, "wx", 384)).close();
      let upload = {
        id,
        deviceId,
        requestKey,
        signature,
        path: path2,
        name: filename,
        mimeType,
        size,
        digest,
        expiresAt: this.now() + TTL,
        receivedBytes: 0,
        status: "uploading",
        scope,
        chunks: /* @__PURE__ */ new Map()
      };
      return this.uploads.set(id, upload), this.requests.set(requestKey, id), projection(upload);
    });
  }
  inspect(deviceId, id) {
    return projection(this.get(deviceId, id));
  }
  append(deviceId, id, payload) {
    return this.serial(async () => {
      let item = this.get(deviceId, id), offset = payload.offset;
      if (typeof offset != "number" || !Number.isSafeInteger(offset) || offset < 0 || Object.keys(payload).some((key) => key !== "offset" && key !== "base64")) throw invalidUpload();
      let bytes = decode2(payload.base64), digest = sha256(bytes);
      if (item.status === "failed") throw new LinkError("link_upload_checksum_mismatch", "Upload checksum did not match", 409);
      if (item.chunks.get(offset) === digest) return projection(item);
      if (item.status !== "uploading" || offset !== item.receivedBytes || offset + bytes.length > item.size || item.chunks.size >= 1024)
        throw new LinkError("link_upload_offset_conflict", "Chunk does not follow the existing upload", 409);
      let file = await open6(item.path, "r+");
      try {
        let written = 0;
        for (; written < bytes.length; ) {
          let result = await file.write(bytes, written, bytes.length - written, offset + written);
          if (!result.bytesWritten) throw new Error("Upload write stopped");
          written += result.bytesWritten;
        }
      } catch (error) {
        throw await file.truncate(offset), error;
      } finally {
        await file.close();
      }
      if (item.chunks.set(offset, digest), item.receivedBytes += bytes.length, item.receivedBytes === item.size && (item.status = sha256(await readFile4(item.path)) === item.digest ? "complete" : "failed", item.status === "failed"))
        throw new LinkError("link_upload_checksum_mismatch", "Upload checksum did not match", 409);
      return projection(item);
    });
  }
  remove(device, id) {
    return this.serial(async () => (await this.delete(this.get(device, id)), { id, removed: !0 }));
  }
  revoke(deviceId) {
    return this.serial(async () => {
      for (let item of this.uploads.values()) item.deviceId === deviceId && await this.delete(item);
    });
  }
  stage(deviceId, attachments, scope) {
    if (attachments === void 0 || Array.isArray(attachments) && !attachments.length) return Promise.resolve({ inputs: [], discard: async () => {
    } });
    if (!Array.isArray(attachments) || attachments.length > MAX_ATTACHMENTS) throw new LinkError("link_attachment_limit", "Attach at most five files");
    return this.serial(async () => {
      let group = join8(this.root, "staged", randomUUID3());
      await mkdir5(group, { mode: 448 });
      let discard = () => rm5(group, { recursive: !0, force: !0 }), inputs = [], handled = /* @__PURE__ */ new Set(), staged = [];
      try {
        for (let raw of attachments) {
          let item = fields(raw), id = item.uploadId, upload = typeof id == "string" ? this.get(deviceId, id) : void 0;
          if (upload && (Object.keys(item).length !== 1 || upload.status !== "complete" || stableJson(upload.scope) !== stableJson(scope)))
            throw new LinkError("link_upload_scope_mismatch", "Upload belongs to a different device or conversation", 403);
          if (!upload && Object.keys(item).some((key) => !["name", "mimeType", "base64"].includes(key))) throw invalidUpload();
          let filename = upload?.name ?? name(item.name);
          if (handled.has(filename)) throw new LinkError("invalid_link_attachment", "Attachment names must be distinct");
          handled.add(filename);
          let path2 = join8(group, filename);
          if (upload)
            await rename5(upload.path, path2), staged.push({ upload, path: path2 });
          else {
            let file = await open6(path2, "wx", 384);
            try {
              await file.writeFile(decode2(item.base64, MAX_FILE));
            } finally {
              await file.close();
            }
          }
          let image = [".png", ".jpg", ".jpeg", ".gif", ".webp"].includes(extname(filename).toLowerCase());
          inputs.push(image ? { type: "localImage", path: path2 } : { type: "mention", name: filename, path: path2 });
        }
        for (let { upload } of staged)
          this.uploads.delete(upload.id), this.requests.delete(upload.requestKey);
        return { inputs, discard };
      } catch (error) {
        for (let { upload, path: path2 } of staged)
          await rename5(path2, upload.path).catch((renameError) => {
            if (errorCode(renameError) !== "ENOENT") throw renameError;
          });
        throw await discard(), error;
      }
    });
  }
  async close() {
    this.closed = !0, clearInterval(this.timer), await this.queue;
    for (let item of this.uploads.values()) await this.delete(item);
  }
};

// src/companion.ts
var LINK_SCHEMA = "opl_link_studio_wire.v2", DEVICE_STATE = "link-host-devices.json", ALL_FEATURES = ["readThreadWindow", "readThreadSlim", "gzipResponse", "multiHarness", "streamingDrafts", "resumableEvents", "e2eePush", "forkThread", "desktopBridge", "desktopAutoConfigure"], PAIR_TTL = 12e4, DEVICE_TTL = 720 * 60 * 6e4, EPHEMERAL_IDLE_TTL = 3e4, MAX_RESPONSE = 64 * 1024 * 1024, MAX_BODY = 70 * 1024 * 1024, compress = promisify6(gzip), MUTATION_METHODS = new Set(MUTATIONS), unauthenticated = () => new LinkError("link_device_unauthorized", "Pair this phone again", 401);
function isEphemeralDevice(device) {
  return device.ephemeral === !0 || device.name.trim().toLowerCase() === "opl link web";
}
var projectDevice = ({ tokenHash: _, remotePeerKey: __, ...device }, connected) => connected === void 0 ? device : { ...device, connected };
async function readJson(req, max = 16 * 1024) {
  let chunks = [], size = 0;
  for await (let chunk of req.iterator({ destroyOnReturn: !1 })) {
    let bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    if (size += bytes.length, size > max)
      throw req.resume(), new LinkError("link_request_too_large", "Request exceeds the size limit", 413);
    chunks.push(bytes);
  }
  try {
    let value = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
    if (isRecord(value)) return value;
  } catch {
  }
  throw new LinkError("invalid_link_request", "Invalid JSON request");
}
async function sendJson(res, status, value, req) {
  let bytes = Buffer.from(JSON.stringify(value));
  if (bytes.length > MAX_RESPONSE) throw new LinkError("link_response_too_large", "Read a smaller conversation window", 413);
  let headers = {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff"
  };
  req && bytes.length > 1024 && (headers.vary = "Accept-Encoding", (req.headers["accept-encoding"] ?? "").split(",").some((entry) => {
    let [coding, ...params] = entry.trim().toLowerCase().split(";");
    return coding.trim() === "gzip" && !params.some((param) => /^\s*q\s*=\s*0(?:\.0*)?\s*$/.test(param));
  }) && (bytes = Buffer.from(await compress(bytes)), headers["content-encoding"] = "gzip")), headers["content-length"] = bytes.length, res.writeHead(status, headers), res.end(bytes);
}
async function readDeviceState(dataDir) {
  let value;
  try {
    value = await readPrivateJson(join9(dataDir, DEVICE_STATE));
  } catch (error) {
    if (errorCode(error) === "ENOENT") return;
    throw error;
  }
  if (!isRecord(value) || value.schema !== "opl_link_host_devices.v1" || typeof value.hostId != "string" || !Array.isArray(value.devices) || !Array.isArray(value.operations) || value.devices.some((device) => !isRecord(device) || typeof device.id != "string" || !/^[a-f0-9]{64}$/.test(string(device.tokenHash)) || !Number.isFinite(Date.parse(string(device.expiresAt)))) || value.operations.some((entry) => !isRecord(entry) || typeof entry.key != "string" || !/^[a-f0-9]{64}$/.test(string(entry.hash))))
    throw new LinkError("link_device_state_invalid", "Host device state could not be verified", 503);
  return value;
}
function normalizeEndpointUrl(raw, debugLoopback = !1) {
  let endpoint;
  try {
    endpoint = new URL(raw);
  } catch {
    throw new LinkError("link_https_required", "Direct access requires a trusted HTTPS origin");
  }
  let trailing = endpoint.pathname.replace(/\/+$/, "");
  if (endpoint.pathname = trailing ? trailing + "/" : "/", endpoint.username || endpoint.password || endpoint.search || endpoint.hash || endpoint.pathname !== "/" || endpoint.protocol !== "https:" && !(debugLoopback === !0 && endpoint.protocol === "http:" && ["127.0.0.1", "::1", "[::1]", "localhost", "::ffff:127.0.0.1"].includes(endpoint.hostname)))
    throw new LinkError("link_https_required", "Direct access requires a trusted HTTPS origin");
  return endpoint;
}
async function createLinkCompanion({
  hostCore,
  dataDir,
  now = Date.now,
  heartbeatMs = 15e3,
  ephemeralIdleMs = EPHEMERAL_IDLE_TTL,
  direct,
  internet,
  hostName = hostname2(),
  platform = process.platform,
  enableDesktopBridge = !0,
  allowDirectEndpoint = !1,
  assertDirectChannel,
  deskOrigin = DEFAULT_DESK_ORIGIN,
  fetchImplementation = fetch,
  getCrossDeskSidecarStatus,
  getCrossDeskPassword,
  startCrossDeskSidecar
}) {
  await privateDirectory(dataDir);
  let state = await readDeviceState(dataDir), host = { id: state?.hostId ?? randomUUID4(), name: hostName, platform: platform || process.platform }, remoteHost2 = internet && { ...host, id: internet.identityDescriptor().deviceId }, endpoint = direct ? normalizeEndpointUrl(direct.endpoint, direct.debugLoopback === !0) : void 0, devices = new Map(state?.devices.map((device) => [device.id, device])), operations = new Map(state?.operations.map((entry) => [entry.key, { hash: entry.hash, unknown: !0 }])), pairs = /* @__PURE__ */ new Map(), accountClaims = /* @__PURE__ */ new Map(), streams = /* @__PURE__ */ new Map(), durableEvents = [], drafts = /* @__PURE__ */ new Map(), cleanupTimers = /* @__PURE__ */ new Map(), pushRegistrations = await PushRegistrations.open(dataDir), uploads = await LinkUploads.open(join9(dataDir, "uploads"), now), capabilities = [
    ...LINK_METHODS,
    ...enableDesktopBridge ? ALL_FEATURES : ALL_FEATURES.filter((item) => item !== "desktopBridge" && item !== "desktopAutoConfigure")
  ], closed = !1, writes = Promise.resolve(), latestSeq = 0, durableMethods = /* @__PURE__ */ new Set([
    "turn/started",
    "turn/completed",
    "turn/stalled",
    "item/started",
    "item/completed",
    "harnesses/changed",
    "codex/server-request",
    "codex/server-requests-cleared"
  ]), isDurable = (method) => durableMethods.has(method) || method.startsWith("thread/"), draftKey = (threadId, turnId) => threadId + "\0" + turnId, turnIdFrom = (event) => string(event.params.turnId) || string(fields(event.params.turn).id) || string(fields(event.params.turn).turnId) || string(fields(event.params.params).turnId), oldestSeq = () => durableEvents[0]?.seq ?? 0;
  function rememberDurable(event) {
    let durable = { ...event, seq: ++latestSeq };
    return durableEvents.push(durable), durableEvents.length > 2e3 && durableEvents.shift(), durable;
  }
  function draftFrame(state2, whole, clear = !1) {
    return "data: " + JSON.stringify({ seq: 0, method: "agent/draft", params: {
      threadId: state2.threadId,
      turnId: state2.turnId,
      ...state2.itemId ? { itemId: state2.itemId } : {},
      text: clear ? "" : state2.text,
      reasoning: clear ? "" : state2.reasoning,
      whole,
      ...clear ? { clear: !0 } : {}
    } }) + `

`;
  }
  function emitDraft(state2, whole, clear = !1) {
    let data = draftFrame(state2, whole, clear);
    for (let [res, stream] of streams)
      if (!(!stream.events || !stream.partial)) {
        if (!deviceActive(stream.device)) {
          closeStream(res, !0);
          continue;
        }
        frame(res, data);
      }
  }
  function flushDraft(key, whole = !1) {
    let state2 = drafts.get(key);
    state2 && (state2.timer && (clearTimeout(state2.timer), state2.timer = void 0), (state2.text || state2.reasoning) && emitDraft(state2, whole));
  }
  function scheduleDraft(state2) {
    state2.timer || (state2.timer = setTimeout(() => {
      state2.timer = void 0, drafts.get(draftKey(state2.threadId, state2.turnId)) === state2 && emitDraft(state2, !1);
    }, 100), state2.timer.unref());
  }
  function clearDraft(threadId, turnId) {
    let key = draftKey(threadId, turnId), state2 = drafts.get(key) ?? { threadId, turnId, text: "", reasoning: "" };
    flushDraft(key, !0), state2.timer && clearTimeout(state2.timer), emitDraft(state2, !0, !0), drafts.delete(key);
  }
  function updateDraft(event) {
    let threadId = ownerEventThreadId(event), turnId = turnIdFrom(event);
    if (!threadId || !turnId) return;
    let key = draftKey(threadId, turnId), state2 = drafts.get(key);
    state2 || (state2 = { threadId, turnId, text: "", reasoning: "" }, drafts.set(key, state2));
    let itemId = string(event.params.itemId);
    itemId && (state2.itemId = itemId);
    let delta = string(event.params.delta);
    event.method === "item/agentMessage/delta" ? state2.text += delta : state2.reasoning += delta, scheduleDraft(state2);
  }
  function seedDraft(event) {
    if (event.method !== "turn/started") return;
    let threadId = ownerEventThreadId(event), turn = fields(event.params.turn), turnId = turnIdFrom(event);
    if (!threadId || !turnId) return;
    let state2 = { threadId, turnId, text: "", reasoning: "" };
    for (let raw of array(turn.items)) {
      let item = fields(raw), type = string(item.type);
      type === "agentMessage" && (state2.itemId = string(item.id) || state2.itemId, state2.text += string(item.text)), type === "reasoning" && (state2.reasoning += array(item.summary).map((value) => string(fields(value).text)).join(`
`) || array(item.content).map((value) => string(fields(value).text)).join(`
`));
    }
    drafts.set(draftKey(threadId, turnId), state2);
  }
  function persist() {
    let data = {
      schema: "opl_link_host_devices.v1",
      hostId: host.id,
      devices: [...devices.values()].map((device) => ({ ...device })),
      operations: [...operations].map(([key, value]) => ({ key, hash: value.hash }))
    };
    return writes = writes.catch(() => {
    }).then(() => writePrivateJson(join9(dataDir, DEVICE_STATE), data)), writes;
  }
  function isDeviceConnected(id) {
    for (let [res, stream] of streams)
      if (stream.events && stream.device.id === id && !res.destroyed && !res.writableEnded) return !0;
    return !1;
  }
  function cancelCleanup(id) {
    let timer = cleanupTimers.get(id);
    timer && (clearTimeout(timer), cleanupTimers.delete(id));
  }
  function removeDeviceRecord(id) {
    if (cancelCleanup(id), !devices.delete(id)) return !1;
    pushRegistrations.update(id).catch(() => {
    });
    for (let key of operations.keys()) key.startsWith(id + ":") && operations.delete(key);
    return !0;
  }
  function pruneStaleEphemeralDevices() {
    let pruned = !1, cutoff = now() - ephemeralIdleMs;
    for (let [id, device] of devices) {
      if (device.revokedAt || !isEphemeralDevice(device) || isDeviceConnected(id)) continue;
      let lastSeen = Date.parse(device.lastSeenAt);
      (!Number.isFinite(lastSeen) || lastSeen <= cutoff) && removeDeviceRecord(id) && (pruned = !0);
    }
    return pruned;
  }
  function scheduleEphemeralCleanup(device) {
    if (closed || !isEphemeralDevice(device) || isDeviceConnected(device.id)) return;
    cancelCleanup(device.id);
    let timer = setTimeout(() => {
      if (cleanupTimers.delete(device.id), closed) return;
      let current = devices.get(device.id);
      if (!current || current.revokedAt || isDeviceConnected(device.id)) return;
      let lastSeen = Date.parse(current.lastSeenAt);
      if (Number.isFinite(lastSeen) && now() - lastSeen < ephemeralIdleMs) {
        scheduleEphemeralCleanup(current);
        return;
      }
      removeDeviceRecord(device.id) && persist().catch(() => {
      });
    }, Math.max(50, ephemeralIdleMs));
    timer.unref(), cleanupTimers.set(device.id, timer);
  }
  let prunedOnStart = pruneStaleEphemeralDevices();
  try {
    (!state || prunedOnStart) && await persist();
  } catch (error) {
    throw await uploads.close(), error;
  }
  function deviceActive(device) {
    return !device.revokedAt && Date.parse(device.expiresAt) > now() && devices.get(device.id)?.tokenHash === device.tokenHash;
  }
  function authenticate(req, peer) {
    let token = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(req.headers.authorization ?? "")?.[1], hash = token ? sha256(token) : "", device = [...devices.values()].find((value) => value.tokenHash === hash && deviceActive(value));
    if (!device || (device.remotePeerId ? !peer || internet && !internet.isRemoteAccessEnabled() || peer.peerDeviceId !== device.remotePeerId || peer.peerIdentityKey !== device.remotePeerKey : peer)) throw unauthenticated();
    return device.lastSeenAt = new Date(now()).toISOString(), cancelCleanup(device.id), device;
  }
  async function createPairing(options) {
    if (closed) throw new LinkError("link_host_closed", "Host is closing", 503);
    for (let [key, pair] of pairs) pair.expiresAt <= now() && pairs.delete(key);
    if (pairs.size >= 16) throw new LinkError("link_pairing_limit", "Wait for a pairing code to expire", 429);
    let directTarget = (options?.endpoint !== void 0 ? normalizeEndpointUrl(options.endpoint, allowDirectEndpoint || direct?.debugLoopback === !0) : void 0) ?? endpoint, invitation = !directTarget && internet ? await internet.createInvitation() : void 0;
    if (!directTarget && !invitation) throw new LinkError("link_pairing_unavailable", "Enable Relay or configure a direct listener", 409);
    if (closed || pairs.size >= 16) throw new LinkError("link_pairing_unavailable", "Pairing is unavailable", 409);
    let expiresAtMs = Math.min(now() + PAIR_TTL, invitation?.expiresAt ?? 1 / 0), code = randomBytes2(32).toString("base64url"), expiresAt = new Date(expiresAtMs).toISOString(), url = new URL("opllink://pair"), values = invitation ? {
      serverUrl: invitation.serverUrl,
      accountScope: invitation.accountScope,
      hostDeviceId: invitation.hostDeviceId,
      hostIdentityKey: invitation.hostIdentityKey,
      enrollmentToken: invitation.enrollmentToken,
      code,
      expiresAt
    } : { endpoint: directTarget.href, code };
    for (let [key, value] of Object.entries(values)) url.searchParams.set(key, value);
    pairs.set(sha256(code), { expiresAt: expiresAtMs, remote: !!invitation });
    let hostFingerprint = (invitation ? sha256(Buffer.from(invitation.hostIdentityKey, "base64url")) : sha256(host.id)).slice(0, 16).toUpperCase().match(/.{4}/g).join(" ");
    return { schema: LINK_SCHEMA, ...values, expiresAt, hostFingerprint, pairingURL: url.href };
  }
  async function issueDevice(name2, peer, prior) {
    pruneStaleEphemeralDevices();
    for (let [id, device2] of devices)
      id !== prior?.id && !deviceActive(device2) && !device2.revokedAt && removeDeviceRecord(id);
    if (!prior && [...devices.values()].filter((device2) => deviceActive(device2)).length >= 32)
      throw new LinkError("link_device_limit", "Remove an unused device first", 409);
    let token = randomBytes2(32).toString("base64url"), date = new Date(now()).toISOString(), ephemeral = isEphemeralDevice({ name: name2, ephemeral: prior?.ephemeral }), device = {
      id: prior?.id ?? randomUUID4(),
      name: name2,
      createdAt: prior?.createdAt ?? date,
      lastSeenAt: date,
      expiresAt: new Date(now() + DEVICE_TTL).toISOString(),
      tokenHash: sha256(token),
      ...ephemeral ? { ephemeral: !0 } : {},
      ...peer ? { remotePeerId: peer.peerDeviceId, remotePeerKey: peer.peerIdentityKey } : {}
    };
    if (devices.set(device.id, device), ephemeral && scheduleEphemeralCleanup(device), prior) for (let [res, stream] of streams) stream.device === prior && closeStream(res, !0);
    try {
      await persist();
    } catch (error) {
      throw prior ? devices.set(prior.id, prior) : devices.delete(device.id), error;
    }
    return { schema: LINK_SCHEMA, host: peer && remoteHost2 ? remoteHost2 : host, device: projectDevice(device), token, expiresAt: device.expiresAt };
  }
  function claim(payload, peer) {
    let key = sha256(required(payload.code, "code", 128)), pair = pairs.get(key);
    if (!pair || pair.expiresAt <= now())
      throw pairs.delete(key), new LinkError("link_pairing_expired", "Generate a fresh pairing code", 410);
    if (pair.remote !== !!peer || peer && internet && !internet.isRemoteAccessEnabled()) throw unauthenticated();
    let name2 = required(payload.deviceName, "deviceName", 80);
    return pairs.delete(key), issueDevice(name2, peer);
  }
  function accountClaim(payload, peer) {
    if (!peer || !internet) throw unauthenticated();
    if (Object.keys(payload).some((key2) => key2 !== "deviceName")) throw new LinkError("invalid_link_request", "Only the phone name is accepted");
    let name2 = required(payload.deviceName, "deviceName", 80), key = peer.peerDeviceId + ":" + peer.peerIdentityKey, pending = accountClaims.get(key);
    if (pending) return pending;
    let operation = (async () => {
      if (await internet.verifyAccountGrant(peer), closed || !internet.isRemoteAccessEnabled()) throw unauthenticated();
      let prior = [...devices.values()].find((device) => device.remotePeerId === peer.peerDeviceId && device.remotePeerKey === peer.peerIdentityKey);
      if (prior?.revokedAt) throw unauthenticated();
      return issueDevice(name2, peer, prior);
    })().finally(() => {
      accountClaims.delete(key);
    });
    return accountClaims.set(key, operation), operation;
  }
  function activeEventStreamCount() {
    let count = 0;
    for (let [res, stream] of streams)
      stream.events && deviceActive(stream.device) && !res.destroyed && !res.writableEnded && count++;
    return count;
  }
  hostCore.setActiveClientCount(0);
  function closeStream(res, abort = !1) {
    let stream = streams.get(res);
    stream && (clearInterval(stream.timer), streams.delete(res), abort && res.destroy(), stream.events && (hostCore.setActiveClientCount(activeEventStreamCount()), !closed && deviceActive(stream.device) && scheduleEphemeralCleanup(stream.device)));
  }
  async function revokeDevice(idOrPayload, relayOrOptions = !0) {
    let id = typeof idOrPayload == "string" ? idOrPayload : required(idOrPayload.id, "id"), relay = typeof relayOrOptions == "boolean" ? relayOrOptions : relayOrOptions?.revokeRelay !== !1, device = devices.get(id);
    if (!device) return { id, revoked: !0 };
    cancelCleanup(id), device.revokedAt = new Date(now()).toISOString();
    for (let [res, stream] of streams) stream.device.id === id && closeStream(res, !0);
    for (let key of operations.keys()) key.startsWith(id + ":") && operations.delete(key);
    return await persist(), await pushRegistrations.update(id), await uploads.revoke(id), relay && device.remotePeerId && await internet?.revoke(device.remotePeerId), { id, revoked: !0 };
  }
  async function clearRemoteDevices({ accountOnly = !1 } = {}) {
    let targets = [...devices.values()].filter((device) => device.remotePeerId && !device.revokedAt && (!accountOnly || device.remotePeerKey));
    for (let device of targets) {
      for (let [res, stream] of streams) stream.device.id === device.id && closeStream(res, !0);
      await uploads.revoke(device.id), removeDeviceRecord(device.id);
    }
    targets.length > 0 && await persist();
  }
  function readDevices() {
    pruneStaleEphemeralDevices() && persist().catch(() => {
    });
    let active = [...devices.values()].filter((device) => deviceActive(device)).map((device) => projectDevice(device, isDeviceConnected(device.id))).sort((a, b) => +!!b.connected - +!!a.connected || Date.parse(b.lastSeenAt) - Date.parse(a.lastSeenAt));
    return {
      schema: LINK_SCHEMA,
      host,
      endpoint: endpoint?.href ?? null,
      internet: internet?.status() ?? { status: "disabled", enabled: !1 },
      devices: active
    };
  }
  async function scope(payload, harnessId) {
    let threadId = string(payload.threadId) || string(payload.forkFromThreadId), canonical = threadId ? await hostCore.readThread(threadId, harnessId) : payload.handoffFrom !== void 0 ? await hostCore.readThread(
      required(fields(payload.handoffFrom).threadId, "threadId"),
      required(fields(payload.handoffFrom).harnessId, "harnessId")
    ) : void 0, cwd = "";
    if (canonical ? cwd = await realpath3(canonical.workspace || canonical.cwd).catch(() => "") : payload.cwd !== void 0 ? cwd = await hostCore.isAllowedWorkspace(required(payload.cwd, "cwd", 4096)) ?? "" : cwd = await realpath3(hostCore.cwd).catch(() => ""), !cwd)
      throw new LinkError("invalid_link_workspace", "Choose an existing project workspace or the host workspace", 403);
    return { harnessId, threadId: threadId || void 0, cwd };
  }
  async function dispatch(method, payload, device) {
    if (method === "readDesktopInfo") {
      if (!enableDesktopBridge)
        throw new LinkError("link_desktop_bridge_unavailable", "Desktop bridge is unavailable on this host", 403);
      let sidecarStatus = await getCrossDeskSidecarStatus?.();
      return readDesktopInfo({
        dataDir,
        includeSecret: payload.includeSecret === !0,
        hostName: host.name,
        linkHostId: remoteHost2?.id ?? host.id,
        sidecarStatus,
        sidecarPassword: getCrossDeskPassword?.()
      });
    }
    if (method === "configureDesktop") {
      if (!enableDesktopBridge)
        throw new LinkError("link_desktop_bridge_unavailable", "Desktop bridge is unavailable on this host", 403);
      let [configured, startedSidecar] = await Promise.all([
        autoConfigureRustDesk({
          dataDir,
          deskOrigin,
          installIfMissing: payload.installIfMissing === !0,
          rotatePassword: payload.rotatePassword === !0,
          fetchImplementation
        }),
        payload.installIfMissing === !0 && startCrossDeskSidecar ? startCrossDeskSidecar({ rotatePassword: payload.rotatePassword === !0 }).catch(() => {
        }) : Promise.resolve(void 0)
      ]);
      if (!deviceActive(device)) throw unauthenticated();
      let sidecarStatus = startedSidecar ?? await getCrossDeskSidecarStatus?.(), info = await readDesktopInfo({
        dataDir,
        includeSecret: !0,
        hostName: host.name,
        linkHostId: remoteHost2?.id ?? host.id,
        sidecarStatus,
        sidecarPassword: getCrossDeskPassword?.()
      });
      return { ...configured, info };
    }
    if (!MUTATION_METHODS.has(method)) return hostCore.invoke(method, payload);
    let adapter = await hostCore.approveTarget(method, payload);
    if (!deviceActive(device)) throw unauthenticated();
    if (!Array.isArray(payload.attachments) || payload.attachments.length === 0) {
      if (payload.attachments !== void 0 && !Array.isArray(payload.attachments)) throw new LinkError("invalid_link_attachment", "Attachments must be an array");
      return hostCore.invoke(method, payload, void 0, adapter);
    }
    let target = await scope(payload, adapter.descriptor().id);
    if (!deviceActive(device)) throw unauthenticated();
    let { inputs, discard } = await uploads.stage(device.id, payload.attachments, target);
    if (!deviceActive(device))
      throw await discard(), unauthenticated();
    return hostCore.invoke(method, payload, inputs, adapter);
  }
  async function invoke(device, request) {
    if (Object.keys(request).some((key2) => !["method", "payload", "requestId"].includes(key2)) || !LINK_METHODS.includes(request.method) || request.payload !== void 0 && !isRecord(request.payload))
      throw new LinkError("link_method_rejected", "This method is unavailable to OPL Link", 403);
    let method = request.method, payload = fields(request.payload);
    if (validatePayload(method, payload), !MUTATION_METHODS.has(method)) return dispatch(method, payload, device);
    let id = required(request.requestId, "requestId", 128);
    if (!/^[A-Za-z0-9_-]{16,128}$/.test(id)) throw new LinkError("invalid_link_request_id", "Use a unique request ID");
    let key = device.id + ":" + id, hash = sha256(stableJson({ method, payload })), existing = operations.get(key);
    if (existing) {
      if (existing.hash !== hash) throw new LinkError("link_request_conflict", "Request ID was used for another action", 409);
      if (existing.unknown || !existing.result) throw new LinkError("link_outcome_unknown", "Read the conversation before retrying", 409);
      return existing.result;
    }
    if (operations.size >= 1e4) throw new LinkError("link_operation_limit", "Host operation limit reached", 429);
    let entry = { hash };
    return operations.set(key, entry), entry.result = persist().then(() => {
      if (closed || !deviceActive(device)) throw unauthenticated();
      return dispatch(method, payload, device);
    }), entry.result.catch(() => {
      entry.unknown = !0;
    }), entry.result;
  }
  function frame(res, event) {
    let stream = streams.get(res);
    if (!stream) return;
    let size = Buffer.byteLength(event);
    stream.bytes += size, (size > 1024 * 1024 || stream.bytes > MAX_RESPONSE || !res.write(event)) && (closeStream(res), res.end());
  }
  function parseAfterSeq(req) {
    let target = new URL(req.url ?? "/", "http://localhost"), header = req.headers["last-event-id"], raw = target.searchParams.get("afterSeq") ?? (typeof header == "string" ? header : void 0);
    if (raw == null || raw === "") return 0;
    if (!/^\d+$/.test(raw) || !Number.isSafeInteger(Number(raw))) throw new LinkError("invalid_link_request", "afterSeq is invalid");
    return Number(raw);
  }
  function events(res, device, req) {
    let target = new URL(req.url ?? "/", "http://localhost"), afterSeq = parseAfterSeq(req), partial = target.searchParams.get("partial") === "1", oldest = oldestSeq(), streamReset = afterSeq > 0 && (afterSeq > latestSeq || oldest > 0 && afterSeq < oldest - 1), replay = !streamReset && afterSeq > 0 ? durableEvents.filter((event) => event.seq > afterSeq) : [];
    cancelCleanup(device.id), res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache, no-transform", "x-accel-buffering": "no" });
    let timer = setInterval(() => {
      deviceActive(device) ? (device.lastSeenAt = new Date(now()).toISOString(), frame(res, `: heartbeat

`)) : (closeStream(res), res.end());
    }, heartbeatMs);
    timer.unref(), streams.set(res, { device, timer, bytes: 0, events: !0, partial }), hostCore.setActiveClientCount(activeEventStreamCount()), res.once("close", () => closeStream(res)), frame(res, "data: " + JSON.stringify({ method: "host/ready", params: {
      host,
      capabilities,
      harnesses: hostCore.harnesses(),
      latestSeq,
      ...streamReset ? { streamReset: !0, oldestSeq: oldest } : {}
    } }) + `

`);
    for (let event of replay)
      partial && (event.method === "item/agentMessage/delta" || event.method === "item/reasoning/textDelta") || frame(res, "id: " + event.seq + `
data: ` + JSON.stringify(event) + `

`);
    if (partial)
      for (let state2 of drafts.values()) (state2.text || state2.reasoning) && frame(res, draftFrame(state2, !0));
  }
  let onEvent = (event) => {
    (event.method === "item/agentMessage/delta" || event.method === "item/reasoning/textDelta") && updateDraft(event), event.method === "turn/started" && seedDraft(event);
    let threadId = ownerEventThreadId(event), turnId = turnIdFrom(event), hasSubscriber = [...streams].some(([res, stream]) => stream.events && deviceActive(stream.device) && !res.destroyed && !res.writableEnded);
    event.method === "turn/completed" && threadId && turnId && clearDraft(threadId, turnId);
    let durable = isDurable(event.method) ? rememberDurable(event) : void 0, data = durable ? "id: " + durable.seq + `
data: ` + JSON.stringify(durable) + `

` : "data: " + JSON.stringify(event) + `

`;
    for (let [res, stream] of streams)
      deviceActive(stream.device) ? stream.events && !(stream.partial && (event.method === "item/agentMessage/delta" || event.method === "item/reasoning/textDelta")) && frame(res, data) : closeStream(res, !0);
    if (durable && !hasSubscriber && internet?.sendPush && internet.status().enabled !== !1) {
      let plaintext = pushPlaintext(durable, remoteHost2?.id ?? host.id, threadId, turnId);
      if (plaintext) for (let [id, registration] of pushRegistrations.entries()) {
        let device = devices.get(id);
        if (!(!device || !deviceActive(device)))
          try {
            internet.sendPush(sealPushDelivery(plaintext, registration)).catch(() => {
            });
          } catch {
          }
      }
    }
  };
  hostCore.on("event", onEvent);
  function assertChannel(req, peer) {
    if (peer) {
      if (!peer.connectionId || !peer.peerDeviceId || !peer.peerIdentityKey) throw unauthenticated();
      return;
    }
    if (assertDirectChannel) {
      assertDirectChannel(req);
      return;
    }
    let socket = req.socket;
    if (!endpoint || !socket?.encrypted && !(direct?.debugLoopback && socket?.remoteAddress === "127.0.0.1"))
      throw new LinkError("link_https_required", "OPL Link requires a trusted HTTPS or Noise connection", 403);
    if (req.headers.origin && req.headers.origin !== endpoint.origin) throw new LinkError("link_origin_rejected", "Untrusted request origin", 403);
  }
  async function download(req, res, target, device) {
    if (req.method === "GET") {
      let query = target.searchParams;
      if ([...query.keys()].some((key) => !["threadId", "harnessId", "relativePath", "offset", "length"].includes(key)))
        throw new LinkError("invalid_link_download", "Invalid file request");
      let { workspace } = await hostCore.workspace(required(query.get("threadId"), "threadId"), query.get("harnessId") ?? void 0), file2 = await workspace.readBytes(
        required(query.get("relativePath"), "relativePath", 4096),
        Number(query.get("offset") ?? 0),
        Number(query.get("length") ?? CHUNK_BYTES),
        req.headers["if-match"]
      );
      if (!deviceActive(device)) throw unauthenticated();
      res.writeHead(200, {
        "content-type": "application/octet-stream",
        "content-length": file2.data.length,
        etag: file2.etag,
        "x-opl-file-size": file2.sizeBytes,
        "x-opl-file-offset": file2.offset,
        "x-opl-file-eof": String(file2.eof),
        "cache-control": "no-store",
        "x-content-type-options": "nosniff"
      }), res.end(file2.data);
      return;
    }
    let payload = await readJson(req);
    if (Object.keys(payload).some((key) => !["threadId", "harnessId", "relativePath"].includes(key)))
      throw new LinkError("invalid_link_download", "Invalid file request");
    let file = await hostCore.download(required(payload.threadId, "threadId"), required(payload.relativePath, "relativePath", 4096), string(payload.harnessId) || void 0);
    try {
      if (!deviceActive(device)) throw unauthenticated();
      streams.set(res, { device, events: !1, bytes: 0 }), res.writeHead(200, {
        "content-type": "application/octet-stream",
        "content-length": file.sizeBytes,
        "content-disposition": "attachment; filename*=UTF-8''" + encodeURIComponent(file.name).replace(/['()*]/g, (c) => "%" + c.charCodeAt(0).toString(16)),
        "cache-control": "no-store",
        "x-content-type-options": "nosniff"
      }), await pipeline(file.stream, res);
    } finally {
      closeStream(res), await file.close();
    }
  }
  let handle = async (req, res, peer) => {
    let suffix = "", json = (value) => sendJson(res, 200, value, req);
    try {
      if (closed) throw new LinkError("link_host_closed", "Host is closing", 503);
      assertChannel(req, peer);
      let target = new URL(req.url ?? "/", "http://localhost");
      if (!target.pathname.startsWith("/api/link/")) throw new LinkError("link_endpoint_not_found", "Unknown companion route", 404);
      if (suffix = target.pathname.slice(9), suffix === "/claim" && req.method === "POST") {
        await json(await claim(await readJson(req), peer));
        return;
      }
      if (suffix === "/account/claim" && req.method === "POST") {
        await json(await accountClaim(await readJson(req), peer));
        return;
      }
      let device = authenticate(req, peer);
      if (suffix === "/bootstrap" && req.method === "GET") {
        await json({ schema: LINK_SCHEMA, host: peer && remoteHost2 ? remoteHost2 : host, cwd: hostCore.cwd, device: projectDevice(device), capabilities, harnesses: hostCore.harnesses() });
        return;
      }
      if (suffix === "/invoke" && req.method === "POST") {
        await json({ result: await invoke(device, await readJson(req, MAX_BODY)) });
        return;
      }
      if (suffix === "/disconnect" && req.method === "POST") {
        await json(await revokeDevice(device.id, !1));
        return;
      }
      if (suffix === "/push/register" && (req.method === "POST" || req.method === "DELETE")) {
        let registration = req.method === "POST" ? parsePushRegistration(await readJson(req)) : void 0;
        await pushRegistrations.update(device.id, registration, () => {
          if (closed || !deviceActive(device)) throw unauthenticated();
        }), await json({ registered: registration !== void 0 });
        return;
      }
      if (suffix === "/events" && req.method === "GET") {
        events(res, device, req);
        return;
      }
      if (suffix === "/download" && (req.method === "GET" || req.method === "POST")) {
        await download(req, res, target, device);
        return;
      }
      if (suffix === "/uploads" && req.method === "POST") {
        let payload = await readJson(req), adapter = await hostCore.approveTarget("startTurn", payload), target2 = await scope(payload, adapter.descriptor().id);
        if (!deviceActive(device)) throw unauthenticated();
        await json(await uploads.create(device.id, payload, target2));
        return;
      }
      let uploadId = /^\/uploads\/([a-f0-9-]{36})$/.exec(suffix)?.[1];
      if (uploadId && req.method === "GET") {
        await json(uploads.inspect(device.id, uploadId));
        return;
      }
      if (uploadId && req.method === "PUT") {
        let payload = await readJson(req, 737280);
        if (!deviceActive(device)) throw unauthenticated();
        await json(await uploads.append(device.id, uploadId, payload));
        return;
      }
      if (uploadId && req.method === "DELETE") {
        await json(await uploads.remove(device.id, uploadId));
        return;
      }
      throw new LinkError("link_endpoint_not_found", "Unknown companion route", 404);
    } catch (error) {
      if (res.headersSent || res.destroyed) {
        res.destroy();
        return;
      }
      let failure = error instanceof LinkError ? error : new LinkError("link_host_error", "Host could not complete the request", 500);
      await sendJson(
        res,
        failure.httpStatus,
        { error: { code: failure.code, message: failure.message, details: {} } },
        suffix === "/events" || suffix === "/download" ? void 0 : req
      );
    }
  };
  async function close() {
    closed = !0, pairs.clear();
    for (let timer of cleanupTimers.values()) clearTimeout(timer);
    cleanupTimers.clear(), hostCore.off("event", onEvent);
    for (let state2 of drafts.values()) state2.timer && clearTimeout(state2.timer);
    drafts.clear();
    for (let res of streams.keys()) closeStream(res, !0);
    await Promise.all([...accountClaims.values()].map((claim2) => claim2.catch(() => {
    }))), await uploads.close(), await pushRegistrations.close(), await writes.catch(() => {
    });
  }
  return { host, capabilities, handle, createPairing, readDevices, revokeDevice, clearRemoteDevices, close };
}

// src/loopback.ts
import { PassThrough, Readable as Readable2 } from "node:stream";

// opl-link-host-shim:opl-link-host-dsh-remote-shim
import * as hostModule from "../dsh-remote/host.mjs";
import * as loopbackModule from "../dsh-remote/loopback.mjs";
import * as rtcModule from "../dsh-remote/rtc.mjs";
var remoteHost = async () => hostModule, remoteLoopback = async () => loopbackModule;

// src/loopback.ts
var LINK_VIRTUAL_PORT = 43177, ORIGIN = "http://127.0.0.1:" + LINK_VIRTUAL_PORT, SAFE_HEADERS = /* @__PURE__ */ new Set(["authorization", "content-type", "accept", "if-match", "accept-encoding", "last-event-id"]), MAX_READ = 64 * 1024, MAX_RESPONSE2 = 64 * 1024 * 1024, VirtualResponse = class extends PassThrough {
  headersSent = !1;
  finishHead;
  head = new Promise((resolve6, reject) => {
    this.finishHead = resolve6, this.once("error", reject);
  });
  constructor() {
    super({ highWaterMark: 1024 * 1024 });
  }
  writeHead(status, headers = {}) {
    if (this.headersSent) throw new Error("Response already started");
    return this.headersSent = !0, this.finishHead({ status, headers: Object.entries(headers).map(([key, value]) => [key, String(value)]) }), this;
  }
}, LinkLoopback = class {
  constructor(options) {
    this.options = options;
    this.timer = setInterval(() => {
      for (let [id, handle] of this.handles) Date.now() - handle.touched > 6e4 && this.close(id);
    }, 1e4), this.timer.unref();
  }
  options;
  handles = /* @__PURE__ */ new Map();
  timer;
  closed = !1;
  async call(input) {
    let [{ RpcError }, { loopbackRequestSchema }] = await Promise.all([remoteHost(), remoteLoopback()]);
    if (this.closed) throw new RpcError("TRANSPORT_CLOSED", "Connection closed");
    let parsed = loopbackRequestSchema.safeParse(input);
    if (!parsed.success) throw new RpcError("INVALID_MESSAGE", "Invalid loopback request");
    let value = parsed.data;
    if (value.op === "close")
      return this.close(value.id), { closed: !0 };
    if (value.op === "http.open") {
      let target = new URL(value.path, ORIGIN);
      if (value.port !== LINK_VIRTUAL_PORT || target.origin !== ORIGIN || !target.pathname.startsWith("/api/link/") || /^\/api\/link\/(?:pair|devices)(?:\/|$)/.test(target.pathname))
        throw new RpcError("LOOPBACK_PORT_DENIED", "Only Link companion routes are available");
      if (this.handles.has(value.id)) throw new RpcError("REQUEST_CONFLICT", "Request handle is already in use");
      if (this.handles.size >= 16) throw new RpcError("RATE_LIMITED", "Too many active requests");
      let bytes = Buffer.from(value.body ?? "", "base64");
      if (bytes.length > 1024 * 1024) throw new RpcError("REQUEST_TOO_LARGE", "Use attachment chunks");
      let headers = { host: "127.0.0.1:" + LINK_VIRTUAL_PORT };
      for (let [key, entry] of value.headers) {
        let name2 = key.toLowerCase();
        if (!SAFE_HEADERS.has(name2) || headers[name2] !== void 0) throw new RpcError("INVALID_MESSAGE", "Unsupported or duplicate request header");
        headers[name2] = entry;
      }
      let req = Object.assign(Readable2.from(bytes.length ? [bytes] : [], { autoDestroy: !1 }), {
        url: target.pathname + target.search,
        method: value.method,
        headers
      }), res = new VirtualResponse();
      this.handles.set(value.id, { req, res, touched: Date.now(), total: 0, reading: !1 }), Promise.resolve().then(() => this.options.handle(req, res, this.options.context)).catch(() => res.destroy(new Error("Link request failed")));
      let timer;
      try {
        return await Promise.race([res.head, new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error("Timed out")), 2e4);
        })]);
      } catch {
        throw this.close(value.id), new RpcError("LOOPBACK_UNAVAILABLE", "Host did not finish the request. Refresh its state.");
      } finally {
        clearTimeout(timer);
      }
    }
    if (value.op !== "http.read") throw new RpcError("METHOD_NOT_FOUND", "Only Link HTTP requests are available");
    let item = this.handles.get(value.id);
    if (!item) throw new RpcError("LOOPBACK_CLOSED", "Request closed; refresh the host state");
    if (item.reading) throw new RpcError("REQUEST_CONFLICT", "Only one read may be pending");
    item.touched = Date.now(), item.reading = !0;
    try {
      let res = item.res;
      if (!res.readableLength && !res.readableEnded && !res.destroyed && await this.waitForData(res), this.handles.get(value.id) !== item || res.destroyed && !res.readableEnded) throw new Error("Closed");
      let chunk = res.read(Math.min(res.readableLength || MAX_READ, MAX_READ));
      if (item.total += chunk?.length ?? 0, item.total > MAX_RESPONSE2) throw new Error("Response too large");
      let done = !chunk && (res.readableEnded || res.destroyed || res.writableFinished);
      return done && this.close(value.id), { data: chunk?.toString("base64") ?? "", done };
    } catch {
      throw this.close(value.id), new RpcError("LOOPBACK_READ_FAILED", "Response closed; refresh the canonical state");
    } finally {
      item.reading = !1;
    }
  }
  waitForData(res) {
    return new Promise((resolve6, reject) => {
      let ready = () => finish(), failed = () => finish(new Error("Closed")), timer = setTimeout(() => finish(new Error("Idle")), this.options.idleMs ?? 2e4);
      function finish(error) {
        clearTimeout(timer), res.off("readable", ready).off("end", ready).off("close", ready).off("error", failed), error ? reject(error) : resolve6();
      }
      res.once("readable", ready).once("end", ready).once("close", ready).once("error", failed);
    });
  }
  close(id) {
    let item = this.handles.get(id);
    this.handles.delete(id), item?.req.destroy(), item?.res.destroy();
  }
  closeAll() {
    this.closed = !0, clearInterval(this.timer);
    for (let id of this.handles.keys()) this.close(id);
  }
};
export {
  AdapterEvents,
  CHUNK_BYTES,
  DEVICE_STATE,
  EPHEMERAL_IDLE_TTL,
  LINK_METHODS,
  LINK_SCHEMA,
  LINK_VIRTUAL_PORT,
  LinkError,
  LinkLoopback,
  LinkUploads,
  MUTATIONS,
  MultiHarnessRouter,
  READ_METHODS,
  WORKSPACE_CAPABILITIES,
  Workspace,
  array,
  collectThreadArtifactsSummary,
  computeThreadRevision,
  createLinkCompanion,
  fields,
  isEphemeralDevice,
  isInside,
  isRecord,
  normalizeEndpointUrl,
  normalizeRelativePath,
  ownerEventThreadId,
  preferCanonicalThread,
  projectDevice,
  projectThreadForLink,
  queryThreads,
  readDeviceState,
  readSingleThreadItem,
  required,
  safeRelativeArtifactPath,
  slimTimelineItem,
  string,
  threadFields,
  threadNotFound,
  timestamp,
  validatePayload,
  validateThreadProjectionOptions
};
