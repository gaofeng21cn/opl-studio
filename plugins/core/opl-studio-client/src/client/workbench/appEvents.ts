export function eventMethod(event: unknown): string {
  if (typeof event === "object" && event && "method" in event && typeof (event as { method?: unknown }).method === "string") {
    return (event as { method: string }).method;
  }
  if (typeof event === "object" && event && "type" in event && typeof (event as { type?: unknown }).type === "string") {
    return (event as { type: string }).type;
  }
  return "";
}

export function eventParams(event: unknown): Record<string, unknown> {
  return typeof event === "object" && event && "params" in event && typeof (event as { params?: unknown }).params === "object"
    ? ((event as { params: Record<string, unknown> }).params ?? {})
    : {};
}

export function eventDelta(event: unknown): string {
  const params = eventParams(event);
  return typeof params.delta === "string" ? params.delta : "";
}

export function eventCompletedText(event: unknown): string {
  const params = eventParams(event);
  const item = typeof params.item === "object" && params.item ? params.item as Record<string, unknown> : {};
  return typeof item.text === "string" ? item.text : "";
}

function nonEmptyString(value: unknown): string {
  return typeof value === "string" && value.trim() ? value.trim() : "";
}

function formatErrorEvent(event: unknown): string {
  const params = eventParams(event);
  const errorObject = typeof params.error === "object" && params.error !== null
    ? params.error as Record<string, unknown>
    : null;
  let detail = "";
  if (errorObject) {
    const base = nonEmptyString(errorObject.message);
    const additional = nonEmptyString(errorObject.additionalDetails);
    detail = base && additional && !base.includes(additional)
      ? `${base} (${additional})`
      : base || additional;
  } else {
    detail = nonEmptyString(params.error)
      || nonEmptyString(params.message)
      || (typeof event === "object" && event !== null ? nonEmptyString((event as { message?: unknown }).message) : "");
  }
  const normalized = detail.replace(/\s+/g, " ").trim();
  const message = normalized.length > 240 ? `${normalized.slice(0, 240)}…` : normalized;
  const willRetry = params.willRetry === true
    || (typeof event === "object" && event !== null && (event as { willRetry?: unknown }).willRetry === true);
  if (message && willRetry) return `error (retrying): ${message}`;
  if (message) return `error: ${message}`;
  if (willRetry) return "error (retrying)";
  return "error";
}

export function formatEvent(event: unknown): string {
  if (eventMethod(event) === "error") {
    return formatErrorEvent(event);
  }
  if (typeof event === "object" && event && "method" in event) {
    return String((event as { method?: unknown }).method);
  }
  if (typeof event === "object" && event && "type" in event) {
    return String((event as { type?: unknown }).type);
  }
  return "event";
}
