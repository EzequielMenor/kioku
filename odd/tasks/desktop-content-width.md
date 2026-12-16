# Alineación del contenido en Kioku de escritorio

- Solicitud: que el contenido de Kioku tenga el mismo tamaño en escritorio. Se aplicó al ancho del área principal al navegar entre pantallas.
- Cambio local: límite común de 1240 px para páginas, pestañas, grafo y notas. Márgenes internos de 44 px en ventanas amplias y 20 px entre 720 y 1000 px. La regla se activa por encima de 720 px.
- Verificación: `npm run build:web`, `npm run typecheck` y `npm test` (1007 pruebas superadas y 45 omitidas por la suite).
- Chrome con la demo local (`PORT=43783 node scripts/preview-demo.mjs`, después del build): 10 pantallas medidas a 1680, 1280, 900 y 390 px. En escritorio coinciden el ancho y los márgenes de las pantallas y sus pestañas.
- La conversación de Kio en la demo estática arroja un error al leer `agent.busy`. Se usó Actividad para medir el área principal de esa sección.
- Reversión del ancho: revertir `880644d` restaura los anchos anteriores de `web/src/app.css`.

## Alineación superior

- En escritorio, el primer bloque empieza a 24 px del borde superior del área de contenido. En secciones con pestañas, la fila de pestañas empieza a esa altura y el contenido de la vista queda 16 px debajo.
- La misma regla alinea los encabezados de las notas abiertas y el marco de su panel lateral. La regla se activa por encima de 720 px.
- Verificado en Chrome con las mismas 10 pantallas a cuatro tamaños de ventana. Pasaron `npm run build:web`, `npm run typecheck` y `npm test` (1007 superadas, 45 omitidas).
- Se actualizó la copia instalada de macOS tras verificar los recursos empaquetados y la firma. Se conservó una copia de la versión anterior.
