# Recordatorios por tarea y posponer (D-27, JARV-46)

Un recordatorio es una tarea normal con una hora de aviso en su frontmatter, legible y editable en Obsidian.

## Formato

```yaml
---
type: task
status: todo
due: 2026-12-24
remind: "09:00"     # hora local, relativa a `due`
---
Llamar a Ana.
```

- `remind` es una hora local en 24 h. Al escribir se guarda normalizada (`09:00`), pero al leer se admiten las mismas formas (`9:00` o `09:00`, con o sin comillas en Obsidian).
- Solo tiene sentido junto a `due`: al crear o editar una tarea con `remind` hace falta una fecha válida; quitar `due` quita también `remind`. Una tarea sin `remind` se comporta exactamente como antes (solo el resumen diario de siempre).
- Si la hora no se entiende o falta la fecha, la ficha lateral y la nota muestran «Aviso no válido» en vez de callarlo.
- La fecha del aviso es la fecha `due` en la zona local del ordenador que ejecuta Kioku: si cambias la zona o la hora, el aviso sigue siendo a las 09:00 de ese día local, no a una hora absoluta congelada.
- Kio lo rellena con `create_task` (`due` + `remind`), `convert_capture` y `set_props`; la API lo acepta en `/api/task/create` y `/api/task/update` (`remind: "09:00"` o `null`). La ficha lateral y la nota lo muestran y permiten posponer.
- Sin Kio, en Captura rápida (escritorio o móvil) la forma «recuérdame mañana a las 9 llamar a Ana» crea la tarea con fecha y aviso. Se pasa la hora real del reloj: si el instante ya pasó, no se cambia a mañana ni se inventa nada, queda literal. Varias líneas con contenido, una repetición que no se entiende o una fecha/hora que no se entienden también quedan como captura literal. Con repetición («recuérdame cada lunes a las 9 sacar basura») se usa `extractRepeat` como con «t …»: título sin la regla, `repeat` y primera fecha de la serie con su hora de aviso. «t Llamar a Ana mañana a las 9» y las citas del calendario siguen igual.
- En el móvil, si `Tareas/` es privada, una captura «recuérdame …» que habría creado una tarea se guarda literal en Bandeja como antes (no se rechaza y se queda atascada en el teléfono); la Bandeja privada y el 403 de «t …» que ya existía se mantienen.

## Un solo programador y una sola vez

- `src/core/notifications.ts` (`dueNotifications`) sigue siendo el único planificador puro; el daemon lo reparte con `Notifier` a escritorio y push. No hay temporizadores nuevos.
- Identidad del aviso: el `id` del frontmatter si es único; si no lo es (nota copiada a mano con el mismo id) o no lo tiene, la ruta. El identificador completo es esa identidad + `due` + `remind`, así renombrar o mover una tarea con id único no repite un aviso ya enviado y dos tareas copiadas avisan las dos. El registro de cada canal lo marca al enviar y sobrevive a reiniciar y a cambiar la hora.
- Cambio de hora: en el hueco de primavera (p. ej. 02:30 en Madrid cuando salta a las 03:00) se resuelve al siguiente instante válido (03:30); en la hora repetida de otoño avisa en una sola ocurrencia. El id y el registro impiden que avise dos veces.
- Varios dispositivos: el push se envía una vez por suscripción con el mismo id; cada móvil recibe una sola notificación y un reintento no la duplica. Una tarea privada para un canal se filtra antes de decidir (`visible(ruta)` y proyecto), también el título.
- Si el Mac estaba dormido o apagado: hasta 5 min de retraso es el tick normal; entre 5 min y 24 h se avisa una vez como atrasado; si hay varios atrasados en el mismo tick se agrupan en una sola notificación «Recordatorios atrasados (N)» para no soltar una avalancha; lo que lleva más de 24 h de retraso caduca sin avisar. El registro guarda los ids individuales de un aviso agrupado.

## Posponer

- Acciones (`POST /api/task/postpone`, herramienta `postpone_task` de Kio y botones en la ficha lateral y en la nota de la tarea, en escritorio y web móvil, con teclado y la misma gestión de conflicto):
  - `1h`: una hora desde ahora, o desde su aviso si aún no había llegado. Solo se ofrece si la tarea tiene un aviso válido.
  - `tomorrow`: mañana a la misma hora de aviso (si no tiene aviso, solo cambia la fecha a mañana).
  - `next-week`: dentro de 7 días a la misma hora (si no tiene aviso, solo la fecha).
  - `someday`: quita `due` y `remind`.
- Mueve `due` y `remind` en la misma escritura conservando el resto del Markdown. «Mañana» y «La semana que viene» solo cambian la fecha y dejan el `remind` del frontmatter tal cual (también si es un valor manual inválido como `9am`); «1 h» y «Algún día» sí tocan el aviso. Exige `hash` vigente: un hash viejo responde 409 y la interfaz muestra el aviso de conflicto existente sin escribir; desde el móvil se aplica la misma privacidad que a `/api/task/update`.
- Tras posponer, la interfaz ofrece «Deshacer» en el aviso de la app: devuelve el texto completo anterior de la tarea con `PUT /api/note` y el hash posterior (así «Algún día» recupera también un `remind` inválido escrito a mano), avisando si hubo conflicto.
- La notificación de tarea y el push incluyen las cuatro acciones (`POSTPONE_ACTIONS`): base para que una versión futura de iOS las ofrezca como botones. La notificación nativa actual del Mac (`osascript display notification`) no tiene botones; las acciones se piden por la ficha, la nota, Kio o la API.

## Repeticiones, estados y Deshacer

- La siguiente repetición copia `remind` tal cual y hereda así el aviso relativo a su nuevo `due` (misma hora).
- Hecha o descartada no avisa (solo se consultan `todo` y `doing`); borrada tampoco existe en el índice. Reabrir, restaurar de la papelera o Deshacer recuperan el texto con su `remind` y el aviso vuelve a estar programado si aún no pasó.
- El aviso ya enviado de una tarea no se repite si luego reabres la misma fecha; cambiar fecha u hora crea un id nuevo.

## Límites

- No hay avisos recurrentes sin tarea (para eso están las rutinas de Kio o un `repeat` con tarea).
- El aviso se calcula en la zona local del daemon; no se sincroniza una hora absoluta a otros dispositivos.
- Sin cambios en `ios/`; el contrato nuevo (hora en el frontmatter, `/api/task/update` con `remind`, `/api/task/postpone` y payload push con `kind`, `paths` y `actions`) queda listo para una versión futura de iOS. Comprobado en la app publicada (`ios/Kioku/Connection/KiokuChangeTransport.swift`): quick-capture solo exige HTTP 200 y `{ok:true}`, así que acepta que el servidor cree una tarea; reenviar el mismo `x-kioku-op` devuelve la respuesta guardada sin duplicar tarea ni captura.
