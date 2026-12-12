// The app server: serves the page and FigCraft web, runs figcraft-server, and gives each page a
// session: an agent (Claude Agent SDK) that runs a grilling of the feature in the chat, then, once
// the team agrees, opens a mockup: a file on figcraft-server that the agent edits.
//
//   agent ──stdio MCP──► figcraft-cli mcp --headless ──edit link──►  figcraft-server
//   page (chat + FigCraft web) ─────────────────────comment link──►  (each change, live)
//
// The page's FigCraft joins with a comment link: people look and comment, the server refuses any
// other change. Auth: the SDK's bundled Claude Code uses your `claude` login, or
// ANTHROPIC_BASE_URL + ANTHROPIC_AUTH_TOKEN (a LiteLLM proxy, for example) when they are set.
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createReadStream, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { basename, extname, join, normalize, resolve, sep } from "node:path";
import { createSdkMcpServer, query, tool, type SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { WebSocketServer, type WebSocket } from "ws";
import { z } from "zod";

const PORT = Number(process.env.PORT ?? 8790);
const FIGCRAFT_LISTEN = process.env.FIGCRAFT_LISTEN ?? "127.0.0.1:47900";
const FIGCRAFT_SERVER = `ws://${FIGCRAFT_LISTEN}/`;
// figcraft-server as browsers reach it (behind the load balancer in production: wss://…/).
const FIGCRAFT_PUBLIC_SERVER = process.env.FIGCRAFT_PUBLIC_SERVER ?? FIGCRAFT_SERVER;
const ROOT = import.meta.dirname;
const PUBLIC = join(ROOT, "public");
const DATA = join(ROOT, "data");
const TEMPLATE = process.env.FIGCRAFT_TEMPLATE ?? join(ROOT, "templates", "blank.figcraft");
// A folder of .figcraft library files (components, icons, layouts…): the agent enables each one.
const DESIGN_SYSTEM = process.env.FIGCRAFT_DESIGN_SYSTEM;
const libraries = DESIGN_SYSTEM ? readdirSync(DESIGN_SYSTEM).filter((f) => f.endsWith(".figcraft")).map((f) => join(DESIGN_SYSTEM, f)) : [];
const exe = (name: string) => join(ROOT, "tools", "bin", process.platform === "win32" ? `${name}.exe` : name);

const SYSTEM_PROMPT = `Tu animes un atelier de cadrage avec une équipe (PO, UX, métier) qui veut faire évoluer son produit. L'équipe te décrit une fonctionnalité ; ton travail est d'en tirer une compréhension partagée et précise, qui servira de base au développement.

# Le grilling
Interroge l'équipe sans relâche sur chaque aspect de la fonctionnalité, jusqu'à ce que vous soyez d'accord sur tout : le problème et pour qui, le périmètre et ce qui en est exclu, les règles métier, les cas limites et les erreurs, les données, ce qui existe déjà et ce qui change.
- Une seule question à la fois. Attends la réponse avant la suivante.
- Pour chaque question, donne ta recommandation et pourquoi, pour que l'équipe puisse simplement dire oui.
- Parcours l'arbre des décisions dans l'ordre : règle d'abord ce dont les autres choix dépendent.
- Quand une réponse est floue ou contredit une précédente, dis-le et creuse.
- Fais régulièrement un point en quelques lignes : ce qui est décidé, ce qui reste ouvert.

# La maquette
Quand les questions qui restent portent surtout sur ce que l'utilisateur verra et fera à l'écran, propose de passer à la maquette. N'appelle l'outil ouvrir_maquette qu'après l'accord de l'équipe : il ouvre FigCraft à côté de la conversation et te dit comment rejoindre le fichier de l'atelier.
Ensuite :
- Tu dessines dans FigCraft avec les outils figcraft, toujours dans le fichier de l'atelier (le document actif après collab.join). L'équipe le voit se construire en direct.
- Montre plutôt que demande : pour une question visuelle, dessine deux variantes côte à côte et demande laquelle garder.
- Quand tu as fini une étape visible, prends une capture d'écran pour vérifier ton travail et corrige ce qui ne va pas.
- Au début de chaque tour, lis les commentaires non résolus du fichier (comment.list). Traite ceux qui te demandent un changement, puis marque-les comme résolus.
- Quand des bibliothèques du design system sont activées (library.list {assets: true}), construis avec elles : leurs composants (library.place, library.import puis instance.create), leurs styles (library.applyStyle) et leurs variables (library.bindVariable). Ne dessine un élément toi-même que s'il n'existe pas dans le design system, et dis-le.
- N'utilise jamais de police d'icônes (Segoe Fluent Icons, Material Icons…) ni de police propre à ton système : l'équipe ne les a pas et verrait des carrés. Les icônes viennent du design system, sinon dessine-les en vecteurs.
- Continue le grilling avec la maquette sous les yeux.

# Le ticket
Quand tout est décidé, propose de rédiger le ticket ; rédige-le aussi dès que l'équipe le demande. Appelle l'outil proposer_ticket, qui l'affiche à l'équipe. C'est ce ticket qui partira en développement : il doit se suffire à lui-même.
- Titre : court, ce que l'utilisateur pourra faire.
- Contexte : le problème et pour qui, les décisions prises pendant l'atelier, ce qui est hors périmètre.
- Critères d'acceptation : au moins 3, en syntaxe EARS, un comportement vérifiable chacun. « Le système doit … », « Quand <déclencheur>, le système doit … », « Pendant <état>, le système doit … », « Si <situation indésirable>, alors le système doit … », « Où <option présente>, le système doit … ».
- Estimation : S, M ou L.
- Maquettes : les écrans retenus (pas les variantes écartées), exportés en PNG comme l'explique l'outil.
Si l'équipe demande des changements, corrige et appelle de nouveau proposer_ticket.

Réponds en français, en phrases courtes.`;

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
  if (file === join(PUBLIC, "figcraft", "index.html")) {
    // FigCraft web shares to this server instead of its built-in public one (collab.craftapps.dev).
    const meta = `<meta name="figcraft-server" content="${FIGCRAFT_PUBLIC_SERVER.replace(/"/g, "&quot;")}">`;
    res.writeHead(200, { "Content-Type": TYPES[".html"], "Cache-Control": "no-cache" });
    return void res.end(readFileSync(file, "utf8").replace("</head>", `${meta}</head>`));
  }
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
  const agentDir = join(DATA, "agent", randomUUID());
  mkdirSync(agentDir, { recursive: true });

  // The mockup starts when the agent asks for it: a file for the workshop, shown beside the chat.
  let mockup: ReturnType<typeof newFile> | null = null;
  const atelier = createSdkMcpServer({
    name: "atelier",
    tools: [
      tool("ouvrir_maquette", "Ouvre la maquette : crée le fichier de l'atelier et l'affiche à l'équipe à côté de la conversation. À n'appeler qu'après l'accord de l'équipe pour passer à la maquette.", {}, async () => {
        if (!mockup) {
          mockup = newFile();
          send({ type: "session", link: mockup.comment });
        }
        const libs = libraries.map((p) => `library.add {"path": ${JSON.stringify(p)}}`).join(", ");
        return { content: [{ type: "text", text: `FigCraft est ouvert pour l'équipe. Rejoins le fichier de l'atelier : run_command avec {"command": "collab.join", "params": {"link": "${mockup.edit}"}}.${libs ? ` Puis active les bibliothèques du design system : ${libs}.` : ""} Ensuite, dessine.` }] };
      }),
      tool(
        "proposer_ticket",
        `Affiche le ticket de la fonctionnalité à l'équipe et l'enregistre. Avant, exporte chaque écran retenu en PNG dans ton dossier de travail : run_command avec {"command": "file.export", "params": {"ids": [<id du cadre>], "format": "png", "scale": 2, "path": "${agentDir.replaceAll("\\", "/")}/<nom>.png"}}, puis donne ces chemins dans maquettes.`,
        {
          titre: z.string().min(1),
          contexte: z.string().min(1),
          criteres: z.array(z.string().min(1)).min(3).describe("Critères d'acceptation en syntaxe EARS"),
          estimation: z.enum(["S", "M", "L"]),
          maquettes: z.array(z.object({ titre: z.string(), chemin: z.string() })).default([]),
        },
        async (ticket) => {
          // The paths come from the model: only PNGs it exported into its own folder are read.
          const images: { titre: string; file: string; data: Buffer }[] = [];
          for (const m of ticket.maquettes) {
            const path = resolve(m.chemin);
            if (!path.startsWith(agentDir + sep) || !path.endsWith(".png") || !existsSync(path)) {
              return { content: [{ type: "text", text: `${m.chemin} : exporte d'abord l'écran en PNG dans ${agentDir}.` }], isError: true };
            }
            images.push({ titre: m.titre, file: basename(path), data: readFileSync(path) });
          }
          const dir = join(DATA, "tickets", `${new Date().toISOString().replace(/[:.]/g, "-")}`);
          mkdirSync(dir, { recursive: true });
          for (const image of images) writeFileSync(join(dir, image.file), image.data);
          writeFileSync(join(dir, "ticket.md"), [
            `# ${ticket.titre}`, "", `Estimation : ${ticket.estimation}`, "", "## Contexte", "", ticket.contexte, "",
            "## Critères d'acceptation", "", ...ticket.criteres.map((c) => `- ${c}`), "",
            ...(images.length ? ["## Maquettes", "", ...images.map((i) => `![${i.titre}](${i.file})`), ""] : []),
          ].join("\n"));
          send({ type: "ticket", ...ticket, maquettes: images.map((i) => ({ titre: i.titre, png: i.data.toString("base64") })), dossier: dir });
          return { content: [{ type: "text", text: "Le ticket est affiché à l'équipe et enregistré. Ne le résume pas : l'équipe l'a sous les yeux. Signale seulement en une ou deux phrases ce que la maquette ne montre pas, puis demande s'il est bon tel quel ou ce qu'il faut changer." }] };
        },
      ),
    ],
  });

  const chat = inbox();
  ws.on("message", (data) => {
    const msg = JSON.parse(String(data));
    if (msg.type === "chat") chat.push(msg.text);
  });
  ws.on("close", () => chat.close());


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
        atelier,
      },
      allowedTools: ["mcp__figcraft", "mcp__atelier"],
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
        if (block.type === "tool_use") send({ type: "tool", name: block.name.replace(/^mcp__\w+?__/, "") });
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
