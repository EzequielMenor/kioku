// Nombre de la tecla modificadora tal como la ve el usuario: ⌘ en Mac/iPhone/iPad, Ctrl en el resto.
const platform = typeof navigator === "undefined" ? "" : navigator.platform || navigator.userAgent;
export const MOD = /Mac|iPhone|iPad/.test(platform) ? "⌘" : "Ctrl";
