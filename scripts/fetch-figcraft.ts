// Fetches FigCraft at FIGCRAFT_VERSION: the web build into public/figcraft/, and figcraft-cli and
// figcraft-server into tools/bin/ (release binaries on Linux x86_64, built from source elsewhere).
// Every download must match its SHA-256 in scripts/figcraft.sha256, kept in git: a release or a
// mirror that serves other bytes is refused. A new version needs its lines there (from the release's
// SHA256SUMS.txt) and FIGCRAFT_COMMIT, the commit its tag points at, in mise.toml.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { unzipSync } from "fflate";

const version = process.env.FIGCRAFT_VERSION ?? "0.20.0";
// FIGCRAFT_RELEASE_URL: an internal mirror of the release's files (an artifact registry), if any.
const release = process.env.FIGCRAFT_RELEASE_URL ?? `https://github.com/storytold/figcraft/releases/download/v${version}`;
const commit = process.env.FIGCRAFT_COMMIT;
const root = join(import.meta.dirname, "..");
// sha256sum's format: "<hash>  <name>" (or "<hash> *<name>").
const pinned = new Map(readFileSync(join(import.meta.dirname, "figcraft.sha256"), "utf8").trim().split("\n").map((l) => {
  const [hash, name] = l.trim().split(/\s+\*?/);
  return [name, hash] as const;
}));
const bin = join(root, "tools", "bin");

async function download(name: string) {
  const res = await fetch(`${release}/${name}`);
  if (!res.ok) throw new Error(`${release}/${name}: HTTP ${res.status}`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  const hash = createHash("sha256").update(bytes).digest("hex");
  if (!pinned.has(name)) throw new Error(`${name}: no SHA-256 in scripts/figcraft.sha256 for this version`);
  if (pinned.get(name) !== hash) throw new Error(`${name}: SHA-256 ${hash} is not the pinned ${pinned.get(name)}: refused`);
  return bytes;
}

// The web build.
const web = join(root, "public", "figcraft");
const files = unzipSync(await download(`figcraft-web-${version}.zip`));
rmSync(web, { recursive: true, force: true });
const prefix = `figcraft-web-${version}/`;
for (const [name, bytes] of Object.entries(files)) {
  if (!name.startsWith(prefix) || name.endsWith("/")) continue;
  const out = join(web, name.slice(prefix.length));
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, bytes);
}
console.log(`FigCraft web ${version} -> ${web}`);

// The CLI (the agent's headless MCP server) and the live session server.
mkdirSync(bin, { recursive: true });
if (process.platform === "linux" && process.arch === "x64") {
  const tmp = mkdtempSync(join(tmpdir(), "figcraft-"));
  for (const [archive, path] of [
    [`figcraft-${version}-linux-x86_64.tar.gz`, `figcraft-${version}-linux-x86_64/bin/figcraft-cli`],
    [`figcraft-server-${version}-linux-x86_64.tar.gz`, `figcraft-server-${version}-linux-x86_64/figcraft-server`],
  ]) {
    writeFileSync(join(tmp, archive), await download(archive));
    execFileSync("tar", ["-xzf", join(tmp, archive), "-C", tmp, path]);
    const out = join(bin, path.split("/").pop()!);
    copyFileSync(join(tmp, path), out);
    chmodSync(out, 0o755);
  }
  rmSync(tmp, { recursive: true, force: true });
} else if (!existsSync(join(bin, process.platform === "win32" ? "figcraft-cli.exe" : "figcraft-cli"))) {
  // No release binaries for this platform: build them (takes a while; needs Rust and, on Windows, MSVC).
  // From the pinned commit, not the tag: a tag can be moved.
  if (!commit) throw new Error("FIGCRAFT_COMMIT is not set (mise.toml)");
  execFileSync("cargo", ["install", "--locked", "--git", "https://github.com/storytold/figcraft", "--rev", commit,
    "--root", join(root, "tools"), "figcraft-cli", "figcraft-server"], { stdio: "inherit" });
}
console.log(`figcraft-cli, figcraft-server -> ${bin}`);
