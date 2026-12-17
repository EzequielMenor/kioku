import { useEffect, useId, useState } from "preact/hooks";
import {
  DEFAULT_FURY_COLOR,
  DEFAULT_FURY_SHAPE,
  DEFAULT_KIO_APPEARANCE,
  DEFAULT_KIO_SIZE,
  FURY_COLOR_LABELS,
  FURY_COLORS,
  FURY_SHAPE_LABELS,
  FURY_SHAPES,
  isFuryColor,
  isFuryShape,
  isKioAppearance,
  isKioSize,
  KIO_DESIGNS,
  KIO_SIZES,
  kioSizePx,
  type FuryShape,
  type KioAppearance,
  type KioSize,
} from "../../src/assistant/kio-appearance.ts";
import { api, lsGet, lsSet } from "./api.ts";
import { companion, furOf, KioFace, useCompanion } from "./companion.tsx";
import { furSupported, type FaceState } from "./companion-face.ts";

type Options = { appearance: KioAppearance; animation: boolean; size: KioSize; furShape?: FuryShape; furColor?: string };
const LOCAL_CHANGE = "kioku:kio-appearance";
type PreviewKey = FaceState | "doze";
const PREVIEW_STATES: [PreviewKey, string][] = [["idle", "En reposo"], ["listening", "Al escribir"], ["thinking", "Al pensar"], ["responding", "Al responder"], ["doze", "Sin actividad"]];

const DESKTOP_LOOK = "kio.desktopLook";

/** Lo último que el escritorio dijo de cómo dibujar a Kio (se guarda para verlo también sin conexión). */
function desktopLook(): Options | null {
  try {
    const d = JSON.parse(lsGet(DESKTOP_LOOK) ?? "null") as Partial<Options> | null;
    if (!d || !isKioAppearance(d.appearance)) return null;
    return {
      appearance: d.appearance,
      animation: d.animation !== false,
      size: isKioSize(d.size) ? d.size : DEFAULT_KIO_SIZE,
      furShape: isFuryShape(d.furShape) ? d.furShape : DEFAULT_FURY_SHAPE,
      furColor: isFuryColor(d.furColor) ? d.furColor.toUpperCase() : DEFAULT_FURY_COLOR,
    };
  } catch { return null; }
}

/** El móvil y la demo muestran por defecto el Kio que se eligió en el escritorio; con el interruptor apagado, el suyo. */
const followsDesktop = () => lsGet("kio.followDesktop") !== "0";

async function refreshDesktopLook(): Promise<void> {
  try {
    const look = await api<Options>("GET", "/api/kio-look");
    const text = JSON.stringify(look);
    if (text === lsGet(DESKTOP_LOOK)) return;
    lsSet(DESKTOP_LOOK, text);
    dispatchEvent(new Event(LOCAL_CHANGE));
  } catch { /* sin conexión o sin escritorio (demo): se queda con lo último que supo */ }
}

function localOptions(): Options {
  if (followsDesktop()) { const d = desktopLook(); if (d) return d; }
  const saved = lsGet("kio.appearance");
  const savedSize = lsGet("kio.size");
  return {
    appearance: isKioAppearance(saved) ? saved : DEFAULT_KIO_APPEARANCE,
    animation: lsGet("kio.animation") !== "0",
    size: isKioSize(savedSize) ? savedSize : DEFAULT_KIO_SIZE,
    furShape: isFuryShape(lsGet("kio.furShape")) ? lsGet("kio.furShape") as FuryShape : DEFAULT_FURY_SHAPE,
    furColor: isFuryColor(lsGet("kio.furColor")) ? lsGet("kio.furColor")!.toUpperCase() : DEFAULT_FURY_COLOR,
  };
}

export function useLocalKioAppearance() {
  const [options, setOptions] = useState(localOptions);
  useEffect(() => {
    const refresh = () => setOptions(localOptions());
    const poll = () => { if (!document.hidden) void refreshDesktopLook(); };
    addEventListener(LOCAL_CHANGE, refresh);
    addEventListener("storage", refresh);
    document.addEventListener("visibilitychange", poll);
    poll();
    return () => { removeEventListener(LOCAL_CHANGE, refresh); removeEventListener("storage", refresh); document.removeEventListener("visibilitychange", poll); };
  }, []);
  return options;
}

export function KioAppearanceSettings({ local }: { local: boolean }) {
  const group = useId();
  const shared = useCompanion(!local);
  const own = useLocalKioAppearance();
  const options = local ? own : shared.companion;
  const size: KioSize = isKioSize(options.size) ? options.size : DEFAULT_KIO_SIZE;
  const galleryPx = kioSizePx(size).gallery;
  const [preview, setPreview] = useState<PreviewKey>("idle");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // Formas y colores del Clásico: solo con el bot 3D (WebGL por GPU); sin él todas las formas serían el PNG de la esfera.
  const [fur3d, setFur3d] = useState<boolean | null>(null);
  useEffect(() => { void furSupported().then(setFur3d); }, []);
  const furShape: FuryShape = isFuryShape(options.furShape) ? options.furShape : DEFAULT_FURY_SHAPE;
  const furColor = isFuryColor(options.furColor) ? options.furColor.toUpperCase() : DEFAULT_FURY_COLOR;

  const following = local && followsDesktop() && desktopLook() !== null;
  const update = async (patch: Partial<Options>) => {
    setError("");
    if (local) {
      if (patch.appearance !== undefined) lsSet("kio.appearance", patch.appearance);
      if (patch.animation !== undefined) lsSet("kio.animation", patch.animation ? "1" : "0");
      if (patch.size !== undefined) lsSet("kio.size", patch.size);
      if (patch.furShape !== undefined) lsSet("kio.furShape", patch.furShape);
      if (patch.furColor !== undefined) lsSet("kio.furColor", patch.furColor);
      dispatchEvent(new Event(LOCAL_CHANGE));
      return;
    }
    setBusy(true);
    try { await companion.setAppearance(patch); }
    catch (e) { setError(e instanceof Error ? e.message : "No se pudo guardar la apariencia."); }
    finally { setBusy(false); }
  };

  return <section class="card kio-customization" aria-labelledby={`${group}-title`}>
    <h2 id={`${group}-title`}>Apariencia de Kio</h2>
    {local && desktopLook() !== null && <label class="kio-animate kio-follow"><input type="checkbox" checked={following} onChange={(e) => { lsSet("kio.followDesktop", e.currentTarget.checked ? "1" : "0"); dispatchEvent(new Event(LOCAL_CHANGE)); }} /> Usar el Kio que elegí en el escritorio</label>}
    <div class="kio-customization-controls">
      <label class="kio-animate"><input type="checkbox" checked={options.animation ?? true} disabled={busy || following} onChange={(e) => void update({ animation: e.currentTarget.checked })} /> Animaciones de Kio</label>
      <label class="kio-size">Tamaño <select value={size} disabled={busy || following} onChange={(e) => void update({ size: e.currentTarget.value as KioSize })}>
        {KIO_SIZES.map((opt) => <option key={opt.id} value={opt.id}>{opt.label}</option>)}
      </select></label>
      <label class="kio-preview-state">Vista previa <select value={preview} onChange={(e) => setPreview(e.currentTarget.value as PreviewKey)}>
        {PREVIEW_STATES.map(([state, name]) => <option key={state} value={state}>{name}</option>)}
      </select></label>
    </div>
    <fieldset class="kio-designs" aria-label="Diseño de Kio" disabled={busy || following} style={{ "--kio-card-min": `${Math.max(136, galleryPx + 44)}px` } as Record<string, string>}>
      {(Object.keys(KIO_DESIGNS) as KioAppearance[]).map((id) => <label class="kio-design" key={id}>
        <input type="radio" name={group} value={id} checked={id === (options.appearance ?? DEFAULT_KIO_APPEARANCE)} onChange={() => void update({ appearance: id })} />
        <KioFace state={preview === "doze" ? "idle" : preview} activity={preview === "doze" ? "doze" : null} size={galleryPx} appearance={id} animation={options.animation} fur={furOf(options)} preview />
        <span>{KIO_DESIGNS[id].label}</span>
      </label>)}
    </fieldset>
    {options.appearance === "classic" && <section class="kio-fur" aria-labelledby={`${group}-fur`}>
      <h3 id={`${group}-fur`}>Forma y color del Clásico</h3>
      {fur3d === false
        ? <p class="muted small">Las formas y los colores necesitan el bot 3D, que usa la aceleración por GPU (WebGL). Este navegador no la tiene o está desactivada, así que se ve la esfera azul de siempre.</p>
        : <>
          <fieldset class="kio-designs kio-fur-shapes" aria-label="Forma del Clásico" disabled={busy || following} style={{ "--kio-card-min": `${Math.max(112, galleryPx + 16)}px` } as Record<string, string>}>
            {FURY_SHAPES.map((shape) => <label class="kio-shape" key={shape}>
              <input type="radio" name={`${group}-shape`} value={shape} checked={shape === furShape} onChange={() => void update({ furShape: shape })} />
              <KioFace state={preview === "doze" ? "idle" : preview} activity={preview === "doze" ? "doze" : null} size={galleryPx} appearance="classic" animation={options.animation} fur={{ shape, color: furColor }} preview />
              <span>{FURY_SHAPE_LABELS[shape]}</span>
            </label>)}
          </fieldset>
          <fieldset class="kio-fur-colors" aria-label="Color del Clásico" disabled={busy || following}>
            {FURY_COLORS.map((color) => <label class="kio-swatch" key={color} title={FURY_COLOR_LABELS[color]}>
              <input type="radio" name={`${group}-color`} value={color} checked={color === furColor} onChange={() => void update({ furColor: color })} />
              <i style={{ background: color }} /><span>{FURY_COLOR_LABELS[color]}</span>
            </label>)}
            <label class="kio-swatch kio-swatch-custom" title="Otro color">
              <input type="color" value={furColor.toLowerCase()} aria-label="Otro color" onChange={(e) => void update({ furColor: e.currentTarget.value.toUpperCase() })} />
              <i class={FURY_COLORS.includes(furColor as typeof FURY_COLORS[number]) ? "" : "on"} style={{ background: FURY_COLORS.includes(furColor as typeof FURY_COLORS[number]) ? undefined : furColor }} /><span>Otro…</span>
            </label>
          </fieldset>
          <p class="muted small">Los ojos son los del bot: van pintados en el pelo y cada forma coloca los suyos, así que no se eligen aparte.</p>
        </>}
    </section>}
    {error && <p class="bad-text" role="alert">{error}</p>}
  </section>;
}
