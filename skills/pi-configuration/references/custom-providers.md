# Custom Providers (Extension API)

For providers needing OAuth, custom streaming, or non-standard APIs, use the extension API instead of models.json.

## OAuth Provider

```typescript
pi.registerProvider("corporate-ai", {
  baseUrl: "https://ai.corp.com/v1",
  api: "openai-completions",
  models: [{ id: "corp-model", name: "Corp Model", reasoning: false, input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 128000, maxTokens: 16384 }],
  oauth: {
    name: "Corporate AI (SSO)",
    async login(callbacks) {
      callbacks.onAuth({ url: "https://auth.corp.com/login?..." });
      // Wait for OAuth flow, return credentials
      return { refresh: "...", access: "...", expires: Date.now() + 3600000 };
    },
    async refreshToken(credentials) {
      // Refresh expired token
      return { ...credentials, access: "new-token", expires: Date.now() + 3600000 };
    },
    getApiKey(credentials) { return credentials.access; },
    modifyModels(models, credentials) { return models; }, // optional
  },
});
```

## Custom Streaming (streamSimple)

For non-standard APIs, implement the streaming protocol directly:

```typescript
import type { AssistantMessageEventStream, Model, Context, SimpleStreamOptions } from "@mariozechner/pi-ai";

pi.registerProvider("my-api", {
  baseUrl: "https://api.example.com",
  apiKey: "MY_KEY",
  models: [{ ... }],
  async *streamSimple(model, context, options): AssistantMessageEventStream {
    // Build and send request to your API
    const response = await fetch(model.baseUrl + "/chat", { ... });

    // Yield events in order:
    yield { type: "start", partial: initialMessage };

    // For each text chunk:
    yield { type: "text_start", contentIndex: 0, partial: msg };
    yield { type: "text_delta", contentIndex: 0, delta: "chunk", partial: msg };
    yield { type: "text_end", contentIndex: 0, content: fullText, partial: msg };

    // For thinking:
    yield { type: "thinking_start", contentIndex: 1, partial: msg };
    yield { type: "thinking_delta", contentIndex: 1, delta: "...", partial: msg };
    yield { type: "thinking_end", contentIndex: 1, content: fullThinking, partial: msg };

    // For tool calls:
    yield { type: "toolcall_start", contentIndex: 2, partial: msg };
    yield { type: "toolcall_delta", contentIndex: 2, delta: "json-chunk", partial: msg };
    yield { type: "toolcall_end", contentIndex: 2, toolCall: { type: "toolCall", id, name, arguments }, partial: msg };

    // Final event:
    yield { type: "done", reason: "stop", message: finalMessage };
    // Or on error:
    yield { type: "error", reason: "error", error: errorMessage };
  },
});
```

## OAuthLoginCallbacks

```typescript
interface OAuthLoginCallbacks {
  onAuth(params: { url: string }): void;              // Open browser to URL
  onDeviceCode(params: { userCode, verificationUri }): void;  // Device code flow
  onPrompt(params: { message: string }): Promise<string>;     // Ask user for input
}
```

## Unregister

```typescript
pi.unregisterProvider("my-api");
// Removes all models, restores any overridden built-ins
```
