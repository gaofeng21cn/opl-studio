import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import path from "node:path";
import { capturePageScreenshot, evaluatePageStable, waitForPageReady } from "./cdp.mjs";
import { readPlistKey } from "./plist.mjs";

export const PREVIEW_PRODUCT = Object.freeze({
  productName: "One Person Lab Preview",
  bundleId: "cn.onepersonlab.opl.studio.preview"
});

const DEFAULT_RUNTIME_PROFILES = ["standard", "full"];
const DEFAULT_TIMEOUT_MS = 45_000;

function isRecord(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function invariant(condition, message) {
  if (!condition) throw new Error(message);
}

function normalizeRuntimeProfile(value) {
  if (value === "standard" || value === "fast") return "standard";
  if (value === "full") return "full";
  throw new Error(`unsupported runtime profile: ${value}`);
}

function profileBridgeValue(profile) {
  return profile === "standard" ? "fast" : "full";
}

export function redactSecrets(value, secretValues = []) {
  let text = String(value ?? "");
  for (const secret of secretValues) {
    if (typeof secret === "string" && secret.length > 0) text = text.split(secret).join("[REDACTED]");
  }
  return text;
}

export function sanitizeError(error, secretValues = []) {
  return redactSecrets(error instanceof Error ? error.message : String(error), secretValues);
}

function readSecretValue(value, label) {
  invariant(typeof value === "string" && value.length > 0, `${label} is required`);
  return value;
}

function validateCredentials(value) {
  invariant(isRecord(value), "Gateway credentials file must contain a JSON object");
  const email = typeof value.email === "string" ? value.email.trim() : "";
  const password = typeof value.password === "string" ? value.password : "";
  invariant(email, "Gateway credentials email is required");
  invariant(password, "Gateway credentials password is required");
  return { email, password };
}

function validateTurn(value) {
  if (typeof value === "string") return { prompt: readSecretValue(value, "Codex turn prompt") };
  invariant(isRecord(value), "Codex turn hook file must contain a JSON object");
  const prompt = typeof value.prompt === "string" ? value.prompt.trim() : "";
  invariant(prompt, "Codex turn prompt is required");
  const request = { prompt };
  for (const field of ["cwd", "model", "reasoningEffort"]) {
    if (typeof value[field] === "string" && value[field].trim()) request[field] = value[field].trim();
  }
  if (typeof value.permissions === "string" && value.permissions.trim()) request.permissions = value.permissions.trim();
  return request;
}

export function parseRuntimeProfiles(value) {
  const entries = Array.isArray(value) ? value : String(value ?? "").split(",");
  const profiles = entries
    .map((entry) => String(entry).trim())
    .filter(Boolean)
    .map(normalizeRuntimeProfile);
  return [...new Set(profiles)];
}

export function parsePreviewSmokeArgs(argv, { env = process.env } = {}) {
  const options = {
    carrier: env.OPL_STUDIO_SMOKE_CARRIER?.trim() || "electron_desktop",
    productName: env.OPL_STUDIO_PREVIEW_PRODUCT_NAME?.trim() || PREVIEW_PRODUCT.productName,
    bundleId: env.OPL_STUDIO_PREVIEW_BUNDLE_ID?.trim() || PREVIEW_PRODUCT.bundleId,
    cdpPort: Number(env.OPL_STUDIO_CDP_PORT || "9222"),
    runtimeProfiles: parseRuntimeProfiles(env.OPL_STUDIO_RUNTIME_PROFILES || DEFAULT_RUNTIME_PROFILES),
    gatewayCredentialsFile: env.OPL_STUDIO_GATEWAY_CREDENTIALS_FILE?.trim() || null,
    codexTurnHookFile: env.OPL_STUDIO_CODEX_TURN_HOOK_FILE?.trim() || null,
    codexTurnPrompt: env.OPL_STUDIO_CODEX_TURN_PROMPT || null,
    timeoutMs: Number(env.OPL_STUDIO_SMOKE_TIMEOUT_MS || String(DEFAULT_TIMEOUT_MS)),
    outPath: env.OPL_STUDIO_SMOKE_OUT?.trim() || null,
    screenshotsDir: env.OPL_STUDIO_SCREENSHOTS_DIR?.trim() || null,
    appPath: env.OPL_STUDIO_APP_PATH?.trim() || null,
    requireGatewaySetup: env.OPL_STUDIO_REQUIRE_GATEWAY_SETUP === "1",
    requireCodexTurn: env.OPL_STUDIO_REQUIRE_CODEX_TURN === "1"
  };
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      strict: true,
      allowPositionals: false,
      options: {
        "require-gateway-setup": { type: "boolean" },
        "require-codex-turn": { type: "boolean" },
        carrier: { type: "string" },
        "product-name": { type: "string" },
        "bundle-id": { type: "string" },
        "cdp-port": { type: "string" },
        "runtime-profiles": { type: "string" },
        "gateway-credentials-file": { type: "string" },
        "codex-turn-hook-file": { type: "string" },
        "codex-turn-prompt": { type: "string" },
        "timeout-ms": { type: "string" },
        out: { type: "string" },
        "screenshots-dir": { type: "string" },
        "app-path": { type: "string" }
      }
    });
  } catch (error) {
    const token = error.message.match(/'([^']+)'/)?.[1]?.split(" ")[0] ?? argv[0];
    if (error.code === "ERR_PARSE_ARGS_INVALID_OPTION_VALUE") throw new Error(`missing value for ${token}`);
    throw new Error(`unsupported argument: ${token}`);
  }
  const { values } = parsed;
  if (values["require-gateway-setup"]) options.requireGatewaySetup = true;
  if (values["require-codex-turn"]) options.requireCodexTurn = true;
  const takeValue = (name) => {
    const value = values[name];
    if (value === undefined) return undefined;
    invariant(value, `missing value for --${name}`);
    return value;
  };
  const carrier = takeValue("carrier");
  if (carrier !== undefined) options.carrier = carrier;
  const productName = takeValue("product-name");
  if (productName !== undefined) options.productName = productName;
  const bundleId = takeValue("bundle-id");
  if (bundleId !== undefined) options.bundleId = bundleId;
  const cdpPort = takeValue("cdp-port");
  if (cdpPort !== undefined) options.cdpPort = Number(cdpPort);
  const runtimeProfiles = takeValue("runtime-profiles");
  if (runtimeProfiles !== undefined) options.runtimeProfiles = parseRuntimeProfiles(runtimeProfiles);
  const gatewayCredentialsFile = takeValue("gateway-credentials-file");
  if (gatewayCredentialsFile !== undefined) options.gatewayCredentialsFile = path.resolve(gatewayCredentialsFile);
  const codexTurnHookFile = takeValue("codex-turn-hook-file");
  if (codexTurnHookFile !== undefined) options.codexTurnHookFile = path.resolve(codexTurnHookFile);
  const codexTurnPrompt = takeValue("codex-turn-prompt");
  if (codexTurnPrompt !== undefined) options.codexTurnPrompt = codexTurnPrompt;
  const timeoutMs = takeValue("timeout-ms");
  if (timeoutMs !== undefined) options.timeoutMs = Number(timeoutMs);
  const out = takeValue("out");
  if (out !== undefined) options.outPath = path.resolve(out);
  const screenshotsDir = takeValue("screenshots-dir");
  if (screenshotsDir !== undefined) options.screenshotsDir = path.resolve(screenshotsDir);
  const appPath = takeValue("app-path");
  if (appPath !== undefined) options.appPath = path.resolve(appPath);
  invariant(options.carrier.trim(), "carrier is required");
  invariant(options.productName.trim(), "product name is required");
  invariant(options.bundleId.trim(), "bundle id is required");
  invariant(Number.isInteger(options.cdpPort) && options.cdpPort > 1024, "CDP port must be a valid host port");
  invariant(Number.isFinite(options.timeoutMs) && options.timeoutMs > 0, "smoke timeout must be positive");
  invariant(options.runtimeProfiles.length > 0, "at least one runtime profile is required");
  return options;
}

export async function readGatewayCredentials({ file, env = process.env } = {}) {
  const filePath = file?.trim();
  if (filePath) return validateCredentials(JSON.parse(await readFile(filePath, "utf8")));
  const email = env.OPL_STUDIO_GATEWAY_EMAIL;
  const password = env.OPL_STUDIO_GATEWAY_PASSWORD;
  if (email !== undefined || password !== undefined) return validateCredentials({ email, password });
  return null;
}

export async function readCodexTurnHook({ file, prompt, env = process.env } = {}) {
  const filePath = file?.trim();
  if (filePath) return validateTurn(JSON.parse(await readFile(filePath, "utf8")));
  const value = prompt ?? env.OPL_STUDIO_CODEX_TURN_PROMPT;
  return value ? validateTurn(value) : null;
}

export function projectGatewayState(state) {
  const record = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value);
  const outer = state?.app_state ?? state;
  const root = outer?.app_state ?? outer;
  const gateway = root?.settings_control_center?.app_settings_read_model?.opl_gateway_account;
  if (!record(gateway)) return null;
  const settings = root?.settings_control_center?.app_settings_read_model;
  const policy = settings?.codex_model_policy;
  const coreCodex = root?.core?.codex;
  const modelAccessSource = typeof policy?.model_access_source === "string"
    ? policy.model_access_source
    : typeof coreCodex?.model_access_source === "string"
      ? coreCodex.model_access_source
      : null;
  const actionId = typeof gateway.actions?.use_for_model_access === "string"
    ? gateway.actions.use_for_model_access
    : null;
  const action = Array.isArray(root?.actions)
    ? root.actions.find((candidate) => record(candidate) && candidate.action_id === actionId)
    : null;
  return {
    surfaceKind: gateway.surface_kind ?? null,
    status: gateway.status ?? null,
    connectionMode: gateway.connection_mode ?? null,
    accountCardVisible: gateway.account_card_visible === true,
    accountStatus: gateway.account?.status ?? null,
    managedKeyStatus: gateway.managed_key?.status ?? null,
    freshnessStale: gateway.freshness?.stale === true,
    lastErrorCode: gateway.freshness?.last_error_code ?? null,
    modelAccessSource,
    modelAccessAction: actionId
      ? {
        actionId,
        confirmationRequired: action?.confirmation_required === true,
        dryRunSupported: action?.dry_run_supported === true,
        payloadFields: Array.isArray(action?.payload_fields)
          ? action.payload_fields.filter((field) => typeof field === "string")
          : []
      }
      : null
  };
}

export function sanitizeGatewayProjection(state) {
  return projectGatewayState(state);
}

export function projectGatewayActionReceipt(receipt) {
  const error = receipt?.stderrJson?.error ?? receipt?.stdoutJson?.error;
  const candidate = error?.details?.reason_code ?? error?.code;
  // Preserve only a machine error identifier, never raw output or secrets.
  const errorCode = typeof candidate === "string" && /^[a-z][a-z0-9_]{0,159}$/.test(candidate) ? candidate : null;
  return {
    ok: true, status: receipt?.status ?? null, dryRun: receipt?.dryRun === true,
    confirmationRequired: receipt?.confirmationRequired === true,
    canExecute: receipt?.canExecute === true, exitCode: receipt?.exitCode ?? null, errorCode
  };
}

function readbackSummary(state, secretValues) {
  const readback = state?.readback ?? {};
  const stderr = typeof readback.stderr === "string" ? redactSecrets(readback.stderr.slice(0, 2_000), secretValues) : "";
  return {
    profile: state?.profile ?? null,
    exitCode: readback.exitCode ?? readback.status ?? null,
    timedOut: readback.timedOut === true,
    stderr,
    readbackStderr: stderr
  };
}

export function projectFrameworkReadiness(state, expectedRootPackageIds = []) {
  const outer = state?.app_state ?? state;
  const root = outer?.app_state ?? outer;
  const packages = root?.agent_packages;
  const installed = root?.installed_packages;
  const v2 = Array.isArray(installed);
  const entries = v2 ? installed : packages?.directory?.entries;
  const result = {
    initializeExitCode: state?.readback?.exitCode ?? state?.readback?.status ?? null,
    stateExitCode: state?.readback?.exitCode ?? state?.readback?.status ?? null,
    launchReady: root?.system_initialize?.setup_flow?.ready_to_launch === true
      || state?.readback?.exitCode === 0
      || state?.readback?.status === 0,
    packageDirectoryPresent: Array.isArray(entries),
    packageSource: v2 ? "app.state.get" : packages?.source ?? null,
    packages: Array.isArray(entries)
      ? entries.map((entry) => ({
        id: entry.package_id ?? null,
        present: v2 || entry.installed === true || entry.presence?.present === true,
        installed: v2 ? entry.enabled === true : entry.installed === true || entry.presence?.installed === true,
        role: entry.package_role ?? null
      }))
      : []
  };
  return {
    ...result,
    expectedRootPackageIds,
    missingRootPackageIds: expectedRootPackageIds.filter((id) => !result.packages.some((entry) => entry.id === id && entry.present && entry.installed))
  };
}

export async function openSettingsDialog({ timeoutMs }) {
  const startedAt = Date.now();
  const deadline = startedAt + timeoutMs;
  const attempts = [];
  const dismissals = [];
  const visible = (node) => !!node && node.getClientRects().length > 0 && !node.closest('[hidden], [aria-hidden="true"]');
  let firstRunSeen = false;
  let readySince = null;
  while (true) {
    const now = Date.now();
    const dialog = document.querySelector('[data-shortcut-modal="settings"][role="dialog"]');
    const panel = dialog?.querySelector('[data-testid="opl-settings-panel"]');
    const firstRun = document.querySelector('.opl-first-run');
    const firstRunVisible = visible(firstRun);
    firstRunSeen ||= firstRunVisible;
    const triggers = [...document.querySelectorAll('.opl-settings-slot-root button[aria-haspopup="dialog"]')]
      .filter((node) => ["设置", "Settings"].includes(node.getAttribute('aria-label')));
    const trigger = triggers.find(visible);
    const root = document.getElementById('root');
    const rootInert = !!root && (root.inert || root.hasAttribute('inert'));
    const modals = [...document.querySelectorAll('[role="dialog"][aria-modal="true"]')].filter(visible);
    const observation = {
      trigger: trigger ? { label: trigger.getAttribute('aria-label'), hasPopup: trigger.getAttribute('aria-haspopup'), expanded: trigger.getAttribute('aria-expanded'), disabled: trigger.disabled } : null,
      matchingTriggers: triggers.length,
      rootInert,
      firstRunSeen,
      firstRunVisible,
      dialogVisible: visible(dialog),
      panelVisible: visible(panel),
      currentSection: panel?.querySelector('[data-section]')?.getAttribute('data-section') ?? null,
      visibleModals: modals.slice(0, 4).map((node) => ({ shortcut: node.getAttribute('data-shortcut-modal'), testId: node.getAttribute('data-testid'), firstRun: node === firstRun })),
      attempts,
      dismissals
    };
    if (!firstRunVisible && observation.dialogVisible && observation.panelVisible) {
      readySince ??= now;
      // Observe the mounted page again after effects can close it for late onboarding.
      if (now - readySince >= 100) return { ...observation, opened: true, panel: true };
    } else readySince = null;
    if (now >= deadline) return { ...observation, opened: false, panel: false };
    if (firstRunVisible && dismissals.length === 0) {
      const dismiss = [...firstRun.querySelectorAll('button')]
        .find((node) => ["进入 OPL", "Enter OPL", "稍后处理", "Do this later"].includes(node.textContent.trim()) && !node.disabled && visible(node));
      if (dismiss) {
        dismissals.push({ label: dismiss.textContent.trim(), elapsedMs: now - startedAt });
        dismiss.click();
      }
    } else if (!firstRunVisible && !observation.dialogVisible && modals.length === 0 && !rootInert
      && trigger && !trigger.disabled && trigger.getAttribute('aria-expanded') !== 'true'
      && (attempts.length === 0 || (attempts.length === 1 && (dismissals.length > 0 || now >= startedAt + timeoutMs / 2)))) {
      attempts.push({ ...observation.trigger, elapsedMs: now - startedAt });
      trigger.click();
    }
    await new Promise((resolve) => setTimeout(resolve, Math.min(100, deadline - now)));
  }
}

export async function navigateSettingsSection({ section, labels, timeoutMs }) {
  const startedAt = Date.now();
  const deadline = startedAt + timeoutMs;
  const attempts = [];
  let observation;
  while (true) {
    // The native settings dialog is portaled to body, outside the slot root.
    const dialog = document.querySelector('[data-shortcut-modal="settings"][role="dialog"]');
    const content = dialog?.querySelector('[data-testid="opl-settings-panel"] [data-section]');
    const matchingLabels = [...(dialog?.querySelectorAll('.opl-settings-nav-label') ?? [])]
      .filter((node) => labels.includes(node.textContent.trim()));
    const button = matchingLabels[0]?.closest('button');
    const targetPagePresent = content?.getAttribute('data-section') === section
      && (section !== 'about' || !!content.querySelector('[data-testid="settings-page-about"]'));
    observation = {
      targetSection: section,
      dialogPresent: !!dialog,
      matchingButtons: matchingLabels.filter((node) => node.closest('button')).length,
      currentSection: content?.getAttribute('data-section') ?? null,
      targetPagePresent: !!targetPagePresent,
      attempts
    };
    if (attempts.length > 0 && targetPagePresent) return { ...observation, reached: true };
    const now = Date.now();
    if (now >= deadline) return { ...observation, reached: false };
    // Re-resolve after asynchronous slot remounts; one retry shares the original deadline.
    if (button && !button.disabled && (attempts.length === 0 || (attempts.length === 1 && now >= startedAt + timeoutMs / 2))) {
      attempts.push({ label: matchingLabels[0].textContent.trim(), current: button.getAttribute('aria-current') });
      button.click();
    }
    await new Promise((resolve) => setTimeout(resolve, Math.min(100, deadline - now)));
  }
}

async function runUiInteractions({ evaluate, capture, timeoutMs }) {
  const uiTimeoutMs = Math.min(timeoutMs, 10_000);
  const result = await evaluate(`(async()=>{
    const openSettings=${openSettingsDialog.toString()};
    const navigateSettings=${navigateSettingsSection.toString()};
    const click=(selector)=>{const node=document.querySelector(selector); if(!node) return false; node.click(); return true;};
    const clickButton=(label)=>{const node=[...document.querySelectorAll("button")].find((button)=>button.innerText.trim()===label || button.getAttribute("aria-label")===label); if(!node) return false; node.click(); return true;};
    const waitFor=(selector,ms=${uiTimeoutMs})=>new Promise((resolve)=>{const deadline=Date.now()+ms; const tick=()=>{if(document.querySelector(selector)) return resolve(true); if(Date.now()>=deadline) return resolve(false); setTimeout(tick,100);}; tick();});
    const waitForGone=(selector,ms=${uiTimeoutMs})=>new Promise((resolve)=>{const deadline=Date.now()+ms; const tick=()=>{if(!document.querySelector(selector)) return resolve(true); if(Date.now()>=deadline) return resolve(false); setTimeout(tick,100);}; tick();});
    const result={
      root:!!document.getElementById("root"),
      studioRoot:false,
      startupReadiness:!!document.querySelector('[data-testid="opl-startup-readiness"]'),
      sessionHeader:false,
      composerRunState:false,
      onboarding:{visible:!!document.querySelector('.opl-first-run'),dismissed:false},
      settings:{opened:false,panel:false,account:false,about:false},
      runtime:{opened:false,panel:false},
      inspector:{opened:false,menuItemSelected:false,tabs:false,closed:false},
    };
    const opening=await openSettings({timeoutMs:${uiTimeoutMs}});
    result.settings.opening=opening;
    result.settings.opened=opening.opened;
    result.settings.panel=opening.panel;
    result.onboarding.visible=opening.firstRunSeen;
    result.onboarding.dismissed=!opening.firstRunVisible;
    if(result.settings.opened){
      const account=await navigateSettings({section:"account",labels:["账户与模型","Account & Models"],timeoutMs:${uiTimeoutMs}});
      result.settings.account=account.reached;
      const preferences=await navigateSettings({section:"preferences",labels:["偏好","Preferences"],timeoutMs:${uiTimeoutMs}});
      const about=await navigateSettings({section:"about",labels:["关于","About"],timeoutMs:${uiTimeoutMs}});
      result.settings.about=about.reached;
      result.settings.navigation={account,preferences,about};
    }
    const closeSettings=[...document.querySelectorAll("button")].find((button)=>button.innerText.trim()==="关闭"||button.innerText.trim()==="Close"||button.getAttribute("aria-label")==="关闭"||button.getAttribute("aria-label")==="Close");
    closeSettings?.click();
    await waitForGone('[data-testid="opl-settings-panel"]',Math.min(${timeoutMs},5000));
    const runtimeButton=[...document.querySelectorAll("button")].find((button)=>button.getAttribute("aria-label")==="运行状态"||button.getAttribute("aria-label")==="Run status"||button.innerText.trim()==="运行状态"||button.innerText.trim()==="Run status");
    runtimeButton?.click();
    result.runtime.opened=!!runtimeButton;
    result.runtime.panel=await waitFor('[data-testid="opl-runtime-overview-page"]',Math.min(${uiTimeoutMs},5000));
    const chatButton=clickButton("新建任务")||clickButton("New task")||clickButton("新建会话")||clickButton("New session");
    result.runtime.returnedToConversation=chatButton && await waitFor('[data-testid="opl-context-inspector-trigger"]');
    // The first-run surface can precede the conversation layout mount.
    if(result.runtime.returnedToConversation){
      [result.studioRoot,result.sessionHeader,result.composerRunState]=await Promise.all([
        waitFor('[data-testid="opl-studio-root"]'),
        waitFor('[data-testid="opl-session-header"]'),
        waitFor('[data-testid="opl-composer-run-state"]')
      ]);
    }
    result.inspector.opened=click('[data-testid="opl-context-inspector-trigger"]');
    if(result.inspector.opened){
      const menuItemReady=await waitFor('[role="menu"] [role="menuitem"]');
      if(menuItemReady){
        const menuItem=document.querySelector('[role="menu"] [role="menuitem"]');
        if(menuItem){ menuItem.click(); result.inspector.menuItemSelected=true; }
      }
      result.inspector.tabs=await waitFor('[data-testid="opl-context-inspector"] [data-testid="opl-context-tabs"]');
      const tab=document.querySelector('[data-testid="opl-context-tabs"] button');
      tab?.click();
      await new Promise((resolve)=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
      const close=document.querySelector('[data-testid="opl-context-inspector"] .opl-context-inspector-close, [data-testid="opl-context-inspector"] button[aria-label="关闭详情"], [data-testid="opl-context-inspector"] button[aria-label="关闭任务详情"], [data-testid="opl-context-inspector"] button[aria-label="Close details"]');
      close?.click();
      result.inspector.closed=await waitForGone('[data-testid="opl-context-inspector"]');
    }
    return result;
  })()`);
  if (typeof capture === "function") {
    await capture("conversation");
    result.settings.captureOpening = await evaluate(`(${openSettingsDialog.toString()})({timeoutMs:${uiTimeoutMs}})`);
    await capture("settings");
    const aboutCapture = await evaluate(`(${navigateSettingsSection.toString()})({section:"about",labels:["关于","About"],timeoutMs:${uiTimeoutMs}})`);
    result.settings.captureNavigation = aboutCapture;
    await capture("about");
    await evaluate(`(()=>{const close=[...document.querySelectorAll("button")].find((node)=>node.innerText.trim()==="关闭"||node.innerText.trim()==="Close"||node.getAttribute("aria-label")==="关闭"||node.getAttribute("aria-label")==="Close"); close?.click(); return !!close;})()`);
    await evaluate(`(()=>{const button=[...document.querySelectorAll("button")].find((node)=>node.getAttribute("aria-label")==="运行状态"||node.getAttribute("aria-label")==="Run status"||node.innerText.trim()==="运行状态"||node.innerText.trim()==="Run status"); button?.click(); return !!button;})()`);
    await evaluate(`(async()=>{const deadline=Date.now()+${uiTimeoutMs}; while(Date.now()<deadline){if(document.querySelector('[data-testid="opl-runtime-overview-page"]')) return true; await new Promise((resolve)=>setTimeout(resolve,100));} return false;})()`);
    await capture("runtime");
    await evaluate(`(()=>{const button=[...document.querySelectorAll("button")].find((node)=>node.innerText.trim()==="新建任务"||node.innerText.trim()==="New task"||node.innerText.trim()==="新建会话"||node.innerText.trim()==="New session"); button?.click(); return !!button;})()`);
    await evaluate(`(async()=>{const deadline=Date.now()+${uiTimeoutMs}; while(Date.now()<deadline){if(document.querySelector('[data-testid="opl-context-inspector-trigger"]')) return true; await new Promise((resolve)=>setTimeout(resolve,100));} return false;})()`);
    await evaluate(`(async()=>{const node=document.querySelector('[data-testid="opl-context-inspector-trigger"]'); if(!node) return false; node.click(); const deadline=Date.now()+5000; while(Date.now()<deadline){const item=document.querySelector('[role="menu"] [role="menuitem"]'); if(item){item.click(); return true;} await new Promise((resolve)=>setTimeout(resolve,100));} return false;})()`);
    await evaluate(`(async()=>{const deadline=Date.now()+${uiTimeoutMs}; while(Date.now()<deadline){if(document.querySelector('[data-testid="opl-context-inspector"] [data-testid="opl-context-tabs"]')) return true; await new Promise((resolve)=>setTimeout(resolve,100));} return false;})()`);
    await capture("inspector");
  }
  return result;
}

async function waitForGatewayState({ evaluate, timeoutMs, requireModelAccess = false }) {
  return evaluate(`(async()=>{const deadline=Date.now()+${timeoutMs}; const project=${projectGatewayState.toString()}; let state=null; let projection=null; while(Date.now()<deadline){state=await window.oplStudio.readState("fast"); projection=project(state); const accountReady=projection?.surfaceKind==="opl_gateway_account_read_model.v1"&&projection.connectionMode==="account"&&projection.status==="connected"&&projection.accountStatus==="active"&&projection.managedKeyStatus==="active"&&projection.freshnessStale!==true; const source=typeof projection?.modelAccessSource==="string"?projection.modelAccessSource.trim().toLowerCase():""; const modelAccessReady=${requireModelAccess ? 'source==="opl_gateway"' : "true"}; if(accountReady&&modelAccessReady) return {state,projection}; await new Promise((resolve)=>setTimeout(resolve,500));} return {state,projection};})()`);
}

export async function runGatewayHook({ evaluate, credentials, timeoutMs }) {
  if (!credentials) return { status: "skipped", reason: "credentials_not_provided" };
  const result = await evaluate(`(async()=>{const response=await window.oplStudio.loginGatewayAccount(${JSON.stringify(credentials)}); return {ok:response?.ok===true,stateRefreshRequired:response?.stateRefreshRequired===true,errorCode:response?.ok===true?null:(response?.errorCode||"gateway_account_failed")};})()`);
  const readback = result?.ok === true ? await waitForGatewayState({ evaluate, timeoutMs }) : null;
  const projection = readback?.projection;
  const accountReady = Boolean(
    result?.ok === true
    && projection?.surfaceKind === "opl_gateway_account_read_model.v1"
    && projection?.connectionMode === "account"
    && projection?.status === "connected"
    && projection?.accountStatus === "active"
    && projection?.managedKeyStatus === "active"
    && projection?.freshnessStale !== true
  );
  if (!accountReady) {
    return {
      status: "partial",
      ok: result?.ok === true,
      stateRefreshRequired: result?.stateRefreshRequired === true,
      errorCode: result?.errorCode ?? null,
      projection: projection ?? sanitizeGatewayProjection(readback?.state),
      credentialsProvided: true
    };
  }
  const modelAccessSource = typeof projection?.modelAccessSource === "string"
    ? projection.modelAccessSource.trim().toLowerCase()
    : "";
  if (modelAccessSource !== "opl_gateway") {
    const action = projection?.modelAccessAction;
    if (
      action?.actionId !== "gateway_account_use_for_model_access"
      || action.confirmationRequired !== true
      || action.dryRunSupported !== false
      || action.payloadFields.length !== 0
    ) {
      return {
        status: "partial",
        ok: true,
        stateRefreshRequired: result?.stateRefreshRequired === true,
        errorCode: "gateway_model_access_action_not_projected",
        projection,
        credentialsProvided: true,
        modelAccessAction: action ?? null
      };
    }
    const actionId = action.actionId;
    const dryRun = action.dryRunSupported
      ? await evaluate(`(async()=>{try{const receipt=await window.oplStudio.executeAction({actionId:${JSON.stringify(actionId)},payload:{confirmed:true},dryRun:true}); return (${projectGatewayActionReceipt.toString()})(receipt);}catch(error){return {ok:false,errorCode:error?.code||"gateway_action_dry_run_failed"};}})()`)
      : null;
    const executeExpression = `(async()=>{try{const receipt=await window.oplStudio.executeAction({actionId:${JSON.stringify(actionId)},payload:{confirmed:true},dryRun:false}); return (${projectGatewayActionReceipt.toString()})(receipt);}catch(error){return {ok:false,errorCode:error?.code||"gateway_action_execute_failed"};}})()`;
    let execute = await evaluate(executeExpression);
    let recovery = null;
    // A settled owner error is distinct from a lost/unknown mutation outcome.
    // Reconcile the account and action before one bounded retry; keep both
    // receipts, and require the same real clean projection afterward.
    if (execute?.ok === true && execute.status === "error" && execute.dryRun === false
      && execute.exitCode === 4 && execute.errorCode === "gateway_unavailable") {
      const reconciled = await evaluate(`(async()=>{const state=await window.oplStudio.readState("fast"); return {projection:(${projectGatewayState.toString()})(state)};})()`);
      const current = reconciled?.projection;
      const currentSource = current?.modelAccessSource?.trim?.().toLowerCase?.();
      const sameAccountAction = current?.surfaceKind === "opl_gateway_account_read_model.v1"
        && current.connectionMode === "account" && current.status === "connected"
        && current.accountStatus === "active" && current.managedKeyStatus === "active"
        && current.modelAccessAction?.actionId === actionId
        && current.modelAccessAction.confirmationRequired === true
        && current.modelAccessAction.dryRunSupported === false
        && current.modelAccessAction.payloadFields?.length === 0;
      recovery = { firstExecute: execute, reconciledProjection: current ?? null, retryCount: 0, alreadyConfigured: false };
      if (sameAccountAction && currentSource === "opl_gateway" && current.freshnessStale !== true) {
        recovery.alreadyConfigured = true;
      } else if (sameAccountAction && currentSource === modelAccessSource) {
        execute = await evaluate(executeExpression);
        recovery.retryCount = 1;
      }
    }
    const after = recovery?.alreadyConfigured === true
      ? { projection: recovery.reconciledProjection }
      : execute?.ok === true
      ? execute.status === "executed"
        ? await waitForGatewayState({ evaluate, timeoutMs, requireModelAccess: true })
        : await evaluate(`(async()=>{const state=await window.oplStudio.readState("fast"); return {projection:(${projectGatewayState.toString()})(state)};})()`)
      : null;
    const afterProjection = after?.projection;
    const passed = Boolean(
      (action.dryRunSupported !== true || (dryRun?.ok === true && dryRun?.dryRun === true))
      && execute?.ok === true
      && execute?.dryRun === false
      && (execute?.status === "executed" || recovery?.alreadyConfigured === true)
      && afterProjection?.freshnessStale !== true
      && afterProjection?.accountStatus === "active"
      && afterProjection?.managedKeyStatus === "active"
      && afterProjection?.modelAccessSource?.trim?.().toLowerCase?.() === "opl_gateway"
    );
    return {
      status: passed ? "passed" : "partial",
      ok: true,
      stateRefreshRequired: result?.stateRefreshRequired === true,
      errorCode: passed ? null : (execute?.errorCode ?? afterProjection?.lastErrorCode ?? "gateway_model_access_not_confirmed"),
      projection: afterProjection ?? projection,
      credentialsProvided: true,
      modelAccessAction: action,
      confirmation: { dryRun, execute, ...(recovery ? { recovery } : {}) }
    };
  }
  return {
    status: "passed",
    ok: true,
    stateRefreshRequired: result?.stateRefreshRequired === true,
    errorCode: result?.errorCode ?? null,
    projection,
    credentialsProvided: true
  };
}

function boundedTurnFailure(error, secretValues = []) {
  if (!error || typeof error !== "object" || Array.isArray(error)) return null;
  const code = typeof error.code === "string" ? error.code.slice(0, 160) : null;
  const message = typeof error.message === "string"
    ? redactSecrets(error.message.slice(0, 1_000), secretValues)
    : null;
  const fields = Object.keys(error).filter((field) => typeof field === "string").sort().slice(0, 32);
  return { code, message, fields };
}

/**
 * Codes that prove the configured provider answered the turn even though no
 * model generation happened. The App-owned release contract scopes the clean-VM
 * turn to connectivity, so a structured balance response is a passing outcome
 * rather than a carrier failure. Generic 403s, auth errors and transport
 * failures stay failures.
 */
const PROVIDER_CONNECTIVITY_CODES = new Set(["INSUFFICIENT_BALANCE"]);

function providerConnectivityCode(failure) {
  if (!failure) return null;
  const explicit = typeof failure.code === "string" ? failure.code.trim() : "";
  if (PROVIDER_CONNECTIVITY_CODES.has(explicit)) return explicit;
  const structured = typeof failure.message === "string"
    ? failure.message.match(/"code"\s*:\s*"([A-Z0-9_]{3,64})"/)
    : null;
  return structured && PROVIDER_CONNECTIVITY_CODES.has(structured[1]) ? structured[1] : null;
}

async function runCodexTurnHook({ evaluate, request, secretValues = [] }) {
  if (!request) return { status: "skipped", reason: "turn_hook_not_provided" };
  const result = await evaluate(`(async()=>{const reply=await window.oplStudio.sendMessage(${JSON.stringify(request)}); const turn=Array.isArray(reply?.canonicalThread?.turns)?reply.canonicalThread.turns.find((candidate)=>candidate?.id===reply?.turnId):null; return {threadId:typeof reply?.threadId==="string"?reply.threadId:null,turnId:typeof reply?.turnId==="string"?reply.turnId:null,completed:reply?.completed?.turn?.status||null,finalMessagePresent:typeof reply?.finalMessage==="string"&&reply.finalMessage.length>0,simulated:reply?.simulated===true,error:turn?.error&&typeof turn.error==="object"?turn.error:null};})()`);
  const generated = Boolean(
    result?.threadId
    && result?.turnId
    && result?.completed === "completed"
    && result?.finalMessagePresent === true
    && result?.simulated !== true
  );
  const error = boundedTurnFailure(result?.error, secretValues);
  const reachable = generated ? null : providerConnectivityCode(error);
  return {
    status: generated ? "passed" : reachable ? "connectivity_confirmed" : "partial",
    outcome: generated
      ? "generation_completed"
      : reachable
        ? "provider_reachable_without_generation"
        : "not_proven",
    connectivity: generated || reachable ? "confirmed" : "not_proven",
    connectivityCode: reachable ?? null,
    scope: "connectivity_not_generation",
    threadId: result?.threadId ?? null,
    turnId: result?.turnId ?? null,
    completed: result?.completed ?? null,
    finalMessagePresent: result?.finalMessagePresent === true,
    simulated: result?.simulated === true,
    error
  };
}

export async function runPreviewSmoke({
  evaluate,
  waitForReady,
  options = {},
  credentials = null,
  turnRequest = null,
  identity = null
} = {}) {
  invariant(typeof evaluate === "function", "preview smoke requires an evaluate function");
  invariant(options.runtimeStateProfile === undefined || ["fast", "full"].includes(options.runtimeStateProfile), "Unsupported runtime state profile");
  const smokeOptions = {
    carrier: options.carrier || "unknown",
    productName: options.productName || PREVIEW_PRODUCT.productName,
    bundleId: options.bundleId || PREVIEW_PRODUCT.bundleId,
    runtimeProfiles: options.runtimeProfiles?.length ? options.runtimeProfiles : DEFAULT_RUNTIME_PROFILES,
    expectedRootPackageIds: Array.isArray(options.expectedRootPackageIds) ? options.expectedRootPackageIds : [],
    timeoutMs: options.timeoutMs || DEFAULT_TIMEOUT_MS,
    requireGatewaySetup: options.requireGatewaySetup === true,
    requireCodexTurn: options.requireCodexTurn === true
  };
  const phaseTimeoutMs = Math.min(
    Number.isFinite(options.phaseTimeoutMs) && options.phaseTimeoutMs > 0 ? options.phaseTimeoutMs : 120_000,
    smokeOptions.timeoutMs
  );
  const phaseEvents = [];
  const progress = typeof options.progress === "function" ? options.progress : () => {};
  const phaseEvaluate = (expression) => evaluate(expression, phaseTimeoutMs);
  const markPhase = (name, status, detail = {}) => {
    const event = { phase: name, status, at: new Date().toISOString(), ...detail };
    phaseEvents.push(event);
    try { progress(event); } catch {}
  };
  const secretValues = [credentials?.email, credentials?.password, turnRequest?.prompt].filter(Boolean);
  const checks = { identity: identity ?? { status: "unavailable", reason: "carrier_did_not_supply_identity" } };
  try {
    markPhase("startup", "started", { timeoutMs: phaseTimeoutMs });
    const ready = typeof waitForReady === "function" ? await waitForReady() : await phaseEvaluate("({readyState:document.readyState,root:!!document.getElementById('root'),bridge:!!window.oplStudio})");
    checks.startup = {
      status: ready?.readyState === "complete" && ready?.root === true && ready?.bridge === true ? "passed" : "partial",
      readyState: ready?.readyState ?? null,
      root: ready?.root === true,
      bridge: ready?.bridge === true
    };
    const initial = await phaseEvaluate(`(()=>{const startupErrors=(document.body?.innerText||"").split(/\\n+/).map((line)=>line.trim()).filter((line)=>/无法连接|AppServerTransportError|spawn (?:codex|opl) ENOENT|Error invoking remote method/.test(line)).slice(0,8); return {bridgeKeys:Object.keys(window.oplStudio).sort(),startupErrors};})()`);
    checks.startup.appServerErrors = Array.isArray(initial?.startupErrors)
      ? initial.startupErrors.map((error) => redactSecrets(error, secretValues))
      : [];
    checks.bridge = {
      status: initial?.bridgeKeys?.includes("readState") && initial?.bridgeKeys?.includes("sendMessage") ? "passed" : "partial",
      methods: Array.isArray(initial?.bridgeKeys) ? initial.bridgeKeys.filter((key) => ["readState", "sendMessage", "loginGatewayAccount", "readNativeAppUpdateStatus"].includes(key)) : []
    };
    markPhase("startup", checks.startup.status, { bridge: checks.bridge.status });
    checks.runtime = {};
    for (const profile of smokeOptions.runtimeProfiles.map(normalizeRuntimeProfile)) {
      markPhase(`runtime:${profile}`, "started", { timeoutMs: phaseTimeoutMs });
      const bridgeProfile = options.runtimeStateProfile ?? profileBridgeValue(profile);
      const state = await phaseEvaluate(`window.oplStudio.readState(${JSON.stringify(bridgeProfile)})`);
      checks.runtime[profile] = {
        ...readbackSummary(state, secretValues),
        bridgeProfile,
        frameworkProjection: bridgeProfile === "fast" ? projectFrameworkReadiness(state, smokeOptions.expectedRootPackageIds ?? []) : null,
        status: state?.readback?.exitCode === 0 || state?.readback?.status === 0 ? "passed" : "partial"
      };
      markPhase(`runtime:${profile}`, checks.runtime[profile].status, { exitCode: checks.runtime[profile].exitCode, timedOut: checks.runtime[profile].timedOut });
    }
    markPhase("ui", "started", { timeoutMs: phaseTimeoutMs });
    checks.ui = await runUiInteractions({
      evaluate: phaseEvaluate,
      capture: options.captureScreenshot,
      timeoutMs: phaseTimeoutMs
    });
    markPhase("ui", checks.ui?.root && checks.ui?.runtime?.panel ? "passed" : "failed", { runtimePanel: checks.ui?.runtime?.panel === true });
    markPhase("gateway", "started", { timeoutMs: phaseTimeoutMs, credentials: Boolean(credentials) });
    checks.gateway = await runGatewayHook({ evaluate: phaseEvaluate, credentials, timeoutMs: phaseTimeoutMs });
    markPhase("gateway", checks.gateway.status, { errorCode: checks.gateway.errorCode ?? null, modelAccessSource: checks.gateway.projection?.modelAccessSource ?? null });
    markPhase("codex", "started", { timeoutMs: phaseTimeoutMs, generation: false });
    checks.codexTurn = await runCodexTurnHook({ evaluate: phaseEvaluate, request: turnRequest, secretValues });
    markPhase("codex", checks.codexTurn.status, { generation: false });
  } catch (error) {
    markPhase("smoke", "failed", { error: sanitizeError(error, secretValues) });
    checks.failure = { detail: sanitizeError(error, secretValues) };
  }
  const requiredRuntimePassed = smokeOptions.runtimeProfiles.every((profile) => checks.runtime?.[normalizeRuntimeProfile(profile)]?.status === "passed");
  const identityPassed = checks.identity?.status === "passed";
  const uiPassed = checks.ui?.root === true
    && checks.ui?.studioRoot === true
    && checks.ui?.sessionHeader === true
    && checks.ui?.composerRunState === true
    && checks.ui?.onboarding?.dismissed === true
    && checks.ui?.settings?.opened === true
    && checks.ui?.settings?.panel === true
    && checks.ui?.settings?.account === true
    && checks.ui?.settings?.about === true
    && checks.ui?.runtime?.opened === true
    && checks.ui?.runtime?.panel === true
    && checks.ui?.runtime?.returnedToConversation === true
    && checks.ui?.inspector?.opened === true
    && checks.ui?.inspector?.menuItemSelected === true
    && checks.ui?.inspector?.tabs === true
    && checks.ui?.inspector?.closed === true;
  const gatewayPassed = checks.gateway?.status === "passed"
    || (!smokeOptions.requireGatewaySetup && checks.gateway?.status === "skipped");
  const turnPassed = checks.codexTurn?.status === "passed"
    || (smokeOptions.requireCodexTurn && checks.codexTurn?.status === "connectivity_confirmed")
    || (!smokeOptions.requireCodexTurn && checks.codexTurn?.status === "skipped");
  const status = !checks.failure && identityPassed && checks.startup?.status === "passed" && checks.bridge?.status === "passed" && requiredRuntimePassed && uiPassed && gatewayPassed && turnPassed ? "passed" : "partial";
  return {
    schema: "opl_studio_preview_smoke.v1",
    status,
    carrier: smokeOptions.carrier,
    package: { productName: smokeOptions.productName, bundleId: smokeOptions.bundleId },
    checks,
    phaseTimeoutMs,
    phaseEvents,
    hooks: {
      gatewaySetup: checks.gateway?.status ?? "unavailable",
      codexTurn: checks.codexTurn?.status ?? "unavailable"
    },
    blockers: [
      ...(checks.failure ? ["preview_smoke_execution_incomplete"] : []),
      ...(!identityPassed ? ["preview_product_identity_not_proven"] : []),
      ...(checks.startup?.status !== "passed" ? ["renderer_startup_or_bridge_not_proven"] : []),
      ...(!requiredRuntimePassed ? ["required_runtime_profile_readback_not_proven"] : []),
      ...(!requiredRuntimePassed ? ["OPL_Framework_runtime_readback_not_proven_in_clean_VM"] : []),
      ...(!uiPassed ? ["minimum_preview_ui_interaction_not_proven"] : []),
      ...(checks.gateway?.status === "partial" ? ["Gateway_owner_projection_not_read_back_as_clean_setup_state"] : []),
      ...(smokeOptions.requireGatewaySetup && checks.gateway?.status !== "passed" ? ["required_gateway_setup_hook_not_passed"] : []),
      ...(smokeOptions.requireCodexTurn && !turnPassed ? ["required_codex_turn_hook_not_passed"] : [])
    ]
  };
}

export async function loadPreviewSmokeInputs(options = {}, { env = process.env } = {}) {
  const credentials = await readGatewayCredentials({ file: options.gatewayCredentialsFile, env });
  const turnRequest = await readCodexTurnHook({ file: options.codexTurnHookFile, prompt: options.codexTurnPrompt, env });
  return { credentials, turnRequest };
}

export async function verifyPreviewIdentity({ appPath, productName = PREVIEW_PRODUCT.productName, bundleId = PREVIEW_PRODUCT.bundleId } = {}) {
  invariant(appPath, "app path is required for identity verification");
  const plistPath = path.join(appPath, "Contents", "Info.plist");
  try {
    await stat(plistPath);
    const readPlist = (key) => readPlistKey(plistPath, key, { allowFailure: true });
    const actualProductName = readPlist("CFBundleDisplayName") || readPlist("CFBundleName");
    const actualBundleId = readPlist("CFBundleIdentifier");
    return {
      status: actualProductName === productName && actualBundleId === bundleId ? "passed" : "partial",
      expected: { productName, bundleId },
      actual: { productName: actualProductName, bundleId: actualBundleId },
      plist: plistPath
    };
  } catch (error) {
    return {
      status: "unavailable",
      reason: "app_identity_unreadable",
      detail: sanitizeError(error),
      expected: { productName, bundleId },
      actual: { productName: null, bundleId: null },
      plist: plistPath
    };
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const options = parsePreviewSmokeArgs(process.argv.slice(2));
  const inputs = await loadPreviewSmokeInputs(options);
  const identity = options.appPath
    ? await verifyPreviewIdentity({ appPath: options.appPath, productName: options.productName, bundleId: options.bundleId })
    : { status: "unavailable", reason: "app_path_not_provided" };
  const receipt = await runPreviewSmoke({
    evaluate: (expression) => evaluatePageStable({ port: options.cdpPort, expression, timeoutMs: options.timeoutMs }),
    waitForReady: () => waitForPageReady({ port: options.cdpPort, timeoutMs: options.timeoutMs }),
    options: {
      ...options,
      captureScreenshot: options.screenshotsDir
        ? async (name) => {
          await mkdir(options.screenshotsDir, { recursive: true });
          await writeFile(path.join(options.screenshotsDir, `${name}.png`), await capturePageScreenshot({ port: options.cdpPort, timeoutMs: options.timeoutMs }));
        }
        : null
    },
    credentials: inputs.credentials,
    turnRequest: inputs.turnRequest,
    identity
  });
  const output = { ...receipt, package: { ...receipt.package, appPath: options.appPath } };
  if (options.outPath) {
    await mkdir(path.dirname(options.outPath), { recursive: true });
    await writeFile(options.outPath, `${JSON.stringify(output, null, 2)}\n`);
  }
  process.stdout.write(`${JSON.stringify(output, null, 2)}\n`);
  if (output.status !== "passed") process.exitCode = 2;
}
