import { useMemo, useState } from "react";
import { Check, ShieldAlert, X } from "lucide-react";
import type { CodexPendingServerRequest } from "../bridge/oplBridge";

type ResponsePayload = { result?: unknown; error?: { code: number; message: string } };

type Props = {
  requests: CodexPendingServerRequest[];
  locale: "zh" | "en";
  developerDetails?: boolean;
  error?: string;
  onRespond(request: CodexPendingServerRequest, response: ResponsePayload): void | Promise<void>;
};

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function deny(message: string): ResponsePayload {
  return { error: { code: -32001, message } };
}

function UserInputRequest({
  request,
  locale,
  busy,
  onSubmit
}: {
  request: CodexPendingServerRequest;
  locale: "zh" | "en";
  busy: boolean;
  onSubmit: (response: ResponsePayload) => void;
}) {
  const params = request.params as { questions?: Array<{ id?: string; header?: string; question?: string; options?: Array<{ label?: string; description?: string }>; isSecret?: boolean }> };
  const questions = Array.isArray(params.questions) ? params.questions.filter((question) => typeof question.id === "string" && typeof question.question === "string") : [];
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const complete = questions.every((question) => Boolean(answers[question.id as string]?.trim()));
  return <>
    {questions.map((question) => {
      const id = question.id as string;
      return <label className="codex-server-request-field" key={id}>
        <span>{question.header || question.question}</span>
        <small>{question.question}</small>
        {question.options?.length ? <select disabled={busy} value={answers[id] ?? ""} onChange={(event) => setAnswers((current) => ({ ...current, [id]: event.currentTarget.value }))}>
          <option value="">{locale === "zh" ? "请选择" : "Choose"}</option>
          {question.options.map((option) => <option key={option.label} value={option.label}>{option.label}</option>)}
        </select> : <input disabled={busy} type={question.isSecret ? "password" : "text"} value={answers[id] ?? ""} onChange={(event) => setAnswers((current) => ({ ...current, [id]: event.currentTarget.value }))} />}
      </label>;
    })}
    <div className="codex-server-request-actions">
      <button type="button" className="secondary" disabled={busy} onClick={() => onSubmit(deny(locale === "zh" ? "用户拒绝提供输入。" : "The user declined to provide input."))}><X aria-hidden="true" size={14} />{locale === "zh" ? "拒绝" : "Decline"}</button>
      <button type="button" className="primary" disabled={busy || !complete} onClick={() => onSubmit({ result: { answers: Object.fromEntries(Object.entries(answers).map(([id, value]) => [id, { answers: [value] }])) } })}><Check aria-hidden="true" size={14} />{locale === "zh" ? "提交" : "Submit"}</button>
    </div>
  </>;
}

export function serializeElicitationContent(
  fields: ReadonlyArray<readonly [string, { title?: string; type?: string; enum?: string[] }]>,
  values: Record<string, string | boolean>
): Record<string, unknown> {
  const content: Record<string, unknown> = {};
  for (const [id, schema] of fields) {
    const raw = values[id];
    if (schema.type === "boolean") {
      content[id] = raw === true || raw === "true";
    } else if ((schema.type === "number" || schema.type === "integer") && typeof raw === "string" && raw.trim() !== "") {
      const parsed = Number(raw);
      content[id] = Number.isFinite(parsed) ? parsed : raw;
    } else {
      content[id] = typeof raw === "boolean" ? String(raw) : (raw ?? "");
    }
  }
  return content;
}

function ElicitationRequest({
  request,
  locale,
  busy,
  onSubmit
}: {
  request: CodexPendingServerRequest;
  locale: "zh" | "en";
  busy: boolean;
  onSubmit: (response: ResponsePayload) => void;
}) {
  const params = request.params as { message?: string; mode?: string; requestedSchema?: { properties?: Record<string, { title?: string; type?: string; enum?: string[] }> }; serverName?: string };
  const fields = useMemo(() => Object.entries(params.requestedSchema?.properties ?? {}), [params.requestedSchema]);
  const [values, setValues] = useState<Record<string, string | boolean>>(() =>
    Object.fromEntries(fields.map(([id, schema]) => [id, schema.type === "boolean" ? false : ""]))
  );
  return <>
    <p className="codex-server-request-message">{text(params.message) || (locale === "zh" ? "扩展服务请求补充输入。" : "An extension service requested input.")}</p>
    {fields.map(([id, schema]) => <label className="codex-server-request-field" key={id}>
      <span>{schema.title || id}</span>
      {schema.enum?.length ? (
        <select disabled={busy} value={typeof values[id] === "string" ? values[id] : ""} onChange={(event) => setValues((current) => ({ ...current, [id]: event.currentTarget.value }))}>
          <option value="">{locale === "zh" ? "请选择" : "Choose"}</option>
          {schema.enum.map((value) => <option key={value} value={value}>{value}</option>)}
        </select>
      ) : schema.type === "boolean" ? (
        <input disabled={busy} type="checkbox" checked={values[id] === true || values[id] === "true"} onChange={(event) => setValues((current) => ({ ...current, [id]: event.currentTarget.checked }))} />
      ) : (
        <input disabled={busy} type={schema.type === "number" || schema.type === "integer" ? "number" : "text"} value={typeof values[id] === "string" ? values[id] : ""} onChange={(event) => setValues((current) => ({ ...current, [id]: event.currentTarget.value }))} />
      )}
    </label>)}
    <div className="codex-server-request-actions">
      <button type="button" className="secondary" disabled={busy} onClick={() => onSubmit({ result: { action: "decline" } })}><X aria-hidden="true" size={14} />{locale === "zh" ? "拒绝" : "Decline"}</button>
      <button type="button" className="primary" disabled={busy} onClick={() => onSubmit({ result: { action: "accept", content: serializeElicitationContent(fields, values) } })}><Check aria-hidden="true" size={14} />{locale === "zh" ? "提交" : "Submit"}</button>
    </div>
  </>;
}

export function CodexServerRequestPanel({ requests, locale, developerDetails = false, error, onRespond }: Props) {
  const [busyIds, setBusyIds] = useState<Set<string | number>>(() => new Set());
  if (!requests.length && !error) return null;

  const submitResponse = async (request: CodexPendingServerRequest, response: ResponsePayload) => {
    if (busyIds.has(request.id)) return;
    setBusyIds((prev) => new Set(prev).add(request.id));
    try {
      await onRespond(request, response);
    } finally {
      setBusyIds((prev) => {
        const next = new Set(prev);
        next.delete(request.id);
        return next;
      });
    }
  };

  const copy = locale === "zh"
    ? { title: "需要你的确认", command: "命令执行确认", file: "文件修改确认", permission: "额外权限申请", input: "需要补充信息", elicitation: "扩展服务输入确认", unknown: "待确认操作请求", unavailable: "此请求暂不支持在界面中直接确认。" }
    : { title: "Confirmation required", command: "Command approval", file: "File change approval", permission: "Additional permissions", input: "More information needed", elicitation: "Extension input request", unknown: "Pending request", unavailable: "This request has no safe UI projection." };
  return <section className="codex-server-request-panel" aria-live="assertive">
    <header><ShieldAlert aria-hidden="true" size={16} /><strong>{copy.title}</strong><span>{requests.length}</span></header>
    {error ? <p className="dialog-error" role="alert">{error}</p> : null}
    {requests.map((request) => {
      const params = request.params as Record<string, unknown>;
      const busy = busyIds.has(request.id);
      const title = request.method === "item/commandExecution/requestApproval" ? copy.command
        : request.method === "item/fileChange/requestApproval" ? copy.file
          : request.method === "item/permissions/requestApproval" ? copy.permission
            : request.method === "item/tool/requestUserInput" ? copy.input
              : request.method === "mcpServer/elicitation/request" ? copy.elicitation
                : copy.unknown;
      const reason = text(params.reason) || text(params.command) || text(params.serverName);
      return <article className="codex-server-request" key={`${request.method}:${request.id}`}>
        <div className="codex-server-request-heading">
          <strong>{title}</strong>
          {developerDetails ? <code>{String(request.id)}</code> : null}
        </div>
        {reason ? <p className="codex-server-request-message">{reason}</p> : null}
        {request.method === "item/tool/requestUserInput" ? <UserInputRequest request={request} locale={locale} busy={busy} onSubmit={(resp) => void submitResponse(request, resp)} />
          : request.method === "mcpServer/elicitation/request" ? <ElicitationRequest request={request} locale={locale} busy={busy} onSubmit={(resp) => void submitResponse(request, resp)} />
            : request.method === "item/commandExecution/requestApproval" || request.method === "item/fileChange/requestApproval" ? <div className="codex-server-request-actions">
              <button type="button" className="secondary" disabled={busy} onClick={() => void submitResponse(request, { result: { decision: "decline" } })}><X aria-hidden="true" size={14} />{locale === "zh" ? "拒绝" : "Decline"}</button>
              <button type="button" className="primary" disabled={busy} onClick={() => void submitResponse(request, { result: { decision: "accept" } })}><Check aria-hidden="true" size={14} />{locale === "zh" ? "允许" : "Allow"}</button>
            </div>
              : request.method === "item/permissions/requestApproval" ? <div className="codex-server-request-actions">
                <button type="button" className="secondary" disabled={busy} onClick={() => void submitResponse(request, deny(locale === "zh" ? "用户拒绝额外权限。" : "The user declined additional permissions."))}><X aria-hidden="true" size={14} />{locale === "zh" ? "拒绝" : "Decline"}</button>
                <button type="button" className="primary" disabled={busy} onClick={() => void submitResponse(request, { result: { permissions: params.permissions ?? {}, scope: "turn" } })}><Check aria-hidden="true" size={14} />{locale === "zh" ? "本轮允许" : "Allow this turn"}</button>
              </div>
                : <><p className="codex-server-request-message">{copy.unavailable}</p><button type="button" className="secondary" disabled={busy} onClick={() => void submitResponse(request, deny("Unsupported server request UI."))}><X aria-hidden="true" size={14} />{locale === "zh" ? "拒绝" : "Decline"}</button></>}
      </article>;
    })}
  </section>;
}
