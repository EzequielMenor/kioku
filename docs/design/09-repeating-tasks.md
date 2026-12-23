# Tareas que se repiten y subtareas (D-25, JARV-45)

Una repetición es una tarea normal. Al pasar a «hecha», el **servidor** crea la siguiente en el mismo turno de escritura. No hay temporizadores ni procesos en segundo plano.

## Formato

```yaml
---
id: 01J…                 # identidad de esta repetición
type: task
status: todo
due: 2026-12-28
repeat: cada lunes       # la regla, en español
repeat_next: 01J…        # solo en la ya completada: su siguiente ya se creó
---
- [ ] subtarea
  - [ ] subtarea anidada
```

| `repeat` | La siguiente |
|---|---|
| `cada día` | un día |
| `cada semana` | mismo día de la semana que el vencimiento |
| `cada lunes`, `cada lunes y jueves` | el próximo de esos días |
| `cada mes`, `cada mes el día 31` | ese día del mes |
| `cada 3 días después de hacerla` | 3 días desde que se completa |

Una regla que no está en la tabla no se interpreta: Kio pregunta; la captura avisa y guarda la tarea sin repetir; al completar una nota con un `repeat` ilegible se avisa y no se crea nada.

## Fecha de la siguiente

Son fechas de calendario (`AAAA-MM-DD`) en la zona local del ordenador que ejecuta Kioku: no hay horas, así que el cambio de hora no las mueve.

| Caso | Regla |
|---|---|
| Calendario fijo (día, semana, días, mes) | primera fecha de la serie **posterior al vencimiento y al día en que se completa** |
| Completada tarde | no se acumulan las saltadas: la próxima a partir de hoy |
| Completada antes de tiempo | la siguiente a su vencimiento, no la misma otra vez |
| Sin vencimiento | se cuenta desde el día en que se completa |
| «N días después de hacerla» | día en que se completa + N |
| Día 29, 30 o 31 en un mes corto | último día de ese mes; la nota nueva guarda `cada mes el día 31` para volver al 31 |
| 29 de febrero | igual: 28 en año normal, y vuelve al 29 el mes siguiente |

«El día en que se completa» es cuando **llega al Mac**. La app del iPhone publicada no envía la hora en que se marcó: un cambio hecho sin conexión cuenta desde que se entrega.

## Identidad: nunca dos

- El `id` de la siguiente se **calcula** a partir del `id` de la completada. La misma petición repetida, la cola del iPhone tarde o dos veces, o Mac y móvil a la vez llegan al mismo `id`: si ya existe una nota con él, no se crea otra.
- Si borras la siguiente, desmarcar y volver a marcar no la resucita. Si la retiró Kioku (reabrir, Deshacer), sí se vuelve a crear. `.kioku/repeats/` distingue los dos casos; sin él, decide la marca `repeat_next`.
- Copiar a mano una nota de tarea copia su `id`: las dos comparten serie y solo sale una siguiente.
- Una tarea escrita a mano sin `id` recibe uno calculado desde su ruta y vencimiento.
- La siguiente se escribe antes que la marca de «hecha»; si el proceso se corta, reintentar completa el paso sin duplicar.

## La nota nueva

Misma carpeta, nombre `<Título> <fecha>.md`, mismas propiedades (proyecto, área, prioridad, etiquetas, las tuyas) y mismo texto con **todas las casillas sin marcar**. No se copian `aliases`, `done_at`, `parked` ni `repeat_next`. La completada conserva su texto y sus marcas.

## Desmarcar y Deshacer

Reabrir una tarea (casilla, «Deshacer», Kio) o deshacer la acción de Kio retira también la siguiente, a la papelera, **solo si está tal como se creó** (mismo contenido y ruta, sin enlaces hacia ella). Si la cambiaste, se queda y Kioku lo avisa; volver a marcar la original no crea otra. La comprobación usa una huella en `.kioku/repeats/`; sin ella, se conserva. Si la siguiente está excluida del móvil por su nombre, reabrir no la toca. Los avisos nunca la nombran, por si ha acabado en una carpeta privada.

## Subtareas

Son las casillas de la propia nota, también las anidadas (no las de bloques de código). No se convierten en notas. La lista y la ficha muestran «2/5». Completar la tarea no marca sus casillas, y marcarlas todas no completa la tarea.

## Límites

- Solo crean la siguiente los cambios hechos **por Kioku** (web, Kio, captura, iPhone). Marcar `status: done` desde Obsidian u otro editor no la crea.
- «Descartada» termina la serie: no crea la siguiente.
- Las líneas con casilla no se repiten por sí solas; la repetición es de la tarea (su frontmatter o la línea de captura).
- Si la tarea está excluida del móvil **por su nombre de archivo** (no por carpeta), no se crea la siguiente, porque la copia quedaría visible; se avisa. Excluir la carpeta lo evita.
