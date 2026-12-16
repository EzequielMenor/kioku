// Empaqueta la UI (Preact + CodeMirror 6) en dist/web. Sin framework de build: solo esbuild.
import { build } from "esbuild";
import { cpSync, copyFileSync, mkdirSync, readFileSync, readdirSync, statSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const out = path.join(root, "dist", "web");
mkdirSync(out, { recursive: true });

const watch = process.argv.includes("--dev");
await build({
  entryPoints: { app: path.join(root, "web/src/app.tsx"), quick: path.join(root, "web/src/quick.tsx") },
  outdir: out,
  bundle: true,
  minify: !watch,
  sourcemap: watch ? "inline" : false,
  target: ["chrome120"],
  format: "esm",
  jsx: "automatic",
  jsxImportSource: "preact",
  legalComments: "none",
  logLevel: "info",
});
for (const f of ["index.html", "quick.html", "manifest.webmanifest"]) copyFileSync(path.join(root, "web", f), path.join(out, f));
cpSync(path.join(root, "web", "icons"), path.join(out, "icons"), { recursive: true });
// Service worker: el id del build (hash de lo que cambia entre versiones) nombra su caché de shell,
// de modo que cada despliegue estrena caché y borra la anterior al activarse.
const listing = (dir, prefix) => {
  const files = [];
  for (const entry of readdirSync(path.join(out, dir), { withFileTypes: true })) {
    const rel = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...listing(rel, `${prefix}${entry.name}/`));
    else if (entry.isFile()) files.push(`${prefix}${entry.name}`);
  }
  return files.sort();
};
const iconFiles = listing("icons", "/icons/");
const precache = ["/", "/index.html", "/app.js", "/app.css", "/manifest.webmanifest", ...iconFiles];
const buildId = createHash("sha256")
  .update([
    "app.js",
    "app.css",
    "index.html",
    ...iconFiles.map((f) => f.slice(1)),
  ].map((f) => readFileSync(path.join(out, f))).join("\0"))
  .digest("hex").slice(0, 12);
await build({
  entryPoints: { sw: path.join(root, "web/src/sw.ts") },
  outdir: out,
  bundle: true,
  minify: !watch,
  target: ["chrome120"],
  format: "iife",
  legalComments: "none",
  define: { __BUILD_ID__: JSON.stringify(buildId), __PRECACHE__: JSON.stringify(precache) },
  logLevel: "warning",
});
const size = (f) => (statSync(path.join(out, f)).size / 1024).toFixed(0) + " KB";
console.log(`dist/web listo → app.js ${size("app.js")}, quick.js ${size("quick.js")}, sw.js (build ${buildId})`);
