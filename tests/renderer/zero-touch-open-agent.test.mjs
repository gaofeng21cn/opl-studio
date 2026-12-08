import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import esbuild from "esbuild";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

const TINY_PNG_DATA_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGMAAQAABQABDQottAAAAABJRU5ErkJggg==";

async function bundleWorkbenchModules() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "opl-studio-open-agent-"));
  const outFile = path.join(tmpDir, "bundle.cjs");
  const entryFile = path.join(tmpDir, "entry.tsx");
  fs.writeFileSync(
    entryFile,
    [
      `import React from "react";`,
      `import { renderToStaticMarkup } from "react-dom/server";`,
      `export { deriveWorkbenchModelFromState } from ${JSON.stringify(
        path.join(repoRoot, "plugins/core/opl-studio-client/src/client/workbench/workbenchModel.ts")
      )};`,
      `import { SoftwareArtwork, inlineSoftwareIconDataUrl } from ${JSON.stringify(
        path.join(repoRoot, "plugins/core/opl-studio-client/src/client/workbench/SoftwareArtwork.tsx")
      )};`,
      `export { inlineSoftwareIconDataUrl };`,
      `export function renderArtworkHtml(props: { identity: string; label: string; iconUrl?: string }) {`,
      `  return renderToStaticMarkup(React.createElement(SoftwareArtwork, props));`,
      `}`,
    ].join("\n")
  );
  await esbuild.build({
    entryPoints: [entryFile],
    outfile: outFile,
    bundle: true,
    format: "cjs",
    platform: "node",
    jsx: "automatic",
    nodePaths: [path.join(repoRoot, "node_modules")],
    loader: { ".png": "dataurl", ".webp": "dataurl" },
    absWorkingDir: repoRoot,
  });
  const mod = await import(pathToFileURL(outFile).href);
  return { mod: mod.default ?? mod, cleanup: () => fs.rmSync(tmpDir, { recursive: true, force: true }) };
}

test("Zero-touch Studio projection: unseen third-party standard agent mounts seat, inline icon, and starter card without Studio code edits", async (t) => {
  const { mod, cleanup } = await bundleWorkbenchModules();
  t.after(cleanup);
  const { deriveWorkbenchModelFromState, renderArtworkHtml, inlineSoftwareIconDataUrl } = mod;

  const unseenAgentId = "synth-legal-auditor";
  const unseenExtId = "synth-legal-citations";
  const starterPrompt = "审查本工作区合同条款风险并输出修订对照表";

  const mockState = {
    app_state: {
      agent_packages: {
        surface_kind: "opl_app_agent_packages_projection",
        directory: {
          entry_count: 2,
          installed_package_count: 2,
          source_catalog_status: "ready",
          entries: [
            {
              package_id: unseenAgentId,
              display_name: "Legal Compliance Auditor",
              display_name_i18n: {
                "zh-CN": "法务合规审计师",
                "en-US": "Legal Compliance Auditor",
              },
              description: "Audit workspace contracts and verify statutory citations.",
              description_i18n: {
                "zh-CN": "对工作区合同条款进行合规审查、引证核验与修订对照。",
                "en-US": "Audit workspace contracts and verify statutory citations.",
              },
              session_routing_summary_i18n: {
                "zh-CN": "合同合规审查与修订对照",
                "en-US": "Contract compliance review and redline comparison",
              },
              default_prompts: [starterPrompt],
              publisher: "ThirdPartyOpenLab",
              installed: true,
              installed_version: "1.0.0",
              activated: true,
              app_enabled: true,
              install_state: "installed",
              catalog_scope: "software",
              catalog_origin: "unknown",
              software_type: "agent",
              package_role: "standard_agent",
              source_kind: "dev_link",
              distribution_channel: "development",
              management_scope: "opl_packages",
              presence: { present: true, callable: true },
              dependency_readiness: { status: "ready", missing_package_ids: [] },
              icon_ref: "./assets/icon.png",
              icon_data_url: TINY_PNG_DATA_URL,
              readiness: { status: "installed", launch_allowed: true, operational_ready: true },
              codex_visible: true,
              codex_surface_state: "synced",
              capability_metadata: {
                required_skill_ids: ["legal-audit"],
                optional_skill_refs: [],
              },
              home_shortcuts: [
                {
                  shortcut_id: "open-legal-audit",
                  label_i18n: { "zh-CN": "法务合规审计师", "en-US": "Legal Compliance Auditor" },
                  default_visible: true,
                  user_configurable: true,
                  sort_order: 0,
                  route: {
                    route_kind: "agent_package_shortcut",
                    executor: "codex_cli",
                    codex_visible_entry: "synth-legal-auditor:legal-audit",
                  },
                },
              ],
              available_actions: [],
            },
            {
              package_id: unseenExtId,
              display_name: "Legal Citations Extension",
              display_name_i18n: {
                "zh-CN": "法规引证扩展包",
                "en-US": "Legal Citations Extension",
              },
              description: "Reusable statutory citation lookup skill.",
              installed: true,
              installed_version: "1.0.0",
              activated: true,
              app_enabled: true,
              install_state: "installed",
              catalog_scope: "dependency",
              catalog_origin: "unknown",
              software_type: "extension",
              package_role: "extension",
              source_kind: "dev_link",
              management_scope: "opl_packages",
              presence: { present: true, callable: true },
              dependency_readiness: { status: "ready", missing_package_ids: [] },
              readiness: { status: "installed" },
              codex_surface_state: "synced",
              home_shortcuts: [],
              available_actions: [],
            },
          ],
        },
        status_index: {
          installed_package_count: 2,
          packages: {},
        },
      },
    },
  };

  const model = deriveWorkbenchModelFromState(mockState);
  const auditor = model.packageLifecycle.find((item) => item.packageId === unseenAgentId);
  const citationDep = model.packageLifecycle.find((item) => item.packageId === unseenExtId);

  assert.ok(auditor, "unseen standard agent must project into packageLifecycle");
  assert.equal(auditor.roleGroup, "agent");
  assert.equal(auditor.managementScope, "opl_packages");
  assert.equal(auditor.official, false);
  assert.equal(auditor.readiness.selectable, true);
  assert.equal(auditor.readiness.launchAllowed, true);
  assert.equal(auditor.iconUrl, TINY_PNG_DATA_URL);
  assert.deepEqual(auditor.defaultPrompts, [starterPrompt]);

  assert.ok(citationDep, "unseen companion extension must project into packageLifecycle");
  assert.equal(citationDep.catalogScope, "dependency");
  assert.equal(citationDep.roleGroup, "supporting");

  const dynamicStarter = model.starters.find((s) => s.id === unseenAgentId);
  assert.ok(dynamicStarter, "dynamic starter card must be synthesized automatically");
  assert.equal(dynamicStarter.title, "Legal Compliance Auditor");
  assert.equal(dynamicStarter.purpose, unseenAgentId);
  assert.equal(dynamicStarter.fields[0]?.value, starterPrompt);

  assert.equal(inlineSoftwareIconDataUrl(TINY_PNG_DATA_URL), TINY_PNG_DATA_URL);
  assert.equal(inlineSoftwareIconDataUrl("data:image/svg+xml;base64,PHN2Zz4="), undefined);

  const html = renderArtworkHtml({
    identity: unseenAgentId,
    label: "法务合规审计师",
    iconUrl: auditor.iconUrl,
  });
  assert.match(html, /data-artwork-source="package-inline"/);
  assert.ok(html.includes(TINY_PNG_DATA_URL));
});
