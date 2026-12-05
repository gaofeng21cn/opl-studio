import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { OPL_GATEWAY_GEMINI_BASE_URL, normalizeGeminiGatewayBaseUrl } from "./agy-env.mjs";

const MAX_TOOL_ITERATIONS = 16;
const MAX_READ_BYTES = 128 * 1024;
const MAX_SHELL_OUTPUT_CHARS = 32_000;
const SKIPPED_SEARCH_DIRS = new Set([".git", "node_modules", ".next", "dist", "build", ".cache", ".venv"]);

function isReadOnlyPermission(permissions) {
  const normalized = String(permissions || "");
  return normalized === ":read-only" || normalized === "read-only" || normalized === "plan";
}

function isFullAccessPermission(permissions) {
  const normalized = String(permissions || "");
  return normalized === ":danger-full-access" || normalized === "full-access";
}

function resolveScopedPath(rawTarget, workingDirectory, allowOutsideWorkspace) {
  const target = typeof rawTarget === "string" && rawTarget.trim()
    ? (path.isAbsolute(rawTarget.trim()) ? path.resolve(rawTarget.trim()) : path.resolve(workingDirectory, rawTarget.trim()))
    : workingDirectory;
  if (!allowOutsideWorkspace) {
    const wsResolved = path.resolve(workingDirectory);
    if (target !== wsResolved && !target.startsWith(wsResolved + path.sep)) {
      throw new Error(`Path '${target}' is outside workspace '${wsResolved}'.`);
    }
  }
  return target;
}

function buildToolDeclarations(permissions) {
  const readOnly = isReadOnlyPermission(permissions);
  const tools = [
    {
      name: "read_file",
      description: "Read UTF-8 text content from a file in the workspace, optionally bounded by 1-indexed start_line and end_line.",
      parameters: {
        type: "OBJECT",
        properties: {
          path: { type: "STRING", description: "Relative or absolute path to the file." },
          start_line: { type: "INTEGER", description: "Optional 1-indexed start line." },
          end_line: { type: "INTEGER", description: "Optional 1-indexed end line." }
        },
        required: ["path"]
      }
    },
    {
      name: "list_dir",
      description: "List files and subdirectories inside a directory.",
      parameters: {
        type: "OBJECT",
        properties: {
          path: { type: "STRING", description: "Directory path (defaults to workspace root)." }
        }
      }
    },
    {
      name: "grep_search",
      description: "Search for a literal text query across workspace files.",
      parameters: {
        type: "OBJECT",
        properties: {
          query: { type: "STRING", description: "Substring to search for." },
          path: { type: "STRING", description: "Optional subdirectory or file path." }
        },
        required: ["query"]
      }
    }
  ];

  if (!readOnly) {
    tools.push(
      {
        name: "write_file",
        description: "Create or overwrite a UTF-8 text file in the workspace.",
        parameters: {
          type: "OBJECT",
          properties: {
            path: { type: "STRING", description: "Target file path." },
            content: { type: "STRING", description: "Complete text content to write." }
          },
          required: ["path", "content"]
        }
      },
      {
        name: "edit_file",
        description: "Replace an exact string block in an existing file.",
        parameters: {
          type: "OBJECT",
          properties: {
            path: { type: "STRING", description: "Target file path." },
            target_content: { type: "STRING", description: "Exact existing substring to replace." },
            replacement_content: { type: "STRING", description: "Replacement text." }
          },
          required: ["path", "target_content", "replacement_content"]
        }
      },
      {
        name: "run_shell",
        description: "Execute a non-interactive shell command in the workspace directory.",
        parameters: {
          type: "OBJECT",
          properties: {
            command: { type: "STRING", description: "Command line to execute." }
          },
          required: ["command"]
        }
      }
    );
  }
  return tools;
}

async function executeLocalTool(name, args, { workingDirectory, permissions, skillDirs = [], env, signal }) {
  const readOnly = isReadOnlyPermission(permissions);
  const fullAccess = isFullAccessPermission(permissions);
  const allowReadOutside = fullAccess || skillDirs.some((dir) => {
    try {
      const target = path.isAbsolute(String(args?.path ?? "")) ? path.resolve(String(args.path)) : "";
      const resolvedSkillDir = path.resolve(dir);
      return Boolean(target && (target === resolvedSkillDir || target.startsWith(resolvedSkillDir + path.sep)));
    } catch {
      return false;
    }
  });

  switch (name) {
    case "read_file": {
      const target = resolveScopedPath(args?.path, workingDirectory, allowReadOutside);
      const stat = await fs.promises.stat(target);
      if (!stat.isFile()) throw new Error(`Not a regular file: ${target}`);
      const fd = await fs.promises.open(target, "r");
      try {
        const buf = Buffer.alloc(Math.min(stat.size, MAX_READ_BYTES));
        const { bytesRead } = await fd.read(buf, 0, buf.length, 0);
        const text = buf.subarray(0, bytesRead).toString("utf8");
        const lines = text.split(/\r?\n/);
        const start = Number.isInteger(args?.start_line) && args.start_line > 0 ? args.start_line : 1;
        const end = Number.isInteger(args?.end_line) && args.end_line >= start ? args.end_line : lines.length;
        return {
          path: target,
          truncated: stat.size > MAX_READ_BYTES,
          content: lines.slice(start - 1, end).join("\n")
        };
      } finally {
        await fd.close();
      }
    }
    case "list_dir": {
      const target = resolveScopedPath(args?.path || ".", workingDirectory, fullAccess);
      const entries = await fs.promises.readdir(target, { withFileTypes: true });
      const items = entries.slice(0, 200).map((entry) => ({
        name: entry.name,
        type: entry.isDirectory() ? "directory" : entry.isFile() ? "file" : "other"
      }));
      return { path: target, entries: items, truncated: entries.length > 200 };
    }
    case "grep_search": {
      const query = String(args?.query ?? "");
      if (!query) throw new Error("query must not be empty");
      const root = resolveScopedPath(args?.path || ".", workingDirectory, fullAccess);
      const matches = [];
      const queue = [root];
      let scannedFiles = 0;
      while (queue.length > 0 && matches.length < 50 && scannedFiles < 500) {
        const curr = queue.shift();
        let stat;
        try { stat = await fs.promises.lstat(curr); } catch { continue; }
        if (stat.isSymbolicLink()) continue;
        if (stat.isDirectory()) {
          if (SKIPPED_SEARCH_DIRS.has(path.basename(curr))) continue;
          let children = [];
          try { children = await fs.promises.readdir(curr); } catch { continue; }
          for (const child of children) queue.push(path.join(curr, child));
          continue;
        }
        if (!stat.isFile() || stat.size > 512 * 1024) continue;
        scannedFiles += 1;
        let text;
        try { text = await fs.promises.readFile(curr, "utf8"); } catch { continue; }
        if (text.includes("\0")) continue;
        const lines = text.split(/\r?\n/);
        for (let idx = 0; idx < lines.length && matches.length < 50; idx += 1) {
          if (lines[idx].includes(query)) {
            matches.push({
              file: path.relative(workingDirectory, curr) || curr,
              line: idx + 1,
              content: lines[idx].slice(0, 300)
            });
          }
        }
      }
      return { matches, count: matches.length };
    }
    case "write_file": {
      if (readOnly) throw new Error("write_file is disabled in read-only mode");
      const target = resolveScopedPath(args?.path, workingDirectory, fullAccess);
      await fs.promises.mkdir(path.dirname(target), { recursive: true });
      await fs.promises.writeFile(target, String(args?.content ?? ""), "utf8");
      return { path: target, bytes_written: Buffer.byteLength(String(args?.content ?? ""), "utf8") };
    }
    case "edit_file": {
      if (readOnly) throw new Error("edit_file is disabled in read-only mode");
      const target = resolveScopedPath(args?.path, workingDirectory, fullAccess);
      const existing = await fs.promises.readFile(target, "utf8");
      const needle = String(args?.target_content ?? "");
      if (!needle || !existing.includes(needle)) {
        throw new Error(`target_content not found in ${target}`);
      }
      const updated = existing.replace(needle, String(args?.replacement_content ?? ""));
      await fs.promises.writeFile(target, updated, "utf8");
      return { path: target, updated: true };
    }
    case "run_shell": {
      if (readOnly) throw new Error("run_shell is disabled in read-only mode");
      const command = String(args?.command ?? "").trim();
      if (!command) throw new Error("command must not be empty");
      const shellBin = process.platform === "win32" ? "cmd.exe" : "/bin/sh";
      const shellArgs = process.platform === "win32" ? ["/d", "/s", "/c", command] : ["-c", command];
      return await new Promise((resolve) => {
        const child = spawn(shellBin, shellArgs, {
          cwd: workingDirectory,
          env,
          stdio: ["ignore", "pipe", "pipe"]
        });
        let stdout = "";
        let stderr = "";
        const timer = setTimeout(() => {
          child.kill("SIGTERM");
        }, 30_000);
        const onAbort = () => child.kill("SIGTERM");
        signal?.addEventListener("abort", onAbort, { once: true });
        child.stdout.setEncoding("utf8");
        child.stderr.setEncoding("utf8");
        child.stdout.on("data", (chunk) => { stdout = `${stdout}${chunk}`.slice(-MAX_SHELL_OUTPUT_CHARS); });
        child.stderr.on("data", (chunk) => { stderr = `${stderr}${chunk}`.slice(-MAX_SHELL_OUTPUT_CHARS); });
        child.once("error", (err) => {
          clearTimeout(timer);
          signal?.removeEventListener("abort", onAbort);
          resolve({ exit_code: -1, stderr: err.message });
        });
        child.once("close", (code) => {
          clearTimeout(timer);
          signal?.removeEventListener("abort", onAbort);
          resolve({ exit_code: code ?? 0, stdout, stderr });
        });
      });
    }
    default:
      throw new Error(`Unsupported tool: ${name}`);
  }
}

function effortToGeminiThinkingLevel(effort) {
  switch (String(effort || "xhigh").toLowerCase()) {
    case "low":
      return "LOW";
    case "medium":
      return "MEDIUM";
    default:
      return "HIGH";
  }
}

function readOptionalInstructionFiles(workingDirectory, agyHomeDir) {
  const parts = [
    "You are operating inside One Person Lab Studio via the built-in resilient Gemini execution harness.",
    `Current workspace directory: ${workingDirectory}`
  ];
  const candidates = [
    agyHomeDir ? path.join(agyHomeDir, "GEMINI.md") : null,
    path.join(workingDirectory, "GEMINI.md"),
    path.join(workingDirectory, "AGENTS.md")
  ].filter(Boolean);
  for (const file of candidates) {
    try {
      if (fs.existsSync(file) && fs.statSync(file).isFile()) {
        const content = fs.readFileSync(file, "utf8").trim();
        if (content) {
          parts.push(`<instructions source="${path.basename(file)}">\n${content.slice(0, 16_000)}\n</instructions>`);
        }
      }
    } catch {
      // Ignore unreadable instruction files.
    }
  }
  return parts.join("\n\n");
}

function buildPriorGeminiContents(priorTurns = []) {
  const contents = [];
  for (const turn of Array.isArray(priorTurns) ? priorTurns : []) {
    if (turn?.status !== "completed") continue;
    let userText = "";
    let agentText = "";
    for (const item of Array.isArray(turn.items) ? turn.items : []) {
      if (item?.type === "userMessage") {
        userText = Array.isArray(item.content)
          ? item.content.map((c) => c?.text ?? "").join("\n").trim()
          : String(item.text ?? "").trim();
      } else if (item?.type === "agentMessage") {
        agentText = String(item.text ?? "").trim();
      }
    }
    if (userText) {
      contents.push({ role: "user", parts: [{ text: userText }] });
    }
    if (agentText) {
      contents.push({ role: "model", parts: [{ text: agentText }] });
    }
  }
  return contents;
}

async function consumeSseJsonObjects(response, onPayload) {
  const contentType = String(response.headers?.get?.("content-type") ?? "").toLowerCase();
  if (!response.body || contentType.includes("application/json")) {
    const body = typeof response.json === "function" ? await response.json() : JSON.parse(await response.text());
    if (Array.isArray(body)) {
      for (const item of body) onPayload(item);
    } else if (body) {
      onPayload(body);
    }
    return;
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let idx;
    while ((idx = buffer.indexOf("\n")) !== -1) {
      const rawLine = buffer.slice(0, idx).trim();
      buffer = buffer.slice(idx + 1);
      if (!rawLine || !rawLine.startsWith("data:")) continue;
      const payloadText = rawLine.slice(5).trim();
      if (!payloadText || payloadText === "[DONE]") continue;
      try {
        onPayload(JSON.parse(payloadText));
      } catch {
        // Ignore partial non-JSON comment lines.
      }
    }
  }
  const trailing = buffer.trim();
  if (trailing.startsWith("data:")) {
    const payloadText = trailing.slice(5).trim();
    if (payloadText && payloadText !== "[DONE]") {
      try { onPayload(JSON.parse(payloadText)); } catch {}
    }
  } else if (trailing.startsWith("{") || trailing.startsWith("[")) {
    try {
      const parsed = JSON.parse(trailing);
      if (Array.isArray(parsed)) parsed.forEach(onPayload);
      else onPayload(parsed);
    } catch {}
  }
}

async function callGeminiV1BetaStep({
  baseUrl,
  apiKey,
  model,
  effort,
  systemInstruction,
  contents,
  toolDeclarations,
  emitDelta,
  fetchImpl,
  signal
}) {
  const endpoint = `${baseUrl}/v1beta/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`;
  const requestBody = {
    systemInstruction: { parts: [{ text: systemInstruction }] },
    contents,
    tools: toolDeclarations.length > 0 ? [{ functionDeclarations: toolDeclarations }] : undefined,
    generationConfig: {
      thinkingConfig: {
        thinkingLevel: effortToGeminiThinkingLevel(effort)
      }
    }
  };

  const response = await fetchImpl(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": apiKey,
      Authorization: `Bearer ${apiKey}`
    },
    body: JSON.stringify(requestBody),
    signal
  });

  if (response.status === 404 || response.status === 405) {
    return { fallbackToOpenAi: true };
  }
  if (!response.ok) {
    const errBody = typeof response.text === "function" ? await response.text().catch(() => "") : "";
    throw new Error(`Gemini gateway HTTP ${response.status}: ${errBody.slice(0, 400)}`);
  }

  const modelParts = [];
  const functionCalls = [];
  await consumeSseJsonObjects(response, (frame) => {
    const candidate = frame?.candidates?.[0];
    const parts = candidate?.content?.parts;
    if (!Array.isArray(parts)) return;
    for (const part of parts) {
      modelParts.push(part);
      if (part?.thought === true) continue;
      if (typeof part?.text === "string" && part.text) {
        emitDelta(part.text);
      }
      if (part?.functionCall && typeof part.functionCall.name === "string") {
        functionCalls.push({
          id: part.functionCall.id || null,
          name: part.functionCall.name,
          args: part.functionCall.args ?? {}
        });
      }
    }
  });

  return { fallbackToOpenAi: false, modelParts, functionCalls };
}

async function runOpenAiCompatibleLoop({
  baseUrl,
  apiKey,
  model,
  effort,
  systemInstruction,
  priorTurns,
  contextualPrompt,
  toolDeclarations,
  toolContext,
  emitDelta,
  fetchImpl,
  signal
}) {
  const openAiTools = toolDeclarations.map((decl) => ({
    type: "function",
    function: {
      name: decl.name,
      description: decl.description,
      parameters: {
        type: "object",
        properties: Object.fromEntries(
          Object.entries(decl.parameters?.properties ?? {}).map(([k, v]) => [
            k,
            { ...v, type: String(v.type || "string").toLowerCase() }
          ])
        ),
        ...(decl.parameters?.required ? { required: decl.parameters.required } : {})
      }
    }
  }));

  const messages = [{ role: "system", content: systemInstruction }];
  for (const turn of priorTurns) {
    if (turn?.status !== "completed") continue;
    for (const item of turn.items ?? []) {
      if (item?.type === "userMessage") {
        const text = Array.isArray(item.content) ? item.content.map((c) => c?.text ?? "").join("\n") : String(item.text ?? "");
        if (text) messages.push({ role: "user", content: text });
      } else if (item?.type === "agentMessage" && item.text) {
        messages.push({ role: "assistant", content: String(item.text) });
      }
    }
  }
  messages.push({ role: "user", content: contextualPrompt });

  let fullFinalText = "";
  for (let step = 0; step < MAX_TOOL_ITERATIONS; step += 1) {
    signal?.throwIfAborted?.();
    const res = await fetchImpl(`${baseUrl}/v1/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`
      },
      body: JSON.stringify({
        model,
        messages,
        reasoning_effort: effort,
        ...(openAiTools.length > 0 ? { tools: openAiTools } : {}),
        stream: true
      }),
      signal
    });
    if (!res.ok) {
      const detail = typeof res.text === "function" ? await res.text().catch(() => "") : "";
      throw new Error(`Gateway OpenAI fallback HTTP ${res.status}: ${detail.slice(0, 400)}`);
    }

    let stepText = "";
    const toolCallMap = new Map();
    await consumeSseJsonObjects(res, (chunk) => {
      const choice = chunk?.choices?.[0];
      const msg = choice?.delta ?? choice?.message;
      if (typeof msg?.content === "string" && msg.content) {
        stepText += msg.content;
        fullFinalText += msg.content;
        emitDelta(msg.content);
      }
      const calls = msg?.tool_calls;
      if (Array.isArray(calls)) {
        for (let i = 0; i < calls.length; i += 1) {
          const tc = calls[i];
          const key = tc.index ?? i;
          const prev = toolCallMap.get(key) ?? { id: tc.id || `call_${step}_${key}`, name: "", arguments: "" };
          if (tc.id) prev.id = tc.id;
          if (tc.function?.name) prev.name += tc.function.name;
          if (typeof tc.function?.arguments === "string") prev.arguments += tc.function.arguments;
          toolCallMap.set(key, prev);
        }
      }
    });

    const resolvedCalls = [...toolCallMap.values()].filter((c) => c.name);
    if (resolvedCalls.length === 0) {
      return fullFinalText || stepText;
    }

    messages.push({
      role: "assistant",
      content: stepText || null,
      tool_calls: resolvedCalls.map((c) => ({
        id: c.id,
        type: "function",
        function: { name: c.name, arguments: c.arguments || "{}" }
      }))
    });

    for (const call of resolvedCalls) {
      let parsedArgs = {};
      try { parsedArgs = JSON.parse(call.arguments || "{}"); } catch {}
      let output;
      try {
        output = await executeLocalTool(call.name, parsedArgs, toolContext);
      } catch (err) {
        output = { error: err instanceof Error ? err.message : String(err) };
      }
      messages.push({
        role: "tool",
        tool_call_id: call.id,
        content: JSON.stringify(output)
      });
    }
  }
  return fullFinalText;
}

export async function runEmbeddedGeminiTurn({
  launchEnv,
  workingDirectory,
  agyHomeDir,
  priorTurns = [],
  contextualPrompt,
  model = "gemini-4-neon",
  effort = "xhigh",
  permissions,
  topology,
  emitDelta,
  registerAbort,
  fetchImpl = globalThis.fetch
}) {
  const apiKey = launchEnv?.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new Error("Gemini API key is required for EmbeddedGeminiHarness.");
  }
  const baseUrl = normalizeGeminiGatewayBaseUrl(launchEnv?.GOOGLE_GEMINI_BASE_URL || OPL_GATEWAY_GEMINI_BASE_URL);
  const controller = new AbortController();
  registerAbort?.(() => controller.abort());

  const systemInstruction = readOptionalInstructionFiles(workingDirectory, agyHomeDir);
  const toolDeclarations = buildToolDeclarations(permissions);
  const toolContext = {
    workingDirectory,
    permissions,
    skillDirs: topology?.skillDirs ?? [],
    env: launchEnv,
    signal: controller.signal
  };

  const contents = [
    ...buildPriorGeminiContents(priorTurns),
    { role: "user", parts: [{ text: contextualPrompt }] }
  ];

  let accumulated = "";
  const trackedDelta = (delta) => {
    accumulated += delta;
    emitDelta(delta);
  };

  for (let step = 0; step < MAX_TOOL_ITERATIONS; step += 1) {
    if (controller.signal.aborted) {
      return { interrupted: true, finalMessage: accumulated, executionTier: "embedded_gemini_l2" };
    }

    const res = await callGeminiV1BetaStep({
      baseUrl,
      apiKey,
      model,
      effort,
      systemInstruction,
      contents,
      toolDeclarations,
      emitDelta: trackedDelta,
      fetchImpl,
      signal: controller.signal
    });

    if (res.fallbackToOpenAi) {
      const openAiText = await runOpenAiCompatibleLoop({
        baseUrl,
        apiKey,
        model,
        effort,
        systemInstruction,
        priorTurns,
        contextualPrompt,
        toolDeclarations,
        toolContext,
        emitDelta: trackedDelta,
        fetchImpl,
        signal: controller.signal
      });
      return {
        interrupted: controller.signal.aborted,
        finalMessage: accumulated || openAiText,
        executionTier: "embedded_gemini_l2"
      };
    }

    if (res.functionCalls.length === 0) {
      return {
        interrupted: controller.signal.aborted,
        finalMessage: accumulated,
        executionTier: "embedded_gemini_l2"
      };
    }

    contents.push({ role: "model", parts: res.modelParts });

    const responseParts = [];
    for (const fc of res.functionCalls) {
      let resultObj;
      try {
        resultObj = await executeLocalTool(fc.name, fc.args, toolContext);
      } catch (err) {
        resultObj = { error: err instanceof Error ? err.message : String(err) };
      }
      responseParts.push({
        functionResponse: {
          ...(fc.id ? { id: fc.id } : {}),
          name: fc.name,
          response: resultObj
        }
      });
    }
    contents.push({ role: "user", parts: responseParts });
  }

  return {
    interrupted: controller.signal.aborted,
    finalMessage: accumulated,
    executionTier: "embedded_gemini_l2"
  };
}
