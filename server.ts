// The app server: serves the page and FigCraft web, runs the agent (Claude Agent SDK), and relays
// the agent's FigCraft tool calls to the browser.
//
//   agent ──stdio MCP──► figcraft-bridge ──TCP :8791──► this server ──WebSocket──► page ──► window.figcraft
//
// Auth: the SDK's bundled Claude Code uses your `claude` login, or ANTHROPIC_BASE_URL +
// ANTHROPIC_AUTH_TOKEN (a LiteLLM proxy, for example) when they are set.
import { createReadStream, existsSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { createServer as createTcpServer, type Socket } from "node:net";
import { extname, join, normalize } from "node:path";
import { query, type SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { WebSocketServer, type WebSocket } from "ws";

const PORT = Number(process.env.PORT ?? 8790);
const BRIDGE_PORT = Number(process.env.FIGCRAFT_BRIDGE_PORT ?? 8791);
const ROOT = import.meta.dirname;
const PUBLIC = join(ROOT, "public");
const BRIDGE_EXE = join(ROOT, "target", "release", process.platform === "win32" ? "figcraft-bridge.exe" : "figcraft-bridge");

const SYSTEM_PROMPT = `Tu es un designer produit qui travaille en direct avec une équipe (PO, UX, métier) pendant une réunion.
Tu dessines dans FigCraft, ouvert à côté de cette conversation, avec les outils figcraft.
Réponds en français, en phrases courtes : ton interlocuteur regarde surtout la maquette.
Quand tu as fini une étape visible, prends une capture d'écran pour vérifier ton travail et corrige ce qui ne va pas.`;

// --- Static files -------------------------------------------------------------------------------

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".wasm": "application/wasm",
  ".css": "text/css",
  ".json": "application/json",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".woff2": "font/woff2",
};

const http = createServer((req, res) => {
  const path = decodeURIComponent(new URL(req.url ?? "/", "http://x").pathname);
  let file = normalize(join(PUBLIC, path));
  if (!file.startsWith(PUBLIC)) return void res.writeHead(403).end();
  if (existsSync(file) && statSync(file).isDirectory()) file = join(file, "index.html");
  if (!existsSync(file)) return void res.writeHead(404).end("not found");
  res.writeHead(200, { "Content-Type": TYPES[extname(file)] ?? "application/octet-stream" });
  createReadStream(file).pipe(res);
});

// --- The page (one at a time: the prototype drives a single FigCraft) ---------------------------

let page: WebSocket | null = null;
const send = (msg: unknown) => page?.send(JSON.stringify(msg));

// FigCraft calls waiting for the page, by key.
const pending = new Map<string, (reply: { ok: boolean; result?: unknown; error?: string }) => void>();
let nextKey = 0;

function callFigcraft(method: string, params: unknown) {
  return new Promise<{ ok: boolean; result?: unknown; error?: string }>((resolve) => {
    if (!page) return resolve({ ok: false, error: "FigCraft n'est pas ouvert dans le navigateur" });
    const key = String(nextKey++);
    pending.set(key, resolve);
    send({ type: "figcraft", key, method, params });
  });
}

const wss = new WebSocketServer({ server: http, path: "/ws" });
wss.on("connection", (ws) => {
  page?.close();
  page = ws;
  ws.on("message", (data) => {
    const msg = JSON.parse(String(data));
    if (msg.type === "chat") inbox.push(msg.text);
    if (msg.type === "figcraft-result") {
      pending.get(msg.key)?.(msg);
      pending.delete(msg.key);
    }
  });
  ws.on("close", () => {
    if (page !== ws) return;
    page = null;
    for (const resolve of pending.values()) resolve({ ok: false, error: "la page s'est fermée" });
    pending.clear();
  });
});

// --- The bridge: one JSON line per call each way ------------------------------------------------

createTcpServer((socket: Socket) => {
  let buffer = "";
  socket.setEncoding("utf8");
  socket.on("data", async (chunk) => {
    buffer += chunk;
    let nl: number;
    while ((nl = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, nl);
      buffer = buffer.slice(nl + 1);
      const { id, method, params } = JSON.parse(line);
      const reply = await callFigcraft(method, params);
      socket.write(JSON.stringify({ id, ...reply }) + "\n");
    }
  });
  socket.on("error", () => {});
}).listen(BRIDGE_PORT, "127.0.0.1");

// --- The agent ----------------------------------------------------------------------------------

// The chat messages, fed to the agent as one streaming conversation.
const inbox = {
  queue: [] as string[],
  wake: null as (() => void) | null,
  push(text: string) {
    this.queue.push(text);
    this.wake?.();
  },
  async *messages(): AsyncGenerator<SDKUserMessage> {
    for (;;) {
      while (this.queue.length) {
        yield { type: "user", message: { role: "user", content: this.queue.shift()! }, parent_tool_use_id: null };
      }
      await new Promise<void>((r) => (this.wake = r));
    }
  },
};

async function runAgent() {
  const conversation = query({
    prompt: inbox.messages(),
    options: {
      systemPrompt: SYSTEM_PROMPT,
      model: process.env.FIGCRAFT_PLUS_MODEL,
      tools: [], // no built-in tools (files, shell…): only FigCraft's
      mcpServers: {
        figcraft: {
          command: BRIDGE_EXE,
          env: { FIGCRAFT_BRIDGE_ADDR: `127.0.0.1:${BRIDGE_PORT}` },
          timeout: 120_000,
          alwaysLoad: true,
        },
      },
      allowedTools: ["mcp__figcraft"],
      permissionMode: "dontAsk",
      settingSources: [], // ignore the user's CLAUDE.md, settings and plugins
      includePartialMessages: true,
    },
  });
  for await (const m of conversation) {
    if (m.type === "stream_event" && m.event.type === "content_block_delta" && m.event.delta.type === "text_delta") {
      send({ type: "delta", text: m.event.delta.text });
    } else if (m.type === "assistant") {
      for (const block of m.message.content) {
        if (block.type === "tool_use") send({ type: "tool", name: block.name.replace(/^mcp__figcraft__/, "") });
      }
    } else if (m.type === "result") {
      send({ type: "done", ms: m.duration_ms, error: m.subtype === "success" ? undefined : m.subtype });
    } else if (m.type === "system" && m.subtype === "init") {
      const figcraft = m.mcp_servers.find((s) => s.name === "figcraft");
      console.log(`agent ready: model ${m.model}, figcraft MCP ${figcraft?.status ?? "missing"}`);
    }
  }
}

if (!existsSync(BRIDGE_EXE)) throw new Error(`${BRIDGE_EXE} missing: run \`mise run setup\``);
http.listen(PORT, "127.0.0.1", () => console.log(`http://127.0.0.1:${PORT}`));
runAgent().catch((e) => {
  console.error(e);
  process.exit(1);
});
