# figcraft-plus

A chat page beside [FigCraft](https://github.com/storytold/figcraft) web: a Claude agent designs in
FigCraft while you talk with it. FigCraft is used as released, not forked.

```
page (chat + <iframe /figcraft/?control>)
  ▲ WebSocket
server.ts ── Claude Agent SDK ──stdio MCP──► figcraft-bridge (FigCraft's own MCP server)
  ▲                                              │
  └──────────── TCP: each tool call ◄────────────┘   → run in the page by window.figcraft.request
```

## Run

```sh
mise install
mise run setup   # npm install, FigCraft web download, bridge build (about 8 min the first time)
mise run dev     # http://127.0.0.1:8790
```

Open the page in a visible window: FigCraft answers a screenshot only when it can paint.

## Model access

The agent goes through the Claude Agent SDK, which reads its access from the environment:

- nothing set: your local `claude` login (Claude Pro/Max), for trying it on your own machine;
- a LiteLLM proxy (or any gateway serving the Anthropic Messages API, `/v1/messages`): put it in
  `mise.local.toml`, which git ignores:

```toml
[env]
ANTHROPIC_BASE_URL = "https://litellm.example.internal"
ANTHROPIC_AUTH_TOKEN = "sk-…"
FIGCRAFT_PLUS_MODEL = "claude-sonnet-5-5"   # the model name as the proxy knows it
```

## Versions

`FIGCRAFT_VERSION` in `mise.toml` and the `figcraft-mcp` tag in `bridge/Cargo.toml` must match: the
bridge sends the control methods of that FigCraft version.
