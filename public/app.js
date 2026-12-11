// The page: the chat, and FigCraft joined to the session's file with a comment link.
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

// `window.figcraft` exists once the wasm app has started.
async function figcraft() {
  while (!frame.contentWindow?.figcraft) await new Promise((r) => setTimeout(r, 100));
  return frame.contentWindow.figcraft;
}

const status = add("meta", "Préparation de l'atelier…");
let answer = null; // the agent's message being streamed
ws.onmessage = async (e) => {
  const msg = JSON.parse(e.data);
  if (msg.type === "session") {
    await (await figcraft()).execute("collab.join", { link: msg.link });
  } else if (msg.type === "ready") {
    status.textContent = "Prêt.";
  } else if (msg.type === "delta") {
    answer ??= add("agent", "");
    answer.textContent += msg.text;
    log.scrollTop = log.scrollHeight;
  } else if (msg.type === "tool") {
    answer = null;
    add("tool", `⚙ ${msg.name}`);
  } else if (msg.type === "done") {
    answer = null;
    add("meta", `${Math.round(msg.ms / 1000)} s${msg.error ? ` · ${msg.error}` : ""}`);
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
  if (e.key === "Enter" && !e.shiftKey) document.getElementById("form").requestSubmit();
};
