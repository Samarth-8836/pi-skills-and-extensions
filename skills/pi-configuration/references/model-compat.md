# Model Compatibility Settings

The `compat` field on models controls provider-specific behaviors. Auto-detected from `baseUrl` by default.

```json
{
  "compat": {
    "supportsStore": true,
    "supportsDeveloperRole": true,
    "supportsReasoningEffort": false,
    "reasoningEffortMap": {
      "minimal": "low",
      "low": "low",
      "medium": "medium",
      "high": "high",
      "xhigh": "max"
    },
    "supportsUsageInStreaming": true,
    "maxTokensField": "max_completion_tokens",
    "requiresToolResultName": false,
    "requiresAssistantAfterToolResult": false,
    "requiresThinkingAsText": false,
    "thinkingFormat": "openai",
    "supportsStrictMode": true,
    "openRouterRouting": { "only": ["anthropic"], "order": ["anthropic", "openai"] },
    "vercelGatewayRouting": { "only": ["anthropic"] }
  }
}
```

| Field | Default | Purpose |
|-------|---------|---------|
| `supportsStore` | auto | OpenAI `store` field support |
| `supportsDeveloperRole` | true | `developer` vs `system` role |
| `supportsReasoningEffort` | auto | `reasoning_effort` parameter |
| `reasoningEffortMap` | — | Map PI thinking levels to provider values |
| `supportsUsageInStreaming` | true | Token usage in streaming responses |
| `maxTokensField` | auto | `"max_tokens"` or `"max_completion_tokens"` |
| `requiresToolResultName` | auto | Tool results need `name` field |
| `requiresAssistantAfterToolResult` | auto | Assistant message required between tool results and user messages |
| `requiresThinkingAsText` | auto | Convert thinking blocks to `<thinking>` delimited text |
| `thinkingFormat` | `"openai"` | `"openai"` / `"zai"` / `"qwen"` / `"qwen-chat-template"` |
| `supportsStrictMode` | true | `strict` field in tool definitions |
| `openRouterRouting` | — | OpenRouter provider preferences |
| `vercelGatewayRouting` | — | Vercel AI Gateway preferences |
