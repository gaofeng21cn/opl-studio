import assert from "node:assert/strict";
import test from "node:test";
import { requireLinuxArm64Image } from "../../scripts/oci/docker-image-platform.mjs";

test("Android rootfs export accepts Docker's single linux/arm64 image-inspect record", () => {
  const image = { Os: "linux", Architecture: "arm64", Id: "sha256:runtime" };
  assert.equal(requireLinuxArm64Image([image]), image);
});

test("Android rootfs export rejects missing, multiple, and non-ARM64 image-inspect records", () => {
  assert.throws(() => requireLinuxArm64Image([]), /must be linux\/arm64/);
  assert.throws(() => requireLinuxArm64Image([{ Os: "linux", Architecture: "amd64" }]), /must be linux\/arm64/);
  assert.throws(() => requireLinuxArm64Image([
    { Os: "linux", Architecture: "arm64" },
    { Os: "linux", Architecture: "arm64" }
  ]), /must be linux\/arm64/);
});
