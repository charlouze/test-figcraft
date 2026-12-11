// Fetches FigCraft at FIGCRAFT_VERSION: the web build into public/figcraft/, and figcraft-cli and
// figcraft-server into tools/bin/ (release binaries on Linux x86_64, built from source elsewhere).
import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { unzipSync } from "fflate";

const version = process.env.FIGCRAFT_VERSION ?? "0.20.0";
const release = `https://github.com/storytold/figcraft/releases/download/v${version}`;
const root = join(import.meta.dirname, "..");
const bin = join(root, "tools", "bin");

async function download(name: string) {
  const res = await fetch(`${release}/${name}`);
  if (!res.ok) throw new Error(`${release}/${name}: HTTP ${res.status}`);
  return new Uint8Array(await res.arrayBuffer());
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
  execFileSync("cargo", ["install", "--locked", "--git", "https://github.com/storytold/figcraft", "--tag", `v${version}`,
    "--root", join(root, "tools"), "figcraft-cli", "figcraft-server"], { stdio: "inherit" });
}
console.log(`figcraft-cli, figcraft-server -> ${bin}`);
