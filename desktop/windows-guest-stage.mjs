import { createReadStream, promises as fs } from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import zlib from "node:zlib";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const digest = bytes => crypto.createHash("sha256").update(bytes).digest("hex");
const GUEST_HOST_ARCHIVE_NAMES = ["guest-host.tar.zst", "guest-host.tar.gz"];

// This file also runs directly from the mounted payload, before the Host or
// node_modules exist. Keep the runner self-contained and use WSL process groups.
async function runTar({ tarCommand, deadline, signal }, phase, args, { onLine, zstdArchivePath } = {}) {
  signal?.throwIfAborted();
  const remaining = deadline - performance.now();
  const timedOut = () => new Error(`Guest Host archive ${phase} timed out`);
  if (remaining <= 0) throw timedOut();
  const grouped = process.platform !== "win32";
  const child = spawn(tarCommand, args, {
    detached: grouped, stdio: [zstdArchivePath ? "pipe" : "ignore", onLine ? "pipe" : "ignore", "pipe"]
  });
  let failure, escalation, stderr = "";
  let sourceStream = null;
  let zstdStream = null;
  function kill(sig) {
    if (!child.pid) return;
    try {
      if (grouped) process.kill(-child.pid, sig);
      else child.kill(sig);
    } catch (error) {
      if (error.code !== "ESRCH") child.kill(sig);
    }
  }
  function stop(error) {
    if (failure) return;
    failure = error;
    sourceStream?.destroy();
    zstdStream?.destroy();
    child.stdin?.destroy();
    kill("SIGTERM");
    // Decompressors may keep pipes open after tar itself exits.
    escalation = setTimeout(() => {
      kill("SIGKILL");
      child.stdout?.destroy();
      child.stderr.destroy();
    }, 500);
  }
  const cancel = () => stop(signal.reason);
  const timer = setTimeout(() => stop(timedOut()), remaining);
  signal?.addEventListener("abort", cancel, { once: true });
  if (zstdArchivePath) {
    sourceStream = createReadStream(zstdArchivePath, { highWaterMark: 1024 * 1024 });
    zstdStream = zlib.createZstdDecompress();
    sourceStream.on("error", stop);
    zstdStream.on("error", stop);
    child.stdin.on("error", error => {
      if (error.code !== "EPIPE") stop(error);
    });
    sourceStream.pipe(zstdStream).pipe(child.stdin);
  }
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", chunk => { stderr = (stderr + chunk).slice(-4096); });
  child.stderr.on("error", stop);
  if (onLine) {
    let size = 0;
    child.stdout.on("data", chunk => {
      size += chunk.length;
      if (size > 128 * 1024 * 1024) stop(new Error("Guest Host archive listing too large"));
    });
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
    lines.on("error", stop);
    lines.on("line", line => {
      if (failure) return;
      try { onLine(line); } catch (error) { stop(error); }
    });
  }
  child.on("error", stop);
  const [code, sig] = await new Promise(resolve => child.once("close", (...closeArgs) => resolve(closeArgs)));
  clearTimeout(timer);
  signal?.removeEventListener("abort", cancel);
  if (escalation) {
    clearTimeout(escalation);
    if (grouped) kill("SIGKILL");
  }
  if (failure) throw failure;
  if (code !== 0) throw new Error(`Guest Host archive ${phase} failed (${sig ?? code}): ${stderr.trim()}`);
}

// NTFS is the immutable package source. Execute the verified Host closure on
// ext4: importing thousands of modules through WSL's mounted drive can exceed
// the RPC deadline even when the native package and managed runtime are healthy.
export async function stageWindowsGuestHost(source, expectedDigest, cacheRoot = "/home/opl/.opl/studio-host",
  { tarCommand = "tar", timeoutMs = 120_000, signal } = {}) {
  const bytes = await fs.readFile(path.join(source, "manifest.json"), { signal });
  if (!/^[0-9a-f]{64}$/.test(expectedDigest) || digest(bytes) !== expectedDigest) throw new Error("Guest Host manifest digest mismatch");
  const manifest = JSON.parse(bytes);
  const archive = GUEST_HOST_ARCHIVE_NAMES
    .map(name => manifest.files?.find(item => item.path === name))
    .find(Boolean);
  const files = manifest.archive_files;
  if (manifest.schema !== "opl_studio_windows_guest_host.v2" || manifest.entry !== "desktop/windows-guest-host.mjs" || !archive || !files?.length
    || files.some(item => typeof item.path !== "string" || item.path.startsWith("/") || item.path.split("/").some(part => !part || part === "." || part === "..")
      || /[\r\n\0]/.test(item.path) || !/^[0-9a-f]{64}$/.test(item.sha256))) throw new Error("Invalid guest Host staging manifest");
  const target = path.join(cacheRoot, expectedDigest, "opl-wsl-host");
  const verify = async root => {
    const actual = [];
    const visit = async relative => {
      signal?.throwIfAborted();
      for (const entry of await fs.readdir(path.join(root, relative), { withFileTypes: true })) {
        const name = path.posix.join(relative, entry.name);
        if (entry.isSymbolicLink()) throw new Error("Guest Host cache contains a symbolic link");
        if (entry.isDirectory()) await visit(name);
        else if (entry.isFile() && name !== "manifest.json") actual.push(name);
        else if (!entry.isFile()) throw new Error("Guest Host cache contains a special file");
      }
    };
    await visit("");
    if (JSON.stringify(actual.sort()) !== JSON.stringify(files.map(item => item.path).sort())) throw new Error("Guest Host cache inventory mismatch");
    for (const item of [{ path: "manifest.json", sha256: expectedDigest }, ...files]) {
      if (digest(await fs.readFile(path.join(root, item.path), { signal })) !== item.sha256) throw new Error("Guest Host cache byte mismatch");
    }
  };
  const exists = file => fs.lstat(file).then(() => true, error => {
    if (error.code !== "ENOENT") throw error;
    return false;
  });
  if (await exists(target)) {
    if (await exists(path.join(target, "manifest.json"))) {
      await verify(target);
      return { entry: path.join(target, manifest.entry), reused: true };
    }
    await fs.rm(target, { recursive: true, force: true });
  }
  const archivePath = path.join(source, archive.path);
  const isZstd = archive.path.endsWith(".tar.zst");
  const hash = crypto.createHash("sha256");
  for await (const chunk of createReadStream(archivePath, { highWaterMark: 1024 * 1024, signal })) hash.update(chunk);
  if (hash.digest("hex") !== archive.sha256) throw new Error("Guest Host archive digest mismatch");
  const tar = { tarCommand, signal, deadline: performance.now() + timeoutMs };
  const pending = new Set(files.map(item => item.path));
  if (pending.size !== files.length) throw new Error("Guest Host archive inventory mismatch");
  await runTar(
    tar,
    "listing",
    isZstd ? ["-tf", "-"] : ["-tzf", archivePath],
    {
      zstdArchivePath: isZstd ? archivePath : undefined,
      onLine: name => {
        if (!pending.delete(name)) throw new Error("Guest Host archive inventory mismatch");
      }
    }
  );
  if (pending.size) throw new Error("Guest Host archive inventory mismatch");
  await runTar(
    tar,
    "inspect",
    isZstd ? ["-tvf", "-"] : ["-tvzf", archivePath],
    {
      zstdArchivePath: isZstd ? archivePath : undefined,
      onLine: line => {
        if (!line.startsWith("-")) throw new Error("Guest Host archive contains nonregular files");
      }
    }
  );
  await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
  const temporary = await fs.mkdtemp(path.join(path.dirname(target), ".staging-"));
  try {
    await runTar(
      tar,
      "extraction",
      isZstd ? ["-xf", "-", "--no-same-owner", "-C", temporary] : ["-xzf", archivePath, "--no-same-owner", "-C", temporary],
      { zstdArchivePath: isZstd ? archivePath : undefined }
    );
    await fs.writeFile(path.join(temporary, "manifest.json"), bytes, { mode: 0o600, signal });
    await verify(temporary);
    try {
      await fs.rename(temporary, target);
    } catch (error) {
      if (!["EEXIST", "ENOTEMPTY"].includes(error.code)) throw error;
      await verify(target);
      return { entry: path.join(target, manifest.entry), reused: true };
    }
    return { entry: path.join(target, manifest.entry), reused: false };
  } finally { await fs.rm(temporary, { recursive: true, force: true }); }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.platform !== "linux" || process.arch !== "x64" || !/^\/mnt\/.*\/opl-wsl-host$/.test(process.argv[2] ?? "")) throw new Error("Invalid mounted guest Host source");
  const controller = new AbortController();
  for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(sig, () => controller.abort());
  const staged = await stageWindowsGuestHost(process.argv[2], process.argv[3], undefined, { signal: controller.signal });
  process.stdout.write(JSON.stringify(staged) + "\n");
}
