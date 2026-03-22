---
name: create-extension
description: >-
  Create TypeScript extensions for the PI coding agent. Covers the full
  ExtensionAPI — event handlers, custom tools, commands, keyboard shortcuts,
  CLI flags, UI widgets, provider registration, and state management.
  Use when building .ts extensions for .pi/extensions/.
---

# Create PI Extension

For PI agent basics (directory structure, CLI, tools, sessions), see `/skill:pi-agent-guide`.
For settings, models, and providers, see `/skill:pi-configuration`.
For system prompt control, see `/skill:manage-system-prompt`.

## Rules

- NEVER install npm packages. Build everything as zero-dep .ts files.
- Use native `fetch()`, `Buffer`, `node:fs`, `node:path`, etc.
- Only import types from `@mariozechner/pi-coding-agent`.
- Runtime imports allowed: `@sinclair/typebox`, `@mariozechner/pi-ai` (for `StringEnum`, `complete()`), `@mariozechner/pi-tui` (for UI components).

## Placement

Project-local (auto-discovered):
```
.pi/extensions/my-ext.ts           — single file
.pi/extensions/my-ext/index.ts     — multi-file with helpers
```

Global: `~/.pi/agent/extensions/`
Manual: `pi -e ./path/to/ext.ts`

## Minimal Extension

```typescript
import type { ExtensionAPI } from "@mariozechner/pi-coding-agent";

export default function (pi: ExtensionAPI) {
  // register handlers, tools, commands
}
```

Factory can be sync or async. Loaded via jiti — no compilation needed.

## ExtensionAPI Methods

### Events
```typescript
pi.on(eventName, async (event, ctx) => { ... })
```

### Tools
```typescript
pi.registerTool({
  name: "tool-name",          // lowercase
  label: "Human Label",
  description: "For LLM",
  promptSnippet: "One-liner for system prompt Available Tools section",
  promptGuidelines: ["Bullet for Guidelines section"],
  parameters: Type.Object({ input: Type.String() }),  // @sinclair/typebox
  async execute(toolCallId, params, signal, onUpdate, ctx) {
    return { content: [{ type: "text", text: "result" }] };
  },
  renderCall(args, theme) { return Text(...); },       // optional
  renderResult(result, { expanded, isPartial }, theme) { return Text(...); },
})
```

Use `StringEnum` from `@mariozechner/pi-ai` for enums (required for Google Gemini compat).
Signal errors by **throwing**, not returning. `throw new Error(...)` sets `isError: true`.
Truncate output to ~50KB/2000 lines using `truncateHead`/`truncateTail` from the package.

### Commands
```typescript
pi.registerCommand("name", {
  description: "...",
  handler: async (args: string, ctx: ExtensionCommandContext) => { ... },
})
```

### Flags
```typescript
pi.registerFlag("my-flag", { type: "boolean", default: false });
// Read: pi.getFlag("my-flag")
```

### Messages
```typescript
pi.sendMessage({ customType: "x", content: "...", display: true }, { triggerTurn: true });
pi.sendUserMessage("text", { deliverAs: "steer" | "followUp" });
// deliverAs REQUIRED when agent is streaming, otherwise throws
```

### Other
```typescript
pi.appendEntry("my-state", data)           // persist state (not sent to LLM)
pi.setSessionName(name) / pi.getSessionName()
pi.setLabel(entryId, label)
pi.getActiveTools() / pi.setActiveTools(names)
pi.setModel(model) / pi.getThinkingLevel() / pi.setThinkingLevel(level)
pi.registerProvider(name, config) / pi.unregisterProvider(name)
pi.exec(cmd, args, opts)                   // shell command
pi.events.emit(channel, data)              // inter-extension comms
pi.events.on(channel, handler)             // returns unsubscribe fn
```

## ExtensionContext (ctx)

```
ctx.cwd                  — working directory
ctx.hasUI                — check before UI calls (false in RPC/print mode)
ctx.model                — current Model object
ctx.sessionManager       — ReadonlySessionManager
ctx.isIdle() / ctx.abort() / ctx.hasPendingMessages()
ctx.shutdown()           — graceful exit
ctx.getContextUsage()    — { tokens, contextWindow, percent }
ctx.compact(opts?)       — trigger compaction
ctx.getSystemPrompt()    — current effective prompt
```

**UI methods** (check `ctx.hasUI` first):
```
ctx.ui.select(title, options, opts?)    — returns choice or undefined
ctx.ui.confirm(title, msg, opts?)       — returns boolean
ctx.ui.input(title, placeholder?, opts?)— returns string or undefined
ctx.ui.notify(msg, "info"|"warning"|"error")
ctx.ui.setStatus(key, text|undefined)
ctx.ui.setWidget(key, content|undefined, { placement })
ctx.ui.custom<T>(factory, opts?)        — custom overlay component
ctx.ui.editor(title, prefill?)          — multi-line editor
```

Dialogs support `{ timeout: 5000 }` for auto-dismiss with countdown.

**Command-only** (ExtensionCommandContext — deadlock prevention):
```
ctx.waitForIdle()
ctx.newSession(opts?) / ctx.fork(entryId) / ctx.navigateTree(targetId, opts?)
ctx.switchSession(path) / ctx.reload()
```

`ctx.reload()` is TERMINAL: `await ctx.reload(); return;` — old state invalid after.

## All Events Quick Reference

### Session
| Event | Key fields | Return |
|-------|-----------|--------|
| `session_start` | — | void |
| `session_switch` | `previousSessionFile` | void |
| `session_fork` | `previousSessionFile` | void |
| `session_compact` | `fromExtension` | void |
| `session_shutdown` | — (no ctx) | void |
| `session_before_switch` | `reason, targetSessionFile` | `{ cancel? }` |
| `session_before_fork` | `entryId` | `{ cancel?, skipConversationRestore? }` |
| `session_before_compact` | `preparation, signal` | `{ cancel?, compaction? }` |

### Agent & Turn
| Event | Key fields | Return |
|-------|-----------|--------|
| `before_agent_start` | `prompt, systemPrompt, images` | `{ systemPrompt?, message? }` |
| `agent_start` | — | void |
| `agent_end` | `messages[]` (ALL messages) | void |
| `turn_start` | `turnIndex, timestamp` | void |
| `turn_end` | `turnIndex, message, toolResults[]` | void |

### Messages
| Event | Key fields | Return |
|-------|-----------|--------|
| `message_start` | `message` | void |
| `message_update` | `message, assistantMessageEvent` | void (HIGH FREQ) |
| `message_end` | `message` | void |

### Tools
| Event | Key fields | Return |
|-------|-----------|--------|
| `tool_call` | `toolCallId, toolName, input` | `{ block?, reason? }` |
| `tool_execution_start` | `toolCallId, toolName, args` | void |
| `tool_execution_update` | `toolCallId, partialResult` | void |
| `tool_execution_end` | `toolCallId, toolName, result, isError` | void |
| `tool_result` | `toolCallId, toolName, input, content[], isError` | `{ content?, details?, isError? }` |

### Other
| Event | Key fields | Return |
|-------|-----------|--------|
| `input` | `text, images, source` | `{ action: "continue"|"transform"|"handled" }` |
| `user_bash` | `command, cwd, excludeFromContext` | `{ operations?, result? }` |
| `model_select` | `model, previousModel, source` | void |
| `context` | `messages[]` | `{ messages? }` |
| `before_provider_request` | `payload` | replacement payload |
| `resources_discover` | `cwd, reason` | `{ skillPaths?, promptPaths?, themePaths? }` |

## Data Types

**AssistantMessage** (from `turn_end.message`):
```typescript
{
  role: "assistant",
  content: (TextContent | ThinkingContent | ToolCall)[],
  usage: { input, output, cacheRead, cacheWrite, totalTokens, cost: { total, ... } },
  stopReason: "stop" | "length" | "toolUse" | "error" | "aborted",
  errorMessage?: string,
  model: string, provider: string, timestamp: number,
}
```

**Content types**: `{ type: "text", text }`, `{ type: "thinking", text }`, `{ type: "toolCall", id, name, arguments }`, `{ type: "image", ... }`

**tool_execution_end.result**: `{ content: (TextContent|ImageContent)[], details?: unknown }` — structured object, NOT a string.

**tool_result.content**: `(TextContent|ImageContent)[]` — array of typed objects, NOT a string.

## Key Patterns

### Zero-dep HTTP client
```typescript
const queue: any[] = [];
const timer = setInterval(() => flush(), 5000);
if (timer.unref) timer.unref(); // don't keep process alive

function enqueue(event: any) { queue.push(event); if (queue.length >= 50) flush(); }
async function flush() {
  if (!queue.length) return;
  const batch = queue.splice(0);
  try { await fetch(url, { method: "POST", headers: { ... }, body: JSON.stringify({ batch }) }); }
  catch { /* silently log, never throw */ }
}
```

### State persistence
```typescript
pi.appendEntry("my-state", { count: 42 }); // persist

pi.on("session_start", (event, ctx) => {
  for (const entry of ctx.sessionManager.getEntries()) {
    if (entry.type === "custom" && entry.customType === "my-state")
      myState = entry.data; // restore
  }
});
```

### Bash override (SSH/container)
```typescript
pi.on("user_bash", (event) => ({ operations: remoteBashOps }));
// or: return { result: { stdout, stderr, exitCode } }

// Tool-level:
const tool = createBashTool(cwd, { operations: customOps, spawnHook: ({command, cwd, env}) => ({...}) });
pi.registerTool(tool);
```

## Testing Your Extension

1. **Load it:** `pi -e .pi/extensions/my-ext.ts` — check startup for errors.
2. **Verbose mode:** `pi -e .pi/extensions/my-ext.ts --verbose` — shows loaded extensions.
3. **Test commands:** Type `/my-command` in interactive mode.
4. **Test tools:** Ask the agent to use your custom tool.
5. **Test events:** Add `console.error("[my-ext] event fired")` in handlers — visible in terminal.
6. **Reload:** Use `/reload` to pick up changes without restarting PI.

## Guidelines

1. **Never throw from event handlers.** Catch all errors — unhandled exceptions crash the session.
2. **Check `ctx.hasUI`** before any `ctx.ui.*` call — stubs in RPC/print mode.
3. **Truncate tool output** to 50KB/2000 lines. Use `truncateHead`/`truncateTail`.
4. **Signal tool errors by throwing**, not returning. `throw new Error(...)` sets `isError: true`.
5. **Use `setInterval().unref()`** for timers — prevents keeping the process alive.
6. **Send data as native JSON** to external APIs, not stringified. Objects render better.
7. **Test in non-interactive mode** too: `pi -p -e ./ext.ts "test prompt"`.

## Gotchas

1. `tool_call.input` and `tool_execution_start.args` are parsed OBJECTS, not strings.
2. `tool_execution_end.result` is `{ content: [...], details?: {...} }`, not a string.
3. `agent_end.messages` is ALL messages, not just the last. Iterate backward for last assistant.
4. `message_update` fires per-token — avoid heavy processing.
5. Use `isToolCallEventType("bash", event)` not `event.toolName === "bash"` (union type overlap).
6. Extension commands checked BEFORE `input` event — if command matches, input skipped.
7. `sendMessage`/`sendUserMessage` without `deliverAs` throws if agent is streaming.
8. Parallel tools: `tool_call` handler can't see sibling results from same assistant message.
9. `tool_result` handlers chain in load order (middleware pattern).
10. Strip `@` prefix from tool path args: `path.startsWith("@") ? path.slice(1) : path`.
