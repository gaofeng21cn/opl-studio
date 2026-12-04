import { useEffect, useRef, useState } from "react";
import { AppBridge, PostMessageTransport, type McpUiStyles } from "@modelcontextprotocol/ext-apps/app-bridge";
import type { McpAppDescriptor, McpAppSession, McpAppProps, McpAppsBridge, McpAppOpen } from "@gaofeng21cn/opl-host-contracts";
import { Button, Input, PluginErrorBoundary } from "@gaofeng21cn/opl-dsh-adapters/ui-kit";
import { EcosystemFilePreview } from "@gaofeng21cn/opl-dsh-adapters/workspace-preview";
import {
  allowedMcpLink,
  extractMcpAuthorizationRequired,
  modelContextText,
  parseMcpResourceSettingsLink,
  readMcpNavigation,
  rememberMcpNavigation,
  resolvedMcpTheme,
  resolveMcpNavigation,
  sandboxDocument,
  workspaceArtifactLink,
  workspaceArtifactPath,
  type McpAuthorizationRequired,
  type WorkspaceArtifact
} from "./mcpAppHost";
import "./mcp-apps.css";

function descriptorId(app: McpAppDescriptor): string {
  return app.miniAppId || `mcp:${app.server}:${app.resourceUri}`;
}

function launchTool(app: McpAppDescriptor): string {
  return app.launchTool || app.tool;
}

function initialInputs(app: McpAppDescriptor | undefined): Record<string, string> {
  if (!app) return {};
  return Object.fromEntries(Object.entries(app.inputSchema.properties ?? {})
    .filter(([, field]) => field.default !== undefined)
    .map(([name, field]) => [name, typeof field.default === "string" ? field.default : JSON.stringify(field.default)]));
}

function missingRequiredInput(app: McpAppDescriptor | undefined, inputs: Record<string, string>): boolean {
  return Boolean(app?.inputSchema.required?.some(name => !String(inputs[name] ?? "").trim()));
}

function readinessLabel(app: McpAppDescriptor, zh: boolean): string {
  if (app.readiness === "replay_only") return zh ? "仅可从会话结果打开" : "Open from a conversation result";
  if (app.readiness === "input_required") return zh ? "需要输入" : "Input required";
  return zh ? "可打开" : "Ready to open";
}

export function McpAppFrame({ session, bridge: host, locale, onContext, onMessage, onNavigate, onNavigation, onAuthorizationRequired, fillHeight = false }: McpAppProps & {
  session: McpAppSession;
  fillHeight?: boolean;
  onNavigate?: (url: string) => void;
  onNavigation?: (value: unknown) => void;
  onAuthorizationRequired?: (auth: McpAuthorizationRequired) => void;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const activeBridge = useRef<AppBridge | null>(null);
  const [error, setError] = useState("");
  const [ready, setReady] = useState(false);
  const [height, setHeight] = useState(580);
  const [expanded, setExpanded] = useState(false);
  const [link, setLink] = useState<string | null>(null);
  const [artifact, setArtifact] = useState<WorkspaceArtifact | null>(null);
  const handlers = useRef({ onContext, onMessage, locale, onNavigate, onNavigation, onAuthorizationRequired });
  handlers.current = { onContext, onMessage, locale, onNavigate, onNavigation, onAuthorizationRequired };
  useEffect(() => { activeBridge.current?.setHostContext({ displayMode: expanded ? "fullscreen" : "inline" }); }, [expanded]);
  useEffect(() => { activeBridge.current?.setHostContext({ locale: locale === "zh" ? "zh-CN" : "en" }); }, [locale]);
  useEffect(() => {
    const auth = extractMcpAuthorizationRequired(session.result);
    if (auth) handlers.current.onAuthorizationRequired?.(auth);
  }, [session.id, session.result]);
  useEffect(() => {
    const iframe = frame.current!;
    let disposed = false;
    const requireActive = () => { if (disposed) throw new Error("MCP App is closed"); };
    const binding = { id: session.id, threadId: session.threadId };
    const initializationTimeout = setTimeout(() => setError(handlers.current.locale === "zh" ? "界面加载超时，请关闭后重新打开。" : "The UI took too long to load. Close it and open it again."), 20_000);
    const dark = window.matchMedia("(prefers-color-scheme: dark)");
    const theme = () => resolvedMcpTheme(getComputedStyle(document.documentElement).colorScheme, dark.matches);
    const styles = () => {
      const rootStyle = getComputedStyle(document.documentElement);
      const body = getComputedStyle(document.body);
      const token = (name: string) => body.getPropertyValue(name).trim() || rootStyle.getPropertyValue(name).trim() || undefined;
      const contentFontSize = token("--opl-content-font-size") || token("--dsh-content-font-size") || token("--dsw-font-s-14-font-size");
      // The SDK permits subsets; its generated Record type requires a cast for omitted keys.
      return { variables: {
        "--font-sans": body.fontFamily,
        "--font-mono": token("--ds-font-family-code") || "monospace",
        "--color-background-primary": token("--dsw-alias-bg-base"),
        "--color-background-secondary": token("--dsw-alias-bg-layer-1"),
        "--color-background-tertiary": token("--dsw-alias-bg-module-platform"),
        "--color-text-primary": token("--dsw-alias-label-primary"),
        "--color-text-secondary": token("--dsw-alias-label-secondary"),
        "--color-text-inverse": token("--dsw-alias-label-primary-foreground"),
        "--color-text-info": token("--dsw-alias-state-business-primary"),
        "--color-accent-primary": token("--dsw-alias-state-business-primary"),
        "--color-text-danger": token("--dsw-alias-state-error-primary"),
        "--color-text-warning": token("--dsw-alias-state-warn-label"),
        "--color-text-success": token("--dsw-alias-state-success-primary"),
        "--color-border-primary": token("--dsw-alias-border-l2"),
        "--color-ring-primary": token("--dsw-alias-state-business-primary"),
        "--border-radius-sm": token("--dsw-radius-sm"),
        "--border-radius-md": token("--dsw-radius-md"),
        "--border-radius-lg": token("--dsw-radius-lg"),
        "--font-text-md-size": contentFontSize,
        "--opl-content-font-size": contentFontSize,
        "--font-text-md-line-height": token("--dsw-font-s-14-line-height")
      } as unknown as McpUiStyles };
    };
    const appBridge = new AppBridge(null, { name: "OPL App", version: "1.0.0" }, {
      serverTools: {}, serverResources: {}, openLinks: {}, updateModelContext: { text: {} }, message: { text: {} }
    }, { hostContext: { theme: theme(), styles: styles(), locale: handlers.current.locale === "zh" ? "zh-CN" : "en", displayMode: "inline", availableDisplayModes: ["inline", "fullscreen"], containerDimensions: { width: iframe.clientWidth, maxHeight: fillHeight ? iframe.clientHeight : 1400 } } });
    activeBridge.current = appBridge;
    appBridge.oncalltool = async params => {
      requireActive();
      try {
        const result = await host.callMcpAppTool({ ...binding, name: params.name, arguments: params.arguments });
        const auth = extractMcpAuthorizationRequired(result);
        if (auth) handlers.current.onAuthorizationRequired?.(auth);
        return result;
      } catch (reason) {
        const auth = extractMcpAuthorizationRequired(reason);
        if (auth) handlers.current.onAuthorizationRequired?.(auth);
        throw reason;
      }
    };
    appBridge.onreadresource = params => { requireActive(); return host.readMcpAppResource({ ...binding, uri: params.uri }); };
    appBridge.onlistresources = async () => ({ resources: session.resources });
    appBridge.onlistresourcetemplates = async () => ({ resourceTemplates: [] });
    appBridge.onupdatemodelcontext = async params => { requireActive(); if (params.structuredContent?.navigation) handlers.current.onNavigation?.(params.structuredContent.navigation); handlers.current.onContext(session.threadId, modelContextText(session.server, params)); return {}; };
    appBridge.onmessage = async params => {
      requireActive();
      const text = params.content.filter(block => block.type === "text").map(block => block.text).join("\n");
      if (!text || text.length > 16_384) return { isError: true };
      handlers.current.onMessage(session.threadId, text);
      return {};
    };
    appBridge.onopenlink = async ({ url }) => {
      requireActive();
      const settingsTarget = parseMcpResourceSettingsLink(url);
      if (settingsTarget) {
        handlers.current.onAuthorizationRequired?.({
          code: "authorization_required",
          ...(settingsTarget.packageId ? { packageId: settingsTarget.packageId } : {}),
          ...(settingsTarget.resourceId ? { resourceId: settingsTarget.resourceId } : {})
        });
        return {};
      }
      if (url.startsWith("ui://") && handlers.current.onNavigate) {
        try { handlers.current.onNavigate(url); return {}; }
        catch (reason) { setError(String(reason)); return { isError: true }; }
      }
      const local = workspaceArtifactLink(url);
      if (local) {
        if (!host.readThread || !host.readThreadWorkspaceBytes || !host.accessThreadWorkspace || !host.listThreadWorkspace) return { isError: true };
        try {
          const thread = await host.readThread({ threadId: session.threadId });
          requireActive();
          setArtifact({ ...local, path: workspaceArtifactPath(local.path, thread.workspace) });
          setError("");
          return {};
        } catch (reason) { requireActive(); setError(String(reason)); return { isError: true }; }
      }
      const safe = allowedMcpLink(url);
      if (!safe) return { isError: true };
      setLink(safe); return {};
    };
    appBridge.onrequestdisplaymode = async ({ mode }) => { requireActive(); const expanded = mode === "fullscreen"; setExpanded(expanded); return { mode: expanded ? "fullscreen" : "inline" }; };
    appBridge.addEventListener("sizechange", ({ height }) => { if (!fillHeight && height && Number.isFinite(height)) setHeight(Math.max(240, Math.min(1400, height))); });
    appBridge.addEventListener("initialized", () => {
      if (disposed) return;
      clearTimeout(initializationTimeout); setReady(true);
      void appBridge.sendToolInput({ arguments: session.arguments }).catch(() => {});
      void appBridge.sendToolResult(session.result).catch(() => {});
    });
    const updateAppearance = () => appBridge.setHostContext({ theme: theme(), styles: styles() });
    dark.addEventListener("change", updateAppearance);
    const appearanceObserver = new MutationObserver(updateAppearance);
    const appearanceAttributes = { attributes: true, attributeFilter: ["style", "class", "data-theme", "data-font-size", "data-ds-theme-source", "data-ds-dark-theme"] };
    appearanceObserver.observe(document.documentElement, appearanceAttributes);
    appearanceObserver.observe(document.body, appearanceAttributes);
    const resize = new ResizeObserver(() => appBridge.setHostContext({ containerDimensions: { width: iframe.clientWidth, maxHeight: fillHeight ? iframe.clientHeight : 1400 } }));
    resize.observe(iframe);
    void appBridge.connect(new PostMessageTransport(iframe.contentWindow!, iframe.contentWindow!)).then(() => {
      if (!disposed) iframe.srcdoc = sandboxDocument(session.resource);
    }).catch(reason => { if (!disposed) setError(String(reason)); });
    return () => {
      disposed = true; activeBridge.current = null; clearTimeout(initializationTimeout); resize.disconnect(); appearanceObserver.disconnect(); dark.removeEventListener("change", updateAppearance);
      void appBridge.teardownResource({}, { timeout: 1000 }).catch(() => {}).finally(() => appBridge.close());
    };
  }, [session.id, host, fillHeight]);
  return <div className={`${expanded ? "opl-mcp-app-expanded" : "opl-mcp-app-frame"}${fillHeight ? " opl-mcp-app-fill" : ""}`}>
    {!ready && !error ? <p role="status">{locale === "zh" ? "正在加载工作台…" : "Loading workbench…"}</p> : null}
    {error ? <p role="alert">{error}</p> : null}
    {artifact && host.readThreadWorkspaceBytes && host.accessThreadWorkspace && host.listThreadWorkspace ? <EcosystemFilePreview
      threadId={session.threadId} relativePath={artifact.path} locale={locale}
      startSeconds={artifact.startSeconds} endSeconds={artifact.endSeconds}
      nativeFileAccess={host.platformCapabilities?.nativeWorkspaceFileAccess === true}
      readBytes={(request) => host.readThreadWorkspaceBytes!({ ...request, threadId: session.threadId })}
      listWorkspace={(request) => host.listThreadWorkspace!({ ...request, threadId: session.threadId })}
      accessWorkspace={(request) => host.accessThreadWorkspace!({ ...request, threadId: session.threadId })}
      onClose={() => setArtifact(null)} /> : null}
    {link ? <p><a href={link} target="_blank" rel="noopener noreferrer">{locale === "zh" ? "打开外部链接" : "Open external link"}</a></p> : null}
    {expanded ? <Button variant="outline" onClick={() => setExpanded(false)}>{locale === "zh" ? "退出展开" : "Exit expanded view"}</Button> : null}
    <iframe ref={frame} title={session.title} sandbox="allow-scripts allow-downloads" referrerPolicy="no-referrer" style={{ display: artifact ? "none" : undefined, width: "100%", height: fillHeight ? "100%" : expanded ? "80vh" : height, border: 0, background: "transparent" }}/>
  </div>;
}

export function McpAppWorkspace(props: McpAppProps) {
  const { bridge, threadId, locale, revision } = props;
  const [apps, setApps] = useState<McpAppDescriptor[]>([]);
  const [loading, setLoading] = useState(Boolean(threadId));
  const [catalogAttempt, setCatalogAttempt] = useState(0);
  const [catalogError, setCatalogError] = useState("");
  const [selected, setSelected] = useState("");
  const [inputs, setInputs] = useState<Record<string, string>>({});
  const [session, setSession] = useState<McpAppSession | null>(null);
  const [busy, setBusy] = useState(false);
  const [returnTo, setReturnTo] = useState<McpAppOpen | null>(null);
  function inputsFor(app: McpAppDescriptor | undefined) {
    const recent = app && threadId ? readMcpNavigation(threadId, app) : {};
    return { ...initialInputs(app), ...Object.fromEntries(Object.entries(recent).map(([key, value]) => [key, typeof value === "string" ? value : JSON.stringify(value)])) };
  }
  const [error, setError] = useState("");
  const [authRequired, setAuthRequired] = useState<McpAuthorizationRequired | null>(null);
  const moreMenuRef = useRef<HTMLDetailsElement>(null);
  const generation = useRef(0);
  const active = useRef<{ view: McpAppSession; owner: McpAppsBridge } | null>(null);
  const pending = useRef<Promise<void>>(Promise.resolve());
  const consumedEntry = useRef<McpAppProps["preferredEntry"]>(undefined);
  const zh = locale === "zh";

  useEffect(() => {
    const handlePointerDown = (event: MouseEvent) => {
      const details = moreMenuRef.current;
      if (details?.open && !details.contains(event.target as Node)) {
        details.open = false;
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && moreMenuRef.current?.open) {
        moreMenuRef.current.open = false;
      }
    };
    document.addEventListener("mousedown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, []);

  async function release() {
    const previous = active.current;
    if (!previous) return;
    try { await previous.owner.closeMcpApp(previous.view); }
    catch (reason) {
      // A connection reset may already have revoked the ephemeral binding.
      if (!/mcp_app_closed|already closed|closed or belongs/i.test(String(reason))) throw reason;
    }
    if (active.current === previous) active.current = null;
  }
  function transition(request?: McpAppOpen) {
    const ticket = ++generation.current;
    setBusy(true); setError(""); setAuthRequired(null); setSession(null);
    pending.current = pending.current.catch(() => {}).then(async () => {
      await release();
      if (!request || ticket !== generation.current) return;
      const view = await bridge.openMcpApp(request);
      active.current = { view, owner: bridge };
      if (ticket !== generation.current) { await release(); return; }
      setSelected(view.miniAppId);
      setSession(view);
    }).catch(reason => {
      if (ticket === generation.current) {
        setError(String(reason));
        const auth = extractMcpAuthorizationRequired(reason);
        if (auth) setAuthRequired(auth);
      }
    }).finally(() => { if (ticket === generation.current) setBusy(false); });
  }
  useEffect(() => {
    setApps([]); setSelected(""); setInputs({}); setReturnTo(null); setSession(null); setBusy(false); setError(""); setAuthRequired(null);
    return () => {
      generation.current++;
      pending.current = pending.current.catch(() => {}).then(release).catch(() => {});
    };
  }, [bridge, threadId]);
  useEffect(() => {
    let live = true;
    setCatalogError(""); setLoading(Boolean(threadId));
    if (threadId) void bridge.listMcpApps({ threadId })
      .then(value => { if (live) setApps(value.apps); })
      .catch(reason => { if (live) setCatalogError(String(reason)); })
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [bridge, threadId, revision, catalogAttempt]);
  useEffect(() => {
    if (!props.launch || props.launch.threadId !== threadId) return;
    transition(props.launch);
  }, [bridge, threadId, props.launch]);
  useEffect(() => {
    if (loading || catalogError) return;
    const entry = props.preferredEntry;
    if (threadId && apps.length && entry && entry !== consumedEntry.current && !props.launch) {
      consumedEntry.current = entry;
      try {
        const target = resolveMcpNavigation(`${entry.resourceUri}#${encodeURIComponent(JSON.stringify(entry.arguments))}`, apps);
        setSelected(descriptorId(target.app));
        const values = { ...initialInputs(target.app), ...Object.fromEntries(Object.entries(target.arguments).map(([key, value]) => [key, typeof value === "string" ? value : JSON.stringify(value)])) };
        setInputs(values);
        if (target.app.readiness === "ready" && !missingRequiredInput(target.app, values)) {
          transition({ threadId, server: target.app.server, tool: launchTool(target.app), miniAppId: descriptorId(target.app), arguments: target.arguments });
        }
      } catch (reason) { setError(String(reason)); }
      props.onPreferredEntryConsumed?.(entry);
      return;
    }
    if (selected && apps.some(app => descriptorId(app) === selected)) return;
    // A completed call may arrive before the catalog. Match its exact resource
    // when the directory arrives without reopening or replacing that call.
    const view = active.current?.view;
    const match = view && apps.find(app => app.server === view.server && app.resourceUri === view.resource.uri);
    const next = match || apps[0];
    setSelected(next ? descriptorId(next) : "");
    setInputs(inputsFor(next));
    if (view && !match) transition();
  }, [apps, loading, catalogError, props.preferredEntry, props.launch, threadId]);
  const current = apps.find(app => descriptorId(app) === selected) ?? apps[0];
  const currentSession = session && current && session.miniAppId === descriptorId(current) ? session : null;
  const requiredInputMissing = missingRequiredInput(current, inputs);
  const sessionLabel = (app: McpAppDescriptor) => session?.miniAppId === descriptorId(app)
    ? (zh ? "界面已打开" : "UI open")
    : busy && descriptorId(app) === selected ? (zh ? "处理中…" : "Opening…") : (zh ? "界面未打开" : "UI closed");
  function select(app: McpAppDescriptor) {
    if (descriptorId(app) === selected) return;
    setSelected(descriptorId(app)); setInputs(inputsFor(app)); setReturnTo(null); transition();
  }
  function navigate(url: string) {
    if (!threadId || !session) return;
    const target = resolveMcpNavigation(url, apps);
    const args = Object.keys(target.arguments).length ? target.arguments : readMcpNavigation(threadId, target.app);
    if (target.app.inputSchema.required?.some(key => args[key] === undefined)) throw new Error(zh ? "专用界面需要补充输入，请从应用列表打开。" : "Select this app in the directory to complete its required inputs.");
    const previousNavigation = current ? readMcpNavigation(threadId, current) : {};
    setReturnTo({ threadId, server: session.server, tool: session.tool, miniAppId: session.miniAppId,
      arguments: Object.keys(previousNavigation).length ? previousNavigation : session.arguments });
    setSelected(descriptorId(target.app)); setInputs(inputsFor(target.app));
    transition({ threadId, server: target.app.server, tool: launchTool(target.app), miniAppId: descriptorId(target.app), arguments: args });
  }
  function open() {
    if (!current || !current.readOnly || requiredInputMissing || !threadId || busy || currentSession) return;
    try {
      const args = Object.fromEntries(Object.entries(inputs).filter(([, value]) => value !== "").map(([name, value]) => {
        const type = current.inputSchema.properties?.[name]?.type;
        try { return [name, type && type !== "string" ? JSON.parse(value) : value]; }
        catch { throw new Error(zh ? `请检查“${current.inputSchema.properties?.[name]?.title || name}”的格式。` : `Check the format of “${current.inputSchema.properties?.[name]?.title || name}”.`); }
      }));
      transition({ threadId, miniAppId: descriptorId(current), server: current.server, tool: launchTool(current), arguments: args });
    } catch (reason) { setError(String(reason)); }
  }
  return <section className="opl-mcp-app-workspace" aria-label={zh ? "应用" : "Apps"}>
    <header className="opl-mcp-app-header">
      {returnTo ? <Button variant="outline" type="button" disabled={busy} onClick={() => { const target = returnTo; setReturnTo(null); transition(target); }}>{zh ? "返回上一界面" : "Back to previous app"}</Button> : null}
      <label className="opl-mcp-app-switcher"><span>{zh ? "应用" : "App"}</span>
        <span className="opl-mcp-app-select"><select className="opl-mcp-app-select-control" aria-label={zh ? "当前应用" : "Current app"} disabled={!apps.length} value={current ? descriptorId(current) : ""} onChange={event => { const app = apps.find(entry => descriptorId(entry) === event.target.value); if (app) select(app); }}>
          {!apps.length ? <option value="">{zh ? "选择应用" : "Choose an app"}</option> : apps.map(app => <option key={descriptorId(app)} value={descriptorId(app)}>{app.title}</option>)}
        </select></span>
      </label>
      {current ? <>
        <span className="opl-mcp-app-session-state" role="status" data-started={Boolean(currentSession)}>{sessionLabel(current)}</span>
        {currentSession ? <Button variant="outline" type="button" onClick={() => { setInputs(inputsFor(current)); transition(); }}>{zh ? "关闭界面" : "Close UI"}</Button> : <Button variant="primary" className="opl-mcp-app-start" type="button" disabled={!current.readOnly || requiredInputMissing || !threadId || busy} onClick={open}>{busy ? (zh ? "处理中…" : "Opening…") : error ? (zh ? "重新打开" : "Retry opening") : (zh ? "打开界面" : "Open UI")}</Button>}
      </> : null}
      <details ref={moreMenuRef} className="opl-mcp-app-menu">
        <summary className="opl-mcp-app-menu-trigger">{zh ? "更多" : "More"}</summary>
        <div onClick={event => { if ((event.target as HTMLElement).closest("button")) event.currentTarget.closest("details")?.removeAttribute("open"); }}>
          {threadId ? <Button variant="outline" type="button" disabled={loading} onClick={() => setCatalogAttempt(value => value + 1)}>{zh ? "刷新目录" : "Refresh directory"}</Button> : null}
          {props.onManage ? <Button variant="outline" type="button" onClick={props.onManage}>{zh ? "软件中心" : "Software Center"}</Button> : null}
          <p>{zh ? "关闭或切换仅收起界面，后台任务继续运行。安装、更新和启停请到软件中心。" : "Closing or switching only closes the UI. Background tasks continue. Install, update, and enable apps in Software Center."}</p>
        </div>
      </details>
      {props.onConversation ? <Button variant="outline" type="button" onClick={props.onConversation}>{zh ? "返回对话" : "Back to chat"}</Button> : null}
    </header>
    {!threadId ? <div className="opl-mcp-app-empty"><strong>{zh ? "先打开或新建一个对话" : "Open or start a conversation first"}</strong><p>{zh ? "专用界面会复用对应对话的工作目录与连接授权。点击下方前往对话页选择已有对话或发起新对话后，即可在此打开界面。" : "Interactive apps reuse that conversation’s workspace and connection permissions. Open an existing conversation or start a new one first."}</p><div className="opl-mcp-auth-actions">{props.onConversation ? <Button variant="primary" type="button" onClick={props.onConversation}>{zh ? "前往对话" : "Go to conversation"}</Button> : null}{props.onManage ? <Button variant="outline" type="button" onClick={props.onManage}>{zh ? "打开软件中心" : "Open Software Center"}</Button> : null}</div></div> : null}
    {threadId && loading ? <p className="opl-mcp-app-notice" role="status">{zh ? "正在加载可用应用…" : "Loading available apps…"}</p> : null}
    {catalogError ? <div className="opl-mcp-app-error"><p role="alert">{catalogError.includes("mcp_app_thread_busy") ? (zh ? "此对话的连接正在由另一窗口使用。请选择其他对话，或在另一窗口释放连接后重试。" : "This conversation's connection is in use by another window. Choose another conversation or retry after that window releases it.") : (zh ? "应用连接未就绪，请重新连接目录；也可到软件中心检查连接。" : "App connections are not ready. Retry the directory or check Software Center.")}</p><details><summary>{zh ? "错误详情" : "Error details"}</summary><p>{catalogError}</p></details><Button variant="outline" type="button" onClick={() => setCatalogAttempt(value => value + 1)}>{zh ? "重试目录" : "Retry directory"}</Button>{props.onConversation ? <Button variant="outline" type="button" onClick={props.onConversation}>{zh ? "选择对话" : "Choose a conversation"}</Button> : null}</div> : null}
    {threadId && !loading && !apps.length && !catalogError ? <div className="opl-mcp-app-empty"><strong>{zh ? "当前对话暂无可用的专用界面" : "No interactive apps are available in this conversation"}</strong><p>{zh ? "前往软件中心检查安装与连接，再返回对话刷新目录。" : "Check installation and connections in Software Center, then refresh this directory."}</p>{props.onManage ? <Button variant="outline" type="button" onClick={props.onManage}>{zh ? "打开软件中心" : "Open Software Center"}</Button> : null}</div> : null}
    {authRequired ? (
      <section className="opl-mcp-auth-banner" data-testid="opl-mcp-auth-required" role="alert">
        <p>{zh ? "该应用需要资料库或连接授权才能继续。" : "This app requires library or connection authorization to continue."}</p>
        {authRequired.message ? <p className="opl-mcp-app-notice">{authRequired.message}</p> : null}
        <div className="opl-mcp-auth-actions">
          {props.onOpenResourceSettings ? (
            <Button
              type="button"
              size="sm"
              variant="primary"
              onClick={() => props.onOpenResourceSettings?.({
                section: "libraries",
                ...(authRequired.packageId ? { packageId: authRequired.packageId } : {}),
                ...(authRequired.resourceId ? { resourceId: authRequired.resourceId } : {})
              })}
            >
              {zh ? "前往资料与连接授权" : "Authorize in Libraries & Connections"}
            </Button>
          ) : null}
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={busy || !current || !current.readOnly || !threadId}
            onClick={() => {
              setAuthRequired(null);
              if (current && current.readOnly && threadId && !missingRequiredInput(current, inputs)) {
                open();
              } else {
                setCatalogAttempt(value => value + 1);
              }
            }}
          >
            {zh ? "重试" : "Retry"}
          </Button>
        </div>
      </section>
    ) : null}
    {threadId && current ? <div className="opl-mcp-app-surface" aria-busy={busy}>
        {!currentSession ? <div className="opl-mcp-app-launch">
          <h3>{current.title}</h3>
          {current.description ? <p>{current.description}</p> : null}
          <p className="opl-mcp-app-notice">{readinessLabel(current, zh)}</p>
        </div> : null}
        {error ? <div className="opl-mcp-app-error">{current.readOnly && threadId && !current.inputSchema.required?.length ? <Button variant="outline" type="button" disabled={busy} onClick={() => { rememberMcpNavigation(threadId, current, {}); setInputs(initialInputs(current)); transition({threadId, server: current.server, tool: launchTool(current), miniAppId: descriptorId(current), arguments: {}}); }}>{zh ? "从首页打开" : "Open from home"}</Button> : null}<p role="alert">{zh ? "界面未能打开或关闭，请重试，也可以选择其他应用。" : "The UI could not open or close. Retry or select another app."}</p><details><summary>{zh ? "错误详情" : "Error details"}</summary><p>{error}</p></details></div> : null}
        {!currentSession && current.readOnly && Object.keys(current.inputSchema.properties ?? {}).length ? <details className="opl-mcp-app-options" open={requiredInputMissing}><summary>{zh ? "打开选项" : "Open options"}</summary>{Object.entries(current.inputSchema.properties ?? {}).map(([name, field]) => <label key={name}><span>{field.title || name}{current.inputSchema.required?.includes(name) ? (zh ? "（必填）" : " (required)") : ""}</span><Input required={current.inputSchema.required?.includes(name)} disabled={busy} value={inputs[name] ?? ""} placeholder={field.description} onChange={event => setInputs(values => ({ ...values, [name]: event.target.value }))}/></label>)}</details> : null}
        {!currentSession && !current.readOnly ? <p className="opl-mcp-app-notice">{zh ? "从会话中的已完成工具结果打开这个应用。" : "Open this app from a completed tool result in the conversation."}</p> : null}
        {!currentSession && requiredInputMissing ? <p className="opl-mcp-app-notice" role="status">{zh ? "请先填写必填项。" : "Complete the required fields first."}</p> : null}
        {currentSession ? (
          <PluginErrorBoundary
            pluginId={currentSession.server}
            pluginLabel={currentSession.title}
            locale={locale}
            onOpenSoftwareCenter={props.onManage}
            resetKey={currentSession.id}
          >
            <McpAppFrame
              key={currentSession.id}
              {...props}
              session={currentSession}
              fillHeight
              onNavigate={navigate}
              onNavigation={value => { if (current && threadId) rememberMcpNavigation(threadId, current, value); }}
              onAuthorizationRequired={auth => setAuthRequired(auth)}
            />
          </PluginErrorBoundary>
        ) : null}
    </div> : null}
  </section>;
}
