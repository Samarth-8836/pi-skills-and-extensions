# RPC Command Reference

All commands are JSON objects sent on stdin, one per line.

## Prompting & Steering

| Command | Fields | Notes |
|---------|--------|-------|
| `prompt` | `message`, `streamingBehavior?` | Send user message. `streamingBehavior`: `"steer"` or `"followUp"` required if streaming. |
| `steer` | `message` | Interrupt: delivered after current tool, skips remaining. |
| `follow_up` | `message` | Queue: delivered after agent finishes all work. |
| `abort` | — | Stop current operation. |

## State Queries

| Command | Returns |
|---------|---------|
| `get_state` | `{ model, isStreaming, messageCount, ... }` |
| `get_messages` | `{ messages: [...] }` |
| `get_session_stats` | `{ tokens, cost, ... }` |
| `get_available_models` | `{ models: [...] }` |
| `get_commands` | `{ commands: [...], prompts: [...], skills: [...] }` |
| `get_fork_messages` | `{ messages: [...] }` |
| `get_last_assistant_text` | `{ text: "..." }` |

## Model Control

| Command | Fields |
|---------|--------|
| `set_model` | `provider, modelId` |
| `cycle_model` | — |
| `set_thinking_level` | `level`: off/minimal/low/medium/high/xhigh |
| `cycle_thinking_level` | — |

## Session Management

| Command | Fields | Notes |
|---------|--------|-------|
| `new_session` | — | Start fresh. Can be cancelled by extension hooks. |
| `switch_session` | `sessionPath` | Load different session file. |
| `fork` | `entryId` | Branch from earlier message. |
| `set_session_name` | `name` | Display name. |
| `export_html` | `outputPath?` | Export to HTML. |

## Context & Retry

| Command | Fields |
|---------|--------|
| `compact` | `customInstructions?` |
| `set_auto_compaction` | `enabled: boolean` |
| `set_auto_retry` | `enabled: boolean` |
| `abort_retry` | — |

## Direct Execution

| Command | Fields | Notes |
|---------|--------|-------|
| `bash` | `command` | Execute shell command directly (not via LLM). Result added to conversation. |
| `abort_bash` | — | Kill running bash process. |

## Queue Control

| Command | Fields |
|---------|--------|
| `set_steering_mode` | `mode: "all" \| "one-at-a-time"` |
| `set_follow_up_mode` | `mode: "all" \| "one-at-a-time"` |

## Extension UI (Responses)

When an extension sends `extension_ui_request`, respond:
```json
{"type": "extension_ui_response", "id": "<request-id>", "value": "selected option"}
{"type": "extension_ui_response", "id": "<request-id>", "confirmed": true}
{"type": "extension_ui_response", "id": "<request-id>", "cancelled": true}
```
