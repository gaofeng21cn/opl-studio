import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const root = path.resolve(fileURLToPath(new URL("..", import.meta.url)));

export const requiredDeliverySurfaceKeys = [
  "project_progress",
  "files_results",
  "agents_capabilities",
  "runtime_contributions",
  "artifact_preview_tabs",
  "export_action"
];

function sourceFiles(relativeDirectory) {
  const directory = path.join(root, relativeDirectory);
  if (!fs.existsSync(directory)) return [];
  const files = [];
  const visit = (current) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const fullPath = path.join(current, entry.name);
      if (entry.isDirectory()) visit(fullPath);
      else if (entry.isFile() && /\.(?:[cm]?[jt]sx?)$/.test(entry.name)) files.push(path.relative(root, fullPath));
    }
  };
  visit(directory);
  return files.sort();
}
export const slotHostSourcePaths = sourceFiles("plugins/core/opl-studio-client/src/client/composition");
export const rendererSourcePaths = [
  ...sourceFiles("plugins/core/opl-studio-client/src/client"),
  ...sourceFiles("packages/dsh-adapters/workspace-preview")
];

export function read(relativePath) {
  return fs.readFileSync(path.join(root, relativePath), "utf8");
}

export function readJson(relativePath) {
  return JSON.parse(read(relativePath));
}

function sourceCollection(paths) {
  const files = [...new Set(paths)];
  return Object.freeze({
    paths: files,
    includes(marker) {
      return files.some((relativePath) => read(relativePath).includes(marker));
    }
  });
}

export function readSlotHostSource() {
  return slotHostSourcePaths.map(read).join("\n");
}

export function readSourceMarkerTarget(relativePath) {
  return relativePath.endsWith("/composition/dshSlotHost.tsx") ? readSlotHostSource() : read(relativePath);
}

export function readSettingsSource() {
  const settings = fs.readdirSync(path.join(root, "plugins/core/opl-studio-client/src/client/workbench/settings"), { recursive: true })
    .filter(file => file.endsWith(".tsx"))
    .map(file => `plugins/core/opl-studio-client/src/client/workbench/settings/${file}`);
  return sourceCollection(["plugins/core/opl-studio-client/src/client/workbench/SettingsPanel.tsx", ...settings]);
}

export function readRendererSource() {
  return sourceCollection(rendererSourcePaths);
}

export function assert(condition, message) {
  if (!condition) throw new Error(message);
}

export function validateNonLiveDeliveryEvidence(evidence) {
  assert(evidence.non_live_delivery_surface, "missing non_live_delivery_surface");
  for (const key of requiredDeliverySurfaceKeys) {
    const surface = evidence.non_live_delivery_surface[key];
    assert(surface, `missing non-live UI evidence ${key}`);
    assert(surface.capability && evidence.capabilities.includes(surface.capability), `missing capability for ${key}`);
    assert(surface.status_field, `missing status field for ${key}`);
    assert(Array.isArray(surface.renderer_testids) && surface.renderer_testids.length > 0, `missing renderer testids for ${key}`);
    assert(Array.isArray(surface.layout_markers) && surface.layout_markers.length > 0, `missing layout markers for ${key}`);
    assert(surface.live_evidence === false, `${key} must remain non-live evidence`);
  }

  const ossPolicy = evidence.reused_oss_module_policy;
  assert(ossPolicy, "missing reused_oss_module_policy");
  assert(
    ossPolicy.policy === "pinned_deepseek_harness_application_host_and_gui_source_reuse_other_gui_sources_reference_only",
    "reused OSS policy must bind the pinned DeepSeek Harness Application Host and GUI closure"
  );
  assert(
    ossPolicy.deepseek_harness_selected_source_reused === true
      && ossPolicy.other_external_source_copied === false,
    "reused OSS policy must distinguish approved DSH reuse from other external GUI sources"
  );
  assert(ossPolicy.application_host_runtime_adopted === true, "reused OSS policy must adopt the DSH Application Host runtime");
  assert(ossPolicy.dsh_product_runtime_authority_adopted === false, "reused OSS policy must not adopt DSH product runtime authority");
  assert(ossPolicy.user_visible_protocol_copy === false, "reused OSS policy must not copy protocol UI");
}

export function deliverySurfaceTestIds(evidence) {
  return [...new Set(requiredDeliverySurfaceKeys.flatMap((key) => evidence.non_live_delivery_surface[key].renderer_testids))];
}

export function deliverySurfaceMarkers(evidence) {
  return [...new Set(requiredDeliverySurfaceKeys.flatMap((key) => evidence.non_live_delivery_surface[key].layout_markers))];
}

export function deliverySurfaceStatuses(evidence) {
  return Object.fromEntries(
    requiredDeliverySurfaceKeys.map((key) => [evidence.non_live_delivery_surface[key].status_field, "passed"])
  );
}

export function assertRendererTestIds(source, testIds, context = "renderer") {
  for (const testId of testIds) {
    assert(source.includes(`data-testid="${testId}"`), `missing ${context} test id ${testId}`);
  }
}

export function assertSourceMarkers(source, markers, context = "source") {
  for (const marker of markers) {
    assert(source.includes(marker), `missing ${context} marker ${marker}`);
  }
}
