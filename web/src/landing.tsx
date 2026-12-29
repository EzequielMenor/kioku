// Portada: cabecera con el grafo vivo de notas y una conversación con Kio que explica e instala Kioku solo con botones.
import { useEffect, useMemo, useReducer, useRef, useState } from "preact/hooks";
import { SEAL_PATH } from "./seal.ts";
import { KioFace } from "./companion.tsx";
import { landingThemeLabel, nextLandingTheme } from "./landing-theme.ts";
import { GITHUB_RELEASES_URL, STACKD_BOT_FURY_URL, TESTFLIGHT_URL, WAITLIST_URL, publicTestFlightUrl, publicWaitlistUrl } from "./landing-links.ts";
import { WaitlistLink } from "./waitlist-link.tsx";
import {
  INITIAL_CHAT,
  buildLandingChat,
  chatStep,
  type ChatAction,
  type ChatDevice,
  type ChatMessage,
  type ChatNodeId,
  type ChatScript,
  type ChatState,
} from "./landing-chat.ts";
import "./landing.css";

const KIO_IMAGE = "/icons/kio/classic.png";
const WORDS = ["Captura.", "Conecta.", "Recuerda."];

const Seal = () => (
  <svg class="seal" viewBox="12 12 76 76" aria-hidden="true">
    <rect x="12" y="12" width="76" height="76" rx="9" />
    <path d={SEAL_PATH} />
  </svg>
);

function useReducedMotion(): boolean {
  const query = typeof matchMedia === "function" ? matchMedia("(prefers-reduced-motion: reduce)") : null;
  const [reduced, setReduced] = useState(query?.matches ?? false);
  useEffect(() => {
    if (!query) return;
    const update = () => setReduced(query.matches);
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  return reduced;
}

export function DemoBar({ onReset, onLanding, onExit }: { onReset(): void; onLanding(): void; onExit?(): void }) {
  return (
    <div class="demobar" role="region" aria-label="Modo demostración">
      <span class="demobar-badge">Modo demo</span>
      <span class="demobar-text">Estás probando Kioku en vivo con datos de ejemplo guardados solo en tu navegador.</span>
      <div class="demobar-actions">
        {onExit && <button type="button" class="mini" onClick={onExit}>Salir de la demo</button>}
        <button type="button" class="mini" onClick={onReset}>Restaurar datos de prueba</button>
        <button type="button" class="mini accent-btn" onClick={onLanding}>Cómo instalar →</button>
      </div>
    </div>
  );
}

// ── Grafo de fondo: nodos de colores que se acercan al puntero y se dispersan al tocar a Kio ──

interface GraphNode { x: number; y: number; vx: number; vy: number; r: number; color: number }
const NODE_COLORS = ["--t-project", "--t-task", "--t-note", "--t-journal", "--t-resource"];

function GraphBackdrop({ theme, reduced, burst }: { theme: string; reduced: boolean; burst: number }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const nodes = useRef<GraphNode[]>([]);
  const pointer = useRef({ x: -1e4, y: -1e4 });
  const palette = useRef<{ nodes: string[]; line: string }>({ nodes: [], line: "" });
  const redraw = useRef<() => void>(() => {});

  // colores del tema actual (también cuando «Sistema» cambia de claro a oscuro)
  useEffect(() => {
    const read = () => {
      const css = getComputedStyle(document.documentElement);
      palette.current = { nodes: NODE_COLORS.map((v) => css.getPropertyValue(v).trim() || "#7f9bd6"), line: css.getPropertyValue("--accent").trim() || "#7f9bd6" };
      redraw.current();
    };
    read();
    const scheme = matchMedia("(prefers-color-scheme: dark)");
    scheme.addEventListener("change", read);
    return () => scheme.removeEventListener("change", read);
  }, [theme]);

  useEffect(() => {
    const el = canvas.current;
    const ctx = el?.getContext("2d");
    if (!el || !ctx) return;
    const host = el.parentElement!;
    let w = 0, h = 0, frame = 0, visible = true;

    const seed = () => {
      const count = Math.round(Math.min(56, Math.max(22, (w * h) / 14000)));
      nodes.current = Array.from({ length: count }, (_, i) => ({
        x: Math.random() * w, y: Math.random() * h,
        vx: (Math.random() - 0.5) * 0.4, vy: (Math.random() - 0.5) * 0.4,
        r: 2 + Math.random() * 3, color: i % NODE_COLORS.length,
      }));
    };
    const draw = () => {
      ctx.clearRect(0, 0, w, h);
      const list = nodes.current, reach = 100;
      ctx.strokeStyle = palette.current.line;
      ctx.lineWidth = 1;
      for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
        const a = list[i], b = list[j], d = Math.hypot(a.x - b.x, a.y - b.y);
        if (d >= reach) continue;
        ctx.globalAlpha = (1 - d / reach) * 0.35;
        ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
      }
      const { x: px, y: py } = pointer.current;
      for (const n of list) {
        const near = Math.hypot(px - n.x, py - n.y) < 130;
        ctx.globalAlpha = near ? 1 : 0.75;
        ctx.fillStyle = palette.current.nodes[n.color] ?? palette.current.line;
        ctx.beginPath(); ctx.arc(n.x, n.y, near ? n.r + 1.5 : n.r, 0, Math.PI * 2); ctx.fill();
      }
      ctx.globalAlpha = 1;
    };
    const step = () => {
      const { x: px, y: py } = pointer.current;
      for (const n of nodes.current) {
        const dx = px - n.x, dy = py - n.y, d = Math.hypot(dx, dy);
        if (d < 130 && d > 1) { n.vx += (dx / d) * 0.03; n.vy += (dy / d) * 0.03; }
        n.vx *= 0.99; n.vy *= 0.99;
        if (Math.hypot(n.vx, n.vy) < 0.12) { n.vx += (Math.random() - 0.5) * 0.05; n.vy += (Math.random() - 0.5) * 0.05; }
        n.x += n.vx; n.y += n.vy;
        if (n.x < 0 || n.x > w) { n.vx *= -1; n.x = Math.min(w, Math.max(0, n.x)); }
        if (n.y < 0 || n.y > h) { n.vy *= -1; n.y = Math.min(h, Math.max(0, n.y)); }
      }
    };
    const loop = () => {
      frame = 0;
      if (!visible || reduced) return;
      step(); draw();
      frame = requestAnimationFrame(loop);
    };
    const start = () => { if (!frame && visible && !reduced) frame = requestAnimationFrame(loop); };
    const resize = () => {
      const ratio = Math.min(devicePixelRatio || 1, 2);
      w = host.clientWidth; h = host.clientHeight;
      el.width = Math.round(w * ratio); el.height = Math.round(h * ratio);
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      if (!nodes.current.length) seed();
      draw();
    };
    redraw.current = draw;
    resize();
    const sizes = new ResizeObserver(resize);
    sizes.observe(host);
    const seen = new IntersectionObserver(([e]) => { visible = e.isIntersecting; start(); });
    seen.observe(host);
    const move = (e: PointerEvent) => { const r = el.getBoundingClientRect(); pointer.current = { x: e.clientX - r.left, y: e.clientY - r.top }; };
    const leave = () => { pointer.current = { x: -1e4, y: -1e4 }; };
    if (!reduced) { host.addEventListener("pointermove", move); host.addEventListener("pointerleave", leave); }
    start();
    return () => {
      cancelAnimationFrame(frame); sizes.disconnect(); seen.disconnect();
      host.removeEventListener("pointermove", move); host.removeEventListener("pointerleave", leave);
      redraw.current = () => {};
    };
  }, [reduced]);

  useEffect(() => {
    if (!burst || reduced) return;
    for (const n of nodes.current) { const a = Math.random() * Math.PI * 2; n.vx += Math.cos(a) * 3; n.vy += Math.sin(a) * 3; }
  }, [burst]);

  return <canvas ref={canvas} class="lp-graph" aria-hidden="true" />;
}

// ── Conversación con Kio ──

export type ChatRequest = { to: ChatNodeId; label: string; n: number } | null;

const DeviceIcon = ({ device }: { device: ChatDevice }) => (
  <span class={`lp-device-ic ${device}`} aria-hidden="true">{device === "linux" ? "$_" : null}</span>
);

function KioMessage({ msg, onStartDemo }: { msg: ChatMessage; onStartDemo(route?: string): void }) {
  const link = msg.link;
  return (
    <div class="lp-msg lp-from-kio">
      <p>{msg.text}</p>
      {msg.steps && <ol>{msg.steps.map((s) => <li key={s}>{s}</li>)}</ol>}
      {msg.note && <p class="lp-note">{msg.note}</p>}
      {link?.kind === "url" && (
        <a class={`lp-link${link.primary ? " primary" : ""}`} href={link.href} target="_blank" rel="noopener noreferrer">{link.label} ↗</a>
      )}
      {link?.kind === "demo" && (
        <button type="button" class="lp-link primary" onClick={() => onStartDemo("/hoy")}>{link.label} →</button>
      )}
    </div>
  );
}

function KioChat({ script, reduced, request, onStartDemo }: { script: ChatScript; reduced: boolean; request: ChatRequest; onStartDemo(route?: string): void }) {
  const [{ entries, queue, node, started }, dispatch] = useReducer((s: ChatState, a: ChatAction) => chatStep(script, s, a), INITIAL_CHAT);
  const section = useRef<HTMLElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const tail = useRef<HTMLDivElement>(null);
  const go = (to: ChatNodeId, label: string) => dispatch({ type: "reply", to, label });

  // empieza a hablar cuando la conversación aparece en pantalla
  useEffect(() => {
    if (started || !section.current) return;
    const seen = new IntersectionObserver(([e]) => { if (e.isIntersecting) dispatch({ type: "start" }); }, { threshold: 0.35 });
    seen.observe(section.current);
    return () => seen.disconnect();
  }, [started]);

  // desde la cabecera: «Instalar gratis» salta directo a elegir dispositivo
  useEffect(() => {
    if (request) dispatch({ type: "jump", to: request.to, label: request.label });
  }, [request?.n]);

  // Kio «escribe» cada mensaje con una pausa proporcional a su largo
  useEffect(() => {
    if (!queue.length) return;
    const [msg] = queue;
    const length = [msg.text, ...(msg.steps ?? [])].join(" ").length;
    const t = window.setTimeout(() => dispatch({ type: "reveal" }), reduced ? 0 : 420 + Math.min(length * 6, 700));
    return () => window.clearTimeout(t);
  }, [queue, reduced]);

  useEffect(() => {
    // La conversación crece y la página es la que se desplaza; solo se acompaña si lo nuevo queda bajo la pantalla.
    if (!started) return;
    tail.current?.scrollIntoView({ behavior: reduced ? "auto" : "smooth", block: "nearest" });
  }, [entries.length, queue.length]);

  const typing = queue.length > 0;
  const replies = typing || !started ? [] : script[node].replies;
  const devices = replies.filter((r) => r.device);
  const pills = replies.filter((r) => !r.device);

  return (
    <section id="kio" class="lp-chat" ref={section} aria-labelledby="lp-chat-title">
      <header class="lp-chat-head">
        <img src={KIO_IMAGE} alt="" class="lp-chat-avatar" />
        <div>
          <h2 id="lp-chat-title">Pregúntale a Kio</h2>
          <span class="lp-online">{typing ? "escribiendo…" : "en línea"}</span>
        </div>
        {entries.length > 2 && <button type="button" class="lp-restart" onClick={() => dispatch({ type: "restart" })}>↺ Empezar de nuevo</button>}
      </header>
      <div class="lp-log" ref={log} role="log" aria-live="polite" aria-label="Conversación con Kio">
        {entries.map((e) => e.who === "kio"
          ? <KioMessage key={e.id} msg={e.msg} onStartDemo={onStartDemo} />
          : <div key={e.id} class="lp-msg lp-from-me">{e.text}</div>)}
        {typing && <div class="lp-msg lp-from-kio lp-typing" aria-hidden="true"><i /><i /><i /></div>}
      </div>
      <div class="lp-replies" aria-label="Respuestas" ref={tail}>
        {devices.length > 0 && (
          <div class="lp-devices">
            {devices.map((r, i) => (
              <button key={r.to} type="button" class="lp-device" style={{ animationDelay: `${i * 70}ms` }} onClick={() => go(r.to, r.label)}>
                <DeviceIcon device={r.device!} />
                <strong>{r.label}</strong>
                {r.hint && <small>{r.hint}</small>}
              </button>
            ))}
          </div>
        )}
        {pills.map((r, i) => (
          <button key={r.label} type="button" class="lp-pill" style={{ animationDelay: `${i * 70}ms` }} onClick={() => go(r.to, r.label)}>{r.label}</button>
        ))}
      </div>
    </section>
  );
}

// ── Portada ──

export function LandingView({ theme, setTheme, onStartDemo }: { theme: string; setTheme(t: string): void; onStartDemo(route?: string): void }) {
  const reduced = useReducedMotion();
  const waitlistUrl = publicWaitlistUrl(WAITLIST_URL);
  const script = useMemo(() => buildLandingChat(publicTestFlightUrl(TESTFLIGHT_URL), waitlistUrl), []);
  const [word, setWord] = useState(0);
  const [burst, setBurst] = useState(0);
  const [request, setRequest] = useState<ChatRequest>(null);

  useEffect(() => {
    if (reduced) return;
    const t = window.setInterval(() => setWord((w) => (w + 1) % WORDS.length), 2200);
    return () => window.clearInterval(t);
  }, [reduced]);

  // Kio te acompaña: cuando el de la cabecera y la conversación quedan fuera de pantalla, aparece uno pequeño abajo a la derecha.
  const [follow, setFollow] = useState(false);
  useEffect(() => {
    const hero = document.querySelector(".lp-kio");
    const chat = document.getElementById("kio");
    if (!hero || !chat || typeof IntersectionObserver === "undefined") return;
    const seen = new Set<Element>();
    const io = new IntersectionObserver((entries) => {
      for (const e of entries) (e.isIntersecting ? seen.add(e.target) : seen.delete(e.target));
      setFollow(seen.size === 0);
    });
    io.observe(hero); io.observe(chat);
    return () => io.disconnect();
  }, []);

  const toChat = () => document.getElementById("kio")?.scrollIntoView({ behavior: reduced ? "auto" : "smooth", block: "start" });
  const install = () => { toChat(); setRequest((r) => ({ to: "install", label: "Quiero instalarlo", n: (r?.n ?? 0) + 1 })); };

  return (
    <div class="landing">
      <header class="landing-nav">
        <div class="landing-nav-inner">
          <a href="#/inicio" class="brand landing-brand" onClick={(e) => {
            // Ya estás en el inicio: el enlace no cambia nada, así que subimos arriba.
            if (location.hash.startsWith("#/inicio")) { e.preventDefault(); scrollTo({ top: 0, behavior: reduced ? "auto" : "smooth" }); }
          }}><Seal />Kioku</a>
          <div class="landing-cta-group">
            <button
              type="button"
              class="lp-theme"
              onClick={() => setTheme(nextLandingTheme(theme, matchMedia("(prefers-color-scheme: dark)").matches))}
              aria-label={`Cambiar tema visual (ahora: ${landingThemeLabel(theme)})`}
              title={`Tema: ${landingThemeLabel(theme)}`}
            >
              ◐
            </button>
            <button type="button" class="lp-btn primary lp-nav-cta" onClick={() => onStartDemo("/hoy")}>Probar Kioku</button>
          </div>
        </div>
      </header>

      <main class="lp-main">
        <section class="lp-hero">
          <GraphBackdrop theme={theme} reduced={reduced} burst={burst} />
          <div class="lp-hero-inner">
            <button type="button" class="lp-kio" onClick={() => setBurst((b) => b + 1)} aria-label="Kio">
              <KioFace state="idle" size={112} watches animation={!reduced} />
            </button>
            <h1>
              <span class="lp-sr">Captura, conecta y recuerda.</span>
              {reduced
                ? <span aria-hidden="true">{WORDS.join(" ")}</span>
                : <span aria-hidden="true" class="lp-word" key={word}>{WORDS[word]}</span>}
            </h1>
            <p class="lp-lead">Apunta lo que tienes en la cabeza. Encuéntralo luego, en archivos que son tuyos.</p>
            <div class="lp-actions">
              <button type="button" class="lp-btn primary" onClick={install}>Instalar gratis</button>
              <button type="button" class="lp-btn" onClick={() => onStartDemo("/hoy")}>Probar Kioku</button>
              <WaitlistLink url={waitlistUrl} />
            </div>
            <button type="button" class="lp-down" onClick={toChat}>¿Dudas? Pregúntale a Kio ↓</button>
          </div>
        </section>

        <KioChat script={script} reduced={reduced} request={request} onStartDemo={onStartDemo} />
      </main>

      <button type="button" class={`lp-follow${follow ? " on" : ""}`} onClick={toChat} aria-label="Hablar con Kio" tabIndex={follow ? 0 : -1} aria-hidden={!follow}>
        <span class="lp-follow-tip">¿Dudas?</span>
        <img src={KIO_IMAGE} alt="" />
      </button>

      <footer class="landing-footer">
        <div class="landing-nav-inner">
          <span class="muted small">
            <strong>Kioku (記)</strong> · Gratis y de código abierto (MIT) · Diseño de Kio:{" "}
            <a class="link" href={STACKD_BOT_FURY_URL} target="_blank" rel="noopener noreferrer">Bot Fury de StackD ↗</a>
          </span>
          <div class="row" style="margin:0">
            <a class="link small" href={GITHUB_RELEASES_URL} target="_blank" rel="noopener noreferrer">Descargas en GitHub ↗</a>
            <span class="muted">·</span>
            <button type="button" class="link small" onClick={() => onStartDemo("/hoy")}>Abrir la demo</button>
          </div>
        </div>
      </footer>
    </div>
  );
}
