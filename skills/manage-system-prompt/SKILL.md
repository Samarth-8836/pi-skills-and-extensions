---
name: manage-system-prompt
description: >-
  Control the PI coding agent system prompt — replace, extend, or inject
  instructions. Covers SYSTEM.md, APPEND_SYSTEM.md, AGENTS.md context files,
  CLI flags, and extension-based modification via before_agent_start.
  Use when customizing agent behavior through system prompt changes.
---

# Manage System Prompt

The system prompt is rebuilt fresh each turn from multiple sources assembled in a fixed order.

## Assembly Order

```
1. BASE PROMPT
   Default built-in OR custom from SYSTEM.md / --system-prompt / SDK override
   Includes: tool list, dynamic guidelines, pi docs reference

2. APPEND SECTION
   From APPEND_SYSTEM.md / --append-system-prompt / SDK appendOverride

3. PROJECT CONTEXT
   "# Project Context" header
   Each AGENTS.md / CLAUDE.md as "## {filepath}" subsection

4. SKILLS CATALOG
   XML with skill names + descriptions (only if read tool active)

5. METADATA
   Current date (YYYY-MM-DD), working directory

6. EXTENSION MODIFICATIONS
   before_agent_start event handlers (per-turn, chained)
```

## File-Based Control

### SYSTEM.md — Replace base prompt entirely

| Location | Priority |
|----------|----------|
| `.pi/SYSTEM.md` | Checked first (project) |
| `~/.pi/agent/SYSTEM.md` | Fallback (global) |

First found wins. Replaces the entire default prompt. Tools, guidelines, context files, and skills are still appended after.

```markdown
You are a database migration specialist.
Only help with SQL migrations, schema changes, and rollbacks.
Never DROP TABLE without explicit confirmation.
```

### APPEND_SYSTEM.md — Append without replacing

| Location | Priority |
|----------|----------|
| `.pi/APPEND_SYSTEM.md` | Checked first (project) |
| `~/.pi/agent/APPEND_SYSTEM.md` | Fallback (global) |

Preserves the full default prompt. Content appended after the base.

```markdown
## Project Standards
- TypeScript strict mode
- Vitest for testing
- Prettier for formatting
- Prisma ORM for database
```

**Use APPEND_SYSTEM.md when you want to ADD rules without losing built-in behavior.**

### AGENTS.md / CLAUDE.md — Project context

Discovered from multiple locations, ALL found files concatenated:

1. `~/.pi/agent/AGENTS.md` (global, loaded first)
2. Walk up from cwd to git root (or filesystem root), checking each directory
3. Current directory

AGENTS.md tried before CLAUDE.md in each directory. Deduplicated by path.

These appear under `# Project Context` with each file as `## {filepath}`.

**Cross-client compatible** — works with Claude Code, Codex, Cursor, etc.

## When to Use Which

| Mechanism | Use case |
|-----------|----------|
| `AGENTS.md` | Project instructions shared across agents (coding standards, architecture) |
| `APPEND_SYSTEM.md` | PI-specific behavior additions (keep default prompt) |
| `SYSTEM.md` | Complete prompt replacement (specialized agent persona) |
| Extension `before_agent_start` | Dynamic/conditional modifications (mode switching, env-aware) |
| CLI `--system-prompt` | One-off prompt override |
| CLI `--append-system-prompt` | One-off append |

## CLI Flags

```bash
pi --system-prompt "You are a code reviewer. Only find bugs."
pi --append-system-prompt "Always respond in JSON."
pi --system-prompt "Custom base." --append-system-prompt "Extra rules."
```

`--system-prompt` replaces default; context files and skills still appended.
`--append-system-prompt` appends after everything else.

## Extension-Based Modification

### before_agent_start — per-turn modification

```typescript
pi.on("before_agent_start", async (event, ctx) => {
  // event.systemPrompt — the BASE prompt (before any extension mods)
  // event.prompt — user's input text

  return {
    // Modify prompt for this turn:
    systemPrompt: event.systemPrompt + "\n\n## Extra Rules\n- Be concise",

    // OR inject a persistent message (stored in session):
    message: { customType: "context", content: "...", display: false },
  };
});
```

**Key behaviors:**
- Receives **base** prompt (without previous extension mods)
- Multiple extensions **chain** — each sees previous extension's result
- Modifications are **per-turn only** — reset to base each turn
- Return `undefined` to skip modification
- `message` persists across turns (stored in session); `systemPrompt` does not

### Reading the current prompt

```typescript
pi.on("agent_start", (event, ctx) => {
  const prompt = ctx.getSystemPrompt();
  // includes any before_agent_start modifications for current turn
});
```

## Patterns

### Append instructions
```typescript
return { systemPrompt: event.systemPrompt + "\n\n## Rules\n- Never delete files" };
```

### Conditional mode switching
```typescript
let safeMode = true;
pi.on("before_agent_start", async (event) => {
  if (safeMode) return {
    systemPrompt: event.systemPrompt + "\n\nSAFE MODE: No file writes allowed.",
  };
});
```

### String replacement
```typescript
return {
  systemPrompt: event.systemPrompt.replace(
    `Current working directory: ${localDir}`,
    `Current working directory: ${remoteDir} (via SSH)`,
  ),
};
```

### Hidden context message
```typescript
return {
  message: {
    customType: "plan-context",
    content: "[READ-ONLY MODE] Only use read, grep, find tools.",
    display: false,
  },
};
```

### Environment-aware prompt
```typescript
pi.on("before_agent_start", async (event) => {
  const branch = (await pi.exec("git", ["branch", "--show-current"])).stdout.trim();
  return {
    systemPrompt: event.systemPrompt + `\n\nGit branch: ${branch}` +
      (branch === "main" ? "\nWARNING: On main. Be extra careful." : ""),
  };
});
```

### Dynamic rules from files
```typescript
let rules: string[] = [];
pi.on("session_start", (event, ctx) => {
  const dir = join(ctx.cwd, ".claude", "rules");
  try { rules = readdirSync(dir).filter(f => f.endsWith(".md")); } catch { rules = []; }
});

pi.on("before_agent_start", async (event) => {
  if (!rules.length) return;
  return {
    systemPrompt: event.systemPrompt + `\n\n## Rules\nRead and follow:\n` +
      rules.map(f => `- .claude/rules/${f}`).join("\n"),
  };
});
```

### Multi-persona switching
```typescript
const personas = {
  reviewer: "You are a senior code reviewer. Focus on bugs and security.",
  architect: "You are a software architect. Focus on design patterns.",
};
let active: string | null = null;

pi.registerCommand("persona", {
  handler: async (args, ctx) => { active = personas[args.trim()] ? args.trim() : null; },
});

pi.on("before_agent_start", async (event) => {
  if (active) return { systemPrompt: event.systemPrompt + `\n\n${personas[active]}` };
});
```

## Default Prompt Structure

When no SYSTEM.md override exists, the built-in prompt contains:

```
"You are an expert coding assistant operating inside pi..."

Available tools:
- read - Read file contents
- bash - Execute bash commands
- edit - Make surgical edits
- write - Create or overwrite files
[+ extension tools with promptSnippet]

Guidelines:
[Dynamic based on active tools]
[+ extension tool promptGuidelines]
- Be concise in your responses

Pi documentation references...

[APPEND_SYSTEM.md content]

# Project Context
## /path/to/AGENTS.md
[content]

[Skills XML catalog]

Current date: YYYY-MM-DD
Current working directory: /path/to/project
```

## Dynamic Guidelines

Generated based on active tools:

| Condition | Guideline |
|-----------|-----------|
| bash only (no grep/find/ls) | "Use bash for file operations like ls, rg, find" |
| bash + grep/find/ls | "Prefer grep/find/ls over bash for file exploration" |
| read + edit | "Use read to examine files before editing" |
| edit | "Use edit for precise changes (old text must match exactly)" |
| write | "Use write only for new files or complete rewrites" |
| Always | "Be concise in your responses" |

Extension tools contribute via `promptGuidelines` array in tool registration.

## Debugging

```typescript
// Write prompt to file for inspection
pi.on("agent_start", (event, ctx) => {
  writeFileSync("/tmp/pi-prompt.txt", ctx.getSystemPrompt());
});

// Show length in status bar
pi.on("agent_start", (event, ctx) => {
  ctx.ui.setStatus("prompt", `Prompt: ${ctx.getSystemPrompt().length} chars`);
});

// Inspect raw provider payload
pi.on("before_provider_request", (event) => {
  console.error(JSON.stringify(event.payload, null, 2));
});
```

## Verifying Changes

After modifying the system prompt, verify it took effect:

1. **File-based:** Run `pi --verbose` — startup shows loaded SYSTEM.md/APPEND_SYSTEM.md paths.
2. **Context files:** Check startup header — lists discovered AGENTS.md files.
3. **Extension-based:** Use `ctx.getSystemPrompt()` in an `agent_start` handler to inspect.
4. **Quick check:** Ask the agent "What are your instructions?" — it can describe its system prompt.
5. **Debug dump:** Write prompt to file (see Debugging section above).

## Guidelines

1. **Start with AGENTS.md** for project instructions. It's cross-client and lowest risk.
2. **Use APPEND_SYSTEM.md** when you need PI-specific rules but want to keep the default prompt.
3. **Only use SYSTEM.md** when you need a completely different persona or workflow.
4. **Use `before_agent_start`** for dynamic/conditional modifications — it's the most flexible.
5. **Keep modifications additive.** Append to `event.systemPrompt` rather than replacing it, unless you have a specific reason.
6. **Don't duplicate tool descriptions** in your system prompt — PI already includes them automatically.
7. **Test with `/compact`** after changes — compaction uses the system prompt for context, so bad prompts cause bad compaction.
8. **Monitor prompt size** via `ctx.getContextUsage()` — oversized prompts eat into your context window.
