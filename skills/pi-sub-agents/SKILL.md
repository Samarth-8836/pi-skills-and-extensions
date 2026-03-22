---
name: pi-sub-agents
description: >-
  Spawn, orchestrate, and teardown PI coding agent as a sub-agent from
  another AI or script. Covers three modes: JSON subprocess (one-shot),
  RPC subprocess (persistent bidirectional), and SDK embedding (in-process).
  Use when an AI agent needs to delegate tasks to PI, run parallel agents,
  chain sequential tasks, or build multi-agent workflows.
---

# PI Sub-Agents

Use PI as a sub-agent by spawning it as a subprocess or embedding it via SDK. Three modes:

| Mode | Spawn | Communication | Best for |
|------|-------|--------------|----------|
| **JSON** | `pi -p --mode json --no-session "task"` | One-way (read stdout) | Fire-and-forget tasks |
| **RPC** | `pi --mode rpc --no-session` | Bidirectional (stdin/stdout JSONL) | Persistent sessions, steering, multi-turn |
| **SDK** | `createAgentSession()` | In-process API | Node.js/TypeScript callers |

## 1. JSON Mode (One-Shot)

Spawn, get result, process exits. Simplest approach.

### Spawn

```bash
pi -p --mode json --no-session "Refactor auth.ts to use async/await"
```

**Key flags:**
```
-p                           One-shot (exit after response)
--mode json                  NDJSON event stream on stdout
--no-session                 Ephemeral (no session file)
--model <id>                 Model selection
--tools read,bash,edit,write Tool restrictions
--thinking high              Thinking level
--system-prompt "..."        Replace system prompt
--append-system-prompt "..."  Append to system prompt (accepts file path too)
--no-extensions              Skip extension loading
-e ./my-ext.ts               Load specific extension
```

### Parse Output

Output is NDJSON (one JSON object per line). Key events in order:

```
session       → { type: "session", id, cwd, version: 3 }
agent_start   → { type: "agent_start" }
turn_start    → { type: "turn_start" }
message_start → { type: "message_start", message: { role: "user"|"assistant" } }
message_update→ { type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "..." } }
message_end   → { type: "message_end", message: { role, content, usage, stopReason } }
tool_execution_start/update/end → tool calls
turn_end      → { type: "turn_end", message, toolResults }
agent_end     → { type: "agent_end", messages: [...all messages...] }
```

### Extract Final Result

```typescript
// Node.js pattern
const proc = spawn("pi", ["-p", "--mode", "json", "--no-session", task]);
let buffer = "";
const messages: any[] = [];

proc.stdout.on("data", (data) => {
  buffer += data.toString();
  const lines = buffer.split("\n");
  buffer = lines.pop() || "";
  for (const line of lines) {
    if (!line.trim()) continue;
    try {
      const event = JSON.parse(line);
      if (event.type === "message_end") messages.push(event.message);
    } catch {}
  }
});

proc.on("close", (code) => {
  if (buffer.trim()) { /* parse remaining */ }
  const lastAssistant = messages.filter(m => m.role === "assistant").pop();
  const output = lastAssistant?.content
    .filter((b: any) => b.type === "text")
    .map((b: any) => b.text)
    .join("\n");
  // output is the final text response
  // lastAssistant.usage has token counts and cost
});
```

```python
# Python pattern
import subprocess, json

proc = subprocess.run(
    ["pi", "-p", "--mode", "json", "--no-session", task],
    capture_output=True, text=True
)
events = [json.loads(line) for line in proc.stdout.strip().split("\n") if line.strip()]
agent_end = next(e for e in events if e["type"] == "agent_end")
last_msg = [m for m in agent_end["messages"] if m["role"] == "assistant"][-1]
result_text = "\n".join(b["text"] for b in last_msg["content"] if b["type"] == "text")
```

```bash
# Shell pattern — extract just the final text
pi -p --no-session "task" 2>/dev/null
# Print mode without --mode json outputs plain text
```

### Termination

```typescript
proc.kill("SIGTERM");
setTimeout(() => { if (!proc.killed) proc.kill("SIGKILL"); }, 5000);
```

### Error Detection

- Exit code != 0 → failure
- `stopReason === "error"` in last assistant message
- `errorMessage` field on assistant message
- Capture stderr for diagnostics

---

## 2. RPC Mode (Persistent Bidirectional)

Long-lived process. Send commands on stdin, receive events on stdout. Both are JSONL.

### Spawn

```typescript
const agent = spawn("pi", ["--mode", "rpc", "--no-session"]);
```

### Send Commands (stdin)

```json
{"type": "prompt", "message": "Analyze this codebase"}
{"type": "steer", "message": "Focus on security issues"}
{"type": "follow_up", "message": "Now fix the top 3 issues"}
{"type": "abort"}
{"type": "get_state"}
{"type": "get_messages"}
{"type": "set_model", "provider": "anthropic", "modelId": "claude-sonnet-4-20250514"}
{"type": "set_thinking_level", "level": "high"}
{"type": "bash", "command": "ls -la"}
{"type": "compact"}
{"type": "new_session"}
```

All commands support optional `"id"` field for request/response correlation.

**When agent is streaming**, use `streamingBehavior` on prompt:
```json
{"type": "prompt", "message": "Do this instead", "streamingBehavior": "steer"}
```
Or use dedicated `steer`/`follow_up` commands.

### Read Responses & Events (stdout)

```typescript
// CRITICAL: Split on \n only — do NOT use readline (splits on Unicode separators)
let buffer = "";
agent.stdout.on("data", (chunk) => {
  buffer += chunk.toString();
  while (true) {
    const i = buffer.indexOf("\n");
    if (i === -1) break;
    const line = buffer.slice(0, i).replace(/\r$/, "");
    buffer = buffer.slice(i + 1);
    const event = JSON.parse(line);
    handleEvent(event);
  }
});
```

**Response to commands:**
```json
{"id": "req-1", "type": "response", "command": "prompt", "success": true}
{"type": "response", "command": "set_model", "success": false, "error": "Model not found"}
```

**Events** (same as JSON mode) stream interleaved with responses.

### Multi-Turn Conversation

```typescript
send({ type: "prompt", message: "Analyze auth.ts" });
// Wait for agent_end event
send({ type: "prompt", message: "Now add rate limiting" });
// Wait for agent_end event
send({ type: "prompt", message: "Write tests for the changes" });
```

### Teardown

```typescript
send({ type: "abort" });  // stop current operation
agent.stdin.end();         // close stdin → process exits
// OR
agent.kill("SIGTERM");
```

For the full RPC command reference, see [references/rpc-commands.md](references/rpc-commands.md).

---

## 3. SDK Embedding (In-Process)

For Node.js/TypeScript callers. No subprocess overhead.

```typescript
import { createAgentSession, SessionManager } from "@mariozechner/pi-coding-agent";

const { session } = await createAgentSession({
  sessionManager: SessionManager.inMemory(),
  // model, tools, resourceLoader, authStorage, etc. — see /skill:pi-configuration
});

// Subscribe to events
session.subscribe((event) => {
  if (event.type === "message_update" && event.assistantMessageEvent.type === "text_delta")
    process.stdout.write(event.assistantMessageEvent.delta);
});

// Run task
await session.prompt("Refactor auth.ts");

// Get result
const messages = session.messages;
const lastAssistant = messages.filter(m => m.role === "assistant").pop();

// Cleanup
session.dispose();
```

For full SDK reference, see [references/sdk-api.md](references/sdk-api.md).

---

## 4. Choosing a Mode

| Question | JSON | RPC | SDK |
|----------|------|-----|-----|
| Is this a one-off task? | **Yes** | No | No |
| Need multi-turn conversation? | No | **Yes** | **Yes** |
| Need to steer mid-execution? | No | **Yes** | **Yes** |
| Caller is Node.js/TypeScript? | OK | OK | **Best** |
| Caller is Python/other lang? | **Best** | **Good** | No |
| Need process isolation? | **Yes** | **Yes** | No |
| Need minimal latency? | No | No | **Yes** |

**Default recommendation:** Start with JSON mode (`pi -p --mode json --no-session`). Switch to RPC only if you need multi-turn or steering. Use SDK only from Node.js when you need tight integration.

## 5. Timeouts & Failure Handling

**CRITICAL: Always set timeouts.** PI subprocesses can hang if the LLM is slow, the model errors silently, or a tool blocks indefinitely.

### Timeout for JSON mode (Node.js)

```typescript
function delegateTask(task: string, opts?: {
  model?: string; tools?: string[]; timeoutMs?: number; cwd?: string;
}): Promise<{ output: string; exitCode: number; usage: any; error?: string }> {
  const timeoutMs = opts?.timeoutMs ?? 300_000; // 5 min default
  const args = ["-p", "--mode", "json", "--no-session"];
  if (opts?.model) args.push("--model", opts.model);
  if (opts?.tools) args.push("--tools", opts.tools.join(","));
  args.push(task);

  return new Promise((resolve) => {
    const proc = spawn("pi", args, {
      cwd: opts?.cwd,
      stdio: ["ignore", "pipe", "pipe"],
    });

    let buffer = "", stderr = "";
    const messages: any[] = [];

    // TIMEOUT GUARD
    const timer = setTimeout(() => {
      proc.kill("SIGTERM");
      setTimeout(() => { if (!proc.killed) proc.kill("SIGKILL"); }, 5000);
    }, timeoutMs);

    proc.stdout.on("data", (d) => {
      buffer += d.toString();
      const lines = buffer.split("\n");
      buffer = lines.pop() || "";
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          const ev = JSON.parse(line);
          if (ev.type === "message_end") messages.push(ev.message);
        } catch {}
      }
    });
    proc.stderr.on("data", (d) => { stderr += d.toString(); });

    proc.on("close", (code) => {
      clearTimeout(timer);
      const last = messages.filter(m => m.role === "assistant").pop();
      resolve({
        output: last?.content?.filter((b: any) => b.type === "text").map((b: any) => b.text).join("\n") || "",
        exitCode: code ?? 1,
        usage: last?.usage,
        error: code !== 0 ? (last?.errorMessage || stderr || "Process exited with code " + code) : undefined,
      });
    });
  });
}
```

### Timeout for JSON mode (Python)

```python
import subprocess, json

def delegate_task(task, model=None, tools=None, timeout_sec=300, cwd=None):
    args = ["pi", "-p", "--mode", "json", "--no-session"]
    if model: args += ["--model", model]
    if tools: args += ["--tools", ",".join(tools)]
    args.append(task)

    try:
        proc = subprocess.run(args, capture_output=True, text=True,
                              timeout=timeout_sec, cwd=cwd)
    except subprocess.TimeoutExpired:
        return {"output": "", "error": f"Timed out after {timeout_sec}s", "exit_code": -1}

    events = []
    for line in proc.stdout.strip().split("\n"):
        if line.strip():
            try: events.append(json.loads(line))
            except: pass

    assistants = [e["message"] for e in events
                  if e.get("type") == "message_end" and e.get("message", {}).get("role") == "assistant"]
    last = assistants[-1] if assistants else None
    text = "\n".join(b["text"] for b in (last or {}).get("content", []) if b.get("type") == "text")

    return {
        "output": text,
        "exit_code": proc.returncode,
        "usage": last.get("usage") if last else None,
        "error": last.get("errorMessage") if proc.returncode != 0 else None,
    }
```

### Timeout for RPC mode

```typescript
// Set a watchdog timer that aborts if no events received within N seconds
let lastEventTime = Date.now();
const watchdog = setInterval(() => {
  if (Date.now() - lastEventTime > 120_000) { // 2 min no activity
    send({ type: "abort" });
    clearInterval(watchdog);
    agent.kill("SIGTERM");
  }
}, 10_000);

// Reset on every event
function handleEvent(event: any) {
  lastEventTime = Date.now();
  // ... process event
}
```

### Common failure modes

| Symptom | Cause | Fix |
|---------|-------|-----|
| Process hangs indefinitely | No timeout set | Always set `timeoutMs` or `timeout=` |
| Empty output | Model returned error | Check `stopReason`, `errorMessage`, stderr |
| Process exits immediately | Missing API key | Set `ANTHROPIC_API_KEY` or use `--api-key` |
| `ENOENT` on spawn | `pi` not in PATH | Use full path or ensure npm global bin is in PATH |
| Garbled output | Splitting on wrong delimiter | Split on `\n` only, NOT `readline` |
| Huge memory usage | Too many parallel agents | Limit concurrency (max 4 recommended) |
| Temp files left behind | No cleanup on error | Use `finally` block or `proc.on("close")` |

## 6. Orchestration Patterns

### 6.1 Parallel Execution

```typescript
async function runParallel(
  tasks: { task: string; cwd?: string }[],
  concurrency = 4,
  timeoutMs = 300_000,
): Promise<{ output: string; error?: string }[]> {
  const results: { output: string; error?: string }[] = [];
  const queue = [...tasks];

  async function worker() {
    while (queue.length > 0) {
      const item = queue.shift()!;
      results.push(await delegateTask(item.task, { timeoutMs, cwd: item.cwd }));
    }
  }

  await Promise.all(Array(Math.min(concurrency, tasks.length)).fill(0).map(worker));
  return results;
}
```

### 6.2 Chain (Sequential with Context)

```typescript
async function runChain(steps: { task: string }[], timeoutMs = 300_000) {
  let previous = "";
  const results = [];
  for (const step of steps) {
    const result = await delegateTask(step.task.replace("{previous}", previous), { timeoutMs });
    if (result.error) { results.push(result); break; } // stop chain on error
    results.push(result);
    previous = result.output;
  }
  return results;
}
```

### 6.3 Handoff (Analyze → Fix → Verify)

```typescript
const analysis = await delegateTask("Analyze API endpoints for security issues", { timeoutMs: 300_000 });
if (analysis.error) throw new Error("Analysis failed: " + analysis.error);

const fix = await delegateTask(
  `Fix these issues:\n${analysis.output}`,
  { tools: ["read", "edit", "bash"], timeoutMs: 600_000 } // longer for code changes
);

const verify = await delegateTask(
  `Verify fixes:\n${fix.output}`,
  { tools: ["read", "grep", "bash"], timeoutMs: 120_000 }
);
```

## 8. Custom System Prompt for Sub-Agents

### Via CLI flag
```bash
pi -p --no-session --system-prompt "You are a security auditor. Only report vulnerabilities." "Audit auth.ts"
```

### Via file (for long prompts)
```bash
pi -p --no-session --append-system-prompt /path/to/agent-prompt.md "Audit auth.ts"
```

### Via temp file (programmatic)
```typescript
import { writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const tmp = mkdtempSync(join(tmpdir(), "pi-agent-"));
const promptFile = join(tmp, "prompt.md");
writeFileSync(promptFile, agentSystemPrompt, { mode: 0o600 });

const proc = spawn("pi", ["-p", "--mode", "json", "--no-session",
  "--append-system-prompt", promptFile, task]);

proc.on("close", () => rmSync(tmp, { recursive: true, force: true }));
```

---

## 9. Process Lifecycle

```
Spawn PI subprocess
  │
  ├─ [JSON mode] Output streams on stdout until process exits
  │
  ├─ [RPC mode]  Send commands on stdin, read events on stdout
  │    │
  │    ├─ prompt → agent works → agent_end event
  │    ├─ steer/follow_up → modify ongoing work
  │    ├─ abort → stop current operation
  │    └─ stdin.end() → process exits
  │
  └─ [SDK mode]  session.prompt() → await → session.dispose()

Teardown:
  1. Send abort (RPC) or signal (JSON/SDK)
  2. SIGTERM → wait 5s → SIGKILL if still alive
  3. Clean up temp files (system prompt files)
  4. Collect final result from captured events
```

---

## 10. Usage Statistics

From `message_end` events where `message.role === "assistant"`:

```typescript
interface Usage {
  input: number;        // input tokens
  output: number;       // output tokens
  cacheRead: number;    // cached input tokens read
  cacheWrite: number;   // cached input tokens written
  totalTokens: number;  // total
  cost: {
    input: number;      // USD
    output: number;
    cacheRead: number;
    cacheWrite: number;
    total: number;
  };
}
```

Aggregate across turns for total sub-agent cost.

---

## 11. Guidelines

1. **Always set timeouts.** Default 5 minutes for analysis, 10 minutes for code changes. Never spawn without a timeout.
2. **Always capture stderr.** It contains diagnostics when the process fails silently.
3. **Always check exit code AND stopReason.** Exit 0 with `stopReason: "error"` is a soft failure.
4. **Clean up temp files** in a `finally` block or `proc.on("close")`, not just the happy path.
5. **Limit concurrency** to 4 parallel agents max. Each spawns an LLM connection.
6. **Use `--no-session`** for sub-agents unless you specifically need session persistence.
7. **Use `--no-extensions`** for sub-agents unless extensions are needed. Faster startup.
8. **Restrict tools** to minimum needed. `--tools read,grep` for analysis, `--tools read,edit,bash` for changes.
9. **Stop chains on first error.** Don't feed error output into the next step.
10. **Prefer JSON mode** for one-off tasks. Only use RPC when you need multi-turn or steering.
