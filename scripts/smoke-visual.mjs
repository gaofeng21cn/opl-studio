import {
  assert,
  assertRendererTestIds,
  assertSourceMarkers,
  deliverySurfaceMarkers,
  deliverySurfaceTestIds,
  read,
  readJson,
  readRendererSource,
  readSourceMarkerTarget,
  rendererSourcePaths,
  validateNonLiveDeliveryEvidence
} from "./opl-studio-gates.mjs";

const app = read("plugins/core/opl-studio-client/src/client/workbench/App.tsx");
const rendererSource = readRendererSource();
const model = read("plugins/core/opl-studio-client/src/client/workbench/workbenchModel.ts");
const desktopBuild = read("scripts/build-desktop.mjs");
const desktopMain = read("desktop/main.mjs");
const desktopPreload = read("desktop/preload.cjs");
const rendererEntry = read("src/main.tsx");
const rendererShell = read("src/renderer-shell.html");
const evidence = readJson("src/candidateContractEvidence.json");

function assertFunctionalMvpVisualMarkers(evidence) {
  const requirements = evidence.source_marker_requirements;
  assert(requirements, "missing source_marker_requirements");
  for (const group of Object.keys(requirements)) {
    for (const requirement of requirements[group] ?? []) {
      const source = readSourceMarkerTarget(requirement.file);
      for (const marker of requirement.contains) {
        assert(source.includes(marker), `missing ${group} marker ${marker} in ${requirement.file}`);
      }
    }
  }
}

validateNonLiveDeliveryEvidence(evidence);
assertFunctionalMvpVisualMarkers(evidence);
assertRendererTestIds(rendererSource, deliverySurfaceTestIds(evidence), "visual source");
assertSourceMarkers(rendererSource, deliverySurfaceMarkers(evidence), "visual layout");
for (const marker of [
  "opl-artifact-preview-card",
  "opl-action-receipt-summary",
  "opl-settings-panel",
  "opl-composer-run-state"
]) {
  assert(rendererSource.includes(marker), `missing polished MVP visual marker ${marker}`);
}
for (const marker of ["buildRenderer", "dist", "desktop", "index.html", "renderer.js"]) {
  assert(desktopBuild.includes(marker), `missing desktop renderer convergence marker ${marker}`);
}
for (const marker of ["Boolean(window.oplStudio)", "installWebTransport", 'document.getElementById("root")']) {
  assert(rendererEntry.includes(marker), `missing shared renderer entry marker ${marker}`);
}
assert(desktopMain.includes("createLocalNodeHost") && desktopMain.includes('ipcMain.handle("opl:invoke"'), "desktop host must adapt the shared host core through IPC");
assert(desktopPreload.includes('contextBridge.exposeInMainWorld("oplStudio"'), "desktop preload must expose the shared bridge ABI");
for (const marker of ['<div id="root"></div>']) {
  assert(rendererShell.includes(marker), `missing renderer shell marker ${marker}`);
}
assert(!rendererShell.includes("branding/opl-app-logo.png"), "renderer shell must keep product identity text-only");
console.log(JSON.stringify({
  status: "source_visual_smoke_passed",
  source_visual_gate: true,
  inspected_sources: rendererSourcePaths,
  settings_persistence: "localStorage_candidate_only",
  active_shell_adopted: false,
  release_ready: false,
  live_evidence: false
}, null, 2));
