#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { CdpSession, capturePageScreenshot, waitForPageReady } from "./cdp.mjs";

export const UI_WALKTHROUGH_SCHEMA = "opl_ui_all_pages_walkthrough.v1";

export const SETTINGS_DESTINATIONS_MATRIX = Object.freeze([
  { id: "overview", zh: "概览", en: "Overview", groupZh: "概览", groupEn: "Overview" },
  { id: "account", zh: "账户与访问", en: "Account & Access", groupZh: "账户与模型", groupEn: "Account & Models" },
  { id: "models", zh: "模型与执行", en: "Models & execution", groupZh: "账户与模型", groupEn: "Account & Models" },
  { id: "resources", zh: "资料与连接", en: "Libraries & connections", groupZh: "资料与连接", groupEn: "Libraries & Connections" },
  { id: "workspace", zh: "工作目录", en: "Working Directory", groupZh: "工作区", groupEn: "Workspace" },
  { id: "storage", zh: "数据与存储", en: "Data & Storage", groupZh: "工作区", groupEn: "Workspace" },
  { id: "capabilities", zh: "能力配置", en: "Capability settings", groupZh: "能力与指令", groupEn: "Capabilities & Instructions" },
  { id: "instructions", zh: "指令与上下文", en: "Instructions & Context", groupZh: "能力与指令", groupEn: "Capabilities & Instructions" },
  { id: "services", zh: "服务状态", en: "Service Status", groupZh: "运行与维护", groupEn: "Runtime & Maintenance" },
  { id: "updates", zh: "更新与修复", en: "Updates & Repair", groupZh: "运行与维护", groupEn: "Runtime & Maintenance" },
  { id: "diagnostics", zh: "日志与诊断", en: "Logs & Diagnostics", groupZh: "运行与维护", groupEn: "Runtime & Maintenance" },
  { id: "preferences", zh: "偏好", en: "Preferences", groupZh: "偏好", groupEn: "Preferences" },
  { id: "about", zh: "关于", en: "About", groupZh: "关于", groupEn: "About" }
]);

export const UI_SURFACE_DOMAINS = Object.freeze([
  { id: "UI-01", slug: "welcome_and_account_access", title: "首启欢迎与网关登录卡" },
  { id: "UI-02", slug: "main_workbench_and_model_picker", title: "对话主工作台与模型选择器" },
  { id: "UI-03", slug: "workspace_and_session_tree", title: "左侧项目目录与会话树" },
  { id: "UI-04", slug: "settings_all_destinations", title: "设置中心全部子页遍历" },
  { id: "UI-05", slug: "software_center_and_agents", title: "软件中心与领域能力包页" },
  { id: "UI-06", slug: "updates_channels_and_storage", title: "更新维护、通道切换与存储盘点" },
  { id: "UI-07", slug: "bilingual_and_dual_theme_matrix", title: "亮暗色双主题与中英双语矩阵" }
]);

const FORBIDDEN_RAW_TOKEN_PATTERNS = [
  { code: "raw_permission_enum", regex: /:(?:danger-full-access|workspace|read-only)\b/ },
  { code: "raw_auto_model_token", regex: /\b__auto\b/ },
  { code: "raw_object_stringification", regex: /\[object Object\]/ },
  { code: "raw_nan_value", regex: /(?:^|[\s:(])NaN(?:$|[\s),.])/ },
  { code: "raw_undefined_token", regex: /(?:^|[\s:(])undefined(?:$|[\s),.])/ },
  { code: "raw_schema_identifier", regex: /\bopl_channel_manifest\.v1\b/ }
];

/**
 * Pure audit function over an extracted visible DOM snapshot so unit tests and
 * live Electron CDP runs share identical zero-defect pass/fail rules.
 */
export function auditVisibleDomSnapshot(snapshot) {
  const violations = [];
  if (!snapshot || typeof snapshot !== "object") {
    return {
      passed: false,
      violations: [{ code: "missing_dom_snapshot", detail: "DOM snapshot payload is empty" }]
    };
  }
  if (!snapshot.rootMounted || (snapshot.rootChildCount ?? 0) === 0) {
    violations.push({
      code: "blank_root_render",
      detail: `Root element is empty (mounted=${Boolean(snapshot.rootMounted)}, children=${snapshot.rootChildCount ?? 0})`
    });
  }
  if (
    typeof snapshot.scrollWidth === "number"
    && typeof snapshot.innerWidth === "number"
    && snapshot.innerWidth > 0
    && snapshot.scrollWidth > snapshot.innerWidth + 6
  ) {
    violations.push({
      code: "viewport_horizontal_overflow",
      detail: `Document scrollWidth (${snapshot.scrollWidth}) exceeds viewport innerWidth (${snapshot.innerWidth})`
    });
  }

  const visibleText = typeof snapshot.visibleText === "string" ? snapshot.visibleText : "";
  for (const rule of FORBIDDEN_RAW_TOKEN_PATTERNS) {
    const match = rule.regex.exec(visibleText);
    if (match) {
      violations.push({
        code: rule.code,
        detail: `Leaked internal token in visible UI text: ${JSON.stringify(match[0].trim())}`
      });
    }
  }

  const controls = Array.isArray(snapshot.interactiveControls) ? snapshot.interactiveControls : [];
  for (const ctrl of controls) {
    if (ctrl.disabled) continue;
    if ((ctrl.width ?? 0) <= 0 || (ctrl.height ?? 0) <= 0) {
      violations.push({
        code: "zero_size_control",
        detail: `Control ${ctrl.tag}${ctrl.testId ? `[${ctrl.testId}]` : ""} rendered with ${ctrl.width}x${ctrl.height}`
      });
      continue;
    }
    if (!ctrl.accessibleLabel || !String(ctrl.accessibleLabel).trim()) {
      violations.push({
        code: "unlabeled_control",
        detail: `Interactive ${ctrl.tag}${ctrl.testId ? `[${ctrl.testId}]` : ""} has no visible text, aria-label, or title`
      });
    }
    if (ctrl.occluded === true) {
      violations.push({
        code: "occluded_dead_control",
        detail: `Control "${ctrl.accessibleLabel || ctrl.testId || ctrl.tag}" is occluded at center point`
      });
    }
  }

  const runtimeErrors = Array.isArray(snapshot.runtimeErrors) ? snapshot.runtimeErrors : [];
  for (const err of runtimeErrors) {
    violations.push({
      code: "renderer_runtime_error",
      detail: String(err)
    });
  }

  return {
    passed: violations.length === 0,
    violations
  };
}

function buildDomInspectionExpression() {
  return `(() => {
    const diag = globalThis.__oplWalkthroughDiagnostics ?? { errors: [] };
    const root = document.getElementById("root");
    const visibleTextNodes = [];
    const walker = document.createTreeWalker(document.body || document.documentElement, NodeFilter.SHOW_TEXT);
    const isElementHidden = (el) => {
      let cur = el;
      while (cur && cur.nodeType === 1) {
        if (cur.hasAttribute("hidden") || cur.getAttribute("aria-hidden") === "true") return true;
        const parent = cur.parentElement;
        if (parent?.tagName === "DETAILS" && !parent.hasAttribute("open") && cur.tagName !== "SUMMARY") return true;
        const st = window.getComputedStyle(cur);
        if (st.display === "none" || st.visibility === "hidden" || Number(st.opacity) === 0) return true;
        cur = parent;
      }
      return false;
    };

    let node;
    while ((node = walker.nextNode())) {
      const parent = node.parentElement;
      if (!parent) continue;
      if (parent.closest("script, style, noscript, code, pre")) continue;
      if (isElementHidden(parent)) continue;
      const txt = node.nodeValue?.trim();
      if (txt) visibleTextNodes.push(txt);
    }

    const activeModals = Array.from(
      document.querySelectorAll("[role='dialog'][aria-modal='true'], dialog[open]")
    ).filter((el) => {
      if (isElementHidden(el)) return false;
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    });
    const controlScope = activeModals.length > 0 ? activeModals[activeModals.length - 1] : document;
    const candidates = Array.from(
      controlScope.querySelectorAll("button, [role='button'], [role='tab'], select")
    );
    const interactiveControls = [];
    for (const el of candidates) {
      if (isElementHidden(el)) continue;
      const rect = el.getBoundingClientRect();
      if (rect.bottom < 0 || rect.right < 0 || rect.top > window.innerHeight || rect.left > window.innerWidth) continue;
      let visLeft = Math.max(0, rect.left);
      let visTop = Math.max(0, rect.top);
      let visRight = Math.min(window.innerWidth, rect.right);
      let visBottom = Math.min(window.innerHeight, rect.bottom);
      if (rect.width > 0 && rect.height > 0) {
        let cur = el.parentElement;
        while (cur && cur.nodeType === 1) {
          const st = window.getComputedStyle(cur);
          if (/(hidden|auto|scroll|clip)/.test(st.overflowX + " " + st.overflowY)) {
            const ar = cur.getBoundingClientRect();
            if (st.overflowX !== "visible") {
              visLeft = Math.max(visLeft, ar.left);
              visRight = Math.min(visRight, ar.right);
            }
            if (st.overflowY !== "visible") {
              visTop = Math.max(visTop, ar.top);
              visBottom = Math.min(visBottom, ar.bottom);
            }
          }
          cur = cur.parentElement;
        }
        if (visRight - visLeft < 4 || visBottom - visTop < 4) continue;
      }
      const disabled = Boolean(el.disabled) || el.getAttribute("aria-disabled") === "true";
      const label = (
        el.getAttribute("aria-label")
        || el.getAttribute("title")
        || el.innerText
        || el.textContent
        || (el.querySelector("svg") ? "icon-control" : "")
      ).trim().slice(0, 80);

      let occluded = false;
      if (!disabled && rect.width >= 4 && rect.height >= 4) {
        const cx = Math.min(window.innerWidth - 1, Math.max(1, (visLeft + visRight) / 2));
        const cy = Math.min(window.innerHeight - 1, Math.max(1, (visTop + visBottom) / 2));
        const topEl = document.elementFromPoint(cx, cy);
        if (topEl && !el.contains(topEl) && !topEl.contains(el)) {
          const sameLabel = topEl.closest("label") && topEl.closest("label").contains(el);
          if (!sameLabel) occluded = true;
        }
      }
      interactiveControls.push({
        tag: el.tagName.toLowerCase(),
        testId: el.getAttribute("data-testid") || null,
        accessibleLabel: label,
        disabled,
        width: Math.round(rect.width),
        height: Math.round(rect.height),
        occluded
      });
    }

    const errs = Array.isArray(diag.errors) ? diag.errors.splice(0, diag.errors.length) : [];
    return {
      rootMounted: Boolean(root),
      rootChildCount: root ? root.childElementCount : 0,
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
      scrollWidth: document.documentElement.scrollWidth,
      visibleText: visibleTextNodes.join(" \\n ").slice(0, 40000),
      interactiveControls,
      runtimeErrors: errs
    };
  })()`;
}

function escapeHtml(text) {
  return String(text ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export function renderUiAtlasHtml(report) {
  const cards = (report.surfaces ?? []).map((item) => {
    const badgeColor = item.passed ? "#188038" : "#c5221f";
    const badgeText = item.passed ? "PASSED" : `FAILED (${item.violations?.length ?? 0})`;
    const violationList = (item.violations ?? []).length > 0
      ? `<ul>${item.violations.map((v) => `<li><code>${escapeHtml(v.code)}</code>: ${escapeHtml(v.detail)}</li>`).join("")}</ul>`
      : `<p class="clean">0 console errors · 0 dead controls · 0 raw token leaks</p>`;
    const imgTag = item.screenshotRelPath
      ? `<img src="${escapeHtml(item.screenshotRelPath)}" alt="${escapeHtml(item.label)}" loading="lazy" />`
      : "";
    return `<section class="card">
      <header>
        <div><strong>${escapeHtml(item.domainId)}</strong> · ${escapeHtml(item.label)}</div>
        <span class="badge" style="background:${badgeColor}">${escapeHtml(badgeText)}</span>
      </header>
      ${imgTag}
      <div class="meta">${violationList}</div>
    </section>`;
  }).join("\n");

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <title>OPL Studio UI Atlas (${escapeHtml(report.status?.toUpperCase())})</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; margin: 24px; background: #f6f8fa; color: #1f2328; }
    h1 { font-size: 20px; margin: 0 0 8px; }
    .summary { margin-bottom: 20px; font-size: 14px; color: #57606a; }
    .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(420px, 1fr)); gap: 16px; }
    .card { background: #ffffff; border: 1px solid #d0d7de; border-radius: 12px; overflow: hidden; }
    .card header { display: flex; justify-content: space-between; align-items: center; padding: 10px 14px; border-bottom: 1px solid #eaeef2; font-size: 13px; }
    .badge { color: #fff; font-size: 11px; padding: 2px 8px; border-radius: 999px; font-weight: 600; }
    .card img { width: 100%; display: block; border-bottom: 1px solid #eaeef2; }
    .meta { padding: 10px 14px; font-size: 12px; }
    .clean { margin: 0; color: #1a7f37; }
    ul { margin: 4px 0 0; padding-left: 18px; color: #cf222e; }
  </style>
</head>
<body>
  <h1>OPL Studio 7-Surface UI/UX Qualification Atlas</h1>
  <div class="summary">
    Status: <strong>${escapeHtml(report.status)}</strong> · Surfaces Audited: <strong>${report.surfaces?.length ?? 0}</strong> · Total Violations: <strong>${report.violationCount ?? 0}</strong> · Generated: ${escapeHtml(report.generatedAt)}
  </div>
  <div class="grid">${cards}</div>
</body>
</html>
`;
}

export async function runAllPagesWalkthrough({
  evaluate,
  captureScreenshot,
  onExceptionSubscribe,
  outputDir
}) {
  fs.mkdirSync(path.join(outputDir, "screenshots"), { recursive: true });
  const cdpExceptions = [];
  if (typeof onExceptionSubscribe === "function") {
    onExceptionSubscribe((params) => {
      const desc = params?.exceptionDetails?.exception?.description
        || params?.exceptionDetails?.text
        || "Uncaught renderer exception";
      cdpExceptions.push(desc);
    });
  }

  await evaluate(`(() => {
    if (globalThis.__oplWalkthroughDiagnostics) return true;
    const diag = { errors: [] };
    window.addEventListener("error", (ev) => {
      diag.errors.push(ev?.error?.stack || ev?.message || "window.error");
    });
    window.addEventListener("unhandledrejection", (ev) => {
      const reason = ev?.reason?.stack || ev?.reason?.message || String(ev?.reason ?? "unhandledrejection");
      diag.errors.push(reason);
    });
    const origError = console.error.bind(console);
    console.error = (...args) => {
      origError(...args);
      const text = args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" ");
      if (!/ResizeObserver loop/i.test(text)) {
        diag.errors.push(text.slice(0, 400));
      }
    };
    globalThis.__oplWalkthroughDiagnostics = diag;
    return true;
  })()`);

  const originalSettingsRaw = await evaluate(`localStorage.getItem("opl.studio.settings.v1")`);
  const surfaces = [];
  let stepIndex = 0;

  const visitAndAudit = async (domainId, label, navExpression) => {
    stepIndex += 1;
    if (navExpression) {
      await evaluate(navExpression);
    }
    await evaluate(`new Promise((r) => setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(r)), 180))`);
    const snap = await evaluate(buildDomInspectionExpression());
    if (cdpExceptions.length > 0) {
      snap.runtimeErrors = [...(snap.runtimeErrors ?? []), ...cdpExceptions.splice(0, cdpExceptions.length)];
    }
    const audit = auditVisibleDomSnapshot(snap);
    const safeSlug = `${String(stepIndex).padStart(2, "0")}-${domainId.toLowerCase()}-${label.replace(/[^A-Za-z0-9\u4e00-\u9fa5_-]+/g, "_").slice(0, 32)}`;
    let screenshotRelPath = null;
    if (typeof captureScreenshot === "function") {
      const pngBuffer = await captureScreenshot();
      if (pngBuffer && pngBuffer.length > 0) {
        screenshotRelPath = `screenshots/${safeSlug}.png`;
        fs.writeFileSync(path.join(outputDir, screenshotRelPath), pngBuffer);
      }
    }
    surfaces.push({
      domainId,
      label,
      passed: audit.passed,
      violations: audit.violations,
      controlCount: snap.interactiveControls?.length ?? 0,
      screenshotRelPath
    });
  };

  const visibilityGuardSource = `const isHidden = (el) => {
      let cur = el;
      while (cur && cur.nodeType === 1) {
        if (cur.hasAttribute("hidden") || cur.getAttribute("aria-hidden") === "true") return true;
        const parent = cur.parentElement;
        if (parent?.tagName === "DETAILS" && !parent.hasAttribute("open") && cur.tagName !== "SUMMARY") return true;
        const st = window.getComputedStyle(cur);
        if (st.display === "none" || st.visibility === "hidden" || Number(st.opacity) === 0) return true;
        cur = parent;
      }
      return false;
    };`;

  const clickButtonByLabelsExpr = (labels, rootSelector = null) => `(() => {
    const targets = ${JSON.stringify(labels)};
    ${visibilityGuardSource}
    const scope = ${rootSelector ? `document.querySelector(${JSON.stringify(rootSelector)}) || document` : "document"};
    const candidates = [...scope.querySelectorAll("button, [role='button'], [role='tab'], a")].filter((el) => !isHidden(el));
    const readLabels = (el) => ({
      aria: (el.getAttribute("aria-label") || "").trim(),
      txt: (el.innerText || el.textContent || "").trim()
    });
    const exact = candidates.find((el) => {
      const { aria, txt } = readLabels(el);
      return targets.some((t) => aria === t || txt === t);
    });
    const matched = exact || candidates.find((el) => {
      const { txt } = readLabels(el);
      return targets.some((t) => txt.includes(t));
    });
    if (matched) { matched.click(); return true; }
    return false;
  })()`;

  const dismissTransientOverlaysExpr = () => `(async () => {
    ${visibilityGuardSource}
    await new Promise((r) => setTimeout(() => requestAnimationFrame(r), 160));
    const wl = document.querySelector(".sss-wl");
    if (!wl || isHidden(wl)) return false;
    const buttons = [...wl.querySelectorAll("button, [role='button']")].filter((el) => !isHidden(el));
    const btn = buttons.find((el) => ["开始使用", "Get started", "Close", "✕"].includes((el.innerText || "").trim()))
      || buttons.find((el) => el.getAttribute("aria-label") === "Close")
      || buttons[0];
    if (btn) {
      btn.click();
      await new Promise((r) => setTimeout(() => requestAnimationFrame(r), 100));
      return true;
    }
    return false;
  })()`;

  const closeSettingsModalExpr = () => `(async () => {
    ${visibilityGuardSource}
    const panel = document.querySelector("[data-testid='opl-settings-panel']");
    if (!panel) return true;
    const dialogRoot = panel.closest("[role='dialog']") || document;
    const closeBtn = [...dialogRoot.querySelectorAll("button, [role='button']")].find((el) =>
      !isHidden(el) && ["关闭", "Close"].includes((el.getAttribute("aria-label") || el.innerText || "").trim())
    );
    closeBtn?.click();
    await new Promise((r) => setTimeout(() => requestAnimationFrame(r), 100));
    return !document.querySelector("[data-testid='opl-settings-panel']");
  })()`;

  const openSettingsModalExpr = () => `(async () => {
    if (document.querySelector("[data-testid='opl-settings-panel']")) {
      await ${dismissTransientOverlaysExpr()};
      return true;
    }
    ${visibilityGuardSource}
    const candidates = [...document.querySelectorAll("button, [role='button'], [role='tab'], a")].filter((el) => !isHidden(el));
    const readLabels = (el) => ({
      aria: (el.getAttribute("aria-label") || "").trim(),
      txt: (el.innerText || el.textContent || "").trim()
    });
    const clickByTargets = (targets) => {
      const exact = candidates.find((el) => {
        const { aria, txt } = readLabels(el);
        return targets.some((t) => aria === t || txt === t);
      });
      const hit = exact || candidates.find((el) => {
        const { txt } = readLabels(el);
        return targets.some((t) => txt.includes(t));
      });
      if (!hit) return false;
      hit.click();
      return true;
    };
    const opened = clickByTargets(["设置", "Settings"]) || clickByTargets(["运行状态", "Run status"]);
    if (opened) {
      await new Promise((r) => setTimeout(() => requestAnimationFrame(r), 120));
    }
    await ${dismissTransientOverlaysExpr()};
    return Boolean(document.querySelector("[data-testid='opl-settings-panel']"));
  })()`;

  const clickSettingsDestExpr = (dest) => `(async () => {
    ${visibilityGuardSource}
    const dest = ${JSON.stringify(dest)};
    const panel = document.querySelector("[data-testid='opl-settings-panel']");
    const dialogRoot = panel?.closest("[role='dialog']") || document;
    const isVisibleSize = (el) => {
      if (isHidden(el)) return false;
      const rect = el.getBoundingClientRect?.();
      return !rect || (rect.width > 0 && rect.height > 0);
    };
    const readLabels = (el) => ({
      aria: (el.getAttribute("aria-label") || "").trim(),
      txt: (el.innerText || el.textContent || "").trim()
    });
    const clickVisibleIn = (scope, targets, preferOutsidePanel = false) => {
      const raw = [...scope.querySelectorAll("button, [role='button'], [role='tab'], a")].filter(isVisibleSize);
      const list = preferOutsidePanel && panel
        ? [...raw.filter((el) => !panel.contains(el)), ...raw.filter((el) => panel.contains(el))]
        : raw;
      const exact = list.find((el) => {
        const { aria, txt } = readLabels(el);
        return targets.some((t) => aria === t || txt === t);
      });
      const hit = exact || list.find((el) => {
        const { txt } = readLabels(el);
        return targets.some((t) => txt.includes(t));
      });
      if (hit) { hit.click(); return true; }
      return false;
    };
    if (dest.groupZh || dest.groupEn) {
      clickVisibleIn(dialogRoot, [dest.groupZh, dest.groupEn].filter(Boolean), true);
      await new Promise((r) => setTimeout(() => requestAnimationFrame(r), 100));
    }
    if (dest.groupZh !== dest.zh) {
      const tab = dialogRoot.querySelector("#settings-tab-" + dest.id);
      if (tab && isVisibleSize(tab)) {
        tab.click();
        await new Promise((r) => setTimeout(() => requestAnimationFrame(r), 80));
        return true;
      }
      const clicked = clickVisibleIn(panel || dialogRoot, [dest.zh, dest.en].filter(Boolean), false);
      await new Promise((r) => setTimeout(() => requestAnimationFrame(r), 80));
      return clicked;
    }
    return true;
  })()`;

  try {
    // UI-02 & UI-03: Main Workbench, Model Picker & Session Sidebar
    await evaluate(dismissTransientOverlaysExpr());
    await evaluate(closeSettingsModalExpr());
    await visitAndAudit("UI-02", "对话主工作台与输入区", null);
    await visitAndAudit("UI-03", "左侧工作区与会话目录树", null);

    // Open Settings for UI-01 & UI-04
    await evaluate(openSettingsModalExpr());

    // UI-01: Account & Gateway Login Card
    await visitAndAudit(
      "UI-01",
      "账户与网关访问页",
      clickSettingsDestExpr(SETTINGS_DESTINATIONS_MATRIX.find((d) => d.id === "account"))
    );

    // UI-04: Walk all Settings destinations systematically
    for (const dest of SETTINGS_DESTINATIONS_MATRIX) {
      await visitAndAudit("UI-04", `设置-${dest.zh}`, clickSettingsDestExpr(dest));
    }

    // UI-05: Software Center
    await evaluate(closeSettingsModalExpr());
    await visitAndAudit("UI-05", "软件中心与智能体页", clickButtonByLabelsExpr(["软件中心", "Software Center"]));

    // Re-open Settings for UI-06 (Updates & Repair / Data & Storage)
    await evaluate(openSettingsModalExpr());
    await visitAndAudit(
      "UI-06",
      "运行与维护-更新与通道切换",
      clickSettingsDestExpr(SETTINGS_DESTINATIONS_MATRIX.find((d) => d.id === "updates"))
    );
    await visitAndAudit(
      "UI-06",
      "工作区-数据与存储盘点",
      clickSettingsDestExpr(SETTINGS_DESTINATIONS_MATRIX.find((d) => d.id === "storage"))
    );

    // UI-07: Bilingual (zh/en) & Dual-Theme (light/dark) Matrix
    for (const combo of [
      { locale: "zh", theme: "light", name: "中文-浅色" },
      { locale: "zh", theme: "dark", name: "中文-深色" },
      { locale: "en", theme: "light", name: "English-Light" },
      { locale: "en", theme: "dark", name: "English-Dark" }
    ]) {
      await visitAndAudit(
        "UI-07",
        `主题语言矩阵-${combo.name}`,
        `(() => {
          let current = {};
          try { current = JSON.parse(localStorage.getItem("opl.studio.settings.v1") || "{}"); } catch {}
          localStorage.setItem("opl.studio.settings.v1", JSON.stringify({ ...current, locale: ${JSON.stringify(combo.locale)}, theme: ${JSON.stringify(combo.theme)} }));
          window.dispatchEvent(new Event("storage"));
          document.documentElement.dataset.theme = ${JSON.stringify(combo.theme)};
          return true;
        })()`
      );
    }
  } finally {
    await evaluate(`(() => {
      const raw = ${JSON.stringify(originalSettingsRaw)};
      if (raw === null || raw === undefined) localStorage.removeItem("opl.studio.settings.v1");
      else localStorage.setItem("opl.studio.settings.v1", raw);
      window.dispatchEvent(new Event("storage"));
      return true;
    })()`);
  }

  const domainResults = Object.fromEntries(
    UI_SURFACE_DOMAINS.map((d) => {
      const matching = surfaces.filter((s) => s.domainId === d.id);
      const passed = matching.length > 0 && matching.every((s) => s.passed);
      return [d.id, { slug: d.slug, title: d.title, visitedCount: matching.length, status: passed ? "passed" : "failed" }];
    })
  );
  const violationCount = surfaces.reduce((sum, s) => sum + (s.violations?.length ?? 0), 0);
  const allDomainsPassed = Object.values(domainResults).every((d) => d.status === "passed");
  const status = violationCount === 0 && allDomainsPassed ? "passed" : "failed";

  const report = {
    schema: UI_WALKTHROUGH_SCHEMA,
    gate: "ui_all_pages_walkthrough",
    status,
    generatedAt: new Date().toISOString(),
    violationCount,
    domains: domainResults,
    surfaces
  };

  fs.writeFileSync(path.join(outputDir, "ui-walkthrough-report.json"), `${JSON.stringify(report, null, 2)}\n`);
  fs.writeFileSync(path.join(outputDir, "ui-atlas.html"), renderUiAtlasHtml(report));
  return report;
}

async function main() {
  const { values } = parseArgs({
    options: {
      port: { type: "string" },
      "output-dir": { type: "string", default: "artifacts/ui-walkthrough-atlas" },
      "timeout-ms": { type: "string", default: "60000" }
    },
    strict: true
  });
  const port = Number(values.port);
  if (!Number.isInteger(port) || port <= 0) {
    throw new Error("Usage: ui-all-pages-walkthrough.mjs --port <cdp_port> [--output-dir <dir>]");
  }
  const timeoutMs = Number(values["timeout-ms"]) || 60_000;
  const outputDir = path.resolve(values["output-dir"]);

  await waitForPageReady({ port, timeoutMs });
  const session = await CdpSession.connect(port, timeoutMs);
  try {
    const report = await runAllPagesWalkthrough({
      evaluate: (expr) => session.evaluate(expr, timeoutMs),
      captureScreenshot: () => capturePageScreenshot({ port, timeoutMs }),
      onExceptionSubscribe: (listener) => session.onExceptionThrown(listener),
      outputDir
    });
    process.stdout.write(`${JSON.stringify({ status: report.status, violationCount: report.violationCount, outputDir }, null, 2)}\n`);
    if (report.status !== "passed") process.exitCode = 1;
  } finally {
    await session.close();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.stack || error.message : String(error));
    process.exit(1);
  });
}
