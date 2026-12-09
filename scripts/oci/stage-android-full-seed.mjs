import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DEFAULT_ROOT_PACKAGES = [
  "mas",
  "mag",
  "rca",
  "oma",
  "obf",
  "med-autocast",
  "opl-flow",
  "mac-media-assets",
];

function sha256Hex(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

function defaultCacheRoot() {
  return path.join(os.homedir(), ".cache", "opl", "android-full-seed");
}

function readDesiredPackagesFromAppRepo(repoRoot) {
  const candidates = [
    process.env.OPL_APP_REPO_ROOT,
    path.resolve(repoRoot, "..", "one-person-lab-app"),
    path.resolve(repoRoot, "../..", "one-person-lab-app"),
  ].filter(Boolean);
  for (const appRoot of candidates) {
    const profilePath = path.join(appRoot, "contracts", "app-product-profile.json");
    if (!fs.existsSync(profilePath)) continue;
    try {
      const parsed = JSON.parse(fs.readFileSync(profilePath, "utf8"));
      const roots = parsed?.official_profile?.desired_root_package_ids;
      const mediaId = parsed?.official_profile?.distribution_forms?.full?.catalog_media_dependency?.package_id;
      if (Array.isArray(roots) && roots.length > 0) {
        return [...new Set([...roots, ...(mediaId ? [mediaId] : ["mac-media-assets"])])];
      }
    } catch {
      // Fall back to default official package list.
    }
  }
  return [...DEFAULT_ROOT_PACKAGES];
}

async function fetchWithFallback(urls, options = {}) {
  let lastError;
  for (const url of urls) {
    try {
      const res = await fetch(url, {
        ...options,
        signal: options.signal ?? AbortSignal.timeout(120_000),
      });
      if (res.ok) return res;
      lastError = new Error(`HTTP ${res.status} fetching ${url}`);
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError ?? new Error("All download sources failed");
}

async function resolveOciToken(mirrorOrigin, repoPath) {
  const tokenRes = await fetchWithFallback([
    `${mirrorOrigin}/ghcr/token?service=ghcr.io&scope=${encodeURIComponent(`repository:${repoPath}:pull`)}`,
    `https://ghcr.io/token?service=ghcr.io&scope=${encodeURIComponent(`repository:${repoPath}:pull`)}`,
  ], { signal: AbortSignal.timeout(20_000) });
  const json = await tokenRes.json();
  const token = json.token || json.access_token;
  if (!token) throw new Error(`Empty OCI token for ${repoPath}`);
  return token;
}

export async function stageAndroidFullSeed({
  destinationDir,
  repoRoot = path.resolve(import.meta.dirname, "../.."),
  cacheDir = process.env.OPL_ANDROID_FULL_SEED_CACHE_DIR || defaultCacheRoot(),
  mirrorOrigin = (process.env.OPL_MIRROR_BASE_URL || "https://dl.medopl.com").replace(/\/+$/, ""),
  packages = readDesiredPackagesFromAppRepo(repoRoot),
  forceRefresh = false,
} = {}) {
  const targetSeedDir = path.join(destinationDir, "opl", "catalog-seed");
  const cacheSeedDir = path.join(cacheDir, "opl", "catalog-seed");
  fs.mkdirSync(path.join(cacheSeedDir, "packages", "payloads"), { recursive: true });
  fs.mkdirSync(path.join(cacheSeedDir, "archives"), { recursive: true });

  const catalogRes = await fetchWithFallback([
    `${mirrorOrigin}/catalog/catalog-index.json`,
    "https://raw.githubusercontent.com/gaofeng21cn/opl-catalog/main/catalog-index.json",
  ], { signal: AbortSignal.timeout(30_000) });
  const catalogBuffer = Buffer.from(await catalogRes.arrayBuffer());
  const catalogIndex = JSON.parse(catalogBuffer.toString("utf8"));
  if (catalogIndex?.schema_version !== "opl_software_catalog_index.v1" || !Array.isArray(catalogIndex.packages)) {
    throw new Error("Invalid catalog-index.json schema while staging Android Full seed");
  }
  fs.writeFileSync(path.join(cacheSeedDir, "catalog-index.json"), catalogBuffer);

  const byId = new Map(catalogIndex.packages.map((entry) => [entry.package_id, entry]));
  for (const packageId of packages) {
    const entry = byId.get(packageId);
    const release = entry?.manifest?.v2_release;
    if (!entry || entry.visibility !== "public" || !release?.version || !release?.payload_manifest_ref || !release?.payload_sha256) {
      throw new Error(`Missing valid public v2_release for official package '${packageId}'`);
    }
    const payloadPath = path.join(cacheSeedDir, "packages", release.payload_manifest_ref);
    let payloadBuffer = !forceRefresh && fs.existsSync(payloadPath) ? fs.readFileSync(payloadPath) : null;
    if (!payloadBuffer || `sha256:${sha256Hex(payloadBuffer)}` !== release.payload_sha256) {
      const payloadRes = await fetchWithFallback([
        `${mirrorOrigin}/catalog/packages/${release.payload_manifest_ref}`,
        `https://raw.githubusercontent.com/gaofeng21cn/opl-catalog/main/packages/${release.payload_manifest_ref}`,
      ], { signal: AbortSignal.timeout(30_000) });
      payloadBuffer = Buffer.from(await payloadRes.arrayBuffer());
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
    const archivePath = path.join(cacheSeedDir, "archives", `${packageId}-${release.version}.tar.gz`);
    const existingOk = !forceRefresh && fs.existsSync(archivePath)
      && `sha256:${sha256Hex(fs.readFileSync(archivePath))}` === expectedArchiveSha;
    if (!existingOk) {
      const repoPath = `gaofeng21cn/one-person-lab-packages/${packageId}`;
      const token = await resolveOciToken(mirrorOrigin, repoPath);
      const manifestRes = await fetchWithFallback([
        `${mirrorOrigin}/ghcr/v2/${repoPath}/manifests/${release.version}`,
        `https://ghcr.io/v2/${repoPath}/manifests/${release.version}`,
      ], {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.v2+json",
        },
        signal: AbortSignal.timeout(30_000),
      });
      const manifest = await manifestRes.json();
      const layer = (manifest.layers ?? []).find((item) => item.digest === expectedArchiveSha)
        ?? (manifest.layers ?? []).find((item) => item.mediaType === "application/vnd.onepersonlab.package.source.v2+gzip");
      if (!layer || layer.digest !== expectedArchiveSha) {
        throw new Error(`OCI manifest layer mismatch for ${packageId}@${release.version}`);
      }
      const blobRes = await fetchWithFallback([
        `${mirrorOrigin}/ghcr/v2/${repoPath}/blobs/${layer.digest}`,
        `https://ghcr.io/v2/${repoPath}/blobs/${layer.digest}`,
      ], {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(180_000),
      });
      const blobBuffer = Buffer.from(await blobRes.arrayBuffer());
      if (`sha256:${sha256Hex(blobBuffer)}` !== expectedArchiveSha) {
        throw new Error(`OCI archive SHA-256 mismatch for ${packageId}@${release.version}`);
      }
      fs.writeFileSync(archivePath, blobBuffer);
    }
  }

  fs.rmSync(targetSeedDir, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(targetSeedDir), { recursive: true });
  fs.cpSync(cacheSeedDir, targetSeedDir, { recursive: true });
  return { seedDir: targetSeedDir, packages };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const destIndex = process.argv.indexOf("--dest");
  const destinationDir = path.resolve(destIndex >= 0 && process.argv[destIndex + 1]
    ? process.argv[destIndex + 1]
    : path.join(os.tmpdir(), "opl-android-full-seed"));
  const result = await stageAndroidFullSeed({ destinationDir });
  console.log(JSON.stringify(result, null, 2));
}
