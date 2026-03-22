/**
 * LSP Auto-Diagnostics Extension for pi-coding-agent — Zero Dependencies
 *
 * Runs entirely behind the scenes:
 *   - Spawns language servers automatically when code files are edited
 *   - Feeds back diagnostics (errors/warnings) after each write/edit
 *   - Shuts down servers after idle timeout or session end
 *
 * No tool registration — the agent never calls this directly.
 * Diagnostics are injected into tool results or sent as follow-up messages.
 *
 * Modes (configurable via /lsp command):
 *   - edit_write (default): Diagnostics after each write/edit
 *   - agent_end: Batch diagnostics after full agent response
 *   - disabled: No auto-diagnostics
 *
 * Supported languages:
 *   TypeScript/JavaScript, Vue, Svelte, Dart/Flutter, Python, Go, Kotlin, Swift, Rust
 */

import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import * as path from "node:path";
import * as fs from "node:fs";
import * as os from "node:os";
import { pathToFileURL, fileURLToPath } from "node:url";
import type { ExtensionAPI, ExtensionContext } from "@mariozechner/pi-coding-agent";

// ═══════════════════════════════════════════════════════════════════════════════
// Zero-Dependency JSON-RPC 2.0 Client over stdio
// ═══════════════════════════════════════════════════════════════════════════════

type NotificationHandler = (params: any) => void;
type RequestHandler = (params: any) => unknown;

class JsonRpcConnection {
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  private notificationHandlers = new Map<string, NotificationHandler>();
  private requestHandlers = new Map<string, RequestHandler>();
  private buffer = Buffer.alloc(0);
  private contentLength = -1;
  private closed = false;
  private stdin: NodeJS.WritableStream;

  constructor(private process: ChildProcessWithoutNullStreams) {
    this.stdin = process.stdin;
    process.stdout.on("data", (chunk: Buffer) => this.onData(chunk));
    process.stdout.on("error", () => {});
    process.stdin.on("error", () => {});
  }

  private onData(chunk: Buffer) {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    while (this.parseMessage()) {}
  }

  private parseMessage(): boolean {
    if (this.contentLength === -1) {
      const headerEnd = this.buffer.indexOf("\r\n\r\n");
      if (headerEnd === -1) return false;
      const header = this.buffer.subarray(0, headerEnd).toString("utf-8");
      const match = header.match(/Content-Length:\s*(\d+)/i);
      if (!match) { this.buffer = this.buffer.subarray(headerEnd + 4); return true; }
      this.contentLength = parseInt(match[1], 10);
      this.buffer = this.buffer.subarray(headerEnd + 4);
    }
    if (this.buffer.length < this.contentLength) return false;
    const body = this.buffer.subarray(0, this.contentLength).toString("utf-8");
    this.buffer = this.buffer.subarray(this.contentLength);
    this.contentLength = -1;
    try { this.handleMessage(JSON.parse(body)); } catch {}
    return true;
  }

  private handleMessage(msg: any) {
    // Response to our request
    if ("id" in msg && msg.id !== null && msg.id !== undefined && !("method" in msg)) {
      const p = this.pending.get(msg.id);
      if (p) {
        this.pending.delete(msg.id);
        if (msg.error) p.reject(new Error(msg.error.message));
        else p.resolve(msg.result);
      }
      return;
    }
    // Notification from server
    if ("method" in msg && !("id" in msg)) {
      const handler = this.notificationHandlers.get(msg.method);
      if (handler) try { handler(msg.params); } catch {}
      return;
    }
    // Request from server
    if ("method" in msg && "id" in msg) {
      const handler = this.requestHandlers.get(msg.method);
      const result = handler ? (() => { try { return handler(msg.params); } catch { return null; } })() : null;
      this.sendRaw({ jsonrpc: "2.0", id: msg.id, result: result ?? null });
    }
  }

  private sendRaw(msg: object) {
    if (this.closed) return;
    try {
      const body = JSON.stringify(msg);
      this.stdin.write(`Content-Length: ${Buffer.byteLength(body, "utf-8")}\r\n\r\n${body}`);
    } catch {}
  }

  sendRequest(method: string, params?: unknown): Promise<any> {
    if (this.closed) return Promise.reject(new Error("Connection closed"));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.sendRaw({ jsonrpc: "2.0", id, method, params });
    });
  }

  sendNotification(method: string, params?: unknown): void {
    this.sendRaw({ jsonrpc: "2.0", method, params });
  }

  onNotification(method: string, handler: NotificationHandler) { this.notificationHandlers.set(method, handler); }
  onRequest(method: string, handler: RequestHandler) { this.requestHandlers.set(method, handler); }
  onError(_handler: (e: Error) => void) {}
  onClose(handler: () => void) { this.process.on("exit", handler); this.process.on("error", handler); }
  end() { this.closed = true; this.pending.forEach(p => p.reject(new Error("Connection closed"))); this.pending.clear(); }
  listen() {}
}

// ═══════════════════════════════════════════════════════════════════════════════
// LSP Protocol Constants
// ═══════════════════════════════════════════════════════════════════════════════

const DocumentDiagnosticReportKind = { Full: "full", Unchanged: "unchanged" } as const;

// ═══════════════════════════════════════════════════════════════════════════════
// Types
// ═══════════════════════════════════════════════════════════════════════════════

interface Diagnostic {
  range: { start: { line: number; character: number }; end: { line: number; character: number } };
  severity?: number;
  code?: string | number;
  source?: string;
  message: string;
}

interface OpenFile { version: number; lastAccess: number; }

interface LSPClient {
  connection: JsonRpcConnection;
  process: ChildProcessWithoutNullStreams;
  diagnostics: Map<string, Diagnostic[]>;
  openFiles: Map<string, OpenFile>;
  listeners: Map<string, Array<() => void>>;
  stderr: string[];
  capabilities?: any;
  root: string;
  closed: boolean;
}

interface LSPServerConfig {
  id: string;
  name: string;
  extensions: string[];
  installHint: string;
  findRoot: (file: string, cwd: string) => string | undefined;
  spawn: (root: string) => Promise<{ process: ChildProcessWithoutNullStreams; initOptions?: Record<string, unknown> } | undefined>;
}

// ═══════════════════════════════════════════════════════════════════════════════
// Config
// ═══════════════════════════════════════════════════════════════════════════════

const INIT_TIMEOUT_MS = 30000;
const MAX_OPEN_FILES = 30;
const IDLE_TIMEOUT_MS = 60_000;
const CLEANUP_INTERVAL_MS = 30_000;

const LANGUAGE_IDS: Record<string, string> = {
  ".dart": "dart", ".ts": "typescript", ".tsx": "typescriptreact",
  ".js": "javascript", ".jsx": "javascriptreact", ".mjs": "javascript",
  ".cjs": "javascript", ".mts": "typescript", ".cts": "typescript",
  ".vue": "vue", ".svelte": "svelte", ".astro": "astro",
  ".py": "python", ".pyi": "python", ".go": "go", ".rs": "rust",
  ".kt": "kotlin", ".kts": "kotlin", ".swift": "swift",
};

// ═══════════════════════════════════════════════════════════════════════════════
// Utilities
// ═══════════════════════════════════════════════════════════════════════════════

const SEARCH_PATHS = [
  ...(process.env.PATH?.split(path.delimiter) || []),
  "/usr/local/bin", "/opt/homebrew/bin",
  `${os.homedir()}/.pub-cache/bin`, `${os.homedir()}/fvm/default/bin`,
  `${os.homedir()}/go/bin`, `${os.homedir()}/.cargo/bin`,
];

function which(cmd: string): string | undefined {
  const exts = process.platform === "win32" ? [".exe", ".cmd", ".bat", ""] : [""];
  for (const dir of SEARCH_PATHS) {
    for (const ext of exts) {
      const full = path.join(dir, cmd + ext);
      try { if (fs.existsSync(full) && fs.statSync(full).isFile()) return full; } catch {}
    }
  }
}

function normalizeFsPath(p: string): string {
  try {
    let resolved = fs.realpathSync(p);
    if (process.platform === "win32" && /^[a-z]:/.test(resolved)) {
      resolved = resolved[0].toUpperCase() + resolved.slice(1);
    }
    return resolved;
  } catch { return p; }
}

function findNearestFile(startDir: string, targets: string[], stopDir: string): string | undefined {
  let current = path.resolve(startDir);
  const stop = path.resolve(stopDir);
  while (current.length >= stop.length) {
    for (const t of targets) {
      if (fs.existsSync(path.join(current, t))) return path.join(current, t);
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
}

function findRoot(file: string, cwd: string, markers: string[]): string | undefined {
  const found = findNearestFile(path.dirname(file), markers, cwd);
  return found ? path.dirname(found) : undefined;
}

function timeoutPromise<T>(promise: Promise<T>, ms: number, name: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${name} timed out`)), ms);
    (timer as any).unref?.();
    promise.then(r => { clearTimeout(timer); resolve(r); }, e => { clearTimeout(timer); reject(e); });
  });
}

function simpleSpawn(bin: string, args: string[] = ["--stdio"]) {
  return async (root: string) => {
    const cmd = which(bin);
    if (!cmd) return undefined;
    return { process: spawn(cmd, args, { cwd: root, stdio: ["pipe", "pipe", "pipe"] as const }) };
  };
}

async function spawnChecked(cmd: string, args: string[], cwd: string): Promise<ChildProcessWithoutNullStreams | undefined> {
  try {
    const child = spawn(cmd, args, { cwd, stdio: ["pipe", "pipe", "pipe"] as const });
    return await new Promise((resolve) => {
      let settled = false;
      let timer: NodeJS.Timeout | null = null;
      const finish = (value: ChildProcessWithoutNullStreams | undefined) => {
        if (settled) return; settled = true;
        if (timer) clearTimeout(timer);
        child.removeListener("exit", onExit); child.removeListener("error", onError);
        resolve(value);
      };
      const onExit = () => finish(undefined);
      const onError = () => finish(undefined);
      child.once("exit", onExit); child.once("error", onError);
      timer = setTimeout(() => finish(child), 200);
      (timer as any).unref?.();
    });
  } catch { return undefined; }
}

async function spawnWithFallback(cmd: string, argsVariants: string[][], cwd: string): Promise<ChildProcessWithoutNullStreams | undefined> {
  for (const args of argsVariants) {
    const child = await spawnChecked(cmd, args, cwd);
    if (child) return child;
  }
}

function findRootKotlin(file: string, cwd: string): string | undefined {
  return findRoot(file, cwd, ["settings.gradle.kts", "settings.gradle"])
    || findRoot(file, cwd, ["build.gradle.kts", "build.gradle", "gradlew", "gradlew.bat", "gradle.properties", "pom.xml"]);
}

function dirContainsNestedProjectFile(dir: string, dirSuffix: string, markerFile: string): boolean {
  try {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory() && e.name.endsWith(dirSuffix) && fs.existsSync(path.join(dir, e.name, markerFile))) return true;
    }
  } catch {}
  return false;
}

function findRootSwift(file: string, cwd: string): string | undefined {
  let current = path.resolve(path.dirname(file));
  const stop = path.resolve(cwd);
  while (current.length >= stop.length) {
    if (fs.existsSync(path.join(current, "Package.swift"))) return current;
    if (dirContainsNestedProjectFile(current, ".xcodeproj", "project.pbxproj")) return current;
    if (dirContainsNestedProjectFile(current, ".xcworkspace", "contents.xcworkspacedata")) return current;
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
}

async function runCommand(cmd: string, args: string[], cwd: string): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      const p = spawn(cmd, args, { cwd, stdio: ["ignore", "pipe", "pipe"] });
      p.on("error", () => resolve(false));
      p.on("exit", (code) => resolve(code === 0));
    } catch { resolve(false); }
  });
}

async function ensureJetBrainsKotlinLspInstalled(): Promise<string | undefined> {
  const allowDownload = process.env.PI_LSP_AUTO_DOWNLOAD_KOTLIN_LSP === "1" || process.env.PI_LSP_AUTO_DOWNLOAD_KOTLIN_LSP === "true";
  const installDir = path.join(os.homedir(), ".pi", "agent", "lsp", "kotlin-ls");
  const launcher = process.platform === "win32" ? path.join(installDir, "kotlin-lsp.cmd") : path.join(installDir, "kotlin-lsp.sh");
  if (fs.existsSync(launcher)) return launcher;
  if (!allowDownload) return undefined;
  const curl = which("curl"); const unzip = which("unzip");
  if (!curl || !unzip) return undefined;
  try {
    const res = await fetch("https://api.github.com/repos/Kotlin/kotlin-lsp/releases/latest", { headers: { "User-Agent": "pi-lsp" } });
    if (!res.ok) return undefined;
    const release: any = await res.json();
    const version = (release?.name || release?.tag_name || "").toString().replace(/^v/, "");
    if (!version) return undefined;
    const kotlinArch = process.arch === "arm64" ? "aarch64" : process.arch === "x64" ? "x64" : process.arch;
    const kotlinPlatform = process.platform === "darwin" ? "mac" : process.platform === "linux" ? "linux" : process.platform === "win32" ? "win" : process.platform;
    if (!new Set(["mac-x64", "mac-aarch64", "linux-x64", "linux-aarch64", "win-x64", "win-aarch64"]).has(`${kotlinPlatform}-${kotlinArch}`)) return undefined;
    const url = `https://download-cdn.jetbrains.com/kotlin-lsp/${version}/kotlin-lsp-${version}-${kotlinPlatform}-${kotlinArch}.zip`;
    fs.mkdirSync(installDir, { recursive: true });
    const zipPath = path.join(installDir, "kotlin-lsp.zip");
    if (!await runCommand(curl, ["-L", "-o", zipPath, url], installDir) || !fs.existsSync(zipPath)) return undefined;
    const okUnzip = await runCommand(unzip, ["-o", zipPath, "-d", installDir], installDir);
    try { fs.rmSync(zipPath, { force: true }); } catch {}
    if (!okUnzip) return undefined;
    if (process.platform !== "win32") try { fs.chmodSync(launcher, 0o755); } catch {}
    return fs.existsSync(launcher) ? launcher : undefined;
  } catch { return undefined; }
}

async function spawnKotlinLanguageServer(root: string): Promise<ChildProcessWithoutNullStreams | undefined> {
  const explicit = process.env.PI_LSP_KOTLIN_LSP_PATH;
  if (explicit && fs.existsSync(explicit)) return spawnWithFallback(explicit, [["--stdio"]], root);
  const jetbrains = which("kotlin-lsp") || which("kotlin-lsp.sh") || which("kotlin-lsp.cmd") || await ensureJetBrainsKotlinLspInstalled();
  if (jetbrains) return spawnWithFallback(jetbrains, [["--stdio"]], root);
  const kls = which("kotlin-language-server");
  if (!kls) return undefined;
  return spawnWithFallback(kls, [[]], root);
}

async function spawnSourcekitLsp(root: string): Promise<ChildProcessWithoutNullStreams | undefined> {
  const direct = which("sourcekit-lsp");
  if (direct) return spawnWithFallback(direct, [[], ["--stdio"]], root);
  const xcrun = which("xcrun");
  if (!xcrun) return undefined;
  return spawnWithFallback(xcrun, [["sourcekit-lsp"], ["sourcekit-lsp", "--stdio"]], root);
}

// ═══════════════════════════════════════════════════════════════════════════════
// Server Configs
// ═══════════════════════════════════════════════════════════════════════════════

const LSP_SERVERS: LSPServerConfig[] = [
  {
    id: "dart", name: "Dart Language Server", extensions: [".dart"],
    installHint: "Install Dart SDK: https://dart.dev/get-dart\nOr Flutter SDK: https://docs.flutter.dev/get-started/install",
    findRoot: (f, cwd) => findRoot(f, cwd, ["pubspec.yaml", "analysis_options.yaml"]),
    spawn: async (root) => {
      let dart = which("dart");
      const pubspec = path.join(root, "pubspec.yaml");
      if (fs.existsSync(pubspec)) {
        try {
          const content = fs.readFileSync(pubspec, "utf-8");
          if (content.includes("flutter:") || content.includes("sdk: flutter")) {
            const flutter = which("flutter");
            if (flutter) {
              const dir = path.dirname(fs.realpathSync(flutter));
              for (const p of ["cache/dart-sdk/bin/dart", "../cache/dart-sdk/bin/dart"]) {
                const c = path.join(dir, p);
                if (fs.existsSync(c)) { dart = c; break; }
              }
            }
          }
        } catch {}
      }
      if (!dart) return undefined;
      return { process: spawn(dart, ["language-server", "--protocol=lsp"], { cwd: root, stdio: ["pipe", "pipe", "pipe"] as const }) };
    },
  },
  {
    id: "typescript", name: "TypeScript Language Server", extensions: [".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".mts", ".cts"],
    installHint: "Install: npm install -g typescript-language-server typescript",
    findRoot: (f, cwd) => {
      if (findNearestFile(path.dirname(f), ["deno.json", "deno.jsonc"], cwd)) return undefined;
      return findRoot(f, cwd, ["package.json", "tsconfig.json", "jsconfig.json"]) ?? cwd;
    },
    spawn: async (root) => {
      const local = path.join(root, "node_modules/.bin/typescript-language-server");
      const localCmd = process.platform === "win32" ? local + ".cmd" : local;
      const cmd = fs.existsSync(localCmd) ? localCmd : fs.existsSync(local) ? local : which("typescript-language-server");
      if (!cmd) return undefined;
      return { process: spawn(cmd, ["--stdio"], { cwd: root, stdio: ["pipe", "pipe", "pipe"] as const }) };
    },
  },
  { id: "vue", name: "Vue Language Server", extensions: [".vue"], installHint: "Install: npm install -g @vue/language-server", findRoot: (f, cwd) => findRoot(f, cwd, ["package.json", "vite.config.ts", "vite.config.js"]), spawn: simpleSpawn("vue-language-server") },
  { id: "svelte", name: "Svelte Language Server", extensions: [".svelte"], installHint: "Install: npm install -g svelte-language-server", findRoot: (f, cwd) => findRoot(f, cwd, ["package.json", "svelte.config.js"]), spawn: simpleSpawn("svelteserver") },
  {
    id: "pyright", name: "Pyright", extensions: [".py", ".pyi"],
    installHint: "Install: pip install pyright\nOr: npm install -g pyright",
    findRoot: (f, cwd) => findRoot(f, cwd, ["pyproject.toml", "setup.py", "requirements.txt", "pyrightconfig.json"]) ?? cwd,
    spawn: simpleSpawn("pyright-langserver"),
  },
  {
    id: "gopls", name: "gopls", extensions: [".go"],
    installHint: "Install: go install golang.org/x/tools/gopls@latest",
    findRoot: (f, cwd) => findRoot(f, cwd, ["go.work"]) || findRoot(f, cwd, ["go.mod"]) || cwd,
    spawn: simpleSpawn("gopls", []),
  },
  {
    id: "kotlin", name: "Kotlin Language Server", extensions: [".kt", ".kts"],
    installHint: "Install JetBrains Kotlin LSP: https://github.com/Kotlin/kotlin-lsp",
    findRoot: (f, cwd) => findRootKotlin(f, cwd),
    spawn: async (root) => { const proc = await spawnKotlinLanguageServer(root); return proc ? { process: proc } : undefined; },
  },
  {
    id: "swift", name: "SourceKit-LSP", extensions: [".swift"],
    installHint: "Install Xcode (macOS) or Swift toolchain: https://swift.org/download",
    findRoot: (f, cwd) => findRootSwift(f, cwd),
    spawn: async (root) => { const proc = await spawnSourcekitLsp(root); return proc ? { process: proc } : undefined; },
  },
  { id: "rust-analyzer", name: "rust-analyzer", extensions: [".rs"], installHint: "Install: rustup component add rust-analyzer", findRoot: (f, cwd) => findRoot(f, cwd, ["Cargo.toml"]), spawn: simpleSpawn("rust-analyzer", []) },
];

// ═══════════════════════════════════════════════════════════════════════════════
// LSP Manager
// ═══════════════════════════════════════════════════════════════════════════════

class LSPManager {
  private clients = new Map<string, LSPClient>();
  private spawning = new Map<string, Promise<LSPClient | undefined>>();
  private broken = new Set<string>();
  private cwd: string;
  private cleanupTimer: NodeJS.Timeout | null = null;
  missingServers = new Map<string, LSPServerConfig>();

  constructor(cwd: string) {
    this.cwd = cwd;
    this.cleanupTimer = setInterval(() => this.cleanupIdleFiles(), CLEANUP_INTERVAL_MS);
    this.cleanupTimer.unref();
  }

  private cleanupIdleFiles() {
    const now = Date.now();
    for (const client of this.clients.values()) {
      for (const [fp, state] of client.openFiles) {
        if (now - state.lastAccess > IDLE_TIMEOUT_MS) this.closeFile(client, fp);
      }
    }
  }

  private closeFile(client: LSPClient, absPath: string) {
    if (!client.openFiles.has(absPath)) return;
    client.openFiles.delete(absPath);
    if (client.closed) return;
    try { client.connection.sendNotification("textDocument/didClose", { textDocument: { uri: pathToFileURL(absPath).href } }); } catch {}
  }

  private evictLRU(client: LSPClient) {
    if (client.openFiles.size <= MAX_OPEN_FILES) return;
    let oldest: { path: string; time: number } | null = null;
    for (const [fp, s] of client.openFiles) {
      if (!oldest || s.lastAccess < oldest.time) oldest = { path: fp, time: s.lastAccess };
    }
    if (oldest) this.closeFile(client, oldest.path);
  }

  private key(id: string, root: string) { return `${id}:${root}`; }

  private async initClient(config: LSPServerConfig, root: string): Promise<LSPClient | undefined> {
    const k = this.key(config.id, root);
    try {
      const handle = await config.spawn(root);
      if (!handle) { this.broken.add(k); this.missingServers.set(config.id, config); return undefined; }

      const conn = new JsonRpcConnection(handle.process);
      handle.process.stdin?.on("error", () => {});
      handle.process.stdout?.on("error", () => {});

      const stderr: string[] = [];
      handle.process.stderr?.on("data", (chunk: Buffer) => {
        try {
          for (const line of chunk.toString("utf-8").split(/\r?\n/)) {
            if (!line.trim()) continue;
            stderr.push(line);
            if (stderr.length > 200) stderr.splice(0, stderr.length - 200);
          }
        } catch {}
      });
      handle.process.stderr?.on("error", () => {});

      const client: LSPClient = {
        connection: conn, process: handle.process,
        diagnostics: new Map(), openFiles: new Map(),
        listeners: new Map(), stderr, root, closed: false,
      };

      conn.onNotification("textDocument/publishDiagnostics", (params: { uri: string; diagnostics: Diagnostic[] }) => {
        let fp: string;
        try { fp = normalizeFsPath(fileURLToPath(params.uri)); }
        catch { fp = normalizeFsPath(decodeURIComponent(new URL(params.uri).pathname)); }
        client.diagnostics.set(fp, params.diagnostics);
        const listeners = client.listeners.get(fp);
        listeners?.slice().forEach(fn => { try { fn(); } catch {} });
      });

      conn.onError(() => {});
      conn.onClose(() => { client.closed = true; this.clients.delete(k); });
      conn.onRequest("workspace/configuration", () => [handle.initOptions ?? {}]);
      conn.onRequest("window/workDoneProgress/create", () => null);
      conn.onRequest("client/registerCapability", () => {});
      conn.onRequest("client/unregisterCapability", () => {});
      conn.onRequest("workspace/workspaceFolders", () => [{ name: "workspace", uri: pathToFileURL(root).href }]);

      handle.process.on("exit", () => { client.closed = true; this.clients.delete(k); });
      handle.process.on("error", () => { client.closed = true; this.clients.delete(k); this.broken.add(k); });
      conn.listen();

      const initResult = await timeoutPromise(conn.sendRequest("initialize", {
        rootUri: pathToFileURL(root).href, rootPath: root, processId: process.pid,
        workspaceFolders: [{ name: "workspace", uri: pathToFileURL(root).href }],
        initializationOptions: handle.initOptions ?? {},
        capabilities: {
          window: { workDoneProgress: true }, workspace: { configuration: true },
          textDocument: {
            synchronization: { didSave: true, didOpen: true, didChange: true, didClose: true },
            publishDiagnostics: { versionSupport: true },
            diagnostic: { dynamicRegistration: false, relatedDocumentSupport: false },
          },
        },
      }), INIT_TIMEOUT_MS, `${config.id} init`);

      client.capabilities = (initResult as any)?.capabilities;
      conn.sendNotification("initialized", {});
      if (handle.initOptions) conn.sendNotification("workspace/didChangeConfiguration", { settings: handle.initOptions });
      return client;
    } catch { this.broken.add(k); return undefined; }
  }

  async getClientsForFile(filePath: string): Promise<LSPClient[]> {
    const ext = path.extname(filePath);
    const absPath = path.isAbsolute(filePath) ? filePath : path.resolve(this.cwd, filePath);
    const clients: LSPClient[] = [];
    for (const config of LSP_SERVERS) {
      if (!config.extensions.includes(ext)) continue;
      const root = config.findRoot(absPath, this.cwd);
      if (!root) continue;
      const k = this.key(config.id, root);
      if (this.broken.has(k)) continue;
      const existing = this.clients.get(k);
      if (existing) { clients.push(existing); continue; }
      if (!this.spawning.has(k)) {
        const p = this.initClient(config, root);
        this.spawning.set(k, p);
        p.finally(() => this.spawning.delete(k));
      }
      const client = await this.spawning.get(k);
      if (client) { this.clients.set(k, client); clients.push(client); }
    }
    return clients;
  }

  private resolve(fp: string) { return normalizeFsPath(path.isAbsolute(fp) ? fp : path.resolve(this.cwd, fp)); }
  private langId(fp: string) { return LANGUAGE_IDS[path.extname(fp)] || "plaintext"; }
  private readFile(fp: string): string | null { try { return fs.readFileSync(fp, "utf-8"); } catch { return null; } }

  private explainNoLsp(absPath: string): string {
    const ext = path.extname(absPath);
    const config = LSP_SERVERS.find(s => s.extensions.includes(ext));
    if (!config) return `No LSP server configured for ${ext} files`;
    const root = config.findRoot(absPath, this.cwd);
    if (!root) return `No project root detected for ${config.name} (${ext} files)`;
    const k = this.key(config.id, root);
    if (this.broken.has(k)) return `${config.name} failed to initialize for root: ${root}`;
    return `${config.name} not found.\n${config.installHint}`;
  }

  private async openOrUpdate(clients: LSPClient[], absPath: string, uri: string, langId: string, content: string, evict = true) {
    const now = Date.now();
    for (const client of clients) {
      if (client.closed) continue;
      const state = client.openFiles.get(absPath);
      try {
        if (state) {
          const v = state.version + 1;
          client.openFiles.set(absPath, { version: v, lastAccess: now });
          client.connection.sendNotification("textDocument/didChange", { textDocument: { uri, version: v }, contentChanges: [{ text: content }] });
        } else {
          client.openFiles.set(absPath, { version: 1, lastAccess: now });
          client.connection.sendNotification("textDocument/didOpen", { textDocument: { uri, languageId: langId, version: 0, text: content } });
          client.connection.sendNotification("textDocument/didChange", { textDocument: { uri, version: 1 }, contentChanges: [{ text: content }] });
          if (evict) this.evictLRU(client);
        }
        client.connection.sendNotification("textDocument/didSave", { textDocument: { uri }, text: content });
      } catch {}
    }
  }

  private waitForDiagnostics(client: LSPClient, absPath: string, timeoutMs: number, isNew: boolean): Promise<boolean> {
    return new Promise(resolve => {
      if (client.closed) return resolve(false);
      let resolved = false;
      let settleTimer: NodeJS.Timeout | null = null;
      let listener: () => void = () => {};
      const cleanupListener = () => {
        const listeners = client.listeners.get(absPath);
        if (!listeners) return;
        const idx = listeners.indexOf(listener);
        if (idx !== -1) listeners.splice(idx, 1);
        if (listeners.length === 0) client.listeners.delete(absPath);
      };
      const finish = (value: boolean) => {
        if (resolved) return; resolved = true;
        if (settleTimer) clearTimeout(settleTimer);
        clearTimeout(timer); cleanupListener(); resolve(value);
      };
      listener = () => {
        if (resolved) return;
        const current = client.diagnostics.get(absPath);
        if (current && current.length > 0) return finish(true);
        if (!isNew) return finish(true);
        if (settleTimer) clearTimeout(settleTimer);
        settleTimer = setTimeout(() => finish(true), 2500);
        (settleTimer as any).unref?.();
      };
      const timer = setTimeout(() => finish(false), timeoutMs);
      (timer as any).unref?.();
      const listeners = client.listeners.get(absPath) || [];
      listeners.push(listener);
      client.listeners.set(absPath, listeners);
    });
  }

  private async pullDiagnostics(client: LSPClient, absPath: string, uri: string): Promise<{ diagnostics: Diagnostic[]; responded: boolean }> {
    if (client.closed || !client.capabilities?.diagnosticProvider) return { diagnostics: [], responded: false };
    try {
      const res: any = await client.connection.sendRequest("textDocument/diagnostic", { textDocument: { uri } });
      if (res?.kind === DocumentDiagnosticReportKind.Full) return { diagnostics: res.items || [], responded: true };
      if (res?.kind === DocumentDiagnosticReportKind.Unchanged) return { diagnostics: client.diagnostics.get(absPath) || [], responded: true };
      return { diagnostics: res?.items || [], responded: true };
    } catch {}
    try {
      const res: any = await client.connection.sendRequest("workspace/diagnostic", { previousResultIds: [] });
      const match = (res?.items || []).find((it: any) => it?.uri === uri);
      if (match?.kind === DocumentDiagnosticReportKind.Full) return { diagnostics: match.items || [], responded: true };
      return { diagnostics: match?.items || [], responded: true };
    } catch { return { diagnostics: [], responded: false }; }
  }

  async touchFileAndWait(filePath: string, timeoutMs: number): Promise<{ diagnostics: Diagnostic[]; receivedResponse: boolean; unsupported?: boolean; error?: string }> {
    const absPath = this.resolve(filePath);
    if (!fs.existsSync(absPath)) return { diagnostics: [], receivedResponse: false, unsupported: true, error: "File not found" };
    const clients = await this.getClientsForFile(absPath);
    if (!clients.length) return { diagnostics: [], receivedResponse: false, unsupported: true, error: this.explainNoLsp(absPath) };
    const content = this.readFile(absPath);
    if (content === null) return { diagnostics: [], receivedResponse: false, unsupported: true, error: "Could not read file" };

    const uri = pathToFileURL(absPath).href;
    const langId = this.langId(absPath);
    const isNew = clients.some(c => !c.openFiles.has(absPath));

    const waits = clients.map(c => this.waitForDiagnostics(c, absPath, timeoutMs, isNew));
    await this.openOrUpdate(clients, absPath, uri, langId, content);
    const results = await Promise.all(waits);

    let responded = results.some(r => r);
    const diags: Diagnostic[] = [];
    for (const c of clients) { const d = c.diagnostics.get(absPath); if (d) diags.push(...d); }
    if (!responded && clients.some(c => c.diagnostics.has(absPath))) responded = true;

    if (!responded || diags.length === 0) {
      const pulled = await Promise.all(clients.map(c => this.pullDiagnostics(c, absPath, uri)));
      for (let i = 0; i < clients.length; i++) {
        if (pulled[i].responded) responded = true;
        if (pulled[i].diagnostics.length) { clients[i].diagnostics.set(absPath, pulled[i].diagnostics); diags.push(...pulled[i].diagnostics); }
      }
    }
    return { diagnostics: diags, receivedResponse: responded };
  }

  async shutdown() {
    if (this.cleanupTimer) { clearInterval(this.cleanupTimer); this.cleanupTimer = null; }
    const clients = Array.from(this.clients.values());
    this.clients.clear();
    for (const c of clients) {
      const wasClosed = c.closed; c.closed = true;
      if (!wasClosed) {
        try { await Promise.race([c.connection.sendRequest("shutdown"), new Promise(r => setTimeout(r, 1000))]); } catch {}
        try { c.connection.sendNotification("exit"); } catch {}
      }
      try { c.connection.end(); } catch {}
      try { c.process.kill(); } catch {}
    }
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
// Singleton Manager
// ═══════════════════════════════════════════════════════════════════════════════

let sharedManager: LSPManager | null = null;
let managerCwd: string | null = null;

function getOrCreateManager(cwd: string): LSPManager {
  if (!sharedManager || managerCwd !== cwd) {
    sharedManager?.shutdown().catch(() => {});
    sharedManager = new LSPManager(cwd);
    managerCwd = cwd;
  }
  return sharedManager;
}

async function shutdownManager(): Promise<void> {
  const manager = sharedManager;
  if (!manager) return;
  sharedManager = null; managerCwd = null;
  await manager.shutdown();
}

// ═══════════════════════════════════════════════════════════════════════════════
// Diagnostic Helpers
// ═══════════════════════════════════════════════════════════════════════════════

function formatDiagnostic(d: Diagnostic): string {
  const sev = ["", "ERROR", "WARN", "INFO", "HINT"][d.severity || 1];
  return `${sev} [${d.range.start.line + 1}:${d.range.start.character + 1}] ${d.message}`;
}

function diagnosticsWaitMsForFile(filePath: string): number {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === ".kt" || ext === ".kts") return 30000;
  if (ext === ".swift" || ext === ".rs") return 20000;
  return 3000;
}

// ═══════════════════════════════════════════════════════════════════════════════
// Main Extension — Pure Auto-Diagnostics, No Tool
// ═══════════════════════════════════════════════════════════════════════════════

export default function (pi: ExtensionAPI) {

  type HookScope = "session" | "global";
  type HookMode = "edit_write" | "agent_end" | "disabled";
  type LspActivity = "idle" | "loading" | "working";

  const LSP_IDLE_SHUTDOWN_MS = 2 * 60 * 1000;
  const DIM = "\x1b[2m", GREEN = "\x1b[32m", YELLOW = "\x1b[33m", RESET = "\x1b[0m";
  const DEFAULT_HOOK_MODE: HookMode = "edit_write";
  const SETTINGS_NAMESPACE = "lsp";
  const LSP_CONFIG_ENTRY = "lsp-hook-config";

  let activeClients = new Set<string>();
  let statusUpdateFn: ((key: string, text: string | undefined) => void) | null = null;
  let hookMode: HookMode = DEFAULT_HOOK_MODE;
  let hookScope: HookScope = "global";
  let diagnosticsOnRead = false;
  let activity: LspActivity = "idle";
  let diagnosticsAbort: AbortController | null = null;
  let shuttingDown = false;
  let idleShutdownTimer: NodeJS.Timeout | null = null;
  let serverCheckDone = false;

  const touchedFiles = new Map<string, boolean>();
  const globalSettingsPath = path.join(os.homedir(), ".pi", "agent", "settings.json");

  const WARMUP_MAP: Record<string, string> = {
    "pubspec.yaml": ".dart", "package.json": ".ts", "pyproject.toml": ".py",
    "go.mod": ".go", "Cargo.toml": ".rs", "settings.gradle": ".kt",
    "settings.gradle.kts": ".kt", "build.gradle": ".kt", "build.gradle.kts": ".kt",
    "Package.swift": ".swift",
  };

  const MODE_LABELS: Record<HookMode, string> = {
    edit_write: "After each edit/write", agent_end: "At agent end (batched)", disabled: "Disabled",
  };

  // ─── Settings ─────────────────────────────────────────────────────────────

  function readSettingsFile(filePath: string): Record<string, unknown> {
    try {
      if (!fs.existsSync(filePath)) return {};
      const parsed = JSON.parse(fs.readFileSync(filePath, "utf-8"));
      return parsed && typeof parsed === "object" ? parsed as Record<string, unknown> : {};
    } catch { return {}; }
  }

  function normalizeHookMode(value: unknown): HookMode | undefined {
    if (value === "edit_write" || value === "agent_end" || value === "disabled") return value;
    if (value === "turn_end") return "agent_end";
    return undefined;
  }

  function getGlobalSettings(): { hookMode?: HookMode; diagnosticsOnRead?: boolean } {
    const lsp = readSettingsFile(globalSettingsPath)[SETTINGS_NAMESPACE] as any;
    const mode = normalizeHookMode(lsp?.hookMode) ?? (typeof lsp?.hookEnabled === "boolean" ? (lsp.hookEnabled ? "edit_write" : "disabled") : undefined);
    return { hookMode: mode, diagnosticsOnRead: typeof lsp?.diagnosticsOnRead === "boolean" ? lsp.diagnosticsOnRead : undefined };
  }

  function setGlobalSettings(settings: { hookMode?: HookMode; diagnosticsOnRead?: boolean }): boolean {
    try {
      const all = readSettingsFile(globalSettingsPath);
      const existing = (all[SETTINGS_NAMESPACE] && typeof all[SETTINGS_NAMESPACE] === "object") ? all[SETTINGS_NAMESPACE] as any : {};
      if (settings.hookMode !== undefined) existing.hookMode = settings.hookMode;
      if (settings.diagnosticsOnRead !== undefined) existing.diagnosticsOnRead = settings.diagnosticsOnRead;
      all[SETTINGS_NAMESPACE] = existing;
      fs.mkdirSync(path.dirname(globalSettingsPath), { recursive: true });
      fs.writeFileSync(globalSettingsPath, JSON.stringify(all, null, 2), "utf-8");
      return true;
    } catch { return false; }
  }

  function restoreHookState(ctx: ExtensionContext): void {
    const branchEntries = ctx.sessionManager.getBranch();
    let entry: any;
    for (const e of branchEntries) {
      if (e.type === "custom" && e.customType === LSP_CONFIG_ENTRY) entry = e.data;
    }
    if (entry?.scope === "session") {
      const normalized = normalizeHookMode(entry.hookMode);
      if (normalized) {
        hookMode = normalized; hookScope = "session";
        if (typeof entry.diagnosticsOnRead === "boolean") diagnosticsOnRead = entry.diagnosticsOnRead;
        return;
      }
    }
    const global = getGlobalSettings();
    hookMode = global.hookMode ?? DEFAULT_HOOK_MODE;
    diagnosticsOnRead = global.diagnosticsOnRead ?? false;
    hookScope = "global";
  }

  // ─── Status ───────────────────────────────────────────────────────────────

  function setActivity(next: LspActivity) { activity = next; updateLspStatus(); }

  function updateLspStatus() {
    if (!statusUpdateFn) return;
    const clients = activeClients.size > 0 ? `${DIM}${[...activeClients].join(", ")}${RESET}` : "";
    const dot = activity === "idle" ? "" : `${DIM}*${RESET}`;
    if (hookMode === "disabled") { statusUpdateFn("lsp", `${YELLOW}LSP${RESET} ${DIM}off${RESET}`); return; }
    let text = `${GREEN}LSP${RESET}`;
    if (dot) text += ` ${dot}`;
    if (clients) text += ` ${clients}`;
    statusUpdateFn("lsp", text);
  }

  function clearIdleShutdownTimer() { if (idleShutdownTimer) { clearTimeout(idleShutdownTimer); idleShutdownTimer = null; } }

  function scheduleIdleShutdown() {
    clearIdleShutdownTimer();
    idleShutdownTimer = setTimeout(() => {
      idleShutdownTimer = null;
      if (shuttingDown) return;
      diagnosticsAbort?.abort(); diagnosticsAbort = null;
      setActivity("idle");
      void shutdownManager().then(() => { activeClients.clear(); updateLspStatus(); });
    }, LSP_IDLE_SHUTDOWN_MS);
    (idleShutdownTimer as any).unref?.();
  }

  // ─── File helpers ─────────────────────────────────────────────────────────

  function ensureActiveClientForFile(filePath: string, cwd: string): string | undefined {
    const absPath = path.isAbsolute(filePath) ? filePath : path.resolve(cwd, filePath);
    const ext = path.extname(absPath);
    const cfg = LSP_SERVERS.find(s => s.extensions.includes(ext));
    if (!cfg) return undefined;
    if (!activeClients.has(cfg.id)) { activeClients.add(cfg.id); updateLspStatus(); }
    return absPath;
  }

  // ─── Diagnostics ──────────────────────────────────────────────────────────

  function messageContentToText(content: unknown): string {
    if (typeof content === "string") return content;
    if (Array.isArray(content)) return content.map(item => (item as any)?.type === "text" ? String((item as any).text ?? "") : "").filter(Boolean).join("\n");
    return "";
  }

  function buildDiagnosticsOutput(filePath: string, diagnostics: Diagnostic[], cwd: string, includeFileHeader: boolean) {
    const absPath = path.isAbsolute(filePath) ? filePath : path.resolve(cwd, filePath);
    const relativePath = path.relative(cwd, absPath);
    const errorCount = diagnostics.filter(e => e.severity === 1).length;
    const MAX = 5;
    const lines = diagnostics.slice(0, MAX).map(e => `${e.severity === 1 ? "ERROR" : "WARN"}[${e.range.start.line + 1}] ${e.message.split("\n")[0]}`);
    let notification = `${relativePath}\n${lines.join("\n")}`;
    if (diagnostics.length > MAX) notification += `\n... +${diagnostics.length - MAX} more`;
    const header = includeFileHeader ? `File: ${relativePath}\n` : "";
    const output = `\n${header}This file has errors, please fix\n<file_diagnostics>\n${diagnostics.map(formatDiagnostic).join("\n")}\n</file_diagnostics>\n`;
    return { notification, errorCount, output };
  }

  async function collectDiagnostics(filePath: string, ctx: ExtensionContext, includeWarnings: boolean, includeFileHeader: boolean, notify = true): Promise<string | undefined> {
    const manager = getOrCreateManager(ctx.cwd);
    const absPath = ensureActiveClientForFile(filePath, ctx.cwd);
    if (!absPath) return undefined;
    try {
      const result = await manager.touchFileAndWait(absPath, diagnosticsWaitMsForFile(absPath));
      if (!result.receivedResponse) return undefined;
      const diagnostics = includeWarnings ? result.diagnostics : result.diagnostics.filter(d => d.severity === 1);
      if (!diagnostics.length) return undefined;
      const report = buildDiagnosticsOutput(filePath, diagnostics, ctx.cwd, includeFileHeader);
      if (notify) {
        if (ctx.hasUI) ctx.ui.notify(report.notification, report.errorCount > 0 ? "error" : "warning");
        else console.error(report.notification);
      }
      return report.output;
    } catch { return undefined; }
  }

  // ─── Missing server prompt ────────────────────────────────────────────────

  async function checkAndPromptForMissingServers(ctx: ExtensionContext): Promise<void> {
    if (serverCheckDone) return;
    serverCheckDone = true;
    const manager = getOrCreateManager(ctx.cwd);
    await new Promise(r => setTimeout(r, 2000));
    if (manager.missingServers.size === 0) return;
    const missing = Array.from(manager.missingServers.values());
    const message = `LSP: The following language server(s) could not be found: ${missing.map(s => s.name).join(", ")}\n\n` +
      missing.map(s => `${s.name}:\n${s.installHint}`).join("\n\n") +
      `\n\nInstall them for automatic diagnostics on code files.`;
    pi.sendMessage({ customType: "lsp-server-check", content: message, display: true }, { triggerTurn: false });
  }

  // Note: No registerMessageRenderer — diagnostics are injected as plain text
  // into tool results (edit_write mode) or as follow-up messages (agent_end mode).

  // ─── /lsp command ─────────────────────────────────────────────────────────

  pi.registerCommand("lsp", {
    description: "LSP auto-diagnostics settings",
    handler: async (_args, ctx) => {
      if (!ctx.hasUI) { ctx.ui.notify("LSP settings require UI", "warning"); return; }

      const mark = " [active]";
      const modeOptions = (["edit_write", "agent_end", "disabled"] as HookMode[]).map(mode => ({
        mode, label: mode === hookMode ? `${MODE_LABELS[mode]}${mark}` : MODE_LABELS[mode],
      }));
      const modeChoice = await ctx.ui.select("LSP auto diagnostics mode:", modeOptions.map(o => o.label));
      if (!modeChoice) return;
      const nextMode = modeOptions.find(o => o.label === modeChoice)?.mode;
      if (!nextMode) return;

      const readLabel = diagnosticsOnRead ? "Diagnostics on read: ON [active]" : "Diagnostics on read: OFF [active]";
      const toggleLabel = diagnosticsOnRead ? "Diagnostics on read: OFF" : "Diagnostics on read: ON";
      const readChoice = await ctx.ui.select("Diagnose files when read?", [readLabel, toggleLabel]);
      const nextReadDiag = readChoice === toggleLabel ? !diagnosticsOnRead : diagnosticsOnRead;

      const scopeOptions = [{ scope: "session" as HookScope, label: "Session only" }, { scope: "global" as HookScope, label: "Global (all sessions)" }];
      const scopeChoice = await ctx.ui.select("Apply setting to:", scopeOptions.map(o => o.label));
      if (!scopeChoice) return;
      const scope = scopeOptions.find(o => o.label === scopeChoice)?.scope;
      if (!scope) return;

      if (scope === "global" && !setGlobalSettings({ hookMode: nextMode, diagnosticsOnRead: nextReadDiag })) { ctx.ui.notify("Failed to update global settings", "error"); return; }
      hookMode = nextMode; hookScope = scope; diagnosticsOnRead = nextReadDiag; touchedFiles.clear();
      pi.appendEntry(LSP_CONFIG_ENTRY, { scope, hookMode: nextMode, diagnosticsOnRead: nextReadDiag });
      updateLspStatus();
      const readStatus = diagnosticsOnRead ? ", read: on" : "";
      ctx.ui.notify(`LSP: ${MODE_LABELS[hookMode]}${readStatus} (${hookScope})`, "info");
    },
  });

  // ─── /lsp-servers command ─────────────────────────────────────────────────

  pi.registerCommand("lsp-servers", {
    description: "Show language server availability",
    handler: async (_args, ctx) => {
      const lines: string[] = ["Language Server Status:"];
      for (const config of LSP_SERVERS) {
        let status = "not found";
        if (config.id === "dart" && (which("dart") || which("flutter"))) status = "available";
        else if (config.id === "typescript" && which("typescript-language-server")) status = "available";
        else if (config.id === "vue" && which("vue-language-server")) status = "available";
        else if (config.id === "svelte" && which("svelteserver")) status = "available";
        else if (config.id === "pyright" && which("pyright-langserver")) status = "available";
        else if (config.id === "gopls" && which("gopls")) status = "available";
        else if (config.id === "kotlin" && (which("kotlin-lsp") || which("kotlin-language-server"))) status = "available";
        else if (config.id === "swift" && (which("sourcekit-lsp") || which("xcrun"))) status = "available";
        else if (config.id === "rust-analyzer" && which("rust-analyzer")) status = "available";
        const indicator = status === "available" ? `${GREEN}OK${RESET}` : `${YELLOW}MISSING${RESET}`;
        lines.push(`  ${indicator} ${config.name} (${config.extensions.join(", ")})`);
        if (status !== "available") lines.push(`    ${DIM}${config.installHint.split("\n")[0]}${RESET}`);
      }
      ctx.ui.notify(lines.join("\n"), "info");
    },
  });

  // ─── Event hooks ──────────────────────────────────────────────────────────

  pi.on("session_start", async (_event, ctx) => {
    restoreHookState(ctx);
    statusUpdateFn = ctx.hasUI && ctx.ui.setStatus ? ctx.ui.setStatus.bind(ctx.ui) : null;
    updateLspStatus();
    if (hookMode === "disabled") return;
    const manager = getOrCreateManager(ctx.cwd);
    for (const [marker, ext] of Object.entries(WARMUP_MAP)) {
      if (fs.existsSync(path.join(ctx.cwd, marker))) {
        setActivity("loading");
        manager.getClientsForFile(path.join(ctx.cwd, `dummy${ext}`))
          .then(clients => { if (clients.length) { const cfg = LSP_SERVERS.find(s => s.extensions.includes(ext)); if (cfg) activeClients.add(cfg.id); } })
          .catch(() => {})
          .finally(() => { setActivity("idle"); void checkAndPromptForMissingServers(ctx); });
        break;
      }
    }
  });

  pi.on("session_switch", async (_e, ctx) => { restoreHookState(ctx); updateLspStatus(); });
  pi.on("session_tree", async (_e, ctx) => { restoreHookState(ctx); updateLspStatus(); });
  pi.on("session_fork", async (_e, ctx) => { restoreHookState(ctx); updateLspStatus(); });

  pi.on("session_shutdown", async () => {
    shuttingDown = true; clearIdleShutdownTimer();
    diagnosticsAbort?.abort(); diagnosticsAbort = null;
    setActivity("idle"); await shutdownManager();
    activeClients.clear(); statusUpdateFn?.("lsp", undefined);
  });

  pi.on("tool_call", async (event, ctx) => {
    if (event.toolName !== "read" && event.toolName !== "write" && event.toolName !== "edit") return;
    clearIdleShutdownTimer();
    const filePath = typeof (event.input as any)?.path === "string" ? (event.input as any).path : undefined;
    if (!filePath) return;
    const absPath = ensureActiveClientForFile(filePath, ctx.cwd);
    if (absPath) void getOrCreateManager(ctx.cwd).getClientsForFile(absPath).catch(() => {});
  });

  pi.on("agent_start", async () => {
    clearIdleShutdownTimer();
    diagnosticsAbort?.abort(); diagnosticsAbort = null;
    setActivity("idle"); touchedFiles.clear();
  });

  pi.on("agent_end", async (event, ctx) => {
    try {
      if (hookMode !== "agent_end") return;
      const messages = Array.isArray((event as any)?.messages) ? (event as any).messages : [];
      if (messages.some((m: any) => m?.role === "assistant" && (m?.stopReason === "aborted" || m?.stopReason === "error"))) { touchedFiles.clear(); return; }
      if (touchedFiles.size === 0) return;
      if (!ctx.isIdle() || ctx.hasPendingMessages()) return;

      const abort = new AbortController();
      diagnosticsAbort?.abort(); diagnosticsAbort = abort;
      const files = Array.from(touchedFiles.entries());
      touchedFiles.clear();

      try {
        const outputs: string[] = [];
        for (const [filePath, includeWarnings] of files) {
          if (shuttingDown || abort.signal.aborted || !ctx.isIdle() || ctx.hasPendingMessages()) return;
          const output = await collectDiagnostics(filePath, ctx, includeWarnings, true, false);
          if (abort.signal.aborted) return;
          if (output) outputs.push(output);
        }
        if (shuttingDown || abort.signal.aborted) return;
        if (outputs.length) {
          pi.sendMessage({ customType: "lsp-diagnostics", content: outputs.join("\n"), display: true }, { triggerTurn: true, deliverAs: "followUp" });
        }
      } finally {
        if (diagnosticsAbort === abort) diagnosticsAbort = null;
        if (!shuttingDown) setActivity("idle");
      }
    } finally {
      if (!shuttingDown) scheduleIdleShutdown();
    }
  });

  pi.on("tool_result", async (event, ctx) => {
    const isRead = event.toolName === "read";
    const isWriteOrEdit = event.toolName === "write" || event.toolName === "edit";
    if (!isWriteOrEdit && !(isRead && diagnosticsOnRead)) return;

    const filePath = (event as any).input?.path as string;
    if (!filePath) return;
    const absPath = ensureActiveClientForFile(filePath, ctx.cwd);
    if (!absPath) return;

    if (hookMode === "disabled") return;
    if (hookMode === "agent_end" && isWriteOrEdit) {
      touchedFiles.set(absPath, (touchedFiles.get(absPath) ?? false) || event.toolName === "write");
      return;
    }
    // In agent_end mode, reads still get immediate diagnostics (they're informational)
    // In edit_write mode, reads and writes both get immediate diagnostics

    try {
      // reads: errors only (informational), writes: include warnings, edits: errors only
      const includeWarnings = event.toolName === "write";
      const output = await collectDiagnostics(absPath, ctx, includeWarnings, false);
      if (!output) return;
      return { content: [...event.content, { type: "text" as const, text: output }] as Array<{ type: "text"; text: string }> };
    } catch {
      return;
    }
  });
}
