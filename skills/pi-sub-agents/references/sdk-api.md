# SDK Embedding API Reference

For Node.js/TypeScript callers using PI as an in-process agent.

## Installation

```bash
npm install @mariozechner/pi-coding-agent
```

## Core Factory

```typescript
import {
  createAgentSession,
  SessionManager,
  AuthStorage,
  ModelRegistry,
  DefaultResourceLoader,
} from "@mariozechner/pi-coding-agent";

const { session, extensionsResult, modelFallbackMessage } = await createAgentSession({
  cwd: process.cwd(),
  model: selectedModel,
  thinkingLevel: "medium",
  tools: codingTools,               // or createCodingTools(customCwd)
  customTools: [myTool],
  sessionManager: SessionManager.inMemory(),
  authStorage: AuthStorage.create(),
  modelRegistry: new ModelRegistry(authStorage),
  resourceLoader: new DefaultResourceLoader({ ... }),
  settingsManager: SettingsManager.inMemory({ compaction: { enabled: false } }),
});
```

## Session API

```typescript
// Prompt
await session.prompt("task");
await session.prompt("task", { streamingBehavior: "steer" });  // if streaming

// Steering
await session.steer("new instruction");
await session.followUp("after done, do this");

// Events
const unsub = session.subscribe((event) => { ... });

// State
session.messages         // all messages
session.model            // current model
session.isStreaming       // busy?
session.sessionId        // unique ID
session.sessionFile      // path or undefined (in-memory)

// Control
await session.setModel(model);
session.setThinkingLevel("high");
await session.abort();
await session.compact("focus on X");
session.dispose();       // cleanup
```

## Session Managers

```typescript
SessionManager.inMemory()            // no persistence
SessionManager.create(cwd)           // new persistent session
SessionManager.continueRecent(cwd)   // resume or create
SessionManager.open(path)            // open specific file
SessionManager.list(cwd)             // enumerate sessions
```

## Resource Loader Overrides

```typescript
new DefaultResourceLoader({
  systemPromptOverride: () => "Custom prompt",
  appendSystemPromptOverride: (base) => [...base, "Extra"],
  skillsOverride: (current) => ({ skills: [...current.skills, mySkill], diagnostics: [] }),
  agentsFilesOverride: (current) => ({ agentsFiles: [...current.agentsFiles, myFile] }),
  extensionFactories: [(pi) => { pi.on("agent_start", () => {}); }],
  additionalExtensionPaths: ["./my-ext.ts"],
});
```

## Tool Sets

```typescript
import { codingTools, readOnlyTools } from "@mariozechner/pi-coding-agent";
import { createCodingTools, createReadTool, createBashTool } from "@mariozechner/pi-coding-agent";

// Pre-built (use process.cwd()):
session = await createAgentSession({ tools: codingTools });

// Factories (custom cwd — REQUIRED when cwd != process.cwd()):
session = await createAgentSession({ tools: createCodingTools("/other/dir"), cwd: "/other/dir" });
```

## Run Modes

```typescript
import { runPrintMode, runRpcMode, InteractiveMode } from "@mariozechner/pi-coding-agent";

// One-shot
await runPrintMode(session, { mode: "json", initialMessage: "task" });

// RPC server
await runRpcMode(session);

// Interactive TUI
const mode = new InteractiveMode(session, { initialMessage: "task" });
await mode.run();
```
