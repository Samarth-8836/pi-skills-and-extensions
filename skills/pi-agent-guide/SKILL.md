---
name: pi-agent-guide
description: >-
  Comprehensive guide to the PI coding agent — architecture, directory
  structure, CLI flags, modes, built-in tools, session management, context
  window, compaction, and how all the pieces fit together. Start here before
  using other PI skills. Use when you need to understand how PI works, its
  capabilities, configuration locations, or how to operate it.
---

# PI Coding Agent Guide

PI is a terminal-based coding agent harness. It connects LLMs to your codebase via built-in tools (read, edit, write, bash, grep, find, ls), supports extensions, skills, custom providers, and session management.

## Architecture

```
User input
  → Extensions (input event, commands)
  → Skills / Prompt templates expansion
  → System prompt assembly
  → LLM call (with tools)
  → Tool execution (sandboxed or local)
  → Response to user
  → [Loop if tool use]
```

PI operates in modes: **Interactive** (default TUI), **RPC** (JSONL protocol), **JSON** (event stream), **Print** (one-shot, `-p`).

## Directory Structure

```
~/.pi/agent/                  # Global config (PI_CODING_AGENT_DIR overrides)
├── settings.json             # Global settings
├── models.json               # Custom model providers
├── auth.json                 # API keys & OAuth tokens
├── keybindings.json          # Keyboard shortcuts
├── AGENTS.md                 # Global context (injected into system prompt)
├── SYSTEM.md                 # Replace default system prompt
├── APPEND_SYSTEM.md          # Append to system prompt
├── extensions/               # Global extensions (.ts files)
├── skills/                   # Global skills (dirs with SKILL.md)
├── prompts/                  # Global prompt templates (.md)
├── themes/                   # Custom themes (.json)
├── sessions/                 # Session storage (by working dir)
└── git/                      # Git package installations

<project>/
├── .pi/
│   ├── settings.json         # Project settings (overrides global)
│   ├── extensions/           # Project extensions
│   ├── skills/               # Project skills
│   ├── prompts/              # Project prompt templates
│   ├── themes/               # Project themes
│   ├── SYSTEM.md             # Project system prompt override
│   └── APPEND_SYSTEM.md      # Project system prompt append
├── AGENTS.md                 # Project context (walks up to git root)
└── CLAUDE.md                 # Alternative context file name
```

## CLI Quick Reference

```bash
pi                            # Interactive mode
pi -p "prompt"                # Print mode (one-shot)
pi --mode json                # JSON event stream
pi --mode rpc                 # RPC protocol (JSONL)

# Model control
pi --provider anthropic --model claude-opus-4-6
pi --model sonnet:high        # model:thinking syntax
pi --thinking high            # off|minimal|low|medium|high|xhigh
pi --list-models [search]     # List available models

# Session control
pi -c                         # Continue most recent session
pi -r                         # Browse and resume session
pi --session <path|uuid>      # Open specific session
pi --fork <path|uuid>         # Fork session
pi --no-session               # Ephemeral mode

# Resources
pi -e ./my-extension.ts       # Load extension
pi --skill ./my-skill         # Load skill
pi --no-extensions            # Disable extension auto-discovery
pi --no-skills                # Disable skill auto-discovery

# Tools
pi --tools read,bash,edit     # Select built-in tools
pi --no-tools                 # Disable built-in tools (extension tools still work)

# System prompt
pi --system-prompt "Custom"   # Replace default prompt
pi --append-system-prompt "Extra"  # Append to prompt
```

## Built-in Tools

| Tool | Purpose | Key params |
|------|---------|------------|
| `read` | Read file contents | `path, offset?, limit?` |
| `bash` | Execute shell commands | `command, timeout?` |
| `edit` | Surgical text replacement | `path, oldText, newText` |
| `write` | Create/overwrite files | `path, content` |
| `grep` | Search file contents | `pattern, path?, glob?, ignoreCase?` |
| `find` | Find files by glob | `pattern, path?, limit?` |
| `ls` | List directory | `path?, limit?` |

Default active: `read, bash, edit, write`. Enable others: `pi --tools read,bash,edit,write,grep,find,ls`.

For full tool parameter specs, see [references/tools.md](references/tools.md).

## Session Management

Sessions are append-only JSONL trees stored in `~/.pi/agent/sessions/`.

**Interactive commands:**
- `/resume` — browse previous sessions
- `/new` — start new session
- `/tree` — navigate session tree (jump to any point, continue from there)
- `/fork` — create new session from current branch
- `/name <name>` — set session display name
- `/session` — show session info (path, tokens, cost)
- `/compact` — manually trigger compaction

**Session tree navigation:**
- Search by typing, fold/unfold branches
- Press `l` to label entries as bookmarks
- Filter modes (Ctrl+O): default → no-tools → user-only → labeled-only → all

## Context Window & Compaction

PI automatically manages context window:
- **Auto-compaction** triggers when approaching context limit
- **Manual:** `/compact` or `/compact <custom instructions>`
- Compaction summarizes conversation history (lossy)
- Full history preserved in JSONL — use `/tree` to revisit
- Extensions can customize compaction via `session_before_compact` event

Monitor: footer shows token usage, cost, and context percentage.

## Interactive Shortcuts

| Key | Action |
|-----|--------|
| Enter | Submit prompt |
| Shift+Enter | New line |
| Escape | Cancel/abort (2x opens `/tree`) |
| Ctrl+C | Clear editor (2x quits) |
| Ctrl+L | Model selector |
| Ctrl+P / Shift+Ctrl+P | Cycle models |
| Shift+Tab | Cycle thinking level |
| Ctrl+O | Toggle tool output expansion |
| Ctrl+T | Toggle thinking blocks |
| Alt+Enter | Follow-up message (queued) |
| `!command` | Run bash, send output to LLM |
| `!!command` | Run bash, don't send to LLM |
| `@` | File reference (fuzzy search) |

## Message Queue

- **Enter** while streaming: steering message (interrupts after current tool)
- **Alt+Enter** while streaming: follow-up (queued until agent finishes)
- **Escape**: abort and restore queued messages
- **Alt+Up**: retrieve queued messages back to editor

## Using PI Programmatically (AI-to-AI)

PI can be used as a sub-agent by another AI or script:

| Mode | Command | Use case |
|------|---------|----------|
| One-shot | `pi -p --no-session "task"` | Fire-and-forget, plain text result |
| JSON events | `pi -p --mode json --no-session "task"` | Structured output with usage stats |
| RPC | `pi --mode rpc --no-session` | Persistent bidirectional (stdin/stdout JSONL) |
| SDK | `createAgentSession()` | In-process Node.js/TypeScript |

For detailed patterns (parallel agents, chaining, orchestration, teardown), see `/skill:pi-sub-agents`.

## Extensibility

PI is customizable through these resource types:

| Resource | Format | Purpose | Skill |
|----------|--------|---------|-------|
| Extensions | `.ts` files | Custom tools, events, UI, providers | `/skill:create-extension` |
| Skills | `SKILL.md` dirs | On-demand instructions for specific tasks | `/skill:create-skill` |
| System prompt | `.md` files | Control agent behavior and instructions | `/skill:manage-system-prompt` |
| Configuration | `.json` files | Models, settings, keybindings, themes | `/skill:pi-configuration` |
| Sub-agents | CLI/SDK | Spawn and orchestrate PI as sub-agent | `/skill:pi-sub-agents` |

## Other Commands

```
/model          — switch models
/settings       — thinking, theme, message delivery
/copy           — copy last response to clipboard
/export [file]  — export session to HTML
/share          — upload as private GitHub gist
/reload         — reload extensions, skills, prompts, context files
/hotkeys        — show all keyboard shortcuts
/login /logout  — OAuth authentication
/quit           — exit
```

## Troubleshooting

| Problem | Fix |
|---------|-----|
| PI won't start | Check `pi --version`. If not found, ensure npm global bin is in PATH. |
| No models available | Set `ANTHROPIC_API_KEY` env var, or run `/login` for OAuth. |
| Extension not loading | Check `.pi/extensions/` path. Run with `--verbose` for startup diagnostics. |
| Skill not triggering | Verify `description` is specific. Test with `/skill:name` manually. |
| Context too large | Run `/compact`. Check footer for token usage. Reduce tool output. |
| Session corrupted | The JSONL file may be damaged. Start `/new` session or delete the file. |
| Config not applying | Project `.pi/settings.json` overrides global. Check both files. |

## Guidelines

1. **Verify PI is installed** before anything: `pi --version` should print version.
2. **Check API keys** before first use: `pi --list-models` shows what's available.
3. **Use `--no-session`** for one-off tasks to avoid polluting session storage.
4. **Use `/tree`** to recover from bad compaction or wrong turns — full history is preserved.
5. **Monitor context** via footer — compaction is lossy, so manage context proactively.
6. **Use `/reload`** after changing extensions, skills, or keybindings — no restart needed.

## Environment Variables

| Variable | Purpose |
|----------|---------|
| `PI_CODING_AGENT_DIR` | Override `~/.pi/agent` directory |
| `PI_PACKAGE_DIR` | Override package directory |
| `PI_SKIP_VERSION_CHECK` | Skip startup version check |
| `PI_CACHE_RETENTION` | `"long"` for extended prompt cache |
| `ANTHROPIC_API_KEY` | Anthropic API key |
| `VISUAL` / `EDITOR` | External editor for Ctrl+G |
