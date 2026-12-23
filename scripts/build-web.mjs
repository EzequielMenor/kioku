// Empaqueta la UI (Preact + CodeMirror 6) en dist/web. Sin framework de build: solo esbuild.
import { build } from "esbuild";
import { cpSync, copyFileSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const out = path.join(root, "dist", "web");
// Los nombres de los fragmentos llevan hash: cada build limpia dist/web para no dejar restos de la versión anterior.
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

const watch = process.argv.includes("--dev");
// El Kio «Clásico» (bot 3D de pelo, web/src/bot-fury.ts) lleva three.js (~600 KB). Va en su propio fichero,
// dist/web/bot-fury.js, que companion-face.ts pide con `import()` la primera vez que hace falta: la app no lo
// descarga hasta entonces. Aquí el import se deja tal cual, apuntando a ese fichero.
const furSeparate = {
  name: "bot-fury-aparte",
  setup(b) { b.onResolve({ filter: /(^|\/)bot-fury\.ts$/ }, () => ({ path: "/bot-fury.js", external: true })); },
};
// `splitting` + ESM: las vistas de ruta se cargan en fragmentos con hash bajo demanda (app.js queda como núcleo).
const appBuild = await build({
  entryPoints: {
    app: path.join(root, "web/src/app.tsx"),
    quick: path.join(root, "web/src/quick.tsx"),
    // Kio flotante de la app de Mac (WKWebView transparente), ver web/src/kio-float.ts
    "kio-float": path.join(root, "web/src/kio-float.ts"),
  },
  outdir: out,
  bundle: true,
  splitting: true,
  chunkNames: "[name]-[hash]",
  minify: !watch,
  sourcemap: watch ? "inline" : false,
  target: ["chrome120"],
  format: "esm",
  jsx: "automatic",
  jsxImportSource: "preact",
  legalComments: "none",
  plugins: [furSeparate],
  metafile: true,
  logLevel: "info",
});
await build({
  entryPoints: { "bot-fury": path.join(root, "web/src/bot-fury.ts") },
  outdir: out,
  bundle: true,
  minify: !watch,
  sourcemap: watch ? "inline" : false,
  target: ["chrome120"],
  format: "esm",
  legalComments: "none",
  logLevel: "info",
});
// Simulación del grafo en un Web Worker (se pide solo al abrir el grafo; no entra en la primera carga).
await build({
  entryPoints: { "graph-worker": path.join(root, "web/src/graph-worker.ts") },
  outdir: out,
  bundle: true,
  minify: !watch,
  sourcemap: watch ? "inline" : false,
  target: ["chrome120"],
  format: "iife",
  legalComments: "none",
  logLevel: "info",
});
for (const f of ["index.html", "quick.html", "kio-float.html", "manifest.webmanifest"]) copyFileSync(path.join(root, "web", f), path.join(out, f));
cpSync(path.join(root, "web", "icons"), path.join(out, "icons"), { recursive: true });
// Service worker: el id del build (hash de lo que cambia entre versiones) nombra su caché de shell,
// de modo que cada despliegue estrena caché y borra la anterior al activarse.
const listing = (dir, prefix = "") => {
  const files = [];
  for (const entry of readdirSync(path.join(out, dir), { withFileTypes: true })) {
    const rel = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...listing(rel, `${prefix}${entry.name}/`));
    else if (entry.isFile()) files.push(`${prefix}${entry.name}`);
  }
  return files.sort();
};
const iconFiles = listing("icons", "/icons/");
// Precache solo del núcleo necesario para arrancar sin red: app.js y los fragmentos compartidos que importa de forma
// estática. Las vistas perezosas, bot-fury.js y el resto de fragmentos con hash se guardan en tiempo de ejecución
// cuando se piden por primera vez (ver web/src/sw.ts).
const staticImports = /(?:from\s*|import\s*)"\.\/([^"]+\.js)"/g;
const coreJs = new Set(["app.js"]);
for (const file of coreJs) {
  const src = readFileSync(path.join(out, file), "utf8");
  for (const m of src.matchAll(staticImports)) coreJs.add(m[1]);
}
// El analizador YAML (módulo markdown.ts) se carga bajo demanda al marcar tareas o rebasar ediciones sin conexión:
// queda fuera de la primera carga, pero su fragmento y lo que importe deben estar en el precache del primer arranque sin red.
const outputByBase = new Map(Object.entries(appBuild.metafile.outputs).map(([f, o]) => [path.basename(f), o]));
const offlineYaml = new Set();
const addOfflineYaml = (base) => {
  if (offlineYaml.has(base)) return;
  const output = outputByBase.get(base);
  if (!output) return;
  offlineYaml.add(base);
  for (const imp of output.imports) if (imp.kind === "import-statement") addOfflineYaml(path.basename(imp.path));
};
for (const [file, output] of Object.entries(appBuild.metafile.outputs)) {
  if (!file.endsWith(".js")) continue;
  // El import dinámico de markdown.ts se emite como entryPoint (a veces fachada sin inputs) y yaml cae en otro fragmento.
  if (output.entryPoint === "src/core/markdown.ts" || Object.keys(output.inputs).some((i) => i.includes("node_modules/yaml/") || i.endsWith("src/core/markdown.ts"))) addOfflineYaml(path.basename(file));
}
const offlineYamlFiles = [...offlineYaml].filter((f) => f !== "app.js" && !coreJs.has(f)).sort().map((f) => `/${f}`);
const precache = ["/", "/index.html", "/app.js", ...[...coreJs].filter((f) => f !== "app.js").sort().map((f) => `/${f}`), ...offlineYamlFiles, "/app.css", "/manifest.webmanifest", ...iconFiles];
const buildFiles = listing("").filter((f) => f !== "sw.js");
const buildId = createHash("sha256")
  .update(buildFiles.flatMap((f) => [f, readFileSync(path.join(out, f))]).join("\0"))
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
console.log(`dist/web listo → app.js ${size("app.js")}, bot-fury.js ${size("bot-fury.js")}, quick.js ${size("quick.js")}, sw.js (build ${buildId})`);
