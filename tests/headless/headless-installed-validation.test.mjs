import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

test("package scripts expose the supported headless install surface", async () => {
  const packageJson = JSON.parse(await readFile(path.join(repositoryRoot, "package.json"), "utf8"));
  assert.equal(packageJson.scripts["headless:install"], "node scripts/install-headless.mjs install");
  assert.equal(packageJson.scripts["headless:status"], "node scripts/install-headless.mjs status");
  assert.equal(packageJson.scripts["headless:start"], "node scripts/install-headless.mjs start");
  assert.equal(packageJson.scripts["headless:stop"], "node scripts/install-headless.mjs stop");
  assert.equal(packageJson.scripts["headless:restart"], "node scripts/install-headless.mjs restart");
  assert.equal(packageJson.scripts["headless:update"], "node scripts/install-headless.mjs update");
  assert.equal(packageJson.scripts["headless:rollback"], "node scripts/install-headless.mjs rollback");
  assert.equal(packageJson.scripts["headless:uninstall"], "node scripts/install-headless.mjs uninstall");
});
