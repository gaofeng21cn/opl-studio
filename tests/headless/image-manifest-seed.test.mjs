import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { writeWebUiImageManifests } from "../../scripts/headless/image-manifest.mjs";

test("writeWebUiImageManifests emits complete agy_cli seed metadata satisfying WebUI runtime contract", async () => {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "opl-webui-seed-contract-"));
  try {
    const manifestRoot = path.join(tempDir, "opl");
    const agyRoot = path.join(tempDir, "agy");
    await mkdir(path.join(agyRoot, "bin"), { recursive: true });
    await writeFile(path.join(agyRoot, "bin", "agy"), "agy-binary-payload", "utf8");
    await writeFile(
      path.join(agyRoot, "metadata.json"),
      JSON.stringify({
        version: "1.5.25",
        source: "https://dl.medopl.com/runtime-deps/agy-1.5.25-linux-arm64.tar.gz",
        archive_sha256: "a".repeat(64)
      }),
      "utf8"
    );

    writeWebUiImageManifests({
      OPL_IMAGE_MANIFEST_ROOT: manifestRoot,
      OPL_FRAMEWORK_VERSION: "0.4.1",
      OPL_AGY_ROOT: agyRoot,
      OPL_FRAMEWORK_REF: "2d46857b732e5d25e11f64278133d35a8e863029",
      OPL_APP_REF: "767c0fef09fd2e1dd66997ed92b9ebcab36dd08c",
      OPL_SOURCE_REVISION: "c6cd90c00f90ff152f07093a4afc7fd4354ba5b9",
      OPL_CODEX_NPM_SPEC: "@openai/codex@0.174.0",
      OPL_CODEX_PACKAGE_VERSION: "0.174.0"
    });

    const manifest = JSON.parse(await readFile(path.join(manifestRoot, "image-manifest.json"), "utf8"));
    assert.equal(manifest.seed_dir, "/opt/opl/seed");
    assert.equal(manifest.seed_metadata, "/opt/opl/seed/metadata.json");

    const seed = JSON.parse(await readFile(path.join(manifestRoot, "seed", "metadata.json"), "utf8"));
    const agy = seed.components.find((component) => component.id === "agy_cli");
    assert.ok(agy, "seed metadata must include agy_cli when agy binary is installed");
    for (const field of ["version", "source", "payload_path", "receipt_kind"]) {
      assert.equal(typeof agy[field], "string", `agy_cli.${field} must be a string`);
      assert.ok(agy[field].length > 0, `agy_cli.${field} must be non-empty`);
    }
    assert.equal(agy.version, "1.5.25");
    assert.equal(agy.source, "https://dl.medopl.com/runtime-deps/agy-1.5.25-linux-arm64.tar.gz");
    assert.match(agy.sha256, /^[a-f0-9]{64}$/);
    assert.equal(agy.source_fingerprint, "a".repeat(64));
    assert.ok(typeof agy.size_bytes === "number" && agy.size_bytes > 0);
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});
