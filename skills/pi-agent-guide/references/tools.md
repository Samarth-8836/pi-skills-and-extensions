# Built-in Tools — Parameter Reference

## read

```typescript
Input: { path: string; offset?: number; limit?: number }
```

- `path` — absolute or relative file path
- `offset` — line number to start from (for large files)
- `limit` — max lines to return
- Returns file content as text, or base64 for images
- Auto-resizes images by default

## bash

```typescript
Input: { command: string; timeout?: number }
```

- `command` — shell command to execute
- `timeout` — milliseconds (default varies by session)
- Output includes stdout + stderr combined
- Exit code tracked in details
- Supports `spawnHook` for environment modification (extension API)

## edit

```typescript
Input: { path: string; oldText: string; newText: string }
```

- `path` — file to edit
- `oldText` — exact text to find (must match exactly, including whitespace)
- `newText` — replacement text
- Details include diff and first changed line number
- File must exist and oldText must be found

## write

```typescript
Input: { path: string; content: string }
```

- `path` — file to create or overwrite
- `content` — full file content
- Creates parent directories as needed
- Overwrites entirely — use edit for partial changes

## grep

```typescript
Input: {
  pattern: string;
  path?: string;        // directory to search (default: cwd)
  glob?: string;        // file pattern filter (e.g., "*.ts")
  ignoreCase?: boolean;
  literal?: boolean;    // treat pattern as literal string, not regex
  context?: number;     // lines of context around matches
  limit?: number;       // max matches
}
```

- Respects .gitignore
- Uses ripgrep under the hood
- Returns matches with file paths and line numbers

## find

```typescript
Input: {
  pattern: string;      // glob pattern (e.g., "**/*.ts")
  path?: string;        // directory to search (default: cwd)
  limit?: number;       // max results
}
```

- Respects .gitignore
- Uses fd under the hood
- Returns newline-separated file paths

## ls

```typescript
Input: {
  path?: string;        // directory to list (default: cwd)
  limit?: number;       // max entries
}
```

- Returns directory listing with file types and sizes

## Tool Operation Overrides (Extension API)

Extensions can replace tool implementations for remote/sandboxed execution:

```typescript
// Override bash for SSH
const tool = createBashTool(cwd, { operations: remoteBashOps });
pi.registerTool(tool);

// Available factories:
createBashTool(cwd, opts?)
createReadTool(cwd, opts?)
createEditTool(cwd, opts?)
createWriteTool(cwd, opts?)
createGrepTool(cwd, opts?)
createFindTool(cwd, opts?)
createCodingTools(cwd)      // all tools for a custom cwd
readOnlyTools               // pre-built read, glob, grep
codingTools                 // pre-built full suite
```
