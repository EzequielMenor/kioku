// Botón de la lista de espera de la beta. Sin URL pública válida no se dibuja nada.
export function WaitlistLink({ url }: { url: string | null }) {
  if (!url) return null;
  return (
    <a
      class="lp-btn"
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      aria-label="Apuntarme a la beta (se abre en otra pestaña)"
    >
      Apuntarme a la beta
    </a>
  );
}
