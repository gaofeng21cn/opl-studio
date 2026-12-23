import { createHash } from "node:crypto";
import fs from "node:fs";
import https from "node:https";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const PROTO = ["https:", ""].join("//");
const DEFAULT_MIRROR = `${PROTO}dl.medopl.com`;
const UPSTREAM_CATALOG_RAW = `${PROTO}raw.githubusercontent.com/gaofeng21cn/opl-catalog/main`;
const UPSTREAM_GHCR = `${PROTO}ghcr.io`;

export const DEFAULT_ROOT_PACKAGES = [
  "mas",
  "mag",
  "rca",
  "oma",
  "obf",
  "med-autocast",
  "opl-flow",
  "mas-scholar-skills",
  "mac-media-assets",
  "opl-autocast",
  "opl-autocast-assets",
];

export function expandRequiredPackageClosure(initialPackageIds, byId) {
  const ordered = [];
  const seen = new Set();
  const queue = [...new Set(initialPackageIds)];
  while (queue.length > 0) {
    const pkgId = queue.shift();
    if (!pkgId || seen.has(pkgId)) continue;
    seen.add(pkgId);
    ordered.push(pkgId);
    const manifest = byId.get(pkgId)?.manifest;
    if (!manifest || typeof manifest !== "object") continue;
    const deps = [
      ...(Array.isArray(manifest.requires)
        ? manifest.requires
            .filter((item) => item && item.presence !== "optional" && typeof item.package_id === "string")
            .map((item) => item.package_id)
        : []),
      ...(Array.isArray(manifest.capability_dependencies)
        ? manifest.capability_dependencies
            .filter((item) => item && item.required !== false && typeof item.package_id === "string")
            .map((item) => item.package_id)
        : []),
      ...(Array.isArray(manifest.dependencies?.packages)
        ? manifest.dependencies.packages
            .filter((item) => item && item.optional !== true && item.presence !== "optional" && typeof item.id === "string")
            .map((item) => item.id)
        : []),
    ];
    for (const depId of deps) {
      if (!seen.has(depId)) queue.push(depId);
    }
  }
  return ordered;
}

function sha256Hex(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

function defaultCacheRoot() {
  return path.join(os.homedir(), ".cache", "opl", "universal-catalog-seed");
}

export function readDesiredPackagesFromAppRepo(repoRoot = path.resolve(import.meta.dirname, "../..")) {
  const candidates = [
    process.env.OPL_APP_REPO_ROOT,
    path.resolve(repoRoot, "..", "one-person-lab-app"),
    path.resolve(repoRoot, "../..", "one-person-lab-app"),
  ].filter(Boolean);
  for (const appRoot of candidates) {
    const ssotPath = path.join(appRoot, "contracts", "app-five-platform-packaging-ssot.json");
    if (fs.existsSync(ssotPath)) {
      try {
        const ssot = JSON.parse(fs.readFileSync(ssotPath, "utf8"));
        const seedIds = ssot?.universal_catalog_seed?.package_ids;
        if (Array.isArray(seedIds) && seedIds.length > 0) {
          return [...new Set(seedIds)];
        }
      } catch {
        // Fall through to app-product-profile.json.
      }
    }
    const profilePath = path.join(appRoot, "contracts", "app-product-profile.json");
    if (!fs.existsSync(profilePath)) continue;
    try {
      const parsed = JSON.parse(fs.readFileSync(profilePath, "utf8"));
      const roots = parsed?.official_profile?.desired_root_package_ids;
      const mediaId = parsed?.official_profile?.distribution_forms?.full?.catalog_media_dependency?.package_id;
      if (Array.isArray(roots) && roots.length > 0) {
        return [...new Set([...roots, "mas-scholar-skills", mediaId || "mac-media-assets", "opl-autocast", "opl-autocast-assets"])];
      }
    } catch {
      // Fall back to default official package list.
    }
  }
  return [...DEFAULT_ROOT_PACKAGES];
}

function httpsReadBuffer(targetUrl, { headers = {}, timeoutMs = 120_000, redirectsLeft = 5 } = {}) {
  return new Promise((resolve, reject) => {
    const req = https.get(targetUrl, { headers, timeout: timeoutMs }, (res) => {
      const code = res.statusCode ?? 500;
      if ([301, 302, 303, 307, 308].includes(code) && res.headers.location && redirectsLeft > 0) {
        res.resume();
        const nextUrl = new URL(res.headers.location, targetUrl).href;
        const nextHeaders = new URL(nextUrl).origin === new URL(targetUrl).origin
          ? headers
          : Object.fromEntries(Object.entries(headers).filter(([k]) => k.toLowerCase() !== "authorization"));
        resolve(httpsReadBuffer(nextUrl, { headers: nextHeaders, timeoutMs, redirectsLeft: redirectsLeft - 1 }));
        return;
      }
      if (code < 200 || code >= 300) {
        res.resume();
        reject(new Error(`HTTP ${code} reading ${targetUrl}`));
        return;
      }
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => resolve(Buffer.concat(chunks)));
    });
    req.on("timeout", () => req.destroy(new Error(`Timeout reading ${targetUrl}`)));
    req.on("error", reject);
  });
}

async function readBufferWithFallback(urls, options = {}, customReader = null) {
  let lastError;
  for (const targetUrl of urls) {
    try {
      if (typeof customReader === "function") {
        const out = await customReader(targetUrl, options);
        if (Buffer.isBuffer(out)) return out;
        if (typeof out?.arrayBuffer === "function") {
          if (out.ok === false) throw new Error(`HTTP ${out.status}`);
          return Buffer.from(await out.arrayBuffer());
        }
      }
      return await httpsReadBuffer(targetUrl, options);
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError ?? new Error("All download sources failed");
}

async function fetchOciArchiveFromOrigin({ tokenUrl, apiBase, repoPath, version, expectedArchiveSha, fetchImpl }) {
  const tokenRaw = await readBufferWithFallback([tokenUrl], { timeoutMs: 20_000 }, fetchImpl);
  const tokenJson = JSON.parse(tokenRaw.toString("utf8"));
  const token = tokenJson.token || tokenJson.access_token;
  if (!token) throw new Error(`Empty OCI token from ${tokenUrl} for ${repoPath}`);
  const manifestRaw = await readBufferWithFallback([
    `${apiBase}/v2/${repoPath}/manifests/${version}`,
  ], {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.v2+json",
    },
    timeoutMs: 30_000,
  }, fetchImpl);
  const manifest = JSON.parse(manifestRaw.toString("utf8"));
  const layer = (manifest.layers ?? []).find((item) => item.digest === expectedArchiveSha)
    ?? (manifest.layers ?? []).find((item) => item.mediaType === "application/vnd.onepersonlab.package.source.v2+gzip");
  if (!layer || layer.digest !== expectedArchiveSha) {
    throw new Error(`OCI manifest layer mismatch from ${apiBase} for ${repoPath}@${version}`);
  }
  const blobBuffer = await readBufferWithFallback([
    `${apiBase}/v2/${repoPath}/blobs/${layer.digest}`,
  ], {
    headers: { Authorization: `Bearer ${token}` },
    timeoutMs: 300_000,
  }, fetchImpl);
  if (`sha256:${sha256Hex(blobBuffer)}` !== expectedArchiveSha) {
    throw new Error(`OCI archive SHA-256 mismatch from ${apiBase} for ${repoPath}@${version}`);
  }
  return blobBuffer;
}

export async function stageCatalogSeed({
  destinationDir,
  repoRoot = path.resolve(import.meta.dirname, "../.."),
  cacheDir = process.env.OPL_CATALOG_SEED_CACHE_DIR
    || process.env.OPL_ANDROID_FULL_SEED_CACHE_DIR
    || defaultCacheRoot(),
  mirrorOrigin = (process.env.OPL_MIRROR_BASE_URL || DEFAULT_MIRROR).replace(/\/+$/, ""),
  packages = readDesiredPackagesFromAppRepo(repoRoot),
  forceRefresh = false,
  fetchImpl = null,
  preferDirectUpstream = null,
} = {}) {
  const targetSeedDir = path.join(destinationDir, "opl", "catalog-seed");
  const cacheSeedDir = path.join(cacheDir, "opl", "catalog-seed");
  fs.mkdirSync(path.join(cacheSeedDir, "packages", "payloads"), { recursive: true });
  fs.mkdirSync(path.join(cacheSeedDir, "archives"), { recursive: true });

  const directFirst = preferDirectUpstream ?? (
    fetchImpl === null
    && !process.env.OPL_MIRROR_BASE_URL
    && (process.env.GITHUB_ACTIONS === "true" || process.env.OPL_DIRECT_UPSTREAM === "1")
  );
  const catalogUrls = directFirst
    ? [`${UPSTREAM_CATALOG_RAW}/catalog-index.json`, `${mirrorOrigin}/catalog/catalog-index.json`]
    : [`${mirrorOrigin}/catalog/catalog-index.json`, `${UPSTREAM_CATALOG_RAW}/catalog-index.json`];

  const catalogBuffer = await readBufferWithFallback(catalogUrls, { timeoutMs: 30_000 }, fetchImpl);
  const catalogSha256 = sha256Hex(catalogBuffer);
  const catalogIndex = JSON.parse(catalogBuffer.toString("utf8"));
  if (catalogIndex?.schema_version !== "opl_software_catalog_index.v1" || !Array.isArray(catalogIndex.packages)) {
    throw new Error("Invalid catalog-index.json schema while staging universal catalog seed");
  }
  fs.writeFileSync(path.join(cacheSeedDir, "catalog-index.json"), catalogBuffer);

  const byId = new Map(catalogIndex.packages.map((entry) => [entry.package_id, entry]));
  const resolvedPackages = expandRequiredPackageClosure(packages, byId);
  const packageRecords = new Array(resolvedPackages.length);
  const concurrency = Math.min(4, Math.max(1, resolvedPackages.length));
  let nextIndex = 0;
  async function stageOne(packageId) {
    const entry = byId.get(packageId);
    const release = entry?.manifest?.v2_release;
    if (!entry || entry.visibility !== "public" || !release?.version || !release?.payload_manifest_ref || !release?.payload_sha256) {
      throw new Error(`Missing valid public v2_release for official package '${packageId}'`);
    }
    const payloadPath = path.join(cacheSeedDir, "packages", release.payload_manifest_ref);
    let payloadBuffer = !forceRefresh && fs.existsSync(payloadPath) ? fs.readFileSync(payloadPath) : null;
    if (!payloadBuffer || `sha256:${sha256Hex(payloadBuffer)}` !== release.payload_sha256) {
      const payloadUrls = directFirst
        ? [`${UPSTREAM_CATALOG_RAW}/packages/${release.payload_manifest_ref}`, `${mirrorOrigin}/catalog/packages/${release.payload_manifest_ref}`]
        : [`${mirrorOrigin}/catalog/packages/${release.payload_manifest_ref}`, `${UPSTREAM_CATALOG_RAW}/packages/${release.payload_manifest_ref}`];
      payloadBuffer = await readBufferWithFallback(payloadUrls, { timeoutMs: 30_000 }, fetchImpl);
      if (`sha256:${sha256Hex(payloadBuffer)}` !== release.payload_sha256) {
        throw new Error(`Payload digest mismatch for ${packageId}@${release.version}`);
      }
      fs.mkdirSync(path.dirname(payloadPath), { recursive: true });
      fs.writeFileSync(payloadPath, payloadBuffer);
    }

    const payload = JSON.parse(payloadBuffer.toString("utf8"));
    const expectedArchiveSha = payload.archive_sha256;
    if (typeof expectedArchiveSha !== "string" || !/^sha256:[0-9a-f]{64}$/.test(expectedArchiveSha)) {
      throw new Error(`Invalid archive_sha256 in payload for ${packageId}@${release.version}`);
    }
    const archiveFileName = `${packageId}-${release.version}.tar.gz`;
    const archivePath = path.join(cacheSeedDir, "archives", archiveFileName);
    const existingOk = !forceRefresh && fs.existsSync(archivePath)
      && `sha256:${sha256Hex(fs.readFileSync(archivePath))}` === expectedArchiveSha;
    if (!existingOk) {
      const repoPath = `gaofeng21cn/one-person-lab-packages/${packageId}`;
      const scope = encodeURIComponent(`repository:${repoPath}:pull`);
      const mirrorSource = {
        tokenUrl: `${mirrorOrigin}/ghcr/token?service=ghcr.io&scope=${scope}`,
        apiBase: `${mirrorOrigin}/ghcr`,
      };
      const upstreamSource = {
        tokenUrl: `${UPSTREAM_GHCR}/token?service=ghcr.io&scope=${scope}`,
        apiBase: UPSTREAM_GHCR,
      };
      const sources = directFirst ? [upstreamSource, mirrorSource] : [mirrorSource, upstreamSource];
      let blobBuffer = null;
      let lastError = null;
      for (const source of sources) {
        try {
          blobBuffer = await fetchOciArchiveFromOrigin({
            ...source,
            repoPath,
            version: release.version,
            expectedArchiveSha,
            fetchImpl,
          });
          break;
        } catch (error) {
          lastError = error;
        }
      }
      if (!blobBuffer) {
        throw lastError ?? new Error(`Failed to download OCI archive for ${packageId}@${release.version}`);
      }
      fs.writeFileSync(archivePath, blobBuffer);
    }
    return {
      package_id: packageId,
      version: release.version,
      payload_manifest_ref: release.payload_manifest_ref,
      payload_sha256: release.payload_sha256,
      archive: `archives/${archiveFileName}`,
      archive_sha256: expectedArchiveSha,
      archive_size_bytes: fs.statSync(archivePath).size,
    };
  }
  await Promise.all(Array.from({ length: concurrency }, async () => {
    while (nextIndex < resolvedPackages.length) {
      const idx = nextIndex;
      nextIndex += 1;
      packageRecords[idx] = await stageOne(resolvedPackages[idx]);
    }
  }));

  const seedManifest = {
    schema: "opl_universal_catalog_seed.v1",
    platform_agnostic: true,
    catalog_index_sha256: `sha256:${catalogSha256}`,
    packages: packageRecords,
  };
  const seedIdentity = sha256Hex(Buffer.from(JSON.stringify(seedManifest), "utf8"));
  const finalizedManifest = {
    ...seedManifest,
    seed_digest: `sha256:${seedIdentity}`,
  };
  fs.writeFileSync(path.join(cacheSeedDir, "seed-manifest.json"), `${JSON.stringify(finalizedManifest, null, 2)}\n`);

  fs.rmSync(targetSeedDir, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(targetSeedDir), { recursive: true });
  fs.cpSync(cacheSeedDir, targetSeedDir, { recursive: true });
  return {
    seedDir: targetSeedDir,
    packages: resolvedPackages,
    seedDigest: finalizedManifest.seed_digest,
    manifest: finalizedManifest,
  };
}

export const stageAndroidFullSeed = stageCatalogSeed;

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const destIndex = process.argv.indexOf("--dest");
  const destinationDir = path.resolve(destIndex >= 0 && process.argv[destIndex + 1]
    ? process.argv[destIndex + 1]
    : path.join(os.tmpdir(), "opl-universal-catalog-seed"));
  const result = await stageCatalogSeed({ destinationDir });
  console.log(JSON.stringify(result, null, 2));
}
