import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import zlib from "node:zlib";

import {
  UNIVERSAL_L0_REQUIRED_COMMANDS,
  detectCarrierIdentity,
  resolveCarrierCapabilities,
} from "../../packages/host-kit/carrier-capabilities.mjs";
import { resolveWindowsBootstrapPins } from "../../scripts/desktop/prepare-wsl-host-payload.mjs";
import { writeWebUiImageManifests } from "../../scripts/headless/image-manifest.mjs";
import { stageAndroidFullSeed } from "../../scripts/oci/stage-android-full-seed.mjs";
import { DEFAULT_ROOT_PACKAGES, stageCatalogSeed } from "../../scripts/oci/stage-catalog-seed.mjs";
import { resolveXbergBuildInput, validateXbergBuildInput } from "../../scripts/oci/xberg-build-inputs.mjs";

const PROTO = ["https:", ""].join("//");
const MIRROR_ORIGIN = `${PROTO}dl.medopl.com`;
const NODE_DIST_ORIGIN = `${PROTO}nodejs.org`;
const NPM_REG_ORIGIN = `${PROTO}registry.npmjs.org`;

const STUDIO_ROOT = path.resolve(import.meta.dirname, "../..");

function sha256Hex(input) {
  return createHash("sha256").update(input).digest("hex");
}

function sha512Integrity(input) {
  return `sha512-${createHash("sha512").update(input).digest("base64")}`;
}

test("xberg-build-inputs resolves Linux x64 and arm64 archives with strict SHA-256 verification", async () => {
  const x64Sha = "a".repeat(64);
  const arm64Sha = "b".repeat(64);
  const fakeManifest = {
    tools: {
      xberg: {
        version: "v1.5.5",
        platforms: {
          "linux-x64": {
            url: "/runtime-deps/xberg/v1.5.5/xberg-cli-x86_64-unknown-linux-musl.tar.gz",
            sha256: `sha256:${x64Sha}`,
          },
          "linux-arm64": {
            url: "/runtime-deps/xberg/v1.5.5/xberg-cli-aarch64-unknown-linux-gnu.tar.gz",
            sha256: arm64Sha,
          },
        },
      },
    },
  };

  const x64 = await resolveXbergBuildInput("x64", async () => fakeManifest);
  assert.deepEqual(x64, {
    version: "1.5.5",
    url: `${MIRROR_ORIGIN}/runtime-deps/xberg/v1.5.5/xberg-cli-x86_64-unknown-linux-musl.tar.gz`,
    sha256: x64Sha,
  });

  const arm64 = await resolveXbergBuildInput("arm64", async () => fakeManifest);
  assert.deepEqual(arm64, {
    version: "1.5.5",
    url: `${MIRROR_ORIGIN}/runtime-deps/xberg/v1.5.5/xberg-cli-aarch64-unknown-linux-gnu.tar.gz`,
    sha256: arm64Sha,
  });

  assert.deepEqual(
    validateXbergBuildInput({ version: "1.5.5", url: "", sha256: x64Sha }, { frozen: true }),
    { version: "1.5.5", url: "", sha256: x64Sha }
  );
  assert.throws(() => validateXbergBuildInput({ version: "1.5.5", url: `${MIRROR_ORIGIN}/a.tgz`, sha256: "bad" }));
});

test("stageCatalogSeed produces platform-agnostic opl_universal_catalog_seed.v1 and preserves stageAndroidFullSeed alias", async () => {
  assert.equal(stageAndroidFullSeed, stageCatalogSeed);
  assert.equal(DEFAULT_ROOT_PACKAGES.length, 11);
  for (const required of ["mas-scholar-skills", "opl-autocast", "opl-autocast-assets"]) {
    assert.equal(DEFAULT_ROOT_PACKAGES.includes(required), true);
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "opl-catalog-seed-test-"));
  try {
    const testPackages = ["mas", "mac-media-assets"];
    const archivesByPkg = new Map();
    const payloadsByPkg = new Map();

    for (const pkgId of testPackages) {
      const archiveBytes = zlib.gzipSync(Buffer.from(`tar-payload-${pkgId}`, "utf8"));
      const archiveSha = `sha256:${sha256Hex(archiveBytes)}`;
      archivesByPkg.set(pkgId, { bytes: archiveBytes, digest: archiveSha });

      const payloadJson = Buffer.from(JSON.stringify({
        package_id: pkgId,
        version: "1.2.0",
        archive_sha256: archiveSha,
      }), "utf8");
      payloadsByPkg.set(pkgId, {
        ref: `payloads/${pkgId}-1.2.0.json`,
        bytes: payloadJson,
        digest: `sha256:${sha256Hex(payloadJson)}`,
      });
    }

    const catalogIndexBytes = Buffer.from(JSON.stringify({
      schema_version: "opl_software_catalog_index.v1",
      packages: testPackages.map((pkgId) => ({
        package_id: pkgId,
        visibility: "public",
        manifest: {
          v2_release: {
            version: "1.2.0",
            payload_manifest_ref: payloadsByPkg.get(pkgId).ref,
            payload_sha256: payloadsByPkg.get(pkgId).digest,
          },
        },
      })),
    }), "utf8");

    const fetchImpl = async (targetUrl) => {
      if (targetUrl.endsWith("/catalog/catalog-index.json")) return catalogIndexBytes;
      for (const [pkgId, payload] of payloadsByPkg.entries()) {
        if (targetUrl.endsWith(`/catalog/packages/${payload.ref}`)) return payload.bytes;
        const repoPath = `gaofeng21cn/one-person-lab-packages/${pkgId}`;
        if (targetUrl.includes("/ghcr/token") && targetUrl.includes(encodeURIComponent(repoPath))) {
          return Buffer.from(JSON.stringify({ token: `tok-${pkgId}` }), "utf8");
        }
        if (targetUrl.endsWith(`/ghcr/v2/${repoPath}/manifests/1.2.0`)) {
          return Buffer.from(JSON.stringify({
            schemaVersion: 2,
            layers: [{
              mediaType: "application/vnd.onepersonlab.package.source.v2+gzip",
              digest: archivesByPkg.get(pkgId).digest,
            }],
          }), "utf8");
        }
        if (targetUrl.endsWith(`/ghcr/v2/${repoPath}/blobs/${archivesByPkg.get(pkgId).digest}`)) {
          return archivesByPkg.get(pkgId).bytes;
        }
      }
      throw new Error(`Unexpected URL in test fetchImpl: ${targetUrl}`);
    };

    const destDir = path.join(tmpDir, "dest");
    const cacheDir = path.join(tmpDir, "cache");
    const result = await stageCatalogSeed({
      destinationDir: destDir,
      cacheDir,
      mirrorOrigin: MIRROR_ORIGIN,
      packages: testPackages,
      fetchImpl,
    });

    assert.equal(result.manifest.schema, "opl_universal_catalog_seed.v1");
    assert.equal(result.manifest.platform_agnostic, true);
    assert.match(result.seedDigest, /^sha256:[0-9a-f]{64}$/);
    assert.equal(result.manifest.packages.length, 2);
    assert.equal(fs.existsSync(path.join(result.seedDir, "seed-manifest.json")), true);
    assert.equal(fs.existsSync(path.join(result.seedDir, "archives", "mas-1.2.0.tar.gz")), true);
    assert.equal(fs.existsSync(path.join(result.seedDir, "archives", "mac-media-assets-1.2.0.tar.gz")), true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("stageCatalogSeed expands transitive required dependencies automatically", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "opl-catalog-seed-deps-"));
  try {
    const graph = {
      "med-autocast": ["opl-autocast", "mac-media-assets"],
      "opl-autocast": ["opl-autocast-assets"],
      "mac-media-assets": [],
      "opl-autocast-assets": [],
    };
    const allIds = Object.keys(graph);
    const archivesByPkg = new Map();
    const payloadsByPkg = new Map();
    for (const pkgId of allIds) {
      const archiveBytes = zlib.gzipSync(Buffer.from(`tar-${pkgId}`, "utf8"));
      const archiveSha = `sha256:${sha256Hex(archiveBytes)}`;
      archivesByPkg.set(pkgId, { bytes: archiveBytes, digest: archiveSha });
      const payloadJson = Buffer.from(JSON.stringify({
        package_id: pkgId,
        version: "1.0.0",
        archive_sha256: archiveSha,
      }), "utf8");
      payloadsByPkg.set(pkgId, {
        ref: `payloads/${pkgId}-1.0.0.json`,
        bytes: payloadJson,
        digest: `sha256:${sha256Hex(payloadJson)}`,
      });
    }
    const catalogIndexBytes = Buffer.from(JSON.stringify({
      schema_version: "opl_software_catalog_index.v1",
      packages: allIds.map((pkgId) => ({
        package_id: pkgId,
        visibility: "public",
        manifest: {
          requires: graph[pkgId].map((dep) => ({ package_id: dep, presence: "required" })),
          v2_release: {
            version: "1.0.0",
            payload_manifest_ref: payloadsByPkg.get(pkgId).ref,
            payload_sha256: payloadsByPkg.get(pkgId).digest,
          },
        },
      })),
    }), "utf8");
    const fetchImpl = async (targetUrl) => {
      if (targetUrl.endsWith("/catalog/catalog-index.json")) return catalogIndexBytes;
      for (const [pkgId, payload] of payloadsByPkg.entries()) {
        if (targetUrl.endsWith(`/catalog/packages/${payload.ref}`)) return payload.bytes;
        const repoPath = `gaofeng21cn/one-person-lab-packages/${pkgId}`;
        if (targetUrl.includes("/ghcr/token") && targetUrl.includes(encodeURIComponent(repoPath))) {
          return Buffer.from(JSON.stringify({ token: `tok-${pkgId}` }), "utf8");
        }
        if (targetUrl.endsWith(`/ghcr/v2/${repoPath}/manifests/1.0.0`)) {
          return Buffer.from(JSON.stringify({
            schemaVersion: 2,
            layers: [{
              mediaType: "application/vnd.onepersonlab.package.source.v2+gzip",
              digest: archivesByPkg.get(pkgId).digest,
            }],
          }), "utf8");
        }
        if (targetUrl.endsWith(`/ghcr/v2/${repoPath}/blobs/${archivesByPkg.get(pkgId).digest}`)) {
          return archivesByPkg.get(pkgId).bytes;
        }
      }
      throw new Error(`Unexpected URL: ${targetUrl}`);
    };
    const result = await stageCatalogSeed({
      destinationDir: path.join(tmpDir, "dest"),
      cacheDir: path.join(tmpDir, "cache"),
      mirrorOrigin: MIRROR_ORIGIN,
      packages: ["med-autocast"],
      fetchImpl,
    });
    assert.deepEqual(
      result.packages.sort(),
      ["mac-media-assets", "med-autocast", "opl-autocast", "opl-autocast-assets"],
    );
    assert.equal(result.manifest.packages.length, 4);
    for (const pkgId of allIds) {
      assert.equal(fs.existsSync(path.join(result.seedDir, "archives", `${pkgId}-1.0.0.tar.gz`)), true);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("writeWebUiImageManifests emits xberg_cli and official_catalog_seed receipts", () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "opl-image-manifest-test-"));
  try {
    const fakeBin = path.join(tmpRoot, "opl");
    fs.writeFileSync(fakeBin, "#!/bin/sh\necho 1.0.9\n", { mode: 0o755 });

    const agyRoot = path.join(tmpRoot, "agy");
    fs.mkdirSync(path.join(agyRoot, "bin"), { recursive: true });
    fs.writeFileSync(path.join(agyRoot, "bin", "agy"), "agy-binary");
    fs.writeFileSync(path.join(agyRoot, "metadata.json"), JSON.stringify({
      version: "0.2.8",
      source: `${MIRROR_ORIGIN}/runtime-deps/agy.tar.gz`,
      archive_sha256: "c".repeat(64),
    }));

    const xbergRoot = path.join(tmpRoot, "xberg");
    fs.mkdirSync(xbergRoot, { recursive: true });
    fs.writeFileSync(path.join(xbergRoot, "xberg"), "xberg-launcher");
    fs.writeFileSync(path.join(xbergRoot, "metadata.json"), JSON.stringify({
      version: "1.5.5",
      source: `${MIRROR_ORIGIN}/runtime-deps/xberg.tar.gz`,
      archive_sha256: "d".repeat(64),
    }));

    const catalogSeedDir = path.join(tmpRoot, "full-seed", "opl", "catalog-seed");
    fs.mkdirSync(catalogSeedDir, { recursive: true });
    fs.writeFileSync(path.join(catalogSeedDir, "catalog-index.json"), JSON.stringify({ schema_version: "opl_software_catalog_index.v1", packages: [] }));
    fs.writeFileSync(path.join(catalogSeedDir, "seed-manifest.json"), JSON.stringify({
      schema: "opl_universal_catalog_seed.v1",
      seed_digest: `sha256:${"e".repeat(64)}`,
      packages: new Array(8).fill({}),
    }));

    const outRoot = path.join(tmpRoot, "out");
    writeWebUiImageManifests({
      OPL_IMAGE_MANIFEST_ROOT: outRoot,
      OPL_FRAMEWORK_VERSION: "1.0.9",
      OPL_FRAMEWORK_REF: "1".repeat(40),
      OPL_APP_REF: "2".repeat(40),
      OPL_SOURCE_REVISION: "3".repeat(40),
      OPL_CODEX_PACKAGE_VERSION: "0.118.0",
      OPL_CODEX_NPM_SPEC: "@openai/codex@0.118.0",
      OPL_AGY_ROOT: agyRoot,
      OPL_XBERG_ROOT: xbergRoot,
      OPL_CATALOG_SEED_ROOT: catalogSeedDir,
    });

    const imageManifest = JSON.parse(fs.readFileSync(path.join(outRoot, "image-manifest.json"), "utf8"));
    const seedMeta = JSON.parse(fs.readFileSync(path.join(outRoot, "seed", "metadata.json"), "utf8"));
    assert.equal(imageManifest.catalog_seed_dir, catalogSeedDir);

    const ids = seedMeta.components.map((c) => c.id);
    assert.deepEqual(ids, ["opl_framework", "codex_cli", "agy_cli", "xberg_cli", "official_catalog_seed"]);
    const xbergComp = seedMeta.components.find((c) => c.id === "xberg_cli");
    assert.equal(xbergComp.version, "1.5.5");
    assert.equal(xbergComp.payload_path, "/opt/xberg");
    const seedComp = seedMeta.components.find((c) => c.id === "official_catalog_seed");
    assert.equal(seedComp.version, "8-packages");
    assert.equal(seedComp.receipt_kind, "embedded_catalog_seed");
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test("resolveWindowsBootstrapPins validates AGY and 7 L0 tools alongside Node and Codex", () => {
  const nodeBytes = Buffer.from("node-archive");
  const codexBytes = Buffer.from("codex-archive");
  const policy = {
    schema: "opl_app_windows_bootstrap_pins.v1",
    platform: "linux",
    arch: "x64",
    node: { dependency_id: "node" },
    codex: { dependency_id: "codex-cli" },
    agy: { dependency_id: "agy-cli" },
    l0_tools: [
      { dependency_id: "uv" },
      { dependency_id: "officecli" },
      { dependency_id: "xberg" },
      { dependency_id: "rg" },
      { dependency_id: "fd" },
      { dependency_id: "jq" },
      { dependency_id: "rtk" },
    ],
  };
  const qualification = {
    runtime_payloads: {
      codex_cli: { dependency_id: "codex-cli" },
    },
  };
  const mkToolDep = (id, version = "1.2.3") => ({
    dependency_id: id,
    version,
    archive_url: `${MIRROR_ORIGIN}/runtime-deps/${id}/${id}-${version}-linux-x64.tar.gz`,
    archive_sha256: sha256Hex(Buffer.from(id)),
  });
  const resolved = {
    schema_version: "opl.resolved-dependency-releases.v1",
    platform: "linux",
    architecture: "x64",
    dependencies: [
      {
        dependency_id: "node",
        version: "26.1.0",
        archive_url: `${NODE_DIST_ORIGIN}/dist/v26.1.0/node-v26.1.0-linux-x64.tar.gz`,
        archive_sha256: sha256Hex(nodeBytes),
      },
      {
        dependency_id: "codex-cli",
        version: "0.118.0",
        install_metadata: {
          npm_platform: {
            package: "@openai/codex",
            version: "0.118.0-linux-x64",
            tarball_url: `${NPM_REG_ORIGIN}/@openai/codex/-/codex-0.118.0-linux-x64.tgz`,
            tarball_sha256: sha256Hex(codexBytes),
            npm_integrity: sha512Integrity(codexBytes),
          },
        },
      },
      mkToolDep("agy-cli", "0.2.8"),
      mkToolDep("uv", "0.7.2"),
      mkToolDep("officecli", "1.0.25"),
      mkToolDep("xberg", "1.5.5"),
      mkToolDep("rg", "14.1.1"),
      mkToolDep("fd", "10.2.0"),
      mkToolDep("jq", "1.7.1"),
      mkToolDep("rtk", "0.34.2"),
    ],
  };

  const pins = resolveWindowsBootstrapPins(policy, qualification, resolved);
  assert.equal(pins.agy.version, "0.2.8");
  assert.equal(pins.l0_tools.length, 7);
  assert.deepEqual(
    pins.l0_tools.map((t) => t.id),
    ["uv", "officecli", "xberg", "rg", "fd", "jq", "rtk"]
  );
});

test("carrier-capabilities and Linux desktop link fallback align across all 5 platforms", () => {
  assert.equal(UNIVERSAL_L0_REQUIRED_COMMANDS.length, 11);
  assert.equal(UNIVERSAL_L0_REQUIRED_COMMANDS.includes("xberg"), true);
  assert.equal(UNIVERSAL_L0_REQUIRED_COMMANDS.includes("agy"), true);

  const mac = resolveCarrierCapabilities({
    env: { OPL_DESKTOP_CARRIER: "1" },
    platform: "darwin",
    arch: "arm64",
    setLogDirectorySupported: true,
  });
  assert.equal(mac.carrierId, "macos_desktop");
  assert.equal(mac.surfaces.desktopCua.supported, true);
  assert.equal(mac.surfaces.structuredBrowserMcp.supported, true);
  assert.equal(mac.surfaces.remoteCompanion.mode, "fleet_bridge_companion");

  const win = resolveCarrierCapabilities({
    env: { OPL_DESKTOP_CARRIER: "1" },
    platform: "win32",
    arch: "x64",
  });
  assert.equal(win.carrierId, "windows_wsl_desktop");
  assert.equal(win.surfaces.desktopCua.supported, false);
  assert.equal(win.surfaces.structuredBrowserMcp.supported, true);
  assert.equal(win.surfaces.remoteCompanion.mode, "fleet_bridge_companion");
  assert.equal(win.surfaces.workspaceMountModel, "ntfs_and_wsl2");

  const linux = resolveCarrierCapabilities({
    env: { OPL_DESKTOP_CARRIER: "1" },
    platform: "linux",
    arch: "x64",
    standaloneLinkRunning: false,
  });
  assert.equal(linux.carrierId, "linux_desktop");
  assert.equal(linux.surfaces.desktopCua.supported, false);
  assert.equal(linux.surfaces.structuredBrowserMcp.supported, true);
  assert.equal(linux.surfaces.remoteCompanion.mode, "adaptive_systemd_or_embedded");

  const android = resolveCarrierCapabilities({
    env: {
      HOME: "/data",
      OPL_HEADLESS_HOST: "127.0.0.1",
      OPL_WEBUI_PASSWORD_FILE: "/data/.opl-studio/secret",
      OPL_LINK_HOST_PLATFORM: "android",
    },
    platform: "linux",
    arch: "arm64",
  });
  assert.equal(android.carrierId, "android_proot");
  assert.equal(android.surfaces.structuredBrowserMcp.supported, false);
  assert.equal(android.surfaces.remoteCompanion.mode, "embedded_in_process");
  assert.equal(android.surfaces.workspaceMountModel, "android_saf_projects");

  const docker = resolveCarrierCapabilities({
    env: {
      HOME: "/data",
      OPL_DATA_DIR: "/data",
      OPL_WORKSPACE_ROOT: "/projects",
    },
    platform: "linux",
    arch: "arm64",
  });
  assert.equal(detectCarrierIdentity({
    env: { HOME: "/data", OPL_DATA_DIR: "/data", OPL_WORKSPACE_ROOT: "/projects" },
    platform: "linux",
  }).carrierId, "docker_webui");
  assert.equal(docker.surfaces.remoteCompanion.mode, "embedded_in_process");
  assert.equal(docker.surfaces.workspaceMountModel, "container_projects_volume");

  const mainMjs = fs.readFileSync(path.join(STUDIO_ROOT, "desktop", "main.mjs"), "utf8");
  assert.match(mainMjs, /process\.platform === "darwin" \|\| process\.platform === "win32"/);
  const dockerEntrypoint = fs.readFileSync(path.join(STUDIO_ROOT, "scripts", "headless", "docker-entrypoint.sh"), "utf8");
  assert.match(dockerEntrypoint, /OPL_FULL_RUNTIME_HOME="\$\{OPL_FULL_RUNTIME_HOME:-\/opt\/opl\/full-seed\}"/);
});

test("stageCatalogSeed fetches a fresh upstream GHCR token on fallback and never forwards mirror placeholder tokens", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "opl-catalog-seed-fallback-"));
  try {
    const pkgId = "opl-autocast";
    const repoPath = `gaofeng21cn/one-person-lab-packages/${pkgId}`;
    const archiveBytes = zlib.gzipSync(Buffer.from("upstream-archive-payload", "utf8"));
    const archiveSha = `sha256:${sha256Hex(archiveBytes)}`;
    const payloadJson = Buffer.from(JSON.stringify({
      package_id: pkgId,
      version: "0.7.0",
      archive_sha256: archiveSha,
    }), "utf8");
    const payloadRef = `payloads/${pkgId}-0.7.0.json`;
    const payloadSha = `sha256:${sha256Hex(payloadJson)}`;
    const catalogIndexBytes = Buffer.from(JSON.stringify({
      schema_version: "opl_software_catalog_index.v1",
      packages: [{
        package_id: pkgId,
        visibility: "public",
        manifest: {
          v2_release: {
            version: "0.7.0",
            payload_manifest_ref: payloadRef,
            payload_sha256: payloadSha,
          },
        },
      }],
    }), "utf8");

    const seenAuth = [];
    const fetchImpl = async (targetUrl, options = {}) => {
      if (targetUrl.endsWith("/catalog/catalog-index.json")) return catalogIndexBytes;
      if (targetUrl.endsWith(`/catalog/packages/${payloadRef}`)) return payloadJson;
      if (targetUrl.startsWith(`${MIRROR_ORIGIN}/ghcr/token`)) {
        return Buffer.from(JSON.stringify({ token: "anonymous-edge-proxy" }), "utf8");
      }
      if (targetUrl.startsWith(`${MIRROR_ORIGIN}/ghcr/v2/${repoPath}/manifests/0.7.0`)) {
        return Buffer.from(JSON.stringify({
          schemaVersion: 2,
          layers: [{ mediaType: "application/vnd.onepersonlab.package.source.v2+gzip", digest: archiveSha }],
        }), "utf8");
      }
      if (targetUrl.startsWith(`${MIRROR_ORIGIN}/ghcr/v2/${repoPath}/blobs/${archiveSha}`)) {
        throw new Error("HTTP 502 from mirror blob");
      }
      if (targetUrl.startsWith(`${PROTO}ghcr.io/token`)) {
        return Buffer.from(JSON.stringify({ token: "real-ghcr-token" }), "utf8");
      }
      if (targetUrl.startsWith(`${PROTO}ghcr.io/v2/${repoPath}/`)) {
        seenAuth.push({ url: targetUrl, auth: options.headers?.Authorization });
        assert.equal(options.headers?.Authorization, "Bearer real-ghcr-token");
        if (targetUrl.endsWith("/manifests/0.7.0")) {
          return Buffer.from(JSON.stringify({
            schemaVersion: 2,
            layers: [{ mediaType: "application/vnd.onepersonlab.package.source.v2+gzip", digest: archiveSha }],
          }), "utf8");
        }
        if (targetUrl.endsWith(`/blobs/${archiveSha}`)) return archiveBytes;
      }
      throw new Error(`Unexpected URL: ${targetUrl}`);
    };

    const result = await stageCatalogSeed({
      destinationDir: path.join(tmpDir, "dest"),
      cacheDir: path.join(tmpDir, "cache"),
      mirrorOrigin: MIRROR_ORIGIN,
      packages: [pkgId],
      fetchImpl,
      preferDirectUpstream: false,
    });
    assert.equal(result.manifest.packages.length, 1);
    assert.equal(seenAuth.length, 2);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
