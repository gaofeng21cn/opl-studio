import { restoreAction, runOfficialProfileAction, withOfficialProfileAction } from "./official-profile-action.mjs";
import { actionOwnerReceipt, readContributionEnvelope } from "./owner-receipts.mjs";
import { createWorkbenchServicesAdapter } from "./workbench-services.mjs";
import { EventEmitter } from "node:events"; import { OpldClient } from "./opld-client.mjs";
const errReq = (msg, code = "invalid_request") => Object.assign(new Error(msg), { code });
const isObj = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v), nonEmptyStr = (v) => typeof v === "string" && v.trim().length > 0;
const onlyKeys = (o, allowed) => isObj(o) && Object.keys(o).every((k) => allowed.includes(k));
const readback = (cmd, args = []) => ({ command: cmd, commandArgs: args, exitCode: 0, stdout: "", stderr: "", timedOut: false });
const SAFE_CODE = /^[a-z][a-z0-9_]{0,79}$/, SECRET_KEYS = new Set("password token accesstoken refreshtoken apikey key keyvalue keyplaintext plaintextkey secret credentialhandle".split(" "));
const hasSecret = (v, seen = new Set()) => {
  if (!v || typeof v !== "object" || seen.has(v)) return false;
  seen.add(v);
  return Array.isArray(v) ? v.some((x) => hasSecret(x, seen)) : Object.entries(v).some(([k, val]) => SECRET_KEYS.has(k.replace(/[^a-z0-9]/gi, "").toLowerCase()) || hasSecret(val, seen));
};
const hasSecretText = (v, secrets, echoes, seen = new Set()) => {
  if (typeof v === "string") {
    let s = v;
    for (const e of echoes) if (e) s = s.split(e).join("");
    return secrets.some((sec) => sec && s.includes(sec));
  }
  if (!v || typeof v !== "object" || seen.has(v)) return false;
  seen.add(v);
  return Array.isArray(v) ? v.some((x) => hasSecretText(x, secrets, echoes, seen)) : Object.values(v).some((x) => hasSecretText(x, secrets, echoes, seen));
};
const leakedSecret = (res, secrets, echoes = []) => hasSecret(res) || hasSecretText(res, secrets, echoes);
const GW_CODES = new Set("invalid_credentials account_disabled mfa_or_challenge_required session_not_persistable group_selection_required auth_expired network_unreachable rate_limited managed_key_missing managed_key_conflict managed_key_identity_drift disconnect_pending account_switch_requires_disconnect gateway_busy gateway_codex_binding_failed gateway_configuration_invalid gateway_request_rejected gateway_response_invalid gateway_store_invalid credentials_stdin_too_large codex_configuration_failed invalid_request internal_contract_violation gateway_account_failed".split(" "));
const GW_ALIASES = new Map([["UNAUTHORIZED", "auth_expired"], ["reauth_required", "auth_expired"], ["INVALID_INPUT", "invalid_request"], ["credentials_stdin_invalid", "invalid_request"], ["TRUSTED_HOST_REQUIRED", "internal_contract_violation"], ["gateway_account_dry_run_unsupported", "invalid_request"], ["gateway_account_payload_forbidden", "invalid_request"], ["network_timeout", "network_unreachable"], ["gateway_unavailable", "network_unreachable"], ["daemon_unavailable", "network_unreachable"], ["daemon_not_found", "network_unreachable"], ["connection_closed", "network_unreachable"], ["rpc_timeout", "network_unreachable"], ["ECONNREFUSED", "network_unreachable"], ["ECONNRESET", "network_unreachable"], ["EPIPE", "network_unreachable"], ["ENOENT", "network_unreachable"], ["DAEMON_START_FAILED", "network_unreachable"], ["DAEMON_START_TIMEOUT", "network_unreachable"], ["gateway_account_busy", "gateway_busy"], ["gateway_conflict", "gateway_request_rejected"], ["gateway_request_failed", "gateway_request_rejected"], ["gateway_response_too_large", "gateway_response_invalid"], ["gateway_profile_invalid", "gateway_response_invalid"], ["gateway_control_url_invalid", "gateway_configuration_invalid"], ["gateway_group_required", "group_selection_required"], ["gateway_store_json_invalid", "gateway_store_invalid"], ["gateway_store_owner_invalid", "gateway_store_invalid"], ["gateway_store_permissions_invalid", "gateway_store_invalid"], ["gateway_store_symlink_forbidden", "gateway_store_invalid"], ["gateway_store_type_invalid", "gateway_store_invalid"]]);
const resolveGwCode = (c) => (typeof c !== "string" ? undefined : GW_CODES.has(c) ? c : (GW_ALIASES.get(c) ?? GW_ALIASES.get(c.toUpperCase()) ?? GW_ALIASES.get(c.toLowerCase())));
const mapGwErr = (err, fallback) => [err?.data?.reason_code, err?.data?.code, err?.code].map(resolveGwCode).find(Boolean) ?? fallback;
export function createOplPassthrough(options = {}) {
  const ownClient = !options.client, client = options.client ?? new OpldClient(options), env = options.env ?? process.env;
  const workbenchServices = createWorkbenchServicesAdapter({ client, env, defaultCwd: options.cwd });
  const readOnly = () => env.OPL_STUDIO_READ_ONLY === "1" || env.OPL_NATIVE_WORKBENCH_READ_ONLY === "1";
  async function codexRuntime(activate = false) {
    try {
      const result = await client.call(activate ? "app.codexRuntime.activate" : "app.codexRuntime.get", {});
      if (!nonEmptyStr(result?.runtime_activation?.status)) throw errReq("Invalid Codex runtime readback", "invalid_owner_receipt");
      return result;
    } catch (error) {
      if (error?.rpcCode !== -32601 && error?.code !== "METHOD_NOT_FOUND") throw error;
      return { runtime_activation: { status: "unsupported" } };
    }
  }
  return {
    readCodexRuntime: () => codexRuntime(),
    client, on: (ev, fn) => client.on(ev, fn), off: (ev, fn) => client.off(ev, fn), close: () => (ownClient ? client.close() : Promise.resolve()),
    async readState(profile = "fast", includeSetup = false) {
      const p = profile === "full" ? "full" : "fast";
      const res = await client.call("app.state.get", { profile: p, ...(includeSetup === true ? { include_setup: true } : {}) });
      const patch = options.getWeixinHost?.()?.appStatePatch?.();
      const appState = withOfficialProfileAction(res?.app_state, env.OPL_OFFICIAL_PROFILE_RESOURCES);
      if (!patch) return { ...res, ...(appState ? { app_state: appState } : {}), profile: res?.profile ?? p, readback: readback("opld app.state.get", [p]) };
      const baseApp = appState ?? {}, baseUi = baseApp.ui_contributions, entries = (baseUi?.entries ?? []).filter((e) => e?.package_id !== "opl-channel-weixin");
      const patchEntries = patch.ui_contributions?.entries ?? [];
      const mergedEntries = [...entries, ...patchEntries];
      const baseSlots = isObj(baseUi?.slots) ? baseUi.slots : null;
      const patchSlots = isObj(patch.ui_contributions?.slots) ? patch.ui_contributions.slots : null;
      const hasSlots = Boolean(baseSlots || patchSlots);
      const baseSettingsSlot = Array.isArray(baseSlots?.["settings.section"]) ? baseSlots["settings.section"].filter((e) => e?.package_id !== "opl-channel-weixin") : [];
      const patchSettingsSlot = Array.isArray(patchSlots?.["settings.section"]) ? patchSlots["settings.section"] : patchEntries;
      const mergedSlots = hasSlots ? { ...(baseSlots ?? {}), ...(patchSlots ?? {}), "settings.section": [...baseSettingsSlot, ...patchSettingsSlot] } : undefined;
      const ui = patch.ui_contributions ? { ...baseUi, ...patch.ui_contributions, entries: mergedEntries, ...(mergedSlots ? { slots: mergedSlots } : {}), contribution_count: mergedEntries.length } : baseUi;
      return { ...res, profile: res?.profile ?? p, app_state: { ...baseApp, ...patch, ...(ui ? { ui_contributions: ui } : {}) }, readback: readback("opld app.state.get", [p]) };
    },
    async readInitialize() { return { ...(await client.call("app.initialize.get", {})), readback: readback("opld app.initialize.get") }; },
    async readFullDrilldown() {
      const method = "app.operatorDrilldown.get";
      const command = readback(`opld ${method}`);
      try {
        const drilldown = await client.call(method, {});
        if (drilldown?.schema !== "opl.operator_drilldown.v2" || drilldown.detail !== "full") {
          throw errReq("Framework returned an invalid operator drilldown.", "invalid_operator_drilldown");
        }
        return { detail: "full", drilldown, readback: command };
      } catch (error) {
        if (error.rpcCode !== -32601) throw error;
        return { detail: "full", drilldown: { status: "unsupported" },
          readback: { ...command, exitCode: 1, stderr: "The connected Framework does not support operator drilldown." } };
      }
    },
    async readDomainDetailView({ itemId, viewId, ifRevision } = {}) {
      if (!nonEmptyStr(itemId) || !nonEmptyStr(viewId)) throw errReq("itemId and viewId are required");
      if (ifRevision !== undefined && (!Number.isInteger(ifRevision) || ifRevision < 0)) throw errReq("ifRevision must be a non-negative integer");
      const res = await client.call("app.domainDetail.get", { item_id: itemId, view_id: viewId, ...(ifRevision !== undefined ? { if_revision: ifRevision } : {}) });
      const notMod = ifRevision !== undefined && res?.revision === ifRevision, avail = res?.data?.status === "unavailable" || !res?.view ? "missing" : "available";
      const stdoutJson = res?.schema_version === "opl_domain_detail_view.v1" || res?.opl_domain_detail_view ? res : {
        schema_version: "opl_domain_detail_view.v1", surface_kind: "opl_domain_detail_view", item_id: res?.item_id ?? itemId, view_id: res?.view_id ?? viewId,
        view_kind: res?.view_kind ?? res?.view?.view_type ?? res?.view?.view_kind ?? (res?.view ? "mcp_app" : "unknown"),
        availability: avail, revision: Number.isInteger(res?.revision) && res.revision >= 0 ? res.revision : 0, not_modified: notMod,
        payload: notMod || avail !== "available" ? null : (res?.payload ?? { view: res.view, package: res.package ?? null, data: res.data ?? null }),
      };
      return { ...readback("opld app.domainDetail.get", [itemId, viewId]), stdoutJson };
    },
    async readContribution({ packageId, ref, input, ifRevision, consumerBindToken, sessionId } = {}) {
      if (!nonEmptyStr(ref)) throw errReq("ref is required");
      if (packageId !== undefined && !nonEmptyStr(packageId)) throw errReq("packageId must be a non-empty string");
      const wh = options.getWeixinHost?.();
      if (wh && packageId === "opl-channel-weixin") return { ...readback("opl-channel-weixin readChannelAccess", [ref]), stdoutJson: await wh.readChannelAccess({ package_id: packageId, ref, input: input ?? {} }) };
      if (packageId === "opl-workbench-services") {
        const result = await workbenchServices.read(ref, input ?? {});
        const stdoutJson = readContributionEnvelope({ result }, packageId, ref);
        return { ...readback("opl-workbench-services read", [ref]), stdoutJson };
      }
      const res = await client.call("app.contribution.read", { ...(packageId ? { package_id: packageId } : {}), ref, ...(input !== undefined ? { input } : {}), ...(ifRevision !== undefined ? { if_revision: ifRevision } : {}), ...(consumerBindToken ? { consumer_bind_token: consumerBindToken } : {}), ...(sessionId ? { session_id: sessionId } : {}) });
      const stdoutJson = readContributionEnvelope(res, packageId, ref);
      const failed = !stdoutJson.opl_app_contribution.response.ok;
      return { ...readback("opld app.contribution.read", [ref]), stdoutJson,
        ...(failed ? { exitCode: 1, stderr: String(stdoutJson.opl_app_contribution.response.error?.message ?? "Owner contribution read failed") } : {}) };
    },
    async executeAction({ actionId, payload = {}, dryRun = true, mode, packageId } = {}) {
      if (!nonEmptyStr(actionId) || !isObj(payload)) throw errReq("actionId and an object payload are required");
      if (packageId !== undefined && (!nonEmptyStr(packageId) || (payload.package_id !== undefined && payload.package_id !== packageId))) throw errReq("Conflicting or invalid package identity");
      const requestedMode = mode ?? (dryRun === false ? "execute" : "preview");
      if (!["preview", "execute"].includes(requestedMode)) throw errReq("Unknown action mode");
      const isDry = requestedMode === "preview";
      const request = { actionId, packageId, payload, requestedMode, dryRun: isDry };
      const command = readback("opld app.action.execute", [actionId]);
      if (!isDry && readOnly()) return actionOwnerReceipt(command, { status: "blocked_read_only", blocked_reason: "read_only_host" }, request);
      if (actionId === restoreAction.action_id) {
        const result = await runOfficialProfileAction(env, request);
        return actionOwnerReceipt(readback(restoreAction.route), result, request);
      }
      const pkg = packageId ?? payload.package_id;
      const wh = options.getWeixinHost?.();
      if (wh && pkg === "opl-channel-weixin" && actionId === "package_contribution_execute") {
        const commandReadback = readback("opl-channel-weixin executeChannelAccessAction", [payload.ref ?? ""]);
        const entry = wh.appStatePatch()?.ui_contributions?.entries?.filter(view => view.package_id === pkg)
          .flatMap(view => view.commands ?? []).find(entry => entry.action_ref === payload.ref);
        if (!entry) throw errReq("Unknown Weixin channel action");
        let value;
        if (isDry) value = { status: "preview", confirmation_required: entry.confirmation_required };
        else if (entry.confirmation_required && payload.confirmed !== true) value = { status: "confirmation_required" };
        else value = await wh.executeChannelAccessAction({ package_id: pkg, ref: payload.ref, input: payload.input ?? {}, confirmed: payload.confirmed === true });
        return actionOwnerReceipt(commandReadback, value, request);
      }
      if (pkg === "opl-workbench-services" && actionId === "package_contribution_execute") {
        const commandReadback = readback("opl-workbench-services execute", [payload.ref ?? ""]);
        let value;
        if (isDry) value = workbenchServices.preview(payload.ref, payload.input ?? {});
        else if (payload.confirmed !== true) value = { status: "confirmation_required", confirmation_required: true };
        else value = await workbenchServices.execute(payload.ref, payload.input ?? {});
        return actionOwnerReceipt(commandReadback, value, request);
      }
      try {
        // Installation inputs belong to this Host, even if another client started opld.
        const shouldInjectFullRoot = actionId === "codex_install"
          || (actionId === "agy_install" && !Object.hasOwn(env, "OPL_FIRST_RUN_AGY_ARCHIVE"));
        const ownerPayload = shouldInjectFullRoot ? { ...payload, full_runtime_root: env.OPL_FULL_RUNTIME_HOME || null } : payload;
        // Framework owns the download's idle timeout. A slow download may keep
        // making progress beyond any fixed RPC deadline.
        const isEngineDownloadAction = ["codex_install", "agy_install", "agy_import", "engines_check_updates"].includes(actionId);
        const timeoutMs = isEngineDownloadAction && !isDry ? null : undefined;
        const value = await client.call("app.action.execute", { action_id: actionId, payload: ownerPayload, dry_run: isDry, ...(mode ? { mode } : {}), ...(packageId ? { package_id: packageId } : {}) }, timeoutMs);
        return actionOwnerReceipt(command, value, request);
      } catch (error) {
        if (error?.code !== "CONFIRMATION_REQUIRED") throw error;
        return actionOwnerReceipt(command, { status: "confirmation_required", blocked_reason: error.code }, request);
      }
    },
    async runManagedUpdate(operation = "status", previousResult) {
      if (!["check", "plan", "apply", "status", "activate"].includes(operation)) throw errReq(`Unsupported managed update operation: ${operation}`);
      if (["apply", "activate"].includes(operation) && readOnly()) throw errReq("Managed update is blocked in read-only mode", "blocked_read_only");
      if (operation === "activate") return codexRuntime(true);
      const result = operation === "apply"
        ? await client.call("pack.updateAll", { background: true })
        : operation === "status" && isObj(previousResult?.managed_update)
          ? previousResult
          : await client.call("pack.updatePlan", {});
      if (!Array.isArray(result?.managed_update?.components) || !result.managed_update.execution?.status) {
        throw errReq("Framework does not provide managed Package update results", "base_upgrade_required");
      }
      const { managed_update, ...details } = result;
      const runtime = operation === "status" ? await codexRuntime() : {};
      return { ...details, ...runtime, managed_update: { ...details, ...managed_update } };
    },
    async runStartupMaintenance() {
      if (readOnly()) throw errReq("Startup maintenance is blocked in read-only mode", "blocked_read_only");
      return { system_action: { status: "completed", details: await client.call("daemon.doctor", { includeFirstRun: false }) } };
    },
  };
}
export class OplFrameworkBridge extends EventEmitter {
  constructor(options = {}) {
    super();
    const { workspaceRoot, opl, candidateActionAllowlist = [], gatewayAccountLogin, codexApiKeyConfiguration, connectionAccessApproval, codex, env = process.env, stateDir, apiVersion, daemonBin, autoStart, client, clientKind } = options;
    this.codex = codex; this.hasCustomOpl = Boolean(opl);
    this.client = client ?? new OpldClient({ stateDir, env, apiVersion, daemonBin, autoStart, clientKind });
    this.client.on("event", (ev) => this.emit("event", ev));
    this.nativeWeixinHost = null; this.closePromise = null; this.startError = null; this.nativeWeixin = false;
    this.opl = opl ?? createOplPassthrough({ client: this.client, env, cwd: workspaceRoot, candidateActionAllowlist, getWeixinHost: () => this.nativeWeixinHost });
    const defaultApproval = async (req = {}) => {
      const isStr = typeof req === "string", keys = isObj(req) ? Object.keys(req) : null, requestId = isStr ? req : req?.requestId ?? req?.request_id;
      if ((!isStr && (!keys || keys.length !== 1 || (keys[0] !== "requestId" && keys[0] !== "request_id"))) || typeof requestId !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/.test(requestId)) throw errReq("requestId is invalid");
      try {
        const res = await this.client.call("connect.approveRequest", { request_id: requestId });
        return hasSecret(res) ? { ok: false, errorCode: "internal_contract_violation" } : { ok: true, stateRefreshRequired: true };
      } catch (err) {
        if (err?.rpcCode === -32003 || err?.code === "TRUSTED_HOST_REQUIRED") throw err;
        const c = [err?.data?.reason_code, err?.data?.code, err?.code].find((x) => typeof x === "string" && SAFE_CODE.test(x));
        return { ok: false, errorCode: c ?? "connection_authorization_approval_failed" };
      }
    };
    defaultApproval.approve = (requestId) => defaultApproval({ requestId });
    if (typeof connectionAccessApproval === "function") {
      if (typeof connectionAccessApproval.approve !== "function") connectionAccessApproval.approve = (requestId) => connectionAccessApproval({ requestId });
      this.connectionAccessApproval = connectionAccessApproval;
    } else this.connectionAccessApproval = defaultApproval;
    this.gatewayAccountLogin = gatewayAccountLogin ?? (async (req) => {
      if (!onlyKeys(req, ["email", "password"])) return { ok: false, errorCode: "invalid_request", stateRefreshRequired: false };
      const email = typeof req.email === "string" ? req.email.trim() : "", password = typeof req.password === "string" ? req.password : "";
      if (!email || !nonEmptyStr(password) || Buffer.byteLength(email + password) > 65_536) return { ok: false, errorCode: "invalid_request", stateRefreshRequired: false };
      try {
        const result = await this.client.call("connect.gateway.login", { email, password });
        const gateway = result?.gateway_account;
        if (leakedSecret(result, [password], [email]) || gateway?.surface_kind !== "opl_gateway_account_read_model.v1"
          || gateway.connection_mode !== "account" || gateway.account?.status !== "active"
          || !["connected", "setup_required", "attention_needed"].includes(gateway.status)) {
          return { ok: false, errorCode: "internal_contract_violation", stateRefreshRequired: false };
        }
        return { ok: true, stateRefreshRequired: true };
      } catch (err) {
        return { ok: false, errorCode: mapGwErr(err, "gateway_account_failed"), stateRefreshRequired: false };
      }
    });
    this.codexApiKeyConfiguration = codexApiKeyConfiguration ?? (async (req) => {
      if (!onlyKeys(req, ["apiKey"])) return { ok: false, errorCode: "invalid_request", stateRefreshRequired: false };
      const apiKey = typeof req.apiKey === "string" ? req.apiKey.trim() : "";
      if (!apiKey || Buffer.byteLength(apiKey, "utf8") > 65_536) return { ok: false, errorCode: "invalid_request", stateRefreshRequired: false };
      try {
        const result = await this.client.call("connect.configureCodexApiKey", { api_key: apiKey });
        if (leakedSecret(result, [apiKey])) return { ok: false, errorCode: "internal_contract_violation", stateRefreshRequired: false };
        if (result?.ok !== true) return { ok: false, errorCode: "codex_configuration_failed", stateRefreshRequired: false };
        return { ok: true, stateRefreshRequired: true };
      } catch (error) {
        return { ok: false, errorCode: mapGwErr(error, "codex_configuration_failed"), stateRefreshRequired: false };
      }
    });
  }
  async start(studioWeixin) {
    this.startError = null; this.nativeWeixin = studioWeixin !== undefined;
    if (!this.hasCustomOpl) {
      try { await this.client.connect(); }
      catch (err) {
        if (
          (err?.code !== "daemon_not_found" && !(err?.code === "daemon_unavailable" && !this.client.autoStart))
          || this.client.daemonBin || this.client.env?.OPL_DAEMON_BIN
        ) throw err;
        this.startError = err.code;
      }
    }
    if (!this.closePromise && studioWeixin && typeof studioWeixin.connect === "function" && this.codex?.channelCallbackAdapter && !this.nativeWeixinHost) {
      try {
        const host = await studioWeixin.connect(this.codex.channelCallbackAdapter);
        if (this.closePromise) {
          try { await host?.dispose?.(); } catch {}
        } else {
          this.nativeWeixinHost = host;
        }
      } catch {
        if (!this.closePromise) {
          this.nativeWeixinHost = {
            appStatePatch: () => ({
              ui_contributions: {
                surface_kind: "opl_app_ui_contributions_projection.v1",
                entries: [{
                  contribution_key: "opl-channel-weixin:channel-access",
                  contribution_id: "channel-access",
                  package_id: "opl-channel-weixin",
                  slot: "settings.section",
                  scope: "root",
                  contribution_kind: "view",
                  trust_tier: "declarative",
                  view: { view_id: "channel-access", view_type: "channel_access", data_ref: "weixin.channel-access#state" },
                  commands: [],
                }],
              },
            }),
            readChannelAccess: async () => ({
              schema_version: "opl-app-channel-access.v1",
              status: "unavailable",
              channel_id: "weixin",
              unavailable_reason: "projection_unavailable",
              actions: [],
              pending_pairings: [],
              authorized_users: [],
            }),
            executeChannelAccessAction: async () => { throw errReq("Weixin channel is unavailable", "provider_absent"); },
            dispose: async () => {},
          };
        }
      }
    }
    return this.capabilities();
  }
  hasNativeWeixinChannel() { return this.nativeWeixin; }
  capabilities() {
    return {
      available: !this.startError, transport: "opld_rpc", authorityBoundary: "app_bridge_no_domain_authority", connected: this.client.connected, apiVersion: this.client.serverApiVersion,
      ...(this.startError ? { reasonCode: this.startError } : {}),
      channelCallback: { schema: this.codex?.capabilities?.()?.channelCallbackSchema ?? null, status: "dormant", registered: false },
    };
  }
  close() {
    return (this.closePromise ??= Promise.allSettled([this.nativeWeixinHost?.dispose?.(), this.client.close()]).then(() => { this.nativeWeixinHost = null; }));
  }
}
