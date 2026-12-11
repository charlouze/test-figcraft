# figcraft-plus

A chat page beside [FigCraft](https://github.com/storytold/figcraft) web: a Claude agent designs in
FigCraft while you talk with it. FigCraft is used as released, not forked.

```
agent: Claude Agent SDK ──stdio MCP──► figcraft-cli mcp --headless ──edit link──►    figcraft-server
page: chat + FigCraft web (<iframe /figcraft/?control>) ─────comment link──►  (live)
```

Each page gets its own session: a copy of `templates/blank.figcraft` on figcraft-server, and an agent
that edits it. The page joins with a comment link: people look and comment, and the server refuses
any other change.

## Run

```sh
mise install
mise run setup   # npm install, FigCraft web build, figcraft-cli and figcraft-server
mise run dev     # http://127.0.0.1:8790
```

On Linux x86_64 `setup` takes the release binaries. Elsewhere it builds figcraft-cli and
figcraft-server from source (Rust; MSVC on Windows), which takes a while.
`FIGCRAFT_TEMPLATE` names another starting file. `FIGCRAFT_DESIGN_SYSTEM` names a folder of `.figcraft`
library files (components, icons, layouts…, each published with `library.publish` and saved): the
agent may read it, enables each file as a library when a session starts, and builds with them.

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

`FIGCRAFT_VERSION` in `mise.toml` is the FigCraft release of the web build, the CLI and the server,
so all three stay the same version.
