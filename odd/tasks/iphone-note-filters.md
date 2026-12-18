# Carpetas y etiquetas en el iPhone

- **Objetivo:** iPhone `0.2.0` y Mac/servidor `0.9.0` (previstos). Actualizar primero el Mac. Con servidores anteriores, el navegador de notas y su búsqueda sin filtros siguen funcionando.
- **Seguimiento local:** `next_work` con `project: JARV` respondió «Proyecto JARV no encontrado».
- **Entregado localmente:** filtros de consulta en «Tus notas» que aprovechan las carpetas y las etiquetas Markdown existentes. Una carpeta incluye subcarpetas; se puede combinar con una etiqueta y con texto de búsqueda. Quitar filtros restaura la vista habitual. Los datos se consultan en vivo sin replicar todo el catálogo en el iPhone.
- **Verificación:** 386 pruebas de iOS en simulador y 1117 de Node aprobadas (53 omitidas); tipado, build web y control de versiones correctos. La prueba del servidor comprueba que los filtros se aplican antes del límite y que una carpeta privada no aporta resultados ni etiquetas. La vista se revisó en el simulador con datos ficticios y los dos filtros activos.
- **Pendiente en dispositivo real:** seleccionar carpeta y etiqueta, escribir en el buscador y volver a la lista sin filtros. Probar también el aviso con un Mac anterior.
- **TestFlight:** disponible en iPhone `0.2.0 (1)` (estado `VALID`, grupo **Kioku interno**). Los filtros necesitan el Mac actualizado a `0.9.0`.
