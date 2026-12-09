import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  ANDROID_RUNTIME_SIGNATURE_NAMESPACE,
  PINNED_ANDROID_RUNTIME_PUBLIC_KEY,
  signAndVerifyAndroidRuntimeManifest,
  verifyAndroidRuntimeSignature
} from "../../scripts/oci/sign-android-runtime.mjs";

function generateEphemeralEd25519Keypair(dir, name = "test_key") {
  const keyPath = path.join(dir, name);
  execFileSync("ssh-keygen", ["-t", "ed25519", "-N", "", "-C", "opl-test", "-f", keyPath], {
    stdio: "ignore"
  });
  return keyPath;
}

test("pinned Android runtime public key matches AndroidRuntimeArtifactVerifier contract", () => {
  assert.equal(
    PINNED_ANDROID_RUNTIME_PUBLIC_KEY,
    "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIJmVHoVORamPHEt9wkflSyh5aY9N3SAvbQ1vPdjrMU8/"
  );
  assert.equal(ANDROID_RUNTIME_SIGNATURE_NAMESPACE, "opl-studio-android-runtime-v1");
});

test("signAndVerifyAndroidRuntimeManifest signs with canonical LF armor and rejects wrong key or tampered manifest", async (t) => {
  const sandbox = await fs.mkdtemp(path.join(os.tmpdir(), "opl-android-sign-test-"));
  t.after(() => fs.rm(sandbox, { recursive: true, force: true }));

  const keyA = generateEphemeralEd25519Keypair(sandbox, "key_a");
  const pubA = (await fs.readFile(`${keyA}.pub`, "utf8")).trim().split(/\s+/).slice(0, 2).join(" ");
  const pemA = await fs.readFile(keyA, "utf8");

  const keyB = generateEphemeralEd25519Keypair(sandbox, "key_b");
  const pubB = (await fs.readFile(`${keyB}.pub`, "utf8")).trim().split(/\s+/).slice(0, 2).join(" ");

  const manifestPath = path.join(sandbox, "opl-studio-android-0.1.19-linux-arm64.tar.zst.json");
  const sigPath = `${manifestPath}.sig`;
  await fs.writeFile(
    manifestPath,
    `${JSON.stringify({ schema: "opl_studio_android_runtime.v1", studioVersion: "0.1.19" }, null, 2)}\n`,
    "utf8"
  );

  // 1. Valid keypair signs and passes immediate verification
  const signed = signAndVerifyAndroidRuntimeManifest({
    manifestPath,
    signaturePath: sigPath,
    privateKeyPem: pemA,
    allowedPublicKey: pubA
  });
  assert.equal(signed.verified, true);
  const sigText = await fs.readFile(sigPath, "utf8");
  assert.ok(sigText.startsWith("-----BEGIN SSH SIGNATURE-----\n"));
  assert.ok(sigText.endsWith("\n-----END SSH SIGNATURE-----\n"));
  assert.ok(!sigText.includes("\r"));

  // 2. Mismatched public key fails closed
  assert.throws(
    () =>
      verifyAndroidRuntimeSignature({
        manifestPath,
        signaturePath: sigPath,
        allowedPublicKey: pubB
      }),
    /Command failed|verify/i
  );

  // 3. Tampered manifest fails closed
  await fs.writeFile(
    manifestPath,
    `${JSON.stringify({ schema: "opl_studio_android_runtime.v1", studioVersion: "9.9.9" }, null, 2)}\n`,
    "utf8"
  );
  assert.throws(
    () =>
      verifyAndroidRuntimeSignature({
        manifestPath,
        signaturePath: sigPath,
        allowedPublicKey: pubA
      }),
    /Command failed|verify/i
  );
});
