---
name: kioku-releases
description: Decide y prepara las versiones, builds y notas de Kioku para escritorio e iPhone. Use when termines un cambio de producto, prepares o revises una entrega, o se mencione actualizar versión, subir cambios, GitHub Releases o TestFlight.
---

# Versionar y entregar Kioku

Usa esta skill desde la raíz de Kioku. Sigue [la guía de publicación](../../../docs/releases.md)
para los comandos de construcción y distribución. Decide y prepara en local la versión que corresponda sin
pedir al usuario que elija entre parche y versión menor cuando el cambio permite determinarlo.

## Al terminar un cambio

1. Revisa la rama, el commit y el diff que realmente va a salir. Ejecuta `npm run release:check` para
   leer las versiones locales. Distingue la última versión publicada que puedas confirmar de una versión
   que aún está en preparación. Una etiqueta local, un número en el código o un push a `main` no prueban
   que haya una entrega disponible.
2. Clasifica lo que verá el usuario: Mac/Linux/servidor/web local, iPhone, ambos o ningún canal.
   Una corrección suma un parche; una función compatible, una versión menor; una incompatibilidad,
   una mayor. Usa el cambio de mayor alcance que vaya dentro de la entrega. Las tareas internas
   y la documentación de desarrollo no cambian la versión de la app.
3. Escribe la plataforma y la versión objetivo en la tarea y la novedad en
   [`CHANGELOG.md`](../../../CHANGELOG.md), bajo **Sin publicar**. Si ya hay una entrega pendiente
   para esa plataforma, reutiliza su número mientras cubra el alcance. Si el cambio exige subir de
   categoría, ajusta la versión candidata antes de publicarla; no subas un parche por cada commit.
   Si hay dependencia entre plataformas, anota la versión mínima y el orden de actualización.

## Cuando toque entregar

Si te piden subir un cambio para que llegue a usuarios, la preparación de la versión forma parte
del encargo aunque no te pidan por separado subir el número. Prepara el número y las notas en el
mismo código que se vaya a empaquetar, **antes** de crear el artefacto o publicarlo. Actualiza solo
la plataforma afectada:

- **Escritorio:** ejecuta `npm version X.Y.Z --no-git-tag-version --ignore-scripts` para actualizar
  `package.json` y `package-lock.json`. Si el número ya está preparado, no vuelvas a incrementarlo.
  Pasa las novedades incluidas a `## [X.Y.Z] — AAAA-MM-DD` y comprueba la etiqueta prevista con
  `npm run release:check -- vX.Y.Z`. Para la release estable, empaqueta con `KIOKU_BUILD_REF=@stable`.
- **iPhone:** edita [`ios/Version.xcconfig`](../../../ios/Version.xcconfig). Usa un build superior al
  último confirmado en TestFlight, aunque la versión visible no cambie. Si ya hay un número reservado
  para esta entrega y sabes que no se ha usado, consérvalo al repetir la preparación. Si falta confirmar
  el último build, sigue preparando las notas y deja abierto ese dato antes de fijar el número. Pon las
  novedades de la build en `## [iOS X.Y.Z (N)] — AAAA-MM-DD` y ejecuta
  `npm run release:check -- ios/vX.Y.Z-build.N`.
- **Ambos:** prepara los números de forma independiente y comprueba la combinación de iPhone y
  servidor que vas a distribuir. Deja en **Sin publicar** solo lo que todavía no se entrega.

Pasa las pruebas de la plataforma indicadas en la guía. La preparación local no autoriza commits,
etiquetas, push, builds firmados ni subidas: pide la autorización que falte para la operación,
el destino y la sesión o credencial que corresponda.

## Si el cambio ya se subió

- **Solo está en Git:** conserva la novedad y la versión objetivo; si el encargo incluye preparar la
  entrega, fija el número en local y valida el candidato antes de empaquetar.
- **Ya se publicó en GitHub Releases o TestFlight:** identifica el número y el commit con la evidencia
  disponible de esa entrega. Si falta el registro, completa las notas de esa versión a partir de esa
  evidencia. Si hace falta otra actualización, prepara un número nuevo; no reescribas etiquetas,
  artefactos ni builds ya distribuidas.

Al cerrar, deja el número y el estado de cada plataforma: previsto, preparado y verificado en local,
o publicado con evidencia. No des por publicada una entrega sin comprobar su artefacto.

## Ejemplos

- Corrección web con escritorio `0.9.0` publicado y sin otra entrega en preparación → `0.9.1`
  de escritorio; iPhone no cambia.
- Una función y dos correcciones que salen juntas desde escritorio `0.9.0` → una entrega `0.10.0`.
- TestFlight `0.1.1 (7)` ya subido y otra subida de la misma versión visible → `0.1.1 (8)`;
  si no aparece el último build confirmado, no asumas que el del repositorio es el último.
