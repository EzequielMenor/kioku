// Tema de la portada: «Sistema» se muestra como automático y el primer clic cambia a un tema explícito visible.
export type LandingThemeChoice = "light" | "dark";

export function nextLandingTheme(theme: string, prefersDark: boolean): LandingThemeChoice {
  if (theme === "light") return "dark";
  if (theme === "dark") return "light";
  return prefersDark ? "light" : "dark";
}

export function landingThemeLabel(theme: string): string {
  if (theme === "light") return "papel (claro)";
  if (theme === "dark") return "tinta (oscuro)";
  return "automático (sistema)";
}
