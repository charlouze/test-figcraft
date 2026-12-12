// The page: the chat, then, once the agent opens the mockup, FigCraft beside it, joined to the
// workshop's file with a comment link.
const log = document.getElementById("log");
const input = document.getElementById("input");
const frame = document.getElementById("figcraft");

const ws = new WebSocket(`ws://${location.host}/ws`);

function add(cls, text) {
  const el = document.createElement("div");
  el.className = cls;
  el.textContent = text;
  log.append(el);
  log.scrollTop = log.scrollHeight;
  return el;
}

// The little Markdown the agent writes: bold, inline code, bullets. Escaped first: model text is never HTML.
function markdown(text) {
  return text
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/^- /gm, "• ");
}

// The ticket the agent proposes, as a card. Its text comes from the model: textContent only.
function showTicket(t) {
  const card = add("ticket", "");
  const el = (tag, text, parent = card) => parent.appendChild(Object.assign(document.createElement(tag), { textContent: text }));
  el("div", `Ticket proposé · estimation ${t.estimation}`).className = "ticket-meta";
  el("h3", t.titre);
  el("h4", "Contexte");
  el("p", t.contexte);
  el("h4", "Critères d'acceptation");
  const list = el("ol", "");
  for (const c of t.criteres) el("li", c, list);
  if (t.maquettes.length) el("h4", "Maquettes");
  for (const m of t.maquettes) {
    const figure = el("figure", "");
    figure.appendChild(Object.assign(document.createElement("img"), { src: `data:image/png;base64,${m.png}`, alt: m.titre }));
    el("figcaption", m.titre, figure);
  }
  el("div", `Enregistré dans ${t.dossier}`).className = "ticket-meta";
}

// `window.figcraft` exists once the wasm app has started.
async function figcraft() {
  while (!frame.contentWindow?.figcraft) await new Promise((r) => setTimeout(r, 100));
  return frame.contentWindow.figcraft;
}

let answer = null; // the agent's message being streamed
ws.onmessage = async (e) => {
  const msg = JSON.parse(e.data);
  if (msg.type === "session") {
    document.body.classList.add("mockup");
    frame.src = "/figcraft/?control";
    const fc = await figcraft();
    await fc.execute("collab.join", { link: msg.link });
    // The joined file opens in a new tab once connected; minimize is per document, so wait for it.
    for (let i = 0; i < 100 && (await fc.inspect()).name === "Untitled"; i++) await new Promise((r) => setTimeout(r, 100));
    await fc.execute("view.minimize", { on: true });
  } else if (msg.type === "delta") {
    answer ??= Object.assign(add("agent", ""), { raw: "" });
    answer.raw += msg.text;
    answer.innerHTML = markdown(answer.raw);
    log.scrollTop = log.scrollHeight;
  } else if (msg.type === "ticket") {
    answer = null;
    showTicket(msg);
  } else if (msg.type === "tool") {
    answer = null;
    add("tool", `⚙ ${msg.name}`);
  } else if (msg.type === "done") {
    answer = null;
    add("meta", `${Math.round(msg.ms / 1000)} s${msg.error ? ` · ${msg.error}` : ""}`);
    // Show the whole mockup once the agent is done with it.
    frame.contentWindow?.figcraft?.execute("view.zoomFit", {}).catch(() => {});
  }
};
ws.onclose = () => add("meta", "Connexion perdue : recharge la page pour un nouvel atelier.");

document.getElementById("form").onsubmit = (e) => {
  e.preventDefault();
  const text = input.value.trim();
  if (!text) return;
  add("me", text);
  ws.send(JSON.stringify({ type: "chat", text }));
  input.value = "";
  answer = null;
};
input.onkeydown = (e) => {
  if (e.key !== "Enter" || e.shiftKey) return;
  e.preventDefault(); // else the newline lands in the box just emptied
  document.getElementById("form").requestSubmit();
};
