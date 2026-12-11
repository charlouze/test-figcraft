// The app server: serves the page and FigCraft web, runs figcraft-server, and gives each page a
// session: a file on figcraft-server, and an agent (Claude Agent SDK) that edits it.
//
//   agent ──stdio MCP──► figcraft-cli mcp --headless ──edit link──►  figcraft-server
//   page (chat + FigCraft web) ─────────────────────comment link──►  (each change, live)
//
// The page's FigCraft joins with a comment link: people look and comment, the server refuses any
// other change. Auth: the SDK's bundled Claude Code uses your `claude` login, or
// ANTHROPIC_BASE_URL + ANTHROPIC_AUTH_TOKEN (a LiteLLM proxy, for example) when they are set.
import { execFileSync, spawn } from "node:child_process";
import { createReadStream, existsSync, mkdirSync, readdirSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join, normalize } from "node:path";
import { query, type SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { WebSocketServer, type WebSocket } from "ws";

const PORT = Number(process.env.PORT ?? 8790);
const FIGCRAFT_LISTEN = process.env.FIGCRAFT_LISTEN ?? "127.0.0.1:47900";
const FIGCRAFT_SERVER = `ws://${FIGCRAFT_LISTEN}/`;
const ROOT = import.meta.dirname;
const PUBLIC = join(ROOT, "public");
const DATA = join(ROOT, "data");
const TEMPLATE = process.env.FIGCRAFT_TEMPLATE ?? join(ROOT, "templates", "blank.figcraft");
// A folder of .figcraft library files (components, icons, layouts…): the agent enables each one.
const DESIGN_SYSTEM = process.env.FIGCRAFT_DESIGN_SYSTEM;
const libraries = DESIGN_SYSTEM ? readdirSync(DESIGN_SYSTEM).filter((f) => f.endsWith(".figcraft")).map((f) => join(DESIGN_SYSTEM, f)) : [];
const exe = (name: string) => join(ROOT, "tools", "bin", process.platform === "win32" ? `${name}.exe` : name);

const SYSTEM_PROMPT = `Tu es un designer produit qui travaille en direct avec une équipe (PO, UX, métier) pendant une réunion.
Tu dessines dans FigCraft avec les outils figcraft. L'équipe voit le fichier de l'atelier en direct à côté de cette conversation.
Travaille toujours dans le fichier de l'atelier, celui que tu as rejoint avec collab.join (le document actif).
Réponds en français, en phrases courtes : ton interlocuteur regarde surtout la maquette.
Quand tu as fini une étape visible, prends une capture d'écran pour vérifier ton travail et corrige ce qui ne va pas.
Au début de chaque tour, lis les commentaires non résolus du fichier (comment.list). Traite ceux qui te demandent un changement, puis marque-les comme résolus.
Quand des bibliothèques du design system sont activées (library.list {assets: true}), construis avec elles : leurs composants (library.place, library.import puis instance.create), leurs styles (library.applyStyle) et leurs variables (library.bindVariable). Ne dessine un élément toi-même que s'il n'existe pas dans le design system, et dis-le.`;

// --- figcraft-server ----------------------------------------------------------------------------

for (const name of ["figcraft-cli", "figcraft-server"]) {
  if (!existsSync(exe(name))) throw new Error(`${exe(name)} missing: run \`mise run setup\``);
}
const serverData = join(DATA, "figcraft-server");
mkdirSync(serverData, { recursive: true });
const child = spawn(exe("figcraft-server"), ["--listen", FIGCRAFT_LISTEN, "--data", serverData], { stdio: "inherit" });
process.on("exit", () => child.kill());
const figcraftServer = (...args: string[]) => execFileSync(exe("figcraft-server"), ["--data", serverData, ...args], { encoding: "utf8" });

async function serverUp() {
  for (let i = 0; i < 50; i++) {
    if (await fetch(`http://${FIGCRAFT_LISTEN}/healthz`).then((r) => r.ok, () => false)) return;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`figcraft-server did not answer on ${FIGCRAFT_LISTEN}`);
}

/** Puts a new copy of the template on figcraft-server: its id, an edit link, a comment link. */
function newFile() {
  const added = figcraftServer("files", "add", TEMPLATE, "--name", `Atelier ${new Date().toLocaleString("fr-FR")}`);
  const file = /Added file (\S+)/.exec(added)?.[1];
  const edit = /figcraft:\/\/join\S+/.exec(added)?.[0];
  const comment = /figcraft:\/\/join\S+/.exec(figcraftServer("links", "create", file!, "--access", "comment"))?.[0];
  if (!file || !edit || !comment) throw new Error(`figcraft-server files add: unexpected output\n${added}`);
  return { file, edit, comment };
}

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

// --- Sessions: one per page connection ------------------------------------------------------------

/** The chat messages, fed to the agent as one streaming conversation until closed. */
function inbox() {
  const queue: string[] = [];
  let wake: (() => void) | null = null;
  let closed = false;
  return {
    push(text: string) {
      queue.push(text);
      wake?.();
    },
    close() {
      closed = true;
      wake?.();
    },
    async *messages(): AsyncGenerator<SDKUserMessage> {
      while (!closed) {
        while (queue.length) yield { type: "user", message: { role: "user", content: queue.shift()! }, parent_tool_use_id: null };
        if (!closed) await new Promise<void>((r) => (wake = r));
      }
    },
  };
}

async function runSession(ws: WebSocket) {
  const send = (msg: unknown) => ws.readyState === ws.OPEN && ws.send(JSON.stringify(msg));
  const { file, edit, comment } = newFile();
  const agentDir = join(DATA, "agent", file);
  mkdirSync(agentDir, { recursive: true });
  send({ type: "session", link: comment });

  const chat = inbox();
  ws.on("message", (data) => {
    const msg = JSON.parse(String(data));
    if (msg.type === "chat") chat.push(msg.text);
  });
  ws.on("close", () => chat.close());

  // The first turn joins the file; the page doesn't see it.
  chat.push(`Rejoins le fichier de l'atelier : appelle run_command avec {"command": "collab.join", "params": {"link": "${edit}"}}. ${libraries.length ? ` Puis active les bibliothèques du design system : ${libraries.map((p) => `library.add {"path": ${JSON.stringify(p)}}`).join(", ")}.` : ""} Réponds seulement « Prêt. »`);
  let booting = true;

  const conversation = query({
    prompt: chat.messages(),
    options: {
      systemPrompt: SYSTEM_PROMPT,
      model: process.env.FIGCRAFT_PLUS_MODEL,
      tools: [], // no built-in tools (files, shell…): only FigCraft's
      mcpServers: {
        figcraft: {
          command: exe("figcraft-cli"),
          args: ["mcp", "--headless", "--automation-read-root", agentDir, "--automation-write-root", agentDir,
            ...(DESIGN_SYSTEM ? ["--automation-read-root", DESIGN_SYSTEM] : []),
            "--automation-allow-server", FIGCRAFT_SERVER],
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
    if (m.type === "result" && booting) {
      booting = false;
      send({ type: "ready" });
    } else if (booting) {
      continue;
    } else if (m.type === "stream_event" && m.event.type === "content_block_delta" && m.event.delta.type === "text_delta") {
      send({ type: "delta", text: m.event.delta.text });
    } else if (m.type === "assistant") {
      for (const block of m.message.content) {
        if (block.type === "tool_use") send({ type: "tool", name: block.name.replace(/^mcp__figcraft__/, "") });
      }
    } else if (m.type === "result") {
      send({ type: "done", ms: m.duration_ms, error: m.subtype === "success" ? undefined : m.subtype });
    }
  }
}

const wss = new WebSocketServer({ server: http, path: "/ws" });
wss.on("connection", (ws) => {
  runSession(ws).catch((e) => {
    console.error(e);
    ws.send(JSON.stringify({ type: "done", ms: 0, error: String(e?.message ?? e) }));
  });
});

await serverUp();
http.listen(PORT, "127.0.0.1", () => console.log(`http://127.0.0.1:${PORT}`));
