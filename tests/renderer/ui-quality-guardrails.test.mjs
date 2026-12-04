import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createMaterialsSpaceService } from "../../plugins/extensions/opl-materials-space/src/materials-service.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const studioRoot = path.resolve(__dirname, "../..");

function collectFiles(rootDir, predicate) {
  if (!existsSync(rootDir)) return [];
  const results = [];
  const stack = [rootDir];
  while (stack.length > 0) {
    const current = stack.pop();
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      if (entry.name === "node_modules" || entry.name === "dist" || entry.name === "lib" || entry.name.startsWith(".")) continue;
      const fullPath = path.join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(fullPath);
      } else if (entry.isFile() && predicate(fullPath, entry.name)) {
        results.push(fullPath);
      }
    }
  }
  return results;
}

test("UI Route Gate: zero retired 'chat' primary views or dead 'agents' settings search destinations", () => {
  const sourceFiles = collectFiles(
    path.join(studioRoot, "plugins"),
    (_full, name) => /\.(?:[cm]?[jt]s|[jt]sx)$/.test(name)
  );
  assert.ok(sourceFiles.length > 30, "expected plugin source files");

  for (const file of sourceFiles) {
    const rel = path.relative(studioRoot, file);
    const code = readFileSync(file, "utf8");
    assert.doesNotMatch(
      code,
      /openPrimaryView\(\s*["']chat["']/,
      `${rel} must use "conversation" instead of retired "chat" primary view`
    );
  }

  const navCode = readFileSync(
    path.join(studioRoot, "plugins/core/opl-studio-client/src/client/workbench/settings/navigation.tsx"),
    "utf8"
  );
  const searchableBlock = navCode.slice(navCode.indexOf("export const searchableSettings"));
  assert.doesNotMatch(
    searchableBlock,
    /destination:\s*["']agents["']/,
    "searchableSettings must not route directly to retired 'agents' settings destination"
  );

  // Every non-identical searchableSettings [zh, en] tuple must place Chinese in index 0
  const tupleMatches = [...searchableBlock.matchAll(/labels:\s*\[\s*"([^"]+)"\s*,\s*"([^"]+)"\s*\]/g)];
  assert.ok(tupleMatches.length >= 15, "expected searchableSettings labels tuples");
  for (const [, zhLabel, enLabel] of tupleMatches) {
    if (zhLabel === enLabel) continue;
    assert.match(
      zhLabel,
      /[\u4e00-\u9fff]/,
      `searchableSettings zh label "${zhLabel}" (paired with "${enLabel}") must contain Chinese characters`
    );
  }
});

test("DSH Visual & Dark-Mode Gate: zero light-lock, global box-sizing resets, pure-white glare, or missing corner-shape: round", () => {
  const foundation = readFileSync(
    path.join(studioRoot, "plugins/core/opl-studio-client/src/client/workbench/codexWorkbenchStyleFoundation.ts"),
    "utf8"
  );
  assert.doesNotMatch(
    foundation,
    /:root\s*\{[^}]*color-scheme:\s*light/,
    "codexWorkbenchStyleFoundation.ts must not lock :root to color-scheme: light"
  );
  assert.doesNotMatch(
    foundation,
    /\*\s*,\s*\*::before\s*,\s*\*::after\s*\{\s*box-sizing:\s*border-box/,
    "codexWorkbenchStyleFoundation.ts must not pollute host DSH layout with global box-sizing reset"
  );

  const adapterCss = readFileSync(
    path.join(studioRoot, "plugins/core/opl-studio-client/src/client/integrations/deepseek-harness/oplAdapter.css"),
    "utf8"
  );
  assert.match(adapterCss, /--dsh-frame-top-clearance/);
  assert.match(adapterCss, /--dsh-frame-leading-clearance/);
  assert.match(adapterCss, /\.opl-studio-dsh-root::before\s*\{[^}]*pointer-events:\s*none/s);

  const mcpAppsCss = readFileSync(
    path.join(studioRoot, "plugins/core/opl-mcp-apps/src/client/mcp-apps.css"),
    "utf8"
  );
  assert.match(mcpAppsCss, /\.opl-mcp-app-expanded\b/, "mcp-apps.css must style .opl-mcp-app-expanded matching McpAppFrame.tsx");

  const styleFiles = collectFiles(
    path.join(studioRoot, "plugins"),
    (_full, name) => /\.css$/.test(name) || /^codexWorkbenchStyle.*\.ts$/.test(name)
  );
  assert.ok(styleFiles.length >= 15, "expected OPL style files");

  for (const file of styleFiles) {
    const rel = path.relative(studioRoot, file);
    const content = readFileSync(file, "utf8");
    assert.doesNotMatch(
      content,
      /background(?:-color)?\s*:\s*(?:#fff(?:fff)?\b|rgba\(\s*255\s*,\s*255\s*,\s*255\s*,\s*0\.9\d*\s*\))/i,
      `${rel} must use DSH theme surface tokens instead of hardcoded white surface backgrounds`
    );

    // Every CSS rule block using pill/circle radii (999px or 50%) must pair with corner-shape: round
    // to prevent DSH's * { corner-shape: superellipse(1.25) } from squaring pills/circles.
    const blocks = content.match(/\{[^{}]*\}/g) ?? [];
    for (const block of blocks) {
      if (/border-radius\s*:\s*(?:999px|50%)\s*;/.test(block)) {
        assert.match(
          block,
          /corner-shape\s*:\s*round\b/,
          `${rel} has a pill/circle border-radius block missing corner-shape: round:\n${block}`
        );
      }
    }
  }
});

test("Interaction & Anti-Pattern G Gate: AGENTS.md stays editable on external edits, dialogs expose Cancel, and elicitations preserve types", () => {
  const instructionsCode = readFileSync(
    path.join(studioRoot, "plugins/core/opl-studio-client/src/client/workbench/settings/instructions.tsx"),
    "utf8"
  );
  assert.doesNotMatch(
    instructionsCode,
    /disabled=\{[^}]*\|\|\s*sourceChanged\b/,
    "AGENTS.md save button must not lock out user edits when sourceChanged is true (Anti-Pattern G)"
  );

  const lifecycleDialogCode = readFileSync(
    path.join(studioRoot, "plugins/core/opl-studio-client/src/client/workbench/threads/ThreadLifecycleConfirmationDialog.tsx"),
    "utf8"
  );
  assert.match(
    lifecycleDialogCode,
    /<button[^>]*disabled=\{busy\}[^>]*onClick=\{onClose\}/,
    "ThreadLifecycleConfirmationDialog must render an explicit Cancel button in footer"
  );

  const serverRequestCode = readFileSync(
    path.join(studioRoot, "plugins/core/opl-studio-client/src/client/workbench/CodexServerRequestPanel.tsx"),
    "utf8"
  );
  assert.match(serverRequestCode, /export function serializeElicitationContent\b/);
  assert.doesNotMatch(
    serverRequestCode,
    /Object\.fromEntries\(Object\.entries\(values\)\.map\(\(\[k,\s*v\]\)\s*=>\s*\[k,\s*String\(v\)\]\)\)/,
    "CodexServerRequestPanel must preserve boolean/number schema types instead of stringifying all fields"
  );

  const appCode = readFileSync(
    path.join(studioRoot, "plugins/core/opl-studio-client/src/client/workbench/App.tsx"),
    "utf8"
  );
  assert.doesNotMatch(
    appCode,
    /finalMessage\s*\|\|\s*formatReceipt\(reply\)/,
    "App.tsx must never dump raw formatReceipt(reply) JSON into assistant chat bubbles on tool-only turns"
  );
});

test("User-Facing Copy Gate: scrubbed internal engineering jargons do not regress into primary UI", () => {
  const bannedCopyChecks = [
    ["plugins/core/opl-studio-client/src/client/composition/slotHost/navigationSlots.tsx", /正在读取 Codex 会话/],
    ["plugins/core/opl-studio-client/src/client/workbench/appCopy.ts", /Codex 正在处理|refs-only|App\/root/],
    ["plugins/core/opl-studio-client/src/client/workbench/ComposerAccessory.tsx", /从 Preview 保留的其他草稿/],
    ["plugins/core/opl-studio-client/src/client/workbench/MemoryRefsPanel.tsx", /读取 Owner 记忆引用|当前 Framework 未提供记忆引用/],
    ["plugins/core/opl-studio-client/src/client/workbench/FeatureStatusPanel.tsx", /owner action/],
    ["plugins/core/opl-studio-client/src/client/composition/computerUseSettingsSlot.tsx", /cua_run_code|自动允许（allow）|弹出确认（elicit）/],
    ["plugins/core/opl-mcp-apps/src/client/McpAppWorkspace.tsx", /当前会话没有可用的 MiniApp/],
    ["plugins/extensions/opl-superagent/src/client/plugin.tsx", /DSH 工作台需要在顶层页面/]
  ];

  for (const [relPath, pattern] of bannedCopyChecks) {
    const content = readFileSync(path.join(studioRoot, relPath), "utf8");
    assert.doesNotMatch(content, pattern, `${relPath} regressed banned engineering jargon ${pattern}`);
  }
});

test("MaterialsSpaceService falls back to active workspace directory when project_catalog has no standard agent projects", async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "opl-materials-fallback-"));
  try {
    await fs.mkdir(path.join(tempRoot, "reports"), { recursive: true });
    await fs.writeFile(path.join(tempRoot, "README.md"), "# Active Workspace\nReady for inspection.", "utf8");
    await fs.writeFile(path.join(tempRoot, "reports/summary.md"), "# Summary\nDeliverable output.", "utf8");

    const service = createMaterialsSpaceService({
      readAppState: async () => ({
        app_state: {
          settings_control_center: {
            app_settings_read_model: {
              workspace: {
                selected_path: tempRoot
              }
            }
          },
          operator: {
            workbench: {
              work_item_projection_v2: {
                agent_catalog: [],
                project_catalog: [],
                items: []
              }
            }
          }
        }
      })
    });

    const catalog = await service.listSpaces({ refresh: true });
    assert.equal(catalog.projects.length, 1);
    assert.equal(catalog.projects[0].projectId, "workspace:selected");
    assert.equal(catalog.projects[0].agentId, "workspace");
    assert.equal(catalog.projects[0].exists, true);

    const scan = await service.scanDeliverables({ projectId: "workspace:selected" });
    const relPaths = scan.entries.map((entry) => entry.relativePath).sort();
    assert.deepEqual(relPaths, ["README.md", "reports/summary.md"]);
  } finally {
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
});
