import { useEffect, useId, useState } from "preact/hooks";
import { DEFAULT_KIO_APPEARANCE, isKioAppearance, KIO_DESIGNS, type KioAppearance } from "../../src/assistant/kio-appearance.ts";
import { lsGet, lsSet } from "./api.ts";
import { companion, KioFace, useCompanion } from "./companion.tsx";
import type { FaceState } from "./companion-face.ts";

type Options = { appearance: KioAppearance; animation: boolean };
const LOCAL_CHANGE = "kioku:kio-appearance";
type PreviewKey = FaceState | "doze";
const PREVIEW_STATES: [PreviewKey, string][] = [["idle", "En reposo"], ["listening", "Al escribir"], ["thinking", "Al pensar"], ["responding", "Al responder"], ["doze", "Sin actividad"]];

function localOptions(): Options {
  const saved = lsGet("kio.appearance");
  return { appearance: isKioAppearance(saved) ? saved : DEFAULT_KIO_APPEARANCE, animation: lsGet("kio.animation") !== "0" };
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
  const [preview, setPreview] = useState<PreviewKey>("idle");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const update = async (patch: Partial<Options>) => {
    setError("");
    if (local) {
      if (patch.appearance !== undefined) lsSet("kio.appearance", patch.appearance);
      if (patch.animation !== undefined) lsSet("kio.animation", patch.animation ? "1" : "0");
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
      <label class="kio-preview-state">Vista previa <select value={preview} onChange={(e) => setPreview(e.currentTarget.value as PreviewKey)}>
        {PREVIEW_STATES.map(([state, name]) => <option key={state} value={state}>{name}</option>)}
      </select></label>
    </div>
    <fieldset class="kio-designs" aria-label="Diseño de Kio" disabled={busy}>
      {(Object.keys(KIO_DESIGNS) as KioAppearance[]).map((id) => <label class="kio-design" key={id}>
        <input type="radio" name={group} value={id} checked={id === (options.appearance ?? DEFAULT_KIO_APPEARANCE)} onChange={() => void update({ appearance: id })} />
        <KioFace state={preview === "doze" ? "idle" : preview} activity={preview === "doze" ? "doze" : null} size={76} appearance={id} animation={options.animation} preview />
        <span>{KIO_DESIGNS[id].label}</span>
      </label>)}
    </fieldset>
    {error && <p class="bad-text" role="alert">{error}</p>}
  </section>;
}
