# Calendario: todo el día, repetición y zona horaria (D-29, JARV-48)

Una **serie** es una sola nota Markdown en `Calendario/<id>.md`. Las ocurrencias se calculan al consultar un rango y no se crean notas ni filas por ocurrencia. Los eventos existentes no se reescriben ni cambian un byte.

## Formato en la nota

```yaml
---
type: block
title: Reunión semanal
kind: event
start: 2026-03-03T10:00
end: 2026-03-03T11:00
tz: Europe/Madrid               # opcional: hora de pared de esta zona IANA
repeat: FREQ=WEEKLY;BYDAY=TU    # opcional: subconjunto de RRULE
exceptions:                     # opcional, solo en esta misma nota
  - occurrence: 2026-03-10T10:00  # ocurrencia original que se sustituye
    start: 2026-03-11T11:00
    end: 2026-03-11T12:00
  - occurrence: 2026-03-17T10:00
    cancelled: true
---
```

Todo el día:

```yaml
---
type: block
title: Vacaciones
kind: event
all_day: true
start: 2026-08-01
end: 2026-08-08                  # exclusivo: del 1 al 7 inclusive
repeat: FREQ=YEARLY;BYMONTH=5;BYMONTHDAY=3   # cumpleaños de Ana
---
```

- Sin `tz`, `start`/`end` son minutos locales flotantes exactamente como antes (D-23). Con `tz` IANA se interpreta la hora de pared en esa zona y se fija el instante: cambiar la zona del ordenador o viajar no mueve la cita, y la recurrencia sigue a la misma hora de esa zona (p. ej. 9:00 en Madrid antes y después del cambio de hora).
- `all_day: true` usa fechas sin hora (`AAAA-MM-DD`), `end` exclusivo, una o varias jornadas y sin zona: no se desplaza al viajar.
- Día inexistente (31 de un mes corto, 29 de febrero anual): en Kioku se recorta al último día del mes (`clamp`, p. ej. 29 de febrero → 28); el motor puro acepta `invalidDate: "skip"` para que los calendarios ICS (JARV-47) sigan el estándar y salten esas fechas.
- Lo que no se entienda en `repeat` no se borra ni se simplifica: el evento se muestra una sola vez (con su horario original) y la ficha muestra el aviso de repetición no válida. Al crear o editar mediante API/Kio la regla inválida se rechaza antes de escribir, sin tocar nada.
- Las excepciones viven en la **misma nota** por la ocurrencia original (`occurrence`: el inicio de la ocurrencia antes de moverla, o la fecha si es de todo el día). Así la serie es un único Markdown atómico y legible en Obsidian, sin archivos huérfanos, y la privacidad de la serie cubre todas sus ocurrencias y excepciones. Mover/cancelar/cambiar/terminar una ocurrencia solo toca `exceptions`; las demás no cambian. Las claves extra de una excepción válida y las entradas de `exceptions` que no se entienden se conservan tal cual al reescribir la nota.

## RRULE admitido

`FREQ=DAILY|WEEKLY|MONTHLY|YEARLY`, `INTERVAL=n`, `COUNT=n` o `UNTIL=AAAA-MM-DD[THH:mm][Z]`, `BYDAY=MO,TU,…` (semanal), `BYMONTHDAY=1..31` (mensual/anual) y `BYMONTH=1..12` (anual). Se aceptan también las formas en español de `repeat.ts` al crear (`cada lunes`, `cada mes el día 31`). El día 29, 30 o 31 de un mes corto se recorta al último día del mes, como en las tareas (D-25); un 29 de febrero anual se salta en años no bisiestos. `COUNT` y `UNTIL` no se combinan.

## API

- `GET /api/calendar?from=&to=` devuelve las ocurrencias que solapan el rango. Campos nuevos opcionales: `all_day`, `tz`, `repeat`, `repeatError`, `occurrence` y `seriesPath`. Las ocurrencias de una serie llevan `path` único y válido para la app iOS publicada (`<ruta de la nota>/<clave>.md`, p. ej. `Calendario/x.md/2026-03-10T10-00.md`), que termina en `.md` y sirve para abrir la nota (`GET /api/note` lo resuelve a la nota real y conserva la ruta pedida para la réplica) y para la cola; la papelera móvil rechaza con 4xx claro una ocurrencia sin borrar ni tocar la serie (no es un 5xx reintentable). Los eventos sin repetición conservan `path` y exactamente los campos de antes. Todo el día se expone con `AAAA-MM-DDT00:00` (fin exclusivo) y `all_day: true`; la app iOS publicada ya lo presenta como «Todo el día». Los campos nuevos se ignoran al descodificar en iOS.
- **Contrato de escritura único:** lo que devuelve la API en `start`/`end` (hora local del proceso) es exactamente lo que aceptan `move` y `update` al editar; con `tz` se convierte al instante y se guarda como hora de pared de la zona de la cita. Solo al **crear** con `timezone` los `start`/`end` escritos son directamente la hora de pared de esa zona (p. ej. 09:00 en Madrid). Si `update` cambia a la vez la zona y el horario, vale lo mismo que al crear: la hora es la de la zona nueva.
- `POST /api/calendar/create` acepta además `all_day`, `tz` (o `timezone`) y `repeat`. `POST /api/calendar/update` acepta también esos campos (`null` quita `tz`/`repeat`) y `scope`/`occurrence`.
- `move`, `update`, `delete` y `finish` en una nota con `repeat`: exigen `scope: "occurrence"` (con `occurrence` o `path` único de la ocurrencia) o `scope: "series"`. Sin `scope` y sin ocurrencia (cliente antiguo con solo ruta y hash) responden `400` con un mensaje claro y no escriben nada. En eventos sin repetición no cambia nada.
- Mover o cambiar el horario de **toda la serie** desde una ocurrencia (o desde la maestra) aplica el mismo desplazamiento al inicio/fin de la nota, a la regla (`BYDAY`, `BYMONTHDAY`, `BYMONTH`), a `UNTIL` y a las excepciones, sin perder las ocurrencias pasadas: el inicio se desplaza respecto al inicio original de la serie, no respecto a la ocurrencia elegida. Si la regla no se puede desplazar con exactitud (p. ej. mensual día 30 retrocedido), se rechaza con `400` claro y no se escribe nada. Vale para la API, Kio y la ficha.
- Mover/editar/cancelar/terminar una ocurrencia actualiza su excepción (el estado `done_at` de un bloque también es por ocurrencia); borrar o mover toda la serie toca la nota maestra. `DELETE` de una ocurrencia añade `cancelled: true`.

## Motor puro y avisos

`src/core/calendar-recurrence.ts` no toca disco ni red (reutilizable por ICS, JARV-47). Usa solo `Intl` para convertir hora de pared ↔ instante: una hora inexistente del hueco de primavera se resuelve al siguiente instante válido (como los avisos de tarea) y en la hora repetida de otoño se elige la primera ocurrencia, una sola vez.

`src/core/notifications.ts` recibe las ocurrencias ya expandidas: cada ocurrencia avisa una vez con identidad estable `serie + ocurrencia`; una excepción movida avisa en su hora nueva y una cancelada no aparece. Los eventos de todo el día no tienen hora y no generan aviso de «Empieza en N minutos».

## Privacidad y compatibilidad

Toda ocurrencia y excepción de una serie hereda la visibilidad de su nota: si la nota, su tarea, su proyecto (también heredado) o su área son privados, el móvil no recibe ni la ocurrencia ni la excepción, tampoco en push. El filtro de privacidad se aplica sobre la ruta de la nota (y la ruta única de la ocurrencia empieza por ella).

## Interfaz

Calendario y Hoy muestran una franja de «Todo el día» por fechas, separada de la rejilla horaria. La ficha muestra la regla legible, la zona y el aviso si la repetición no se entiende. Las vistas siguen siendo de consulta (decisión de la 0.9.0): los cambios se piden a Kio o la captura, y el selector «Solo esta / Todas» aparece en la ficha de una ocurrencia, con teclado y en la web del móvil. «Quitar» pide confirmación cuando es «Todas» y ofrece Deshacer donde el mecanismo existe; «Terminar» solo aparece en «Solo esta» (y la API/Kio rechazan terminar toda una serie). El texto de «solo consulta» se ajusta en los eventos que se repiten para no contradecir sus botones. La captura rápida sin Kio no interpreta repeticiones: «reunión cada martes a las 10» se guarda literal en Bandeja en vez de como evento suelto con título mutilado.
