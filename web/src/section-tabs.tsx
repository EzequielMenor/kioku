/** Subpantallas de una sección (Notas · Sin organizar · Grafo…): una fila discreta encima de la página. */
export function SectionTabs({ tabs, active, label = "Secciones" }: { tabs: [string, string][]; active: string; label?: string }) {
  return (
    <nav class="section-tabs" aria-label={label}>
      {tabs.map(([route, label]) => <a key={route} href={`#${route}`} class={route === active ? "on" : ""} aria-current={route === active ? "page" : undefined}>{label}</a>)}
    </nav>
  );
}
