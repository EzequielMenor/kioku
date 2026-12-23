// Vista de grafo: layout de fuerzas propio sobre <canvas> (sin dependencias). Pensado para cientos de nodos.
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { pinchZoom } from "./graph-math.ts";
import { placeLabels } from "./graph-labels.ts";
import { settleSim, stepSim, type SimState } from "./graph-sim.ts";
import { useApi } from "./hooks.ts";
import { extractFolders, noteFolder } from "./notes-model.ts";

interface GNode { path: string; title: string; type: string; degree: number; icon?: string }
interface GraphData { nodes: GNode[]; edges: [number, number][]; total: number; isolated: number; missing?: "note" | "not-in-graph" }
interface SimNode { n: GNode; x: number; y: number; vx: number; vy: number; r: number; pinned: boolean }

// Los colores por tipo y colección son variables del tema (--t-*, --g-*): se adaptan a modo oscuro y claro.
const TYPE_LABEL: Record<string, string> = {
  project: "Proyectos", task: "Tareas", note: "Notas", capture: "Capturas", journal: "Diario", resource: "Recursos",
};
const COLLECTION_VARS = ["--g-0", "--g-1", "--g-2", "--g-3", "--g-4", "--g-5"];

function isNodeVisible(n: GNode, hiddenTypes: Set<string>, hiddenFolders: Set<string>, showIsolated: boolean, focus?: string) {
  if (hiddenTypes.has(n.type)) return false;
  if (hiddenFolders.has(noteFolder(n.path))) return false;
  if (!showIsolated && n.degree === 0 && n.path !== focus) return false;
  return true;
}

function drawDiamond(ctx: CanvasRenderingContext2D, x: number, y: number, r: number) {
  ctx.moveTo(x, y - r);
  ctx.lineTo(x + r, y);
  ctx.lineTo(x, y + r);
  ctx.lineTo(x - r, y);
  ctx.closePath();
}

export function GraphView({ rev, go, focus }: { rev: number; go(route: string): void; focus?: string }) {
  const [depth, setDepth] = useState(2);
  const [showIsolated, setShowIsolated] = useState(false);
  const url = `/api/graph?${focus ? `focus=${encodeURIComponent(focus)}&depth=${depth}` : `max=400${showIsolated ? "&isolated=1" : ""}`}`;
  const { data, error } = useApi<GraphData>(url, rev);
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const [hiddenFolders, setHiddenFolders] = useState<Set<string>>(new Set());
  const [query, setQuery] = useState("");
  const types = useMemo(() => [...new Set((data?.nodes ?? []).map((n) => n.type))].sort(), [data]);
  const folders = useMemo(() => extractFolders(data?.nodes ?? []), [data]);
  const folderVar = useMemo(() => {
    const m = new Map<string, string>();
    folders.forEach((f, idx) => m.set(f.folder, COLLECTION_VARS[idx % COLLECTION_VARS.length]));
    return m;
  }, [folders]);
  const visibleCount = useMemo(
    () => (data?.nodes ?? []).filter((n) => isNodeVisible(n, hidden, hiddenFolders, showIsolated, focus)).length,
    [data, hidden, hiddenFolders, showIsolated, focus],
  );
  const toggleSet = (setter: typeof setHidden, key: string) =>
    setter((prev) => { const n = new Set(prev); n.has(key) ? n.delete(key) : n.add(key); return n; });

  const missing = data?.missing;
  return (
    <div class="graph-page">
      <header class="graph-bar">
        <h1>{focus ? "Grafo local" : "Grafo de conocimiento"}</h1>
        {focus && <button class="chip btn" onClick={() => go("/grafo")}>Ver todo</button>}
        {focus && !missing && (
          <span class="row" style="margin:0">
            {[1, 2, 3].map((d) => <button key={d} class={`chip btn ${depth === d ? "on" : ""}`} onClick={() => setDepth(d)}>{d} salto{d > 1 ? "s" : ""}</button>)}
          </span>
        )}
        {!missing && <input class="search" placeholder="Resaltar por título…" value={query} onInput={(e) => setQuery(e.currentTarget.value)} />}
        {!focus && (
          <label class="graph-check">
            <input type="checkbox" checked={showIsolated} onChange={(e) => setShowIsolated(e.currentTarget.checked)} />
            Incluir sueltas{data ? ` (${data.isolated})` : ""}
          </label>
        )}
        <span class="grow" />
        {data && !missing && <span class="muted small">{visibleCount} {visibleCount === 1 ? "visible" : "visibles"} · {data.total} notas de conocimiento</span>}
      </header>
      {!missing && (
        <div class="graph-types">
          <div class="chips"><span class="muted small">Tipo</span>
          {types.map((t) => (
            <button key={t} class={`chip btn ${hidden.has(t) ? "" : "on"}`}
              onClick={() => toggleSet(setHidden, t)}>
              {t === "resource" ? "◆ " : "● "}{TYPE_LABEL[t] ?? t} · {(data?.nodes ?? []).filter((n) => n.type === t && isNodeVisible(n, hidden, hiddenFolders, showIsolated, focus)).length}
            </button>
          ))}
          </div>
          {folders.length > 0 && <div class="chips"><span class="muted small">Carpeta</span>
          {folders.length > 0 && folders.map((f) => {
            const v = folderVar.get(f.folder) ?? "--g-0";
            const on = !hiddenFolders.has(f.folder);
            return (
              <button key={f.folder} class={`chip btn ${on ? "on" : ""}`} onClick={() => toggleSet(setHiddenFolders, f.folder)}>
                <span class="graph-dot" style={`background:var(${v})`} />{f.folder} · {(data?.nodes ?? []).filter((n) => noteFolder(n.path) === f.folder && isNodeVisible(n, hidden, hiddenFolders, showIsolated, focus)).length}
              </button>
            );
          })}
          </div>}
        </div>
      )}
      {error && <div class="empty">No se pudo cargar el grafo: {error}</div>}
      {missing && (
        <div class="graph-empty">
          <div class="muted">{missing === "note"
            ? <>No existe ninguna nota en <code>{focus}</code>.</>
            : <>Ese elemento no está en el grafo: solo se muestran notas y recursos que no sean filas de bases ni del diario de Kio.</>}</div>
          <button class="primary" onClick={() => go("/grafo")}>Ver el grafo completo</button>
        </div>
      )}
      {data && !missing && data.nodes.length === 0 && (
        <div class="graph-empty">
          {data.isolated > 0 && !showIsolated && !focus ? (
            <>
              <div class="muted">Aún no hay enlaces entre notas, pero tenés {data.isolated} notas de conocimiento sin enlazar.</div>
              <button class="primary" onClick={() => setShowIsolated(true)}>Mostrar {data.isolated} notas sueltas</button>
            </>
          ) : (
            <div class="empty">Aún no hay enlaces entre notas de conocimiento. Escribe <code>[[Otra nota]]</code> en una nota para tejer el grafo.</div>
          )}
        </div>
      )}
      {data && !missing && data.nodes.length > 0 && visibleCount === 0 && (
        <div class="graph-empty">
          <div class="muted">Los filtros ocultan todas las notas. Activa algún tipo o carpeta para volver a verlas.</div>
        </div>
      )}
      {data && !missing && data.nodes.length > 0 && visibleCount > 0 && (
        <Canvas data={data} hidden={hidden} hiddenFolders={hiddenFolders} folderVar={folderVar} showIsolated={showIsolated} query={query} focus={focus} go={go} />
      )}
    </div>
  );
}

function Canvas({ data, hidden, hiddenFolders, folderVar, showIsolated, query, focus, go }: {
  data: GraphData; hidden: Set<string>; hiddenFolders: Set<string>; folderVar: Map<string, string>; showIsolated: boolean; query: string; focus?: string; go(r: string): void;
}) {
  const wrap = useRef<HTMLDivElement>(null);
  const cv = useRef<HTMLCanvasElement>(null);
  const [hovered, setHovered] = useState<GNode | null>(null);
  const workerRef = useRef<Worker | null>(null);
  const st = useRef({
    nodes: [] as SimNode[], edges: data.edges, adj: [] as Set<number>[], alpha: 1, k: 1, tx: 0, ty: 0, w: 0, h: 0,
    hover: -1, raf: 0, fitted: false, touched: false, hidden, hiddenFolders, folderVar, showIsolated, query,
    still: 0, reduced: false, widths: new Map<string, number>(), gen: 0, busy: false, wake: 0,
    drag: null as null | { i: number; moved: boolean } | { pan: true; x: number; y: number; moved: boolean },
  });
  st.current.hidden = hidden;
  st.current.hiddenFolders = hiddenFolders;
  st.current.folderVar = folderVar;
  st.current.showIsolated = showIsolated;
  st.current.query = query;

  const visNode = (nd: GNode) => isNodeVisible(nd, st.current.hidden, st.current.hiddenFolders, st.current.showIsolated, focus);

  const draw = () => {
    const s = st.current, c = cv.current!, ctx = c.getContext("2d")!;
    const dpr = devicePixelRatio || 1;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, s.w, s.h);
    const styles = getComputedStyle(document.documentElement);
    const cssVar = (name: string, fallback: string) => styles.getPropertyValue(name).trim() || fallback;
    const line = cssVar("--line2", "#444"), fg = cssVar("--fg", "#eee"), muted = cssVar("--muted", "#888");
    const accent = cssVar("--accent", "#7f9bd6"), surface = cssVar("--surface", "#18181b");
    const tint: Record<string, string> = {};
    const nodeColor = (nd: GNode) => {
      const v = s.folderVar.get(noteFolder(nd.path)) ?? `--t-${nd.type}`;
      return (tint[v] ??= cssVar(v, muted));
    };
    const qTokens = s.query.trim().normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().split(/\s+/).filter(Boolean);
    const fold = (text: string) => text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
    const hv = s.hover;
    const near = hv >= 0 ? s.adj[hv] : null;
    const visible = new Uint8Array(s.nodes.length);
    let visCount = 0;
    for (let i = 0; i < s.nodes.length; i++) if (visNode(s.nodes[i].n)) { visible[i] = 1; visCount++; }
    const vis = (i: number) => visible[i] === 1;
    ctx.save();
    ctx.translate(s.tx, s.ty);
    ctx.scale(s.k, s.k);
    for (const [a, b] of s.edges) {
      if (!vis(a) || !vis(b)) continue;
      const hot = hv >= 0 && (a === hv || b === hv);
      ctx.strokeStyle = hot ? accent : line;
      ctx.lineWidth = (hot ? 1.8 : 1) / s.k;
      ctx.globalAlpha = hv >= 0 ? (hot ? 0.95 : 0.1) : 0.48;
      ctx.beginPath();
      ctx.moveTo(s.nodes[a].x, s.nodes[a].y);
      ctx.lineTo(s.nodes[b].x, s.nodes[b].y);
      ctx.stroke();
    }
    ctx.lineWidth = 1 / s.k;
    const fontFamily = cssVar("--sans", "system-ui");
    ctx.font = `${12 / s.k}px ${fontFamily}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const labels: { x: number; y: number; w: number; h: number; text: string; textColor: string; dim: boolean; priority: number }[] = [];
    for (let i = 0; i < s.nodes.length; i++) {
      if (!vis(i)) continue;
      const nd = s.nodes[i];
      const match = !qTokens.length || qTokens.every((word) => fold(nd.n.title).includes(word));
      const dim = (hv >= 0 && i !== hv && !near!.has(i)) || !match;
      const color = nodeColor(nd.n);
      const alpha = dim ? 0.16 : nd.n.degree === 0 ? 0.72 : 1;

      if (nd.n.degree >= 3 && !dim) {
        ctx.globalAlpha = alpha * 0.28;
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.5 / s.k;
        ctx.beginPath();
        if (nd.n.type === "resource") drawDiamond(ctx, nd.x, nd.y, (nd.r + 3.5 / s.k) * 1.25);
        else ctx.arc(nd.x, nd.y, nd.r + 3.5 / s.k, 0, Math.PI * 2);
        ctx.stroke();
      }

      ctx.globalAlpha = alpha;
      ctx.fillStyle = color;
      ctx.beginPath();
      if (nd.n.type === "resource") drawDiamond(ctx, nd.x, nd.y, nd.r * 1.25);
      else ctx.arc(nd.x, nd.y, nd.r, 0, Math.PI * 2);
      ctx.fill();

      if (nd.n.degree === 0) {
        ctx.setLineDash([2.5 / s.k, 2.5 / s.k]);
        ctx.strokeStyle = color;
        ctx.lineWidth = 1 / s.k;
        ctx.stroke();
        ctx.setLineDash([]);
      }
      if (nd.n.path === focus || i === hv) {
        ctx.strokeStyle = fg;
        ctx.lineWidth = 2 / s.k;
        ctx.stroke();
        ctx.lineWidth = 1 / s.k;
      }

      const showLabel = i === hv || (near && near.has(i)) || (!dim && (nd.n.degree >= 3 || s.k > 1.35 || (qTokens.length && match) || nd.n.path === focus || visCount <= 30));
      if (showLabel) {
        const rawTitle = nd.n.title.length > 26 ? nd.n.title.slice(0, 25) + "…" : nd.n.title;
        const label = nd.n.icon ? `${nd.n.icon} ${rawTitle}` : rawTitle;
        const ly = nd.y + nd.r + 12 / s.k;
        const widthKey = `${s.k}|${fontFamily}|${label}`;
        let tw = s.widths.get(widthKey);
        if (tw === undefined) {
          tw = ctx.measureText(label).width;
          if (s.widths.size > 20000) s.widths.clear();
          s.widths.set(widthKey, tw);
        }
        const padX = 4 / s.k, padY = 2.5 / s.k, lh = 13 / s.k;
        labels.push({
          x: nd.x, y: ly, w: tw + padX * 2, h: lh + padY, text: label,
          textColor: i === hv ? fg : (near && near.has(i)) || nd.n.degree >= 3 ? fg : muted,
          dim,
          priority: i === hv ? 4 : nd.n.path === focus ? 3 : (qTokens.length && match) ? 2 : nd.n.degree >= 3 ? 1 : 0,
        });
      }
    }
    // Etiquetas aparte: las que se salen del lienzo o pisan a otra ya dibujada se omiten (rejilla espacial, mismo resultado).
    const margin = 2 / s.k;
    for (const { item, box } of placeLabels(labels, s, margin)) {
      ctx.globalAlpha = item.dim ? 0.35 : 0.88;
      ctx.fillStyle = surface;
      ctx.fillRect(box.x0, box.y0, item.w, item.h);
      ctx.globalAlpha = item.dim ? 0.4 : 0.96;
      ctx.fillStyle = item.textColor;
      ctx.fillText(item.text, item.x, item.y);
    }
    ctx.restore();
  };

  const active = () => {
    const s = st.current;
    return !document.hidden && !s.reduced;
  };
  const requestFrame = () => {
    const s = st.current;
    if (!active() || s.raf) return;
    s.raf = requestAnimationFrame(frame);
  };
  /** Encuadra todo el grafo en la vista. */
  const fit = () => {
    const s = st.current, N = s.nodes.filter((n) => visNode(n.n));
    if (!N.length || !s.w) return;
    s.fitted = true;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const n of N) { x0 = Math.min(x0, n.x - n.r); x1 = Math.max(x1, n.x + n.r); y0 = Math.min(y0, n.y - n.r); y1 = Math.max(y1, n.y + n.r + 16); }
    const k = Math.min(2.2, Math.max(0.2, 0.86 * Math.min(s.w / Math.max(1, x1 - x0), s.h / Math.max(1, y1 - y0))));
    s.k = k; s.tx = s.w / 2 - ((x0 + x1) / 2) * k; s.ty = s.h / 2 - ((y0 + y1) / 2) * k;
  };
  /** Un fotograma: dibuja lo último recibido y pide el siguiente paso (al worker o, sin él, en el hilo principal). */
  const frame = () => {
    const s = st.current;
    s.raf = 0;
    if (!active()) return;
    const w = workerRef.current;
    if (!w && s.alpha > 0.015) {
      const state: SimState = { nodes: s.nodes, edges: s.edges, alpha: s.alpha, still: s.still };
      stepSim(state);
      s.alpha = state.alpha; s.still = state.still;
    }
    if (s.alpha <= 0.03 && !s.fitted && !s.touched) fit();
    draw();
    if (!active()) return;
    if (!(s.alpha > 0.015 || s.drag)) return;
    if (w && s.alpha > 0.015) {
      if (!s.busy) { s.busy = true; w.postMessage({ type: "step", gen: s.gen }); }
      return; // la respuesta del worker pide el siguiente fotograma
    }
    s.raf = requestAnimationFrame(frame);
  };
  /** Manda al worker el estado actual (cambios de datos, privacidad de movimiento o drag) y arranca un paso si toca. */
  const syncWorkerState = (alpha: number, run: "step" | "settle" = "step") => {
    const s = st.current;
    s.gen++;
    s.busy = false;
    s.wake = 0;
    s.alpha = alpha;
    const w = workerRef.current;
    if (!w) return;
    w.postMessage({
      type: "init", gen: s.gen,
      nodes: s.nodes.map((n) => ({ x: n.x, y: n.y, vx: n.vx, vy: n.vy, pinned: n.pinned })),
      edges: s.edges, alpha, still: s.still,
    });
    if (alpha > 0.015) { s.busy = true; w.postMessage({ type: run, gen: s.gen }); }
  };
  /** Con «reducir movimiento» no se anima el acomodo: se simula hasta estabilizar y se pinta una vez. */
  const settle = () => {
    const s = st.current, w = workerRef.current;
    if (w && s.nodes.length) {
      // En el worker: con miles de notas son varios segundos y la ventana no puede quedarse congelada.
      syncWorkerState(s.alpha, "settle");
      return;
    }
    if (s.nodes.length) {
      const state: SimState = { nodes: s.nodes, edges: s.edges, alpha: s.alpha, still: s.still };
      settleSim(state, 500);
      s.alpha = state.alpha; s.still = state.still;
    }
    s.alpha = 0; s.still = 0;
    if (!s.touched && !s.fitted) fit();
    draw();
  };
  const wake = (alpha = 0.3) => {
    const s = st.current;
    s.alpha = Math.max(s.alpha, alpha);
    s.still = 0;
    if (s.reduced) { draw(); return; }
    s.wake = Math.max(s.wake, alpha);
    const w = workerRef.current;
    if (w) w.postMessage({ type: "wake", gen: s.gen, alpha: s.alpha });
    if (!active()) return;
    if (!s.busy) requestFrame();
  };

  // Worker de la simulación, pausa en segundo plano y «reducir movimiento».
  useEffect(() => {
    const s = st.current;
    let worker: Worker | null = null;
    try { worker = new Worker(new URL("./graph-worker.js", import.meta.url)); } catch { worker = null; }
    workerRef.current = worker;
    if (worker) {
      worker.onmessage = (ev: MessageEvent) => {
        const msg = ev.data as { type?: string; gen?: number; alpha?: number; still?: number; buf?: ArrayBuffer };
        if (msg.type !== "state" || msg.gen !== s.gen || !msg.buf) return;
        s.busy = false;
        const data = new Float32Array(msg.buf);
        const count = Math.min(s.nodes.length, data.length >> 2);
        const dragging = s.drag && "i" in s.drag ? s.drag.i : -1;
        for (let i = 0; i < count; i++) {
          if (i === dragging) continue; // el nodo arrastrado lo manda el puntero; que el worker no lo pise con el estado anterior
          const nd = s.nodes[i];
          nd.x = data[i * 4]; nd.y = data[i * 4 + 1]; nd.vx = data[i * 4 + 2]; nd.vy = data[i * 4 + 3];
        }
        s.alpha = Math.max(msg.alpha ?? 0, s.wake);
        s.still = msg.still ?? 0;
        s.wake = 0;
        if (s.reduced) { s.alpha = 0; s.still = 0; }
        if (s.alpha <= 0.03 && !s.fitted && !s.touched) fit();
        if (s.reduced) draw();
        else if (active()) requestFrame();
      };
      worker.onerror = () => {
        if (workerRef.current === worker) workerRef.current = null;
        s.busy = false;
        try { worker?.terminate(); } catch { /* ya cerrado */ }
        if (s.reduced) settle();
        else if (active()) requestFrame();
      };
    }
    const media = matchMedia("(prefers-reduced-motion: reduce)");
    const applyReduced = () => {
      s.reduced = media.matches;
      if (s.reduced) {
        cancelAnimationFrame(s.raf); s.raf = 0;
        s.busy = false;
        s.gen++; // invalida respuestas en vuelo
        if (s.alpha > 0.015) settle();
      } else if (!document.hidden) {
        syncWorkerState(s.alpha);
        if (!s.busy) requestFrame();
      }
    };
    s.reduced = media.matches;
    media.addEventListener("change", applyReduced);
    const resume = () => {
      if (document.hidden || s.reduced) return;
      if (!s.busy) requestFrame();
    };
    const onVisibility = () => {
      if (document.hidden) { cancelAnimationFrame(s.raf); s.raf = 0; }
      else resume();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      media.removeEventListener("change", applyReduced);
      document.removeEventListener("visibilitychange", onVisibility);
      cancelAnimationFrame(s.raf); s.raf = 0;
      workerRef.current = null;
      try { worker?.terminate(); } catch { /* ya cerrado */ }
    };
  }, []);

  // (Re)construye la simulación cuando cambian los datos.
  useEffect(() => {
    const s = st.current;
    s.edges = data.edges;
    s.hover = -1;
    setHovered(null);
    const old = new Map(s.nodes.map((n) => [n.n.path, n]));
    s.nodes = data.nodes.map((n, i) => {
      const prev = old.get(n.path);
      const ang = i * 2.399963, rad = 28 * Math.sqrt(i + 1);
      const r = n.degree === 0 ? 4.5 : 4.5 + Math.sqrt(n.degree) * 2.1;
      return { n, x: prev?.x ?? Math.cos(ang) * rad, y: prev?.y ?? Math.sin(ang) * rad, vx: 0, vy: 0, r, pinned: false };
    });
    s.adj = s.nodes.map(() => new Set<number>());
    for (const [a, b] of s.edges) { s.adj[a].add(b); s.adj[b].add(a); }
    s.alpha = old.size ? 0.4 : 1;
    s.fitted = false;
    s.still = 0;
    s.wake = 0;
    s.widths.clear();
    if (s.reduced) settle();
    else { syncWorkerState(s.alpha); if (!s.busy) requestFrame(); }
    return () => { cancelAnimationFrame(s.raf); s.raf = 0; };
  }, [data]);

  useEffect(() => { draw(); }, [hidden, hiddenFolders, folderVar, showIsolated, query]);

  // Tamaño del canvas.
  useEffect(() => {
    const el = wrap.current!, c = cv.current!;
    const resize = () => {
      const s = st.current, dpr = devicePixelRatio || 1;
      const first = s.w === 0;
      s.w = el.clientWidth; s.h = el.clientHeight;
      c.width = s.w * dpr; c.height = s.h * dpr;
      if (first) { s.tx = s.w / 2; s.ty = s.h / 2; }
      if (s.reduced && !s.fitted && !s.touched && s.nodes.length) fit();
      draw();
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const toWorld = (e: PointerEvent | WheelEvent) => {
    const r = cv.current!.getBoundingClientRect(), s = st.current;
    return { x: (e.clientX - r.left - s.tx) / s.k, y: (e.clientY - r.top - s.ty) / s.k };
  };
  const hit = (e: PointerEvent) => {
    const s = st.current, p = toWorld(e);
    for (let i = s.nodes.length - 1; i >= 0; i--) {
      if (!visNode(s.nodes[i].n)) continue;
      const n = s.nodes[i], dx = n.x - p.x, dy = n.y - p.y, r = n.r + 4 / s.k;
      if (dx * dx + dy * dy <= r * r) return i;
    }
    return -1;
  };

  const open = (n: GNode) => go(n.type === "project" ? `/proyecto/${n.path}` : `/nota/${n.path}`);

  // Táctil: dos dedos hacen zoom (la rueda no existe en el móvil).
  const ptrs = useRef(new Map<number, { x: number; y: number }>());
  const pinch = useRef<number | null>(null);
  const spread = () => { const [a, b] = [...ptrs.current.values()]; return Math.hypot(a.x - b.x, a.y - b.y); };

  const down = (e: PointerEvent) => {
    const s = st.current, i = hit(e);
    s.touched = true;
    ptrs.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    if (ptrs.current.size === 2) { s.drag = null; pinch.current = spread(); return; }
    if (i >= 0) {
      s.drag = { i, moved: false };
      s.nodes[i].pinned = true;
      workerRef.current?.postMessage({ type: "pin", gen: s.gen, i, pinned: true });
    } else s.drag = { pan: true, x: e.clientX, y: e.clientY, moved: false };
    wake(0.15);
  };
  const move = (e: PointerEvent) => {
    const s = st.current, d = s.drag;
    if (ptrs.current.has(e.pointerId)) ptrs.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pinch.current !== null && ptrs.current.size === 2) {
      const [a, b] = [...ptrs.current.values()], r = cv.current!.getBoundingClientRect(), now = spread();
      const v = pinchZoom(s, pinch.current, now, { x: (a.x + b.x) / 2 - r.left, y: (a.y + b.y) / 2 - r.top });
      s.k = v.k; s.tx = v.tx; s.ty = v.ty; pinch.current = now; draw();
      return;
    }
    if (d && "pan" in d) {
      s.tx += e.clientX - d.x; s.ty += e.clientY - d.y; d.x = e.clientX; d.y = e.clientY; d.moved = true; draw();
    } else if (d) {
      const p = toWorld(e); const n = s.nodes[d.i]; n.x = p.x; n.y = p.y; d.moved = true;
      workerRef.current?.postMessage({ type: "place", gen: s.gen, i: d.i, x: p.x, y: p.y });
      wake(0.2);
    } else {
      const i = hit(e);
      if (i !== s.hover) { s.hover = i; setHovered(i >= 0 ? s.nodes[i].n : null); cv.current!.style.cursor = i >= 0 ? "pointer" : "grab"; draw(); }
    }
  };
  const up = (e: PointerEvent) => {
    const s = st.current, d = s.drag;
    ptrs.current.delete(e.pointerId);
    if (pinch.current !== null) { if (ptrs.current.size < 2) pinch.current = null; s.drag = null; return; } // el final de un pellizco no abre nodos
    s.drag = null;
    if (d && !("pan" in d)) {
      s.nodes[d.i].pinned = false;
      workerRef.current?.postMessage({ type: "pin", gen: s.gen, i: d.i, pinned: false });
      if (!d.moved) open(s.nodes[d.i].n);
      if (d.moved && s.reduced) { s.alpha = Math.max(s.alpha, 0.05); settle(); return; }
    }
    wake(0.05);
  };
  const wheel = (e: WheelEvent) => {
    e.preventDefault();
    st.current.touched = true;
    const s = st.current, p = toWorld(e), r = cv.current!.getBoundingClientRect();
    const k = Math.min(4, Math.max(0.2, s.k * Math.exp(-e.deltaY * 0.0012)));
    s.k = k;
    s.tx = e.clientX - r.left - p.x * k;
    s.ty = e.clientY - r.top - p.y * k;
    draw();
  };
  useEffect(() => {
    const c = cv.current!;
    c.addEventListener("wheel", wheel, { passive: false });
    return () => c.removeEventListener("wheel", wheel);
  }, []);

  return (
    <div class="graph-wrap" ref={wrap}>
      <canvas ref={cv} style="width:100%;height:100%;cursor:grab" onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}
        onPointerLeave={() => { if (!st.current.drag) { st.current.hover = -1; setHovered(null); draw(); } }} aria-label="Grafo de notas y enlaces" />
      {hovered && (
        <div class="graph-hud">
          <div class="graph-hud-title">{hovered.icon ? `${hovered.icon} ` : ""}{hovered.title}</div>
          <div class="muted small">{TYPE_LABEL[hovered.type] ?? hovered.type} · {noteFolder(hovered.path)} · {hovered.degree} {hovered.degree === 1 ? "enlace" : "enlaces"}</div>
        </div>
      )}
      <div class="graph-legend" aria-hidden="true">
        <span>● Nota</span>
        <span>◆ Recurso</span>
        <span>◎ Central</span>
      </div>
      <button class="mini graph-fit" onClick={() => { st.current.touched = false; fit(); draw(); }}>Encuadrar</button>
      <div class="graph-hint muted small">Arrastra para mover · rueda o pellizco para zoom · toca un nodo para abrirlo</div>
    </div>
  );
}
