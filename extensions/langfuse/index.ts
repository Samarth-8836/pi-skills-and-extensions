import type {
  ExtensionAPI,
  ExtensionContext,
  BeforeAgentStartEvent,
  AgentStartEvent,
  AgentEndEvent,
  TurnStartEvent,
  TurnEndEvent,
  ToolExecutionStartEvent,
  ToolExecutionUpdateEvent,
  ToolExecutionEndEvent,
  BeforeProviderRequestEvent,
  MessageStartEvent,
  MessageEndEvent,
  ModelSelectEvent,
  UserBashEvent,
  SessionStartEvent,
  SessionShutdownEvent,
  SessionCompactEvent,
  SessionSwitchEvent,
  SessionForkEvent,
  InputEvent,
  ToolCallEvent,
  ToolResultEvent,
  ContextEvent,
} from "@mariozechner/pi-coding-agent";

// ═══════════════════════════════════════════════════════════════════════════════
// Zero-dependency Langfuse REST Client
// Posts batched events to /api/public/ingestion (Langfuse v2/v3 compatible)
// ═══════════════════════════════════════════════════════════════════════════════

function uuid(): string {
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === "x" ? r : (r & 0x3) | 0x8).toString(16);
  });
}

function isoNow(): string {
  return new Date().toISOString();
}

/** Safely converts a value to something JSON-serializable without losing structure */
function safeJson(value: unknown): unknown {
  if (value === undefined || value === null) return null;
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return value;
  if (value instanceof Date) return value.toISOString();
  if (value instanceof Set) return Array.from(value);
  if (value instanceof Map) return Object.fromEntries(value);
  // For objects and arrays, return as-is (they're already JSON-friendly)
  try {
    // Quick structural clone test to make sure it's serializable
    JSON.stringify(value);
    return value;
  } catch {
    return String(value);
  }
}

/** Truncate a string value if maxLen > 0, otherwise pass through */
function truncateStr(value: string, maxLen: number): string {
  if (maxLen <= 0 || value.length <= maxLen) return value;
  return value.slice(0, maxLen) + `... [truncated ${value.length - maxLen} chars]`;
}

/**
 * Prepare input/output for Langfuse. Langfuse accepts ANY JSON for input/output fields.
 * We preserve structure (objects, arrays) instead of stringifying.
 * Only truncate string values if maxLen is set.
 */
function prepareIO(value: unknown, maxLen: number): unknown {
  if (value === undefined || value === null) return undefined;
  if (typeof value === "string") return truncateStr(value, maxLen);
  if (Array.isArray(value)) {
    return value.map((item) => prepareIO(item, maxLen));
  }
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "object") {
    // Return structured objects as-is for Langfuse to render as JSON
    return safeJson(value);
  }
  return value;
}

/**
 * Extract readable text from PI agent message content.
 * PI messages have content as string | (TextContent | ImageContent | ThinkingContent | ToolCall)[]
 */
function extractMessageText(content: unknown): unknown {
  if (!content) return undefined;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return content;

  // For arrays, build a structured representation
  const parts: unknown[] = [];
  for (const item of content) {
    if (typeof item === "string") {
      parts.push(item);
    } else if (item && typeof item === "object") {
      const obj = item as Record<string, unknown>;
      if (obj.type === "text" && "text" in obj) {
        parts.push(obj.text);
      } else if (obj.type === "thinking" && "text" in obj) {
        parts.push({ thinking: obj.text });
      } else if (obj.type === "toolCall") {
        parts.push({ toolCall: obj.name, arguments: obj.arguments });
      } else if (obj.type === "image") {
        parts.push("[image]");
      } else {
        parts.push(obj);
      }
    }
  }

  // If it's just one text string, return that directly
  if (parts.length === 1 && typeof parts[0] === "string") return parts[0];
  return parts;
}

/**
 * Extract readable content from tool result content arrays.
 * Tool results have content as (TextContent | ImageContent)[]
 */
function extractToolContent(content: unknown): unknown {
  if (!content) return undefined;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return content;

  const parts: unknown[] = [];
  for (const item of content) {
    if (typeof item === "string") {
      parts.push(item);
    } else if (item && typeof item === "object") {
      const obj = item as Record<string, unknown>;
      if ("text" in obj && typeof obj.text === "string") {
        parts.push(obj.text);
      } else if (obj.type === "image") {
        parts.push("[image]");
      } else {
        parts.push(obj);
      }
    }
  }

  if (parts.length === 1 && typeof parts[0] === "string") return parts[0];
  return parts;
}

// ─── Langfuse Client ─────────────────────────────────────────────────────────

interface BatchEvent {
  id: string;
  type: string;
  timestamp: string;
  metadata: unknown;
  body: Record<string, unknown>;
}

class LangfuseClient {
  private queue: BatchEvent[] = [];
  private flushTimer: ReturnType<typeof setInterval> | null = null;
  private baseUrl: string;
  private authHeader: string;
  private flushInterval: number;
  private flushAt: number;
  private debug: boolean;

  constructor(opts: {
    baseUrl: string;
    publicKey: string;
    secretKey: string;
    flushInterval?: number;
    flushAt?: number;
    debug?: boolean;
  }) {
    this.baseUrl = opts.baseUrl.replace(/\/$/, "");
    this.authHeader = "Basic " + Buffer.from(`${opts.publicKey}:${opts.secretKey}`).toString("base64");
    this.flushInterval = opts.flushInterval ?? 5000;
    this.flushAt = opts.flushAt ?? 50;
    this.debug = opts.debug ?? false;
    this.startFlushTimer();
  }

  setDebug(debug: boolean): void {
    this.debug = debug;
  }

  private startFlushTimer(): void {
    if (this.flushTimer) return;
    this.flushTimer = setInterval(() => this.flush(), this.flushInterval);
    // Unref so it doesn't keep the process alive
    if (this.flushTimer && typeof this.flushTimer === "object" && "unref" in this.flushTimer) {
      (this.flushTimer as NodeJS.Timeout).unref();
    }
  }

  private enqueue(type: string, body: Record<string, unknown>): void {
    this.queue.push({
      id: uuid(),
      type,
      timestamp: isoNow(),
      metadata: null,
      body,
    });
    if (this.queue.length >= this.flushAt) {
      this.flush();
    }
  }

  async flush(): Promise<void> {
    if (this.queue.length === 0) return;
    const batch = this.queue.splice(0);
    try {
      const res = await fetch(`${this.baseUrl}/api/public/ingestion`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: this.authHeader,
        },
        body: JSON.stringify({
          batch,
          metadata: { sdk_name: "pi-langfuse-ext", sdk_variant: "custom" },
        }),
      });
      if (this.debug) {
        const text = await res.text();
        if (!res.ok) {
          console.error(`[langfuse] Ingestion ${res.status}: ${text}`);
        } else {
          // Check for partial errors in 207 response
          try {
            const json = JSON.parse(text);
            if (json.errors?.length > 0) {
              console.error(`[langfuse] Partial errors:`, JSON.stringify(json.errors, null, 2));
            }
          } catch {}
        }
      }
    } catch (err) {
      if (this.debug) console.error("[langfuse] Ingestion error:", err);
    }
  }

  async shutdown(): Promise<void> {
    if (this.flushTimer) {
      clearInterval(this.flushTimer);
      this.flushTimer = null;
    }
    await this.flush();
  }

  // ── Trace ────────────────────────────────────────────────────────────────

  createTrace(body: {
    id: string;
    name?: string;
    input?: unknown;
    output?: unknown;
    sessionId?: string;
    userId?: string;
    tags?: string[];
    metadata?: unknown;
    release?: string;
    environment?: string;
  }): void {
    this.enqueue("trace-create", {
      ...body,
      timestamp: isoNow(),
    });
  }

  updateTrace(id: string, update: Record<string, unknown>): void {
    // trace-create is idempotent by id - sending again with same id updates it
    this.enqueue("trace-create", { id, ...update });
  }

  // ── Span ─────────────────────────────────────────────────────────────────

  createSpan(body: {
    id: string;
    traceId: string;
    parentObservationId?: string;
    name: string;
    startTime?: string;
    endTime?: string;
    input?: unknown;
    output?: unknown;
    metadata?: unknown;
    level?: string;
    statusMessage?: string;
  }): void {
    this.enqueue("span-create", {
      ...body,
      startTime: body.startTime ?? isoNow(),
    });
  }

  updateSpan(body: {
    id: string;
    traceId?: string;
    endTime?: string;
    output?: unknown;
    metadata?: unknown;
    level?: string;
    statusMessage?: string;
  }): void {
    this.enqueue("span-update", body);
  }

  // ── Generation ───────────────────────────────────────────────────────────

  createGeneration(body: {
    id: string;
    traceId: string;
    parentObservationId?: string;
    name: string;
    startTime?: string;
    endTime?: string;
    model?: string;
    modelParameters?: Record<string, unknown>;
    input?: unknown;
    output?: unknown;
    metadata?: unknown;
    level?: string;
  }): void {
    this.enqueue("generation-create", {
      ...body,
      startTime: body.startTime ?? isoNow(),
    });
  }

  updateGeneration(body: {
    id: string;
    traceId?: string;
    endTime?: string;
    output?: unknown;
    usage?: Record<string, unknown>;
    usageDetails?: Record<string, number>;
    costDetails?: Record<string, number>;
    completionStartTime?: string;
    metadata?: unknown;
    level?: string;
    statusMessage?: string;
    input?: unknown;
  }): void {
    this.enqueue("generation-update", body);
  }

  // ── Event ────────────────────────────────────────────────────────────────

  createEvent(body: {
    traceId: string;
    parentObservationId?: string;
    name: string;
    startTime?: string;
    input?: unknown;
    output?: unknown;
    metadata?: unknown;
    level?: string;
    statusMessage?: string;
  }): void {
    this.enqueue("event-create", {
      id: uuid(),
      ...body,
      startTime: body.startTime ?? isoNow(),
    });
  }

  // ── Score ────────────────────────────────────────────────────────────────

  createScore(body: {
    traceId: string;
    observationId?: string;
    name: string;
    value: number | string;
    dataType?: string;
    comment?: string;
    metadata?: unknown;
  }): void {
    this.enqueue("score-create", { id: uuid(), ...body });
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
// Configuration
// ═══════════════════════════════════════════════════════════════════════════════

interface ExtConfig {
  baseUrl: string;
  publicKey: string | undefined;
  secretKey: string | undefined;
  flushInterval: number;
  flushAt: number;
  debug: boolean;
  defaultTags: string[];
  captureProviderPayloads: boolean;
  captureToolIO: boolean;
  captureMessageContent: boolean;
  captureContext: boolean;
  maxContentLength: number;
  release: string | undefined;
}

function loadConfig(): ExtConfig {
  return {
    baseUrl: process.env.LANGFUSE_BASE_URL || "http://localhost:3000",
    publicKey: process.env.LANGFUSE_PUBLIC_KEY,
    secretKey: process.env.LANGFUSE_SECRET_KEY,
    flushInterval: parseInt(process.env.LANGFUSE_FLUSH_INTERVAL || "5000", 10),
    flushAt: parseInt(process.env.LANGFUSE_FLUSH_AT || "50", 10),
    debug: process.env.LANGFUSE_DEBUG === "true",
    defaultTags: (process.env.LANGFUSE_TAGS || "pi-agent").split(",").map((t) => t.trim()).filter(Boolean),
    captureProviderPayloads: process.env.LANGFUSE_CAPTURE_PAYLOADS !== "false",
    captureToolIO: process.env.LANGFUSE_CAPTURE_TOOL_IO !== "false",
    captureMessageContent: process.env.LANGFUSE_CAPTURE_MESSAGES !== "false",
    captureContext: process.env.LANGFUSE_CAPTURE_CONTEXT === "true",
    maxContentLength: parseInt(process.env.LANGFUSE_MAX_CONTENT_LENGTH || "0", 10),
    release: process.env.LANGFUSE_RELEASE || undefined,
  };
}

// ═══════════════════════════════════════════════════════════════════════════════
// State
// ═══════════════════════════════════════════════════════════════════════════════

interface TraceState {
  id: string;
  sessionId: string;
  startTime: number;
  turnCount: number;
  toolCallCount: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  totalCacheReadTokens: number;
  totalCacheWriteTokens: number;
  totalCost: number;
  models: Set<string>;
  errors: number;
}

interface GenerationState {
  id: string;
  turnIndex: number;
  startTime: string;
}

interface ToolSpanState {
  id: string;
  traceId: string;
  toolName: string;
  startTime: number;
}

// ═══════════════════════════════════════════════════════════════════════════════
// Extension
// ═══════════════════════════════════════════════════════════════════════════════

export default function langfuseExtension(pi: ExtensionAPI) {
  const config = loadConfig();

  if (!config.publicKey || !config.secretKey) {
    console.error("[langfuse-ext] LANGFUSE_PUBLIC_KEY and LANGFUSE_SECRET_KEY must be set. Extension disabled.");
    return;
  }

  const langfuse = new LangfuseClient({
    baseUrl: config.baseUrl,
    publicKey: config.publicKey,
    secretKey: config.secretKey,
    flushInterval: config.flushInterval,
    flushAt: config.flushAt,
    debug: config.debug,
  });

  let trace: TraceState | null = null;
  let generation: GenerationState | null = null;
  const toolSpans = new Map<string, ToolSpanState>();
  let currentModel: { id: string; provider: string; cost: Record<string, number> } | undefined;
  let agentRunCounter = 0;

  function dbg(...args: unknown[]): void {
    if (config.debug) console.error("[langfuse-ext]", ...args);
  }

  // ── Trace lifecycle ──────────────────────────────────────────────────────

  function ensureTrace(ctx: ExtensionContext, input?: unknown): TraceState {
    if (trace) return trace;

    agentRunCounter++;
    const sessionId =
      (ctx.sessionManager as any)?.getSessionFile?.() ||
      (ctx.sessionManager as any)?.getLeafId?.() ||
      `session-${Date.now()}`;

    const traceId = uuid();
    langfuse.createTrace({
      id: traceId,
      name: `PI Agent Run #${agentRunCounter}`,
      input: prepareIO(input, config.maxContentLength),
      sessionId,
      tags: [...config.defaultTags],
      metadata: {
        cwd: ctx.cwd,
        model: currentModel?.id,
        provider: currentModel?.provider,
      },
      release: config.release,
    });

    trace = {
      id: traceId,
      sessionId,
      startTime: Date.now(),
      turnCount: 0,
      toolCallCount: 0,
      totalInputTokens: 0,
      totalOutputTokens: 0,
      totalCacheReadTokens: 0,
      totalCacheWriteTokens: 0,
      totalCost: 0,
      models: new Set(currentModel ? [currentModel.id] : []),
      errors: 0,
    };

    dbg("Trace created:", traceId, "session:", sessionId);
    return trace;
  }

  function finalizeTrace(output?: unknown): void {
    if (!trace) return;

    langfuse.updateTrace(trace.id, {
      output: prepareIO(output, config.maxContentLength),
      metadata: {
        turnCount: trace.turnCount,
        toolCallCount: trace.toolCallCount,
        totalInputTokens: trace.totalInputTokens,
        totalOutputTokens: trace.totalOutputTokens,
        totalCacheReadTokens: trace.totalCacheReadTokens,
        totalCacheWriteTokens: trace.totalCacheWriteTokens,
        totalCost: trace.totalCost,
        models: Array.from(trace.models),
        errors: trace.errors,
        durationMs: Date.now() - trace.startTime,
      },
    });

    dbg("Trace finalized:", trace.id);
    trace = null;
    generation = null;
    toolSpans.clear();
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // EVENT HANDLERS
  // ═══════════════════════════════════════════════════════════════════════════

  // ── Session lifecycle ────────────────────────────────────────────────────

  pi.on("session_start", async () => {
    const debugFlag = pi.getFlag("langfuse-debug");
    if (debugFlag === true) {
      config.debug = true;
      langfuse.setDebug(true);
    }
    const payloadsFlag = pi.getFlag("langfuse-capture-payloads");
    if (payloadsFlag === false) config.captureProviderPayloads = false;

    dbg("Extension initialized", { baseUrl: config.baseUrl, debug: config.debug });
  });

  pi.on("session_switch", async (event: SessionSwitchEvent) => {
    if (trace) {
      finalizeTrace("[session switched]");
      await langfuse.flush();
    }
    dbg("Session switched from:", event.previousSessionFile);
  });

  pi.on("session_fork", async (event: SessionForkEvent) => {
    if (trace) {
      langfuse.createEvent({
        traceId: trace.id,
        name: "Session Forked",
        metadata: { previousSessionFile: event.previousSessionFile },
      });
    }
  });

  pi.on("session_compact", async (event: SessionCompactEvent) => {
    if (trace) {
      langfuse.createEvent({
        traceId: trace.id,
        name: "Context Compacted",
        metadata: { fromExtension: event.fromExtension },
      });
    }
  });

  pi.on("session_shutdown", async () => {
    dbg("Session shutdown - flushing");
    if (trace) finalizeTrace("[session shutdown]");
    await langfuse.shutdown();
  });

  // ── Input ────────────────────────────────────────────────────────────────

  pi.on("input", async (event: InputEvent) => {
    if (!trace) return;
    langfuse.createEvent({
      traceId: trace.id,
      name: "User Input",
      input: config.captureMessageContent
        ? prepareIO(event.text, config.maxContentLength)
        : "[redacted]",
      metadata: {
        source: event.source,
        hasImages: !!(event.images?.length),
        imageCount: event.images?.length || 0,
      },
    });
  });

  // ── Agent lifecycle ──────────────────────────────────────────────────────

  pi.on("before_agent_start", async (event: BeforeAgentStartEvent, ctx: ExtensionContext) => {
    const t = ensureTrace(ctx, event.prompt);
    langfuse.updateTrace(t.id, {
      input: config.captureMessageContent
        ? prepareIO(event.prompt, config.maxContentLength)
        : "[redacted]",
      metadata: {
        systemPromptLength: event.systemPrompt?.length,
        hasImages: !!(event.images?.length),
        cwd: ctx.cwd,
        model: currentModel?.id,
        provider: currentModel?.provider,
      },
    });
    dbg("Agent starting:", typeof event.prompt === "string" ? event.prompt.slice(0, 80) : "[complex]");
  });

  pi.on("agent_start", async (_event: AgentStartEvent, ctx: ExtensionContext) => {
    const t = ensureTrace(ctx);
    langfuse.createEvent({
      traceId: t.id,
      name: "Agent Loop Started",
    });
  });

  pi.on("agent_end", async (event: AgentEndEvent) => {
    let output: unknown;
    if (event.messages?.length) {
      // Find last assistant message for output
      for (let i = event.messages.length - 1; i >= 0; i--) {
        const msg = event.messages[i] as any;
        if (msg?.role === "assistant" && msg.content) {
          output = extractMessageText(msg.content);
          break;
        }
      }
    }
    finalizeTrace(output);
    await langfuse.flush();
    dbg("Agent ended, trace flushed");
  });

  // ── Context (messages sent to LLM) ───────────────────────────────────────

  pi.on("context", async (event: ContextEvent) => {
    if (!trace || !config.captureContext) return;
    langfuse.createEvent({
      traceId: trace.id,
      name: "LLM Context Prepared",
      metadata: {
        messageCount: event.messages.length,
        roles: event.messages.map((m: any) => m.role || "unknown"),
      },
      input: event.messages.map((m: any) => ({
        role: m.role,
        contentPreview: typeof m.content === "string"
          ? m.content.slice(0, 200)
          : Array.isArray(m.content)
            ? `[${m.content.length} blocks]`
            : "[object]",
      })),
    });
  });

  // ── Provider request ─────────────────────────────────────────────────────

  pi.on("before_provider_request", async (event: BeforeProviderRequestEvent) => {
    if (!generation || !config.captureProviderPayloads) return;
    // Send the full provider payload as native JSON (not stringified)
    langfuse.updateGeneration({
      id: generation.id,
      input: prepareIO(event.payload, config.maxContentLength),
    });
    dbg("Provider request payload captured");
  });

  // ── Turn tracking ────────────────────────────────────────────────────────

  pi.on("turn_start", async (event: TurnStartEvent, ctx: ExtensionContext) => {
    const t = ensureTrace(ctx);
    t.turnCount++;

    const modelId = currentModel?.id || ctx.model?.id || "unknown";
    const provider = currentModel?.provider || ctx.model?.provider || "unknown";

    const genId = uuid();
    const startTime = new Date(event.timestamp).toISOString();

    langfuse.createGeneration({
      id: genId,
      traceId: t.id,
      name: `Turn ${event.turnIndex}`,
      startTime,
      model: modelId,
      modelParameters: { provider },
      metadata: {
        turnIndex: event.turnIndex,
        contextUsage: safeJson(ctx.getContextUsage?.()),
      },
    });

    generation = { id: genId, turnIndex: event.turnIndex, startTime };
    t.models.add(modelId);
    dbg(`Turn ${event.turnIndex} started, model: ${modelId}`);
  });

  pi.on("turn_end", async (event: TurnEndEvent) => {
    if (!generation || !trace) return;

    const msg = event.message as any;
    let output: unknown;
    let usageDetails: Record<string, number> | undefined;
    let costDetails: Record<string, number> | undefined;
    let stopReason: string | undefined;
    let level: string | undefined;

    if (msg?.role === "assistant") {
      // Extract output as structured data
      output = config.captureMessageContent
        ? extractMessageText(msg.content)
        : "[redacted]";

      stopReason = msg.stopReason;

      // Build usageDetails using Langfuse's preferred format
      if (msg.usage) {
        usageDetails = {
          input: msg.usage.input || 0,
          output: msg.usage.output || 0,
          total: msg.usage.totalTokens || 0,
        };
        // Include cache tokens if present
        if (msg.usage.cacheRead) {
          usageDetails.cache_read_input_tokens = msg.usage.cacheRead;
        }
        if (msg.usage.cacheWrite) {
          usageDetails.cache_write_input_tokens = msg.usage.cacheWrite;
        }

        // Build costDetails from PI's cost data
        if (msg.usage.cost) {
          costDetails = {};
          if (msg.usage.cost.input != null) costDetails.input = msg.usage.cost.input;
          if (msg.usage.cost.output != null) costDetails.output = msg.usage.cost.output;
          if (msg.usage.cost.cacheRead != null) costDetails.cache_read = msg.usage.cost.cacheRead;
          if (msg.usage.cost.cacheWrite != null) costDetails.cache_write = msg.usage.cost.cacheWrite;
          if (msg.usage.cost.total != null) costDetails.total = msg.usage.cost.total;
        }

        // Accumulate totals on the trace
        trace.totalInputTokens += msg.usage.input || 0;
        trace.totalOutputTokens += msg.usage.output || 0;
        trace.totalCacheReadTokens += msg.usage.cacheRead || 0;
        trace.totalCacheWriteTokens += msg.usage.cacheWrite || 0;
        trace.totalCost += msg.usage.cost?.total || 0;
      }

      if (msg.stopReason === "error") {
        trace.errors++;
        level = "ERROR";
      }
    }

    langfuse.updateGeneration({
      id: generation.id,
      endTime: isoNow(),
      output: prepareIO(output, config.maxContentLength),
      usageDetails,
      costDetails,
      completionStartTime: generation.startTime,
      level,
      statusMessage: stopReason,
      metadata: {
        turnIndex: event.turnIndex,
        stopReason,
        toolResultCount: event.toolResults?.length || 0,
      },
    });

    // Score errors on the generation
    if (stopReason === "error" && trace) {
      langfuse.createScore({
        traceId: trace.id,
        observationId: generation.id,
        name: "error",
        value: 0,
        dataType: "NUMERIC",
        comment: msg?.errorMessage || "LLM returned error",
      });
    }

    dbg(`Turn ${event.turnIndex} ended, tokens: ${usageDetails?.total || "?"}, cost: $${costDetails?.total?.toFixed(6) || "?"}`);
    generation = null;
  });

  // ── Message tracking ─────────────────────────────────────────────────────

  pi.on("message_start", async (event: MessageStartEvent) => {
    if (!trace || !config.captureMessageContent) return;
    const msg = event.message as any;
    langfuse.createEvent({
      traceId: trace.id,
      parentObservationId: generation?.id,
      name: `Message: ${msg.role || "unknown"}`,
      input: extractMessageText(msg.content),
      metadata: {
        role: msg.role,
        timestamp: msg.timestamp,
      },
    });
  });

  pi.on("message_end", async (event: MessageEndEvent) => {
    if (!trace || !config.captureMessageContent) return;
    const msg = event.message as any;

    // For assistant messages, capture final content with usage info
    if (msg.role === "assistant") {
      langfuse.createEvent({
        traceId: trace.id,
        parentObservationId: generation?.id,
        name: "Assistant Response Complete",
        output: extractMessageText(msg.content),
        metadata: {
          role: msg.role,
          stopReason: msg.stopReason,
          model: msg.model,
          provider: msg.provider,
          inputTokens: msg.usage?.input,
          outputTokens: msg.usage?.output,
        },
      });
    }
  });

  // ── Tool call (pre-execution gate) ───────────────────────────────────────

  pi.on("tool_call", async (event: ToolCallEvent) => {
    if (!trace) return;
    langfuse.createEvent({
      traceId: trace.id,
      parentObservationId: generation?.id,
      name: `Tool Requested: ${event.toolName}`,
      // input is the parsed arguments object - send as native JSON
      input: config.captureToolIO
        ? prepareIO(event.input, config.maxContentLength)
        : { toolName: event.toolName },
      metadata: {
        toolCallId: event.toolCallId,
        toolName: event.toolName,
      },
    });
  });

  // ── Tool execution spans ─────────────────────────────────────────────────

  pi.on("tool_execution_start", async (event: ToolExecutionStartEvent, ctx: ExtensionContext) => {
    const t = ensureTrace(ctx);
    t.toolCallCount++;

    const spanId = uuid();
    langfuse.createSpan({
      id: spanId,
      traceId: t.id,
      // Nest under the current generation if we have one
      parentObservationId: generation?.id,
      name: `Tool: ${event.toolName}`,
      startTime: isoNow(),
      // args is the parsed arguments object - send as native JSON
      input: config.captureToolIO
        ? prepareIO(event.args, config.maxContentLength)
        : { toolName: event.toolName },
      metadata: {
        toolCallId: event.toolCallId,
        toolName: event.toolName,
      },
    });

    toolSpans.set(event.toolCallId, {
      id: spanId,
      traceId: t.id,
      toolName: event.toolName,
      startTime: Date.now(),
    });

    dbg(`Tool exec start: ${event.toolName} (${event.toolCallId})`);
  });

  pi.on("tool_execution_update", async (event: ToolExecutionUpdateEvent) => {
    const span = toolSpans.get(event.toolCallId);
    if (!span || !trace) return;

    // Track progress as an event on the span
    langfuse.createEvent({
      traceId: span.traceId,
      parentObservationId: span.id,
      name: "Tool Progress",
      output: event.partialResult !== undefined
        ? prepareIO(event.partialResult, config.maxContentLength)
        : undefined,
      metadata: { hasPartialResult: event.partialResult !== undefined },
    });
  });

  pi.on("tool_execution_end", async (event: ToolExecutionEndEvent) => {
    const span = toolSpans.get(event.toolCallId);
    if (!span) return;

    const duration = Date.now() - span.startTime;

    // event.result is an AgentToolResult object { content: [...], details?: {...} }
    // Send the full structured result as output
    let output: unknown;
    if (config.captureToolIO) {
      const result = event.result as any;
      if (result && typeof result === "object") {
        // Extract content from AgentToolResult
        output = {
          content: extractToolContent(result.content),
          details: result.details !== undefined ? safeJson(result.details) : undefined,
        };
      } else {
        output = prepareIO(result, config.maxContentLength);
      }
    }

    langfuse.updateSpan({
      id: span.id,
      traceId: span.traceId,
      endTime: isoNow(),
      output,
      level: event.isError ? "ERROR" : "DEFAULT",
      statusMessage: event.isError ? "error" : "success",
      metadata: {
        toolCallId: event.toolCallId,
        toolName: event.toolName,
        isError: event.isError,
        durationMs: duration,
      },
    });

    if (event.isError && trace) {
      trace.errors++;
      langfuse.createScore({
        traceId: span.traceId,
        observationId: span.id,
        name: "tool_error",
        value: 0,
        dataType: "NUMERIC",
        comment: `Tool ${event.toolName} returned error`,
      });
    }

    toolSpans.delete(event.toolCallId);
    dbg(`Tool exec end: ${event.toolName} (${duration}ms, error: ${event.isError})`);
  });

  // ── Tool result (post-execution, can be modified by extensions) ──────────

  pi.on("tool_result", async (event: ToolResultEvent) => {
    if (!trace) return;

    // event.content is (TextContent | ImageContent)[] - preserve structure
    langfuse.createEvent({
      traceId: trace.id,
      parentObservationId: generation?.id,
      name: `Tool Result: ${event.toolName}`,
      // Send structured content, not stringified
      output: config.captureToolIO
        ? {
            content: extractToolContent(event.content),
            details: event.details !== undefined ? safeJson(event.details) : undefined,
            isError: event.isError,
          }
        : { toolName: event.toolName, isError: event.isError },
      level: event.isError ? "ERROR" : "DEFAULT",
      metadata: {
        toolCallId: event.toolCallId,
        toolName: event.toolName,
        isError: event.isError,
      },
    });
  });

  // ── User bash ────────────────────────────────────────────────────────────

  pi.on("user_bash", async (event: UserBashEvent, ctx: ExtensionContext) => {
    const t = ensureTrace(ctx);
    const spanId = uuid();
    langfuse.createSpan({
      id: spanId,
      traceId: t.id,
      name: "User Bash Command",
      startTime: isoNow(),
      endTime: isoNow(),
      input: event.command,
      metadata: {
        cwd: event.cwd,
        excludeFromContext: event.excludeFromContext,
      },
    });
  });

  // ── Model selection ──────────────────────────────────────────────────────

  pi.on("model_select", async (event: ModelSelectEvent) => {
    const prevId = currentModel?.id;
    currentModel = {
      id: event.model.id,
      provider: event.model.provider,
      cost: event.model.cost as Record<string, number>,
    };

    if (trace) {
      trace.models.add(event.model.id);
      langfuse.createEvent({
        traceId: trace.id,
        name: "Model Changed",
        input: { model: event.model.id, provider: event.model.provider },
        metadata: {
          previousModel: prevId || event.previousModel?.id,
          newModel: event.model.id,
          provider: event.model.provider,
          source: event.source,
          reasoning: event.model.reasoning,
          contextWindow: event.model.contextWindow,
          cost: event.model.cost,
        },
      });
    }
    dbg(`Model: ${event.model.provider}/${event.model.id} (${event.source})`);
  });

  // ═══════════════════════════════════════════════════════════════════════════
  // SLASH COMMANDS
  // ═══════════════════════════════════════════════════════════════════════════

  pi.registerCommand("langfuse-status", {
    description: "Show current Langfuse tracing status",
    handler: async (_args, ctx) => {
      const status = trace
        ? [
            `Trace ID: ${trace.id}`,
            `Session: ${trace.sessionId}`,
            `Turns: ${trace.turnCount}`,
            `Tool calls: ${trace.toolCallCount}`,
            `Tokens: ${trace.totalInputTokens} in / ${trace.totalOutputTokens} out`,
            `Cache: ${trace.totalCacheReadTokens} read / ${trace.totalCacheWriteTokens} write`,
            `Cost: $${trace.totalCost.toFixed(6)}`,
            `Models: ${Array.from(trace.models).join(", ")}`,
            `Errors: ${trace.errors}`,
            `Duration: ${((Date.now() - trace.startTime) / 1000).toFixed(1)}s`,
            `Dashboard: ${config.baseUrl}/trace/${trace.id}`,
          ].join("\n")
        : "No active trace";
      ctx.ui.notify(status, "info");
    },
  });

  pi.registerCommand("langfuse-flush", {
    description: "Flush pending Langfuse events to server",
    handler: async (_args, ctx) => {
      await langfuse.flush();
      ctx.ui.notify("Langfuse events flushed", "info");
    },
  });

  pi.registerCommand("langfuse-score", {
    description: "Score the current trace (usage: /langfuse-score <name> <0-1> [comment])",
    handler: async (args, ctx) => {
      if (!trace) {
        ctx.ui.notify("No active trace to score", "warning");
        return;
      }
      const parts = args.trim().split(/\s+/);
      if (parts.length < 2) {
        ctx.ui.notify("Usage: /langfuse-score <name> <0-1> [comment]", "warning");
        return;
      }
      const name = parts[0];
      const value = parseFloat(parts[1]);
      const comment = parts.slice(2).join(" ") || undefined;
      if (isNaN(value) || value < 0 || value > 1) {
        ctx.ui.notify("Score must be 0-1", "warning");
        return;
      }
      langfuse.createScore({
        traceId: trace.id,
        name,
        value,
        dataType: "NUMERIC",
        comment,
      });
      ctx.ui.notify(`Score "${name}" = ${value} added`, "info");
    },
  });

  pi.registerCommand("langfuse-link", {
    description: "Show Langfuse dashboard link for current trace",
    handler: async (_args, ctx) => {
      if (!trace) {
        ctx.ui.notify("No active trace", "warning");
        return;
      }
      ctx.ui.notify(`${config.baseUrl}/trace/${trace.id}`, "info");
    },
  });

  // ── CLI flags ────────────────────────────────────────────────────────────

  pi.registerFlag("langfuse-debug", {
    description: "Enable Langfuse extension debug logging",
    type: "boolean",
    default: false,
  });

  pi.registerFlag("langfuse-capture-payloads", {
    description: "Capture full LLM provider payloads in traces",
    type: "boolean",
    default: true,
  });

  dbg("Langfuse extension loaded");
}
