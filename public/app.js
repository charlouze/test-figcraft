// The page: the chat, and the hands that run the agent's FigCraft calls in the iframe.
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

let answer = null; // the agent's message being streamed
ws.onmessage = async (e) => {
  const msg = JSON.parse(e.data);
  if (msg.type === "delta") {
    answer ??= add("agent", "");
    answer.textContent += msg.text;
    log.scrollTop = log.scrollHeight;
  } else if (msg.type === "tool") {
    answer = null;
    add("tool", `⚙ ${msg.name}`);
  } else if (msg.type === "done") {
    answer = null;
    add("meta", `${Math.round(msg.ms / 1000)} s${msg.error ? ` · ${msg.error}` : ""}`);
  } else if (msg.type === "figcraft") {
    try {
      const result = await (await figcraft()).request(msg.method, msg.params ?? {});
      ws.send(JSON.stringify({ type: "figcraft-result", key: msg.key, ok: true, result }));
    } catch (err) {
      ws.send(JSON.stringify({ type: "figcraft-result", key: msg.key, ok: false, error: String(err?.message ?? err) }));
    }
  }
};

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
