import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { createWriteStream, existsSync } from "node:fs";
import { access, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { ConversionError, ENGINE_VERSIONS, createConverterFactory, discoverRuntime } from "@deepseek-ai/libreoffice-kit";
import { resolveBundledPnpm, resolveOplMirrorOrigin } from "@gaofeng21cn/opl-host-kit/profile-plugin-updates";

const prefix = "@deepseek-ai/libreoffice-kit-";
const maxCacheBytes = 64 * 1024 * 1024;
const extensions = new Set([".doc", ".docx", ".ppt", ".pptx"]);
const failure = (reason, details = {}) => ({
  ok: false,
  error: { code: "document-render/failed", message: `Office preview: ${reason}`, details: { reason, ...details } }
});

export class OfficePreviewEngineService {
  #generation = randomUUID();
  #factory;
  #configured;
  #operations = Promise.resolve();
  #renders = new Map();
  #cache = new Map();
  #cachedBytes = 0;
  #active = new Set();
  #closed = false;
  #lifetime = new AbortController();

  constructor({ dshHome, installAnchor, env, onChange, fetch = globalThis.fetch }) {
    this.directory = path.join(dshHome, "extensions", "libreoffice-kit");
    this.installAnchor = installAnchor;
    this.env = env;
    this.onChange = onChange;
    this.fetch = fetch;
    const { platform, arch } = process;
    const target = platform === "linux"
      ? process.report.getReport().header.glibcVersionRuntime && `linux-${arch}-glibc`
      : `${platform}-${arch}`;
    this.target = ENGINE_VERSIONS[target] ? target : "wasm";
    this.version = ENGINE_VERSIONS[this.target];
    this.packageName = prefix + this.target;
  }

  #manifest(directory, name) {
    if (!Object.keys(ENGINE_VERSIONS).some(target => name === prefix + target)) return undefined;
    return path.join(directory, "node_modules", name, "package.json");
  }

  #factoryOptions(directory) {
    return {
      maxOutputBytes: maxCacheBytes,
      resolveEnginePackage: name => {
        const manifest = this.#manifest(directory, name);
        if (manifest && existsSync(manifest)) return manifest;
        throw Object.assign(new Error(`Managed engine package ${name} is unavailable`), { code: "MODULE_NOT_FOUND" });
      }
    };
  }

  #createFactory(directory) {
    return createConverterFactory(this.#factoryOptions(directory));
  }

  async #readState() {
    try {
      const state = JSON.parse(await readFile(path.join(this.directory, "state.json"), "utf8"));
      if (!Object.keys(ENGINE_VERSIONS).some(target => state.packageName === prefix + target)) return {};
      await access(this.#manifest(this.directory, state.packageName));
      return state;
    } catch {
      return {};
    }
  }

  async #writeState(directory, state) {
    const pending = path.join(directory, `state-${randomUUID()}.json`);
    try {
      await writeFile(pending, JSON.stringify(state) + "\n");
      await rename(pending, path.join(directory, "state.json"));
    } finally {
      await rm(pending, { force: true });
    }
  }

  #serialize(action) {
    const operation = this.#operations.then(action);
    this.#operations = operation.catch(() => {});
    return operation;
  }

  #initialize() {
    this.#configured ??= (async () => {
      const state = await this.#readState();
      if (state.enabled) this.#factory = await this.#createFactory(this.directory).catch(() => undefined);
    })();
    return this.#configured;
  }

  async status() {
    await this.#initialize();
    const state = await this.#readState();
    return {
      installed: Boolean(state.packageName),
      enabled: Boolean(this.#factory),
      generation: this.#generation,
      version: state.version ?? null,
      engineState: this.#factory ? "enabled" : state.packageName ? "disabled" : "not_installed"
    };
  }

  async readEntry() {
    const state = await this.status();
    return {
      pluginId: "libreoffice-kit", ...state, active: state.enabled,
      activeVersion: state.enabled ? state.version : null, availableVersion: this.version,
      updateAvailable: state.installed && state.version !== this.version,
      requiresRestartOnMutate: false
    };
  }

  async #install(directory, target) {
    const packageName = prefix + target;
    const version = ENGINE_VERSIONS[target];
    const response = await this.fetch(`https://registry.npmjs.org/${packageName}/${version}`, {
      signal: AbortSignal.any([this.#lifetime.signal, AbortSignal.timeout(15_000)])
    });
    if (!response.ok) throw new Error(`LibreOffice Kit metadata returned HTTP ${response.status}`);
    const { dist } = await response.json();
    const digest = /^sha512-([A-Za-z0-9+/]{86}==)$/.exec(dist?.integrity ?? "")?.[1];
    if (!digest || typeof dist.tarball !== "string" || new URL(dist.tarball).origin !== "https://registry.npmjs.org") {
      throw new Error("LibreOffice Kit npm metadata is missing a valid SHA-512 or npm tarball");
    }
    const mirror = resolveOplMirrorOrigin(this.env);
    const leaf = packageName.split("/").at(-1);
    const urls = [mirror && `${mirror}/npm-tarballs/${packageName}/-/${leaf}-${version}.tgz`, dist.tarball].filter(Boolean);
    const tarball = path.join(directory, "engine.tgz");
    for (const [index, url] of urls.entries()) {
      try {
        const signal = AbortSignal.any([this.#lifetime.signal, AbortSignal.timeout(index === 0 && mirror ? 45_000 : 180_000)]);
        const tar = await this.fetch(url, { signal });
        if (!tar.ok || !tar.body) throw new Error(`LibreOffice Kit download returned HTTP ${tar.status}`);
        const hash = createHash("sha512");
        await pipeline(Readable.fromWeb(tar.body), async function* (source) {
          for await (const chunk of source) {
            hash.update(chunk);
            yield chunk;
          }
        }, createWriteStream(tarball), { signal });
        if (hash.digest("base64") !== digest) throw new Error("LibreOffice Kit tarball SHA-512 mismatch");
        break;
      } catch (error) {
        if (index === urls.length - 1 || this.#lifetime.signal.aborted) throw error;
      }
    }
    const { command, args = [] } = resolveBundledPnpm(this.installAnchor);
    try {
      await writeFile(path.join(directory, "package.json"), JSON.stringify({ private: true }));
      await new Promise((resolve, reject) => {
        const child = spawn(command ?? "pnpm", [...args, "add", "--save-exact", "--ignore-scripts", "--node-linker=hoisted", "--config.ignore-pnpmfile=true", "./engine.tgz"], {
          cwd: directory, env: { ...this.env, ELECTRON_RUN_AS_NODE: "1" },
          signal: this.#lifetime.signal, windowsHide: true, stdio: ["ignore", "ignore", "pipe"]
        });
        let stderr = "";
        child.stderr.on("data", chunk => { stderr = (stderr + chunk).slice(-4096); });
        child.once("error", reject);
        child.once("close", code => code === 0 ? resolve() : reject(new Error(`LibreOffice Kit pnpm install failed (${code}): ${stderr}`)));
      });
    } finally {
      await rm(tarball, { force: true });
    }
    return { packageName, version, enabled: true };
  }

  async #disposeFactory() {
    const factory = this.#factory;
    this.#factory = undefined;
    this.#generation = randomUUID();
    this.#cache.clear();
    this.#cachedBytes = 0;
    await factory?.dispose();
    await Promise.allSettled(this.#renders.values());
  }

  execute(operation) {
    return this.#serialize(async () => {
      if (this.#closed) throw new Error("Office preview engine is closing");
      await this.#initialize();
      const state = await this.#readState();
      switch (operation) {
        case "check":
        case "cancel_pending": return { targetVersion: this.version };
        case "install":
        case "update": {
          const parent = path.dirname(this.directory);
          await mkdir(parent, { recursive: true });
          const staging = await mkdtemp(path.join(parent, ".libreoffice-kit-"));
          const previous = staging + "-previous";
          try {
            const next = await this.#install(staging, this.target);
            this.#lifetime.signal.throwIfAborted();
            await discoverRuntime(this.#factoryOptions(staging));
            await this.#writeState(staging, next);
            await this.#disposeFactory();
            if (state.packageName) await rename(this.directory, previous);
            else await rm(this.directory, { recursive: true, force: true });
            try {
              await rename(staging, this.directory);
              this.#factory = await this.#createFactory(this.directory);
            } catch (error) {
              await rm(this.directory, { recursive: true, force: true });
              if (state.packageName) {
                await rename(previous, this.directory);
                if (state.enabled) this.#factory = await this.#createFactory(this.directory);
              }
              throw error;
            }
          } finally {
            await rm(staging, { recursive: true, force: true });
            await rm(previous, { recursive: true, force: true });
          }
          break;
        }
        case "enable": {
          if (!state.packageName) throw new Error("Install the Office preview engine before enabling it");
          if (!this.#factory) {
            const factory = await this.#createFactory(this.directory);
            try {
              await this.#writeState(this.directory, { ...state, enabled: true });
            } catch (error) {
              await factory.dispose();
              throw error;
            }
            this.#factory = factory;
            this.#generation = randomUUID();
          }
          break;
        }
        case "disable":
          await this.#disposeFactory();
          if (state.packageName) await this.#writeState(this.directory, { ...state, enabled: false });
          break;
        case "remove":
          await this.#disposeFactory();
          await rm(this.directory, { recursive: true, force: true });
          break;
        default: throw new Error(`Unsupported Office engine operation: ${operation}`);
      }
      const result = await this.status();
      this.onChange?.(result);
      return { targetVersion: result.version, installed: result.installed, staged: false };
    });
  }

  async render(file, scopeId) {
    const status = await this.status();
    const factory = this.#factory;
    const generation = this.#generation;
    if (!factory) return failure("unavailable", { engineState: status.engineState });
    const extension = path.extname(file.absolutePath).toLowerCase();
    if (!extensions.has(extension)) return failure("unsupported-format");
    if (file.bytes > maxCacheBytes) return failure("input-too-large");
    const key = JSON.stringify([generation, scopeId, file.absolutePath, file.version]);
    const cached = this.#cache.get(key);
    if (cached) {
      this.#cache.delete(key);
      this.#cache.set(key, cached);
      return cached;
    }
    if (this.#renders.has(key)) return this.#renders.get(key);
    if (this.#renders.size >= 8) return failure("busy");
    const render = (async () => {
      while (this.#active.size >= 2) await Promise.race(this.#active);

      if (this.#factory !== factory) return failure("unavailable");
      let release;
      const done = new Promise(resolve => { release = resolve; });
      this.#active.add(done);
      let directory;
      let converter;
      try {
        converter = await factory.create();
        directory = await mkdtemp(path.join(os.tmpdir(), "opl-office-preview-"));
        const inputPath = path.join(directory, "source" + extension);
        const outputPath = path.join(directory, "preview.pdf");
        await pipeline(file.handle.createReadStream({ autoClose: false, start: 0, end: maxCacheBytes }), createWriteStream(inputPath));
        const { missingFonts } = await converter.render({ inputPath, outputPath });
        const pdf = await readFile(outputPath);
        if (this.#factory !== factory) return failure("unavailable");
        const result = { ok: true, value: {
          absolutePath: file.absolutePath, version: file.version, offset: 0, eof: true,
          bytes: pdf.length, type: "file", data: pdf.toString("base64"), missingFonts, generation
        } };
        if (pdf.length <= maxCacheBytes) {
          this.#cache.set(key, result);
          this.#cachedBytes += pdf.length;
          while (this.#cache.size > 8 || this.#cachedBytes > maxCacheBytes) {
            const oldest = this.#cache.keys().next().value;
            this.#cachedBytes -= this.#cache.get(oldest).value.bytes;
            this.#cache.delete(oldest);
          }
        }
        return result;
      } catch (error) {
        return failure(error instanceof ConversionError ? error.code : "failed");
      } finally {
        try {
          await converter?.dispose();
          if (directory) await rm(directory, { recursive: true, force: true });
        } finally {
          this.#active.delete(done);
          release();
        }
      }
    })();
    this.#renders.set(key, render);
    try {
      return await render;
    } finally {
      this.#renders.delete(key);
    }
  }

  close() {
    this.#closed = true;
    this.#lifetime.abort();
    return this.#serialize(async () => {
      await this.#configured;
      await this.#disposeFactory();
    });
  }
}
