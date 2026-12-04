import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import YAML from "yaml";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const smokePath = path.join(repositoryRoot, "scripts", "smoke-desktop-live.mjs");
const builderPath = path.join(repositoryRoot, "electron-builder.yml");
const buildReleasePath = path.join(repositoryRoot, "scripts", "desktop", "build-release.mjs");
const previewSmokePath = path.join(repositoryRoot, "scripts", "desktop", "preview-smoke.mjs");
const nsisMultiUserTemplatePath = path.join(
  repositoryRoot,
  "node_modules",
  "app-builder-lib",
  "templates",
  "nsis",
  "multiUser.nsh"
);
const linuxAfterRemovePath = path.join(repositoryRoot, "scripts", "desktop", "linux-after-remove.sh");

test("desktop live smoke prioritizes an explicitly installed executable", () => {
  const missingExecutable = path.join(os.tmpdir(), "opl-installed-smoke-missing", "One Person Lab Preview.exe");
  const result = spawnSync(process.execPath, [smokePath], {
    cwd: repositoryRoot,
    encoding: "utf8",
    env: {
      ...process.env,
      OPL_DESKTOP_EXECUTABLE: missingExecutable,
      OPL_DESKTOP_APP_PATH: path.dirname(missingExecutable)
    }
  });

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, new RegExp(`missing packaged executable: ${missingExecutable.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
});

test("Windows per-user installer bounds the UserProgramFiles copy", async () => {
  const template = await readFile(nsisMultiUserTemplatePath, "utf8");
  assert.match(template, /FOLDERID_UserProgramFiles/);
  assert.match(template, /lstrcpynW\(w \.r0, p r2, i \$\{NSIS_MAX_STRLEN\}\)/);
});

test("Linux supports only the DEB native carrier", async () => {
  const builder = YAML.parse(await readFile(builderPath, "utf8"));
  assert.deepEqual(builder.linux.target, ["deb"]);
  assert.equal(builder.appImage, undefined);
});

test("Linux DEB removal unregisters the installed alternative target", async () => {
  const builder = YAML.parse(await readFile(builderPath, "utf8"));
  const afterRemove = await readFile(linuxAfterRemovePath, "utf8");

  assert.equal(builder.deb.afterRemove, "scripts/desktop/linux-after-remove.sh");
  assert.match(afterRemove, /update-alternatives --remove/);
  assert.match(afterRemove, /\/opt\/One Person Lab Preview\/one-person-lab-preview/);
  assert.doesNotMatch(afterRemove, /--remove[^\n]+\/usr\/bin\/one-person-lab-preview/);
});

test("desktop live smoke waits for forced process cleanup before installer removal", async () => {
  const smoke = await readFile(smokePath, "utf8");
  assert.match(smoke, /await waitFor\([\s\S]+forced desktop process exit/);
  assert.match(smoke, /await waitFor\([\s\S]+forced App Server cleanup/);
});

test("desktop release builders retain native package and lifecycle inputs", async () => {
  const [builderSource, release, previewSmoke] = await Promise.all([
    readFile(builderPath, "utf8"),
    readFile(buildReleasePath, "utf8"),
    readFile(previewSmokePath, "utf8")
  ]);
  const builder = YAML.parse(builderSource);
  assert.deepEqual(builder.mac.target, ["dmg", "zip"]);
  assert.deepEqual(builder.win.target, ["nsis", "zip"]);
  assert.deepEqual(builder.linux.target, ["deb"]);
  assert.match(release, /'--publish', 'never'/);
  assert.match(release, /finalizeStableMetadata/);
  assert.match(release, /electron-builder\.stable\.yml/);
  assert.match(previewSmoke, /surface_kind/);
  assert.match(previewSmoke, /runtimeProfiles/);
});
