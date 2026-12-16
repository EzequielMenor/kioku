# Tamaño de los selectores en toda la web

- Todos los `<select>` se dibujan sin apariencia nativa (regla global en `web/src/app.css`) y con flecha propia: la nativa de macOS e iOS ignoraba padding y altura y quedaba más baja que los campos y botones de su fila. La regla que había solo en el formulario de tareas pasa a ser la general.
- Heredan el interlineado de la app como inputs y botones: 36,5 px en escritorio y 40 px en móvil.
- Fecha y hora sin el relleno interno de Chromium, para que midan lo mismo que el resto (antes «Hora» de una rutina medía 38,5 px frente a 36,5 px).
- Selector de estado en tablas (`.cell-select`) compacto, a la altura de los botones pequeños de su fila: 23,4 px en escritorio y 36 px en móvil.
- Prueba: `test/select-size-browser.test.ts`, con filas de filtro y orden y el formulario de rutinas a 1280 y 390 px. Auditoría manual en Chrome de tareas, notas, proyectos, bases, calendario, ajustes y asistente, sin desajustes. Pasan `npm run typecheck`, `npm test` y los 43 tests de navegador con Chrome.
