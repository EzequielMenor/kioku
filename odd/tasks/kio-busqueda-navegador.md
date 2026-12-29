# Búsqueda de Kio con el navegador del Mac

- **Objetivo:** que Kio no se quede sin búsquedas en internet (comentario de TestFlight del 2026-12-29: «tiene límite de búsqueda»).
- **Causa:** los servicios sin cuenta dan un cupo muy pequeño por conexión; cada mensaje gasta entre 1 y 7 búsquedas.
- **Versión objetivo:** escritorio `0.16.0`. iOS no cambia.

## Cómo funciona
1. La app del Mac deja una petición larga abierta en `POST /api/desktop/search` (credencial del compañero). El servidor le da la búsqueda y recibe el resultado en la petición siguiente (`src/assistant/browser-search.ts`, `SearchWorker.swift`).
2. La app busca en una vista web oculta y sin datos guardados: DuckDuckGo y, si falla, Bing (`WebSearcher.swift`).
3. Sin app o sin resultados: Exa, Firecrawl y Tavily sin cuenta. Con clave propia, solo se usa esa.

Si un buscador pide un captcha, no se intenta saltar: descansa 10 minutos y se usa el otro.

## Límites conocidos
- Si DuckDuckGo o Bing cambian su página, hay que ajustar los selectores de `WebSearcher.swift`.
- Antes de publicarlo para más gente, revisar las condiciones de uso de ambos buscadores.

## Descartado, medido el 2026-12-29
- Pedir los resultados sin navegador: DuckDuckGo, Mojeek y Brave piden captcha; Bing responde con resultados que no tienen que ver.
- Brave con navegador: pide captcha. Parallel sin cuenta: se corta tras unas pocas búsquedas.
- SearXNG: necesita Docker abierto y sufre los mismos bloqueos.
