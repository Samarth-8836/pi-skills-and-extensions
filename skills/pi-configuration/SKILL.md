---
name: pi-configuration
description: >-
  Configure the PI coding agent — settings.json, custom models and providers
  (models.json), API keys, keybindings, themes, and packages. Use when
  adding custom LLM providers, changing settings, installing packages,
  customizing keybindings, or creating themes for the PI agent.
---

# PI Configuration

## Settings Files

| File | Scope | Notes |
|------|-------|-------|
| `~/.pi/agent/settings.json` | Global | All projects |
| `.pi/settings.json` | Project | Overrides global; nested objects merge |

Key settings:
```json
{
  "tools": ["read", "bash", "edit", "write", "grep", "find", "ls"],
  "extensions": ["./extra-ext.ts"],
  "skills": ["~/.claude/skills"],
  "packages": ["npm:@org/pkg"],
  "enableSkillCommands": true,
  "compaction": { "enabled": true },
  "retry": { "enabled": true, "maxRetries": 3, "baseDelayMs": 1000 },
  "theme": "dark",
  "npmCommand": ["mise", "exec", "node@20", "--", "npm"]
}
```

## Custom Models (models.json)

**Location:** `~/.pi/agent/models.json` — reloads on `/model` without restart.

**Supported APIs:** `openai-completions`, `openai-responses`, `anthropic-messages`, `google-generative-ai`

### Add a provider with models

```json
{
  "my-proxy": {
    "baseUrl": "https://proxy.example.com/v1",
    "api": "openai-completions",
    "apiKey": "MY_PROXY_KEY",
    "models": [
      {
        "id": "gpt-4o",
        "name": "GPT-4o (proxy)",
        "reasoning": false,
        "input": ["text", "image"],
        "contextWindow": 128000,
        "maxTokens": 16384,
        "cost": { "input": 2.5, "output": 10, "cacheRead": 0, "cacheWrite": 0 }
      }
    ]
  }
}
```

### Override built-in model settings

```json
{
  "anthropic": {
    "baseUrl": "https://my-anthropic-proxy.com",
    "modelOverrides": {
      "claude-sonnet-4-20250514": {
        "name": "Sonnet (proxy)",
        "cost": { "input": 0, "output": 0 }
      }
    }
  }
}
```

### Value resolution for apiKey and headers

- `"MY_ENV_VAR"` → reads environment variable
- `"!command arg"` → executes command, uses stdout
- `"literal-value"` → used directly

### Model fields

| Field | Required | Default | Notes |
|-------|----------|---------|-------|
| `id` | Yes | — | Passed to API |
| `name` | No | id | Human-readable |
| `api` | No | provider's api | Override API type |
| `reasoning` | No | false | Extended thinking support |
| `input` | No | `["text"]` | `["text"]` or `["text", "image"]` |
| `contextWindow` | No | 128000 | Tokens |
| `maxTokens` | No | 16384 | Max output tokens |
| `cost` | No | all zeros | `{ input, output, cacheRead, cacheWrite }` $/M tokens |
| `compat` | No | auto-detected | See [references/model-compat.md](references/model-compat.md) |

## Custom Providers (Extension API)

For providers needing OAuth, custom streaming, or non-standard APIs:

```typescript
pi.registerProvider("my-provider", {
  baseUrl: "https://api.example.com",
  apiKey: "MY_KEY",
  api: "openai-completions",
  models: [
    {
      id: "my-model",
      name: "My Model",
      reasoning: false,
      input: ["text"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 128000,
      maxTokens: 16384,
    },
  ],
});
```

Registrations during extension load are queued and applied on startup. After that, they take effect immediately.

For OAuth providers or fully custom streaming, see [references/custom-providers.md](references/custom-providers.md).

## API Keys

```bash
# Environment variable
export ANTHROPIC_API_KEY=sk-...

# CLI flag
pi --api-key sk-...

# OAuth login
pi /login
```

Keys stored in `~/.pi/agent/auth.json`. Per-provider env vars: `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GOOGLE_API_KEY`, etc.

## Keybindings

**Location:** `~/.pi/agent/keybindings.json` or `.pi/keybindings.json`
**Reload:** `/reload`

```json
{
  "submit": ["enter"],
  "newLine": ["shift+enter"],
  "selectModel": ["ctrl+l"],
  "cycleModelForward": ["ctrl+p"],
  "expandTools": ["ctrl+o"],
  "toggleThinking": ["ctrl+t"],
  "tree": ["escape", "escape"]
}
```

**60+ bindable actions** including cursor movement, deletion, clipboard, session control, model selection, and display toggles.

**Key format:** `ctrl+shift+x`, `alt+enter`, `f1`, `escape`, `space`, etc.

## Themes

**Location:** `~/.pi/agent/themes/*.json` or `.pi/themes/*.json`
**Built-in:** `dark`, `light`
**Select:** `/settings` or `"theme": "name"` in settings.json
**Hot reload:** editing a custom theme auto-reloads

### Create a theme

```json
{
  "$schema": "https://raw.githubusercontent.com/badlogic/pi-mono/main/packages/coding-agent/src/modes/interactive/theme/theme-schema.json",
  "name": "my-theme",
  "vars": {
    "primary": "#00aaff",
    "bg": "#1a1a2e"
  },
  "colors": {
    "accent": "primary",
    "text": "#e0e0e0",
    "muted": "#888888",
    "dim": "#555555",
    "border": "#333333",
    "success": "#4caf50",
    "error": "#f44336",
    "warning": "#ff9800"
  }
}
```

51 required color tokens across: core UI (11), backgrounds (11), markdown (10), diffs (3), syntax (9), thinking levels (6), bash mode (1).

Color formats: `"#hex"`, `256` (xterm), `"varName"` (from vars), `""` (terminal default).

For the full token list, see [references/theme-tokens.md](references/theme-tokens.md).

## Packages

```bash
pi install npm:@org/pkg           # from npm
pi install npm:@org/pkg@1.2.3     # pinned (skipped by pi update)
pi install git:github.com/u/repo  # from git
pi install git:github.com/u/r@v1  # pinned ref
pi install ./local/path           # local
pi install -l npm:@org/pkg        # project-local (writes to .pi/settings.json)
pi remove npm:@org/pkg
pi list
pi update                         # updates non-pinned packages
pi config                         # enable/disable package resources
pi -e npm:@org/pkg                # temporary trial (current run only)
```

### Create a package

Add `pi` key to `package.json`:
```json
{
  "name": "my-pi-package",
  "keywords": ["pi-package"],
  "pi": {
    "extensions": ["./extensions"],
    "skills": ["./skills"],
    "prompts": ["./prompts"],
    "themes": ["./themes"]
  }
}
```

Without a manifest, PI auto-discovers from convention directories: `extensions/`, `skills/`, `prompts/`, `themes/`.

## Verifying Configuration

1. **Settings:** `pi --verbose` shows loaded settings paths at startup.
2. **Models:** `pi --list-models` shows all available models (confirms API keys work).
3. **Keybindings:** `/hotkeys` shows current bindings. `/reload` picks up changes.
4. **Themes:** `/settings` lets you switch. Theme hot-reloads on file edit.
5. **Packages:** `pi list` shows installed packages. `pi config` shows enabled resources.
6. **Custom provider:** `/model` should list your custom models. If missing, check `models.json` syntax.

## Common Mistakes

| Mistake | Fix |
|---------|-----|
| `models.json` has trailing comma | JSON doesn't allow trailing commas. Validate with `jq . models.json`. |
| API key not found | Check env var name matches exactly. Try `"apiKey": "!echo $MY_KEY"` for debugging. |
| Model shows but won't work | Verify `api` field matches provider. `openai-completions` for OpenAI-compatible, `anthropic-messages` for Anthropic. |
| Theme missing colors | All 51 tokens required. Use the `$schema` field for validation. See [references/theme-tokens.md](references/theme-tokens.md). |
| Package not loading | Run `pi config` to check if resources are enabled. Check `pi list` for install status. |
| Settings not applying | Project `.pi/settings.json` overrides global. Check both files for conflicts. |

## Guidelines

1. **Use `models.json`** for static providers. Use extension `registerProvider()` only for OAuth or custom streaming.
2. **Pin package versions** in production: `npm:@org/pkg@1.2.3` or `git:repo@v1`. Unpinned packages auto-update.
3. **Test models with `pi --list-models`** before using them in scripts or sub-agents.
4. **Back up `auth.json`** — it contains OAuth tokens that are hard to regenerate.
5. **Use project settings** (`.pi/settings.json`) for team-shared config; global for personal preferences.
