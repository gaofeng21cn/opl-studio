#!/usr/bin/env node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ANDROID_RUNTIME_SIGNATURE_NAMESPACE = "opl-studio-android-runtime-v1";
export const ANDROID_RUNTIME_SIGNER_PRINCIPAL = "opl-android-runtime-signer";
export const PINNED_ANDROID_RUNTIME_PUBLIC_KEY =
  "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIJmVHoVORamPHEt9wkflSyh5aY9N3SAvbQ1vPdjrMU8/";

function canonicalizeSshSignatureArmor(rawText) {
  const normalized = String(rawText).replace(/\r\n/g, "\n").trim();
  const prefix = "-----BEGIN SSH SIGNATURE-----\n";
  const suffix = "\n-----END SSH SIGNATURE-----";
  if (!normalized.startsWith(prefix) || !normalized.endsWith(suffix)) {
    throw new Error("Generated OpenSSH signature has unexpected armor framing");
  }
  return `${normalized}\n`;
}

export function verifyAndroidRuntimeSignature({
  manifestPath,
  signaturePath = `${manifestPath}.sig`,
  allowedPublicKey = PINNED_ANDROID_RUNTIME_PUBLIC_KEY,
  namespace = ANDROID_RUNTIME_SIGNATURE_NAMESPACE,
  principal = ANDROID_RUNTIME_SIGNER_PRINCIPAL
} = {}) {
  const resolvedManifest = path.resolve(manifestPath);
  const resolvedSig = path.resolve(signaturePath);
  if (!fs.existsSync(resolvedManifest)) {
    throw new Error(`Manifest not found: ${resolvedManifest}`);
  }
  if (!fs.existsSync(resolvedSig)) {
    throw new Error(`Signature not found: ${resolvedSig}`);
  }
  const armored = fs.readFileSync(resolvedSig, "utf8");
  if (!armored.startsWith("-----BEGIN SSH SIGNATURE-----\n") || !armored.endsWith("\n-----END SSH SIGNATURE-----\n")) {
    throw new Error("Signature file does not match canonical LF OpenSSH armor required by AndroidRuntimeArtifactVerifier");
  }
  const staging = fs.mkdtempSync(path.join(os.tmpdir(), "opl-android-sig-verify-"));
  try {
    const allowedSignersPath = path.join(staging, "allowed_signers");
    fs.writeFileSync(
      allowedSignersPath,
      `${principal} namespaces="${namespace}" ${allowedPublicKey.trim()}\n`,
      { mode: 0o600 }
    );
    const manifestBytes = fs.readFileSync(resolvedManifest);
    execFileSync(
      "ssh-keygen",
      [
        "-Y",
        "verify",
        "-f",
        allowedSignersPath,
        "-I",
        principal,
        "-n",
        namespace,
        "-s",
        resolvedSig
      ],
      { input: manifestBytes, stdio: ["pipe", "pipe", "pipe"] }
    );
    return {
      verified: true,
      manifestPath: resolvedManifest,
      signaturePath: resolvedSig,
      namespace,
      publicKey: allowedPublicKey.trim()
    };
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}

export function signAndVerifyAndroidRuntimeManifest({
  manifestPath,
  signaturePath = `${manifestPath}.sig`,
  privateKeyPem,
  privateKeyPath,
  allowedPublicKey = PINNED_ANDROID_RUNTIME_PUBLIC_KEY,
  namespace = ANDROID_RUNTIME_SIGNATURE_NAMESPACE,
  principal = ANDROID_RUNTIME_SIGNER_PRINCIPAL
} = {}) {
  const resolvedManifest = path.resolve(manifestPath);
  const resolvedSig = path.resolve(signaturePath);
  if (!fs.existsSync(resolvedManifest)) {
    throw new Error(`Android runtime manifest does not exist: ${resolvedManifest}`);
  }
  if (!privateKeyPem && !privateKeyPath) {
    throw new Error("Either privateKeyPem or privateKeyPath is required to sign Android runtime manifest");
  }

  const staging = fs.mkdtempSync(path.join(os.tmpdir(), "opl-android-sig-sign-"));
  try {
    const keyFile = privateKeyPath
      ? path.resolve(privateKeyPath)
      : path.join(staging, "id_ed25519");
    if (!privateKeyPath) {
      const normalizedPem = `${String(privateKeyPem).replace(/\r\n/g, "\n").trim()}\n`;
      fs.writeFileSync(keyFile, normalizedPem, { mode: 0o600 });
    }
    const manifestCopy = path.join(staging, path.basename(resolvedManifest));
    fs.copyFileSync(resolvedManifest, manifestCopy);

    execFileSync(
      "ssh-keygen",
      ["-Y", "sign", "-f", keyFile, "-n", namespace, manifestCopy],
      { stdio: ["ignore", "pipe", "pipe"] }
    );
    const rawSig = fs.readFileSync(`${manifestCopy}.sig`, "utf8");
    const canonicalSig = canonicalizeSshSignatureArmor(rawSig);
    fs.writeFileSync(resolvedSig, canonicalSig, { mode: 0o644 });

    return verifyAndroidRuntimeSignature({
      manifestPath: resolvedManifest,
      signaturePath: resolvedSig,
      allowedPublicKey,
      namespace,
      principal
    });
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}

function cliOption(argv, name, fallback = "") {
  const idx = argv.indexOf(name);
  if (idx === -1) return fallback;
  const val = argv[idx + 1];
  if (!val || val.startsWith("--")) throw new Error(`${name} requires a value`);
  return val;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const argv = process.argv.slice(2);
  const manifestPath = cliOption(argv, "--manifest");
  if (!manifestPath) {
    throw new Error("Usage: sign-android-runtime.mjs --manifest <file.json> [--signature <file.json.sig>] [--key-file <path>] [--verify-only]");
  }
  const signaturePath = cliOption(argv, "--signature", `${manifestPath}.sig`);
  const publicKey = cliOption(argv, "--public-key", PINNED_ANDROID_RUNTIME_PUBLIC_KEY);
  const verifyOnly = argv.includes("--verify-only");

  const outcome = verifyOnly
    ? verifyAndroidRuntimeSignature({ manifestPath, signaturePath, allowedPublicKey: publicKey })
    : signAndVerifyAndroidRuntimeManifest({
        manifestPath,
        signaturePath,
        privateKeyPath: cliOption(argv, "--key-file", "") || undefined,
        privateKeyPem: process.env.OPL_ANDROID_RUNTIME_SIGNING_KEY || undefined,
        allowedPublicKey: publicKey
      });
  process.stdout.write(`${JSON.stringify(outcome, null, 2)}\n`);
}
