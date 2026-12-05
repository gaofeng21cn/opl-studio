import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  SETTINGS_DESTINATIONS_MATRIX,
  UI_SURFACE_DOMAINS,
  UI_WALKTHROUGH_SCHEMA,
  auditVisibleDomSnapshot,
  renderUiAtlasHtml,
  runAllPagesWalkthrough
} from "./ui-all-pages-walkthrough.mjs";
import {
  compareOplUpdaterVersions,
  createDesktopUpdater,
  decodeDisplayVersionFromMachineVersion,
  isPreV1CalendarEpochVersion,
  resolveOplBlockMapUrls
} from "../../desktop/updater.mjs";

const LOOPBACK_ORIGIN = ["http", "://", "127.0.0.1:8793"].join("");

test("auditVisibleDomSnapshot passes clean UI and rejects raw token leaks, occluded controls, and overflow", () => {
  const clean = auditVisibleDomSnapshot({
    rootMounted: true,
    rootChildCount: 2,
    innerWidth: 1280,
    innerHeight: 800,
    scrollWidth: 1280,
    visibleText: "概览 · 设置总览 · 稳定版（默认） · 先行版（Canary）",
    interactiveControls: [
      { tag: "button", testId: "track-stable", accessibleLabel: "稳定版", disabled: false, width: 120, height: 36, occluded: false }
    ],
    runtimeErrors: []
  });
  assert.equal(clean.passed, true);
  assert.equal(clean.violations.length, 0);

  const defective = auditVisibleDomSnapshot({
    rootMounted: true,
    rootChildCount: 1,
    innerWidth: 1024,
    innerHeight: 768,
    scrollWidth: 1180,
    visibleText: "当前权限 :danger-full-access 模型 __auto 状态 undefined",
    interactiveControls: [
      { tag: "button", testId: "dead-btn", accessibleLabel: "", disabled: false, width: 80, height: 32, occluded: true }
    ],
    runtimeErrors: ["TypeError: Cannot read properties of null"]
  });
  assert.equal(defective.passed, false);
  const codes = new Set(defective.violations.map((v) => v.code));
  assert.ok(codes.has("viewport_horizontal_overflow"));
  assert.ok(codes.has("raw_permission_enum"));
  assert.ok(codes.has("raw_auto_model_token"));
  assert.ok(codes.has("raw_undefined_token"));
  assert.ok(codes.has("unlabeled_control"));
  assert.ok(codes.has("occluded_dead_control"));
  assert.ok(codes.has("renderer_runtime_error"));
});

test("runAllPagesWalkthrough visits all 7 mandatory UI domains, writes screenshots, report JSON, and UI Atlas HTML", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "opl-ui-walkthrough-test-"));
  try {
    const fakePng = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
      "base64"
    );

    const report = await runAllPagesWalkthrough({
      outputDir: tmpDir,
      captureScreenshot: async () => fakePng,
      evaluate: async (expr) => {
        if (expr === `localStorage.getItem("opl.studio.settings.v1")`) return null;
        if (expr.includes("rootMounted")) {
          return {
            rootMounted: true,
            rootChildCount: 3,
            innerWidth: 1440,
            innerHeight: 900,
            scrollWidth: 1440,
            visibleText: "One Person Lab · 账户与访问 · 更新与修复",
            interactiveControls: [
              { tag: "button", testId: "nav-btn", accessibleLabel: "概览", disabled: false, width: 140, height: 36, occluded: false }
            ],
            runtimeErrors: []
          };
        }
        return true;
      }
    });

    assert.equal(report.schema, UI_WALKTHROUGH_SCHEMA);
    assert.equal(report.status, "passed");
    assert.equal(report.violationCount, 0);
    assert.equal(Object.keys(report.domains).length, UI_SURFACE_DOMAINS.length);
    for (const domain of UI_SURFACE_DOMAINS) {
      assert.equal(report.domains[domain.id].status, "passed");
      assert.ok(report.domains[domain.id].visitedCount >= 1);
    }
    assert.ok(report.surfaces.length >= SETTINGS_DESTINATIONS_MATRIX.length + 8);
    assert.ok(fs.existsSync(path.join(tmpDir, "ui-walkthrough-report.json")));
    const atlasHtml = fs.readFileSync(path.join(tmpDir, "ui-atlas.html"), "utf8");
    assert.match(atlasHtml, /OPL Studio 7-Surface UI\/UX Qualification Atlas/);
    assert.match(atlasHtml, /PASSED/);

    const rendered = renderUiAtlasHtml(report);
    assert.ok(rendered.includes("UI-07"));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("updater Epoch bridge supports 26.M.D -> 1.0.0 upgrade while blocking real downgrades and preserving SemVer", async () => {
  assert.equal(isPreV1CalendarEpochVersion("26.12.591"), true);
  assert.equal(isPreV1CalendarEpochVersion("1.0.0"), false);
  assert.equal(decodeDisplayVersionFromMachineVersion("1.0.0"), "1.0.0");
  assert.equal(decodeDisplayVersionFromMachineVersion("26.12.591"), "26.12.5");

  assert.ok(compareOplUpdaterVersions("1.0.0", "26.12.591") > 0);
  assert.ok(compareOplUpdaterVersions("26.12.591", "1.0.0") < 0);
  assert.ok(compareOplUpdaterVersions("26.11.100", "26.12.591") < 0);
  assert.ok(compareOplUpdaterVersions("1.0.1", "1.0.0") > 0);
  assert.ok(compareOplUpdaterVersions("1.1.0", "1.0.1") > 0);

  const mockAutoUpdater = {
    allowDowngrade: false,
    autoDownload: true,
    autoInstallOnAppQuit: true,
    setFeedURL() {},
    on() {}
  };
  createDesktopUpdater({
    autoUpdater: mockAutoUpdater,
    isPackaged: true,
    releaseChannel: "stable",
    currentVersion: "26.12.591",
    currentReleaseVersion: "26.12.5",
    currentShellFingerprint: "sha256:" + "a".repeat(64)
  });
  assert.equal(mockAutoUpdater.allowDowngrade, true);
  assert.equal(
    await mockAutoUpdater.isUpdateSupported({
      version: "1.0.0",
      oplShellFingerprint: "sha256:" + "b".repeat(64)
    }),
    true
  );
  assert.equal(
    await mockAutoUpdater.isUpdateSupported({
      version: "26.11.191",
      oplShellFingerprint: "sha256:" + "c".repeat(64)
    }),
    false
  );

  const [oldBm1, newBm1] = resolveOplBlockMapUrls(
    new URL("/app-releases/latest/One-Person-Lab-1.0.0-mac-arm64.zip", LOOPBACK_ORIGIN),
    { oldVersion: "26.12.591", newVersion: "1.0.0", oldReleaseVersion: "26.12.5" }
  );
  assert.match(oldBm1.pathname, /One-Person-Lab-26\.12\.5-mac-arm64\.zip\.blockmap$/);
  assert.match(newBm1.pathname, /One-Person-Lab-1\.0\.0-mac-arm64\.zip\.blockmap$/);

  const [oldBm2, newBm2] = resolveOplBlockMapUrls(
    new URL("/app-releases/latest/One-Person-Lab-1.0.1-mac-arm64.zip", LOOPBACK_ORIGIN),
    { oldVersion: "1.0.0", newVersion: "1.0.1", oldReleaseVersion: "1.0.0" }
  );
  assert.match(oldBm2.pathname, /One-Person-Lab-1\.0\.0-mac-arm64\.zip\.blockmap$/);
  assert.match(newBm2.pathname, /One-Person-Lab-1\.0\.1-mac-arm64\.zip\.blockmap$/);
});
