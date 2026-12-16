// Menú «⋯» de una fila o de una cabecera: lo secundario (preguntar a Kio, papelera…) queda a un clic y no repetido en cada línea.
import { useRef, useState } from "preact/hooks";
import { LineIcon, type IconName } from "./icons.tsx";
import { Popover } from "./popover.tsx";

export interface MenuItem { label: string; icon?: IconName; danger?: boolean; disabled?: boolean; run(): void }

/** `label` dice de qué es el menú a quien no ve la fila («Opciones de «Comprar pan»»). Las entradas falsas se omiten. */
export function RowMenu({ label, items }: { label: string; items: (MenuItem | false | null | undefined)[] }) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const shown = items.filter((i): i is MenuItem => !!i);
  if (!shown.length) return null;
  const pick = (item: MenuItem) => {
    setOpen(false);
    setTimeout(item.run, 0); // primero se cierra el menú y devuelve el foco al «⋯»: un diálogo que abra la acción sabrá a dónde volver
  };
  return (
    <>
      <button ref={button} type="button" class="row-more" aria-label={label} title="Más opciones" aria-haspopup="dialog" aria-expanded={open}
        onClick={(e) => { e.stopPropagation(); setOpen(!open); }}><LineIcon name="more" /></button>
      {open && (
        <Popover anchor={button.current} label={label} onClose={() => setOpen(false)}>
          <div class="pop-list row-menu">
            {shown.map((i) => (
              <button key={i.label} type="button" class={`pop-item ${i.danger ? "danger" : ""}`} disabled={i.disabled} onClick={() => pick(i)}>
                {i.icon && <LineIcon name={i.icon} />}<span>{i.label}</span>
              </button>
            ))}
          </div>
        </Popover>
      )}
    </>
  );
}
