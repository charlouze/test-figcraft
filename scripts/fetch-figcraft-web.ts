// Downloads the FigCraft web build (the release's static site) into public/figcraft/.
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { unzipSync } from "fflate";

const version = process.env.FIGCRAFT_VERSION ?? "0.20.0";
const url = `https://github.com/storytold/figcraft/releases/download/v${version}/figcraft-web-${version}.zip`;
const dest = join(import.meta.dirname, "..", "public", "figcraft");

const res = await fetch(url);
if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
const files = unzipSync(new Uint8Array(await res.arrayBuffer()));

rmSync(dest, { recursive: true, force: true });
const prefix = `figcraft-web-${version}/`;
for (const [name, bytes] of Object.entries(files)) {
  if (!name.startsWith(prefix) || name.endsWith("/")) continue;
  const out = join(dest, name.slice(prefix.length));
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, bytes);
}
console.log(`FigCraft web ${version} -> ${dest}`);
