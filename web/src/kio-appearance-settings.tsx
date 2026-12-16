import { useEffect, useId, useState } from "preact/hooks";
import {
  DEFAULT_KIO_APPEARANCE,
  DEFAULT_KIO_SIZE,
  isKioAppearance,
  isKioSize,
  KIO_DESIGNS,
  KIO_SIZES,
  kioSizePx,
  type KioAppearance,
  type KioSize,
} from "../../src/assistant/kio-appearance.ts";
import { lsGet, lsSet } from "./api.ts";
import { companion, KioFace, useCompanion } from "./companion.tsx";
import type { FaceState } from "./companion-face.ts";

type Options = { appearance: KioAppearance; animation: boolean; size: KioSize };
const LOCAL_CHANGE = "kioku:kio-appearance";
type PreviewKey = FaceState | "doze";
const PREVIEW_STATES: [PreviewKey, string][] = [["idle", "En reposo"], ["listening", "Al escribir"], ["thinking", "Al pensar"], ["responding", "Al responder"], ["doze", "Sin actividad"]];

function localOptions(): Options {
  const saved = lsGet("kio.appearance");
  const savedSize = lsGet("kio.size");
  return {
    appearance: isKioAppearance(saved) ? saved : DEFAULT_KIO_APPEARANCE,
    animation: lsGet("kio.animation") !== "0",
    size: isKioSize(savedSize) ? savedSize : DEFAULT_KIO_SIZE,
  };
}

export function useLocalKioAppearance() {
  const [options, setOptions] = useState(localOptions);
  useEffect(() => {
    const refresh = () => setOptions(localOptions());
    addEventListener(LOCAL_CHANGE, refresh);
    addEventListener("storage", refresh);
    return () => { removeEventListener(LOCAL_CHANGE, refresh); removeEventListener("storage", refresh); };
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

  const update = async (patch: Partial<Options>) => {
    setError("");
    if (local) {
      if (patch.appearance !== undefined) lsSet("kio.appearance", patch.appearance);
      if (patch.animation !== undefined) lsSet("kio.animation", patch.animation ? "1" : "0");
      if (patch.size !== undefined) lsSet("kio.size", patch.size);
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
    <div class="kio-customization-controls">
      <label class="kio-animate"><input type="checkbox" checked={options.animation ?? true} disabled={busy} onChange={(e) => void update({ animation: e.currentTarget.checked })} /> Animaciones de Kio</label>
      <label class="kio-size">Tamaño <select value={size} disabled={busy} onChange={(e) => void update({ size: e.currentTarget.value as KioSize })}>
        {KIO_SIZES.map((opt) => <option key={opt.id} value={opt.id}>{opt.label}</option>)}
      </select></label>
      <label class="kio-preview-state">Vista previa <select value={preview} onChange={(e) => setPreview(e.currentTarget.value as PreviewKey)}>
        {PREVIEW_STATES.map(([state, name]) => <option key={state} value={state}>{name}</option>)}
      </select></label>
    </div>
    <fieldset class="kio-designs" aria-label="Diseño de Kio" disabled={busy} style={{ "--kio-card-min": `${Math.max(136, galleryPx + 44)}px` } as Record<string, string>}>
      {(Object.keys(KIO_DESIGNS) as KioAppearance[]).map((id) => <label class="kio-design" key={id}>
        <input type="radio" name={group} value={id} checked={id === (options.appearance ?? DEFAULT_KIO_APPEARANCE)} onChange={() => void update({ appearance: id })} />
        <KioFace state={preview === "doze" ? "idle" : preview} activity={preview === "doze" ? "doze" : null} size={galleryPx} appearance={id} animation={options.animation} preview />
        <span>{KIO_DESIGNS[id].label}</span>
      </label>)}
    </fieldset>
    {error && <p class="bad-text" role="alert">{error}</p>}
  </section>;
}
