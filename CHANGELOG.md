# Changelog

Formato basado en [Keep a Changelog](https://keepachangelog.com/es-ES/1.1.0/); versionado [SemVer](https://semver.org/lang/es/).

## Sin publicar

## [0.16.0] — 2026-12-29

### Escritorio

- **Que Kio te conozca:** en el chat, Kio te hace siete preguntas para saber cómo te organizas: para qué usas Kioku, tus áreas, tus días y horas, cuántas tareas te caben, qué hacer con las capturas, qué hacer si duda y lo que quieras añadir. Puedes saltar las que quieras, dejarlo a medias y seguir otro día.
- **Sin inventarse nada:** cada respuesta tiene que apoyarse en tus propias palabras. Al final ves lo que ha entendido, lo corriges y solo se guarda si pulsas «Guardar». Lo que no contestes queda como «no lo sé».
- **El plan del día sigue tu horario:** reparte las tareas en tus días y horas, con tu máximo. Sin contestar, sigue siendo de 9:00 a 21:00 y cinco tareas. En un día que no planificas, puedes pedirle un plan a Kio. Sus sugerencias espontáneas también respetan ese horario; las rutinas que actives, no.
- **Tus capturas, a tu manera:** Kio usa tus áreas como etiquetas cuando encajan y deja sin tocar lo que no tenga claro. Si prefieres que no las ordene, la captura rápida se guarda sin pasar por él; «Ordenar ahora» sigue disponible.
- **Todo a la vista:** cámbialo cuando quieras en «Lo que Kio sabe de ti», o repite la entrevista. Es privado del ordenador: al chat del móvil no llega.
- **Kio ya no te pregunta dos veces:** responde «sí» a un borrador y se aplica. Si añades algo más («sí, aplícalo y dime qué tengo mañana»), lo aplica y sigue con el resto. Si lo corriges («aplícalo, pero a las 20:00»), no se guarda nada hasta que lo veas. Vale también para el chat del iPhone y del iPad.
- **Tú eliges cuánto pregunta Kio:** «Preguntar» te enseña los cambios antes de hacerlos. «Auto», el que viene puesto, hace lo que le pides aunque sean varios cambios, y solo pregunta si no está claro o antes de borrar. «Permisos completos» no pregunta y también puede mandar notas a la papelera. Se elige junto al chat, y cada iPhone o iPad tiene el suyo.
- **Búsquedas en internet:** Kio prueba más servicios gratuitos antes de rendirse. Como se agotan pronto, te recomendamos una clave gratuita de Tavily, en Gestión del asistente → Internet. Si no quieres clave, en la app del Mac puedes encender «Buscar con el navegador de Kioku», que viene apagado y usa DuckDuckGo. Vale también para el iPhone y el iPad.
- **Con cualquier modo:** puedes deshacer, una pregunta no cambia nada, lo privado sigue cerrado al móvil y, si Kio ha leído una web o un adjunto, sus cambios esperan tu permiso.

### Portada

- **Probar Kioku:** el botón de la demo cambia de nombre y sigue abriéndose sin registro.
- **Beta de iPhone y iPad:** la portada ya no enlaza a una beta que no admite gente nueva. El botón «Apuntarme a la beta» queda preparado y oculto hasta que exista el formulario.

## [iOS 0.8.0 (8)] — 2026-12-29

- **Permisos de Kio:** elige «Preguntar», «Auto» o «Permisos completos» encima del cuadro de texto. Actualiza primero Kioku en el Mac a `0.16.0`; con una versión anterior, el selector no aparece.

## [iOS 0.7.1 (7)] — 2026-12-29

- **Respuestas enteras:** los mensajes de Kio se ven completos. Solo los larguísimos se recortan, con «Ver todo».
- **Notas consultadas, plegadas:** lo que Kio ha leído queda tras «Ha leído 3 notas». Los eventos ya no salen con un código como nombre.
- Para que Kio acepte «sí» y «sí, aplícalo y…», actualiza Kioku en el Mac a `0.16.0`.

## [iOS 0.7.0 (6)] — 2026-12-29

Actualiza primero Kioku en el Mac a `0.15.0`, como en la `0.6.0`. El tutorial funciona sin Mac.

- **Tutorial rápido:** en menos de un minuto capturas algo, lo encuentras en Bandeja, lo conviertes en tarea y ves una propuesta simulada de Kio. Funciona sin Mac y sin conexión. Los ejemplos no se guardan ni se envían.
- **Cuando tú quieras:** puedes omitirlo desde la bienvenida y repetirlo en Ajustes → Ayuda. Si ya tienes un Mac emparejado, Kioku se abre como siempre.

## [0.15.0] — 2026-12-26

### Escritorio

- **Inicio sustituye a Hoy en el ordenador:** ves tu agenda de hoy, un adelanto de mañana y cada sección con su estado, como las tareas vencidas, los hábitos del día o la última nota. Ya no salen «Siguiente paso», «Retomar» ni lo último que hizo Kio. En la web del móvil, Hoy sigue igual.
- **Fijar en Inicio:** ten a mano las notas, los proyectos y las bases que más usas, con «+ Fijar» o desde su menú. Se guarda en la propia nota (`pinned: true`), así que sigue fijada aunque la muevas o la renombres.
- **Preguntar a Kio desde el buscador:** escribe la pregunta en ⌘K y elige «Preguntar a Kio». Queda escrita en el chat para que la envíes.
- **Captura rápida sin esperas:** al enviar, tu texto se guarda, la ventana se cierra y sigues con lo tuyo. Kio atiende las capturas en orden, también las órdenes como «mueve el dentista al martes», y te avisa al terminar, con Abrir y Deshacer. Si Kioku no está delante, sale una notificación.
- **Si Kio duda o no puede:** cuando necesita preguntarte algo, el aviso lleva al chat. Si no está disponible, tu texto queda en «Sin organizar». Si se corta después de haber cambiado algo, no lo repite: te avisa para que lo revises. En el móvil, la captura funciona como antes.
- **Filtrar y agrupar tareas:** filtra por proyecto, fecha y prioridad, y agrupa por cualquiera de los tres. Kioku recuerda tu elección. La lista separa «Esta semana» de «Más adelante» y muestra el proyecto debajo de cada título.
- **Hacer hoy:** un botón cambia a hoy la fecha de una tarea futura o sin fecha, con opción de deshacer.
- **Horas visibles en el calendario:** en las actividades de menos de 45 minutos, la hora sale junto al título. La línea de la hora actual ya no tapa el texto de la actividad en curso.
- **Notas antiguas a salvo:** si una nota no está guardada en UTF-8 (pasa con algunas de Windows), Kioku ya no la reescribe, porque perdería los acentos. Te avisa y la deja como estaba, también al renombrar otra nota a la que enlaza.
- **Proyectos privados en el móvil:** una tarea ligada a un proyecto o un área privados ya no se puede abrir, editar ni completar desde el móvil, aunque la tarea esté en otra carpeta.
- **Planificar mi día:** en el Calendario, en el día de hoy, un botón propone una hora para tus tareas en curso, vencidas o de hoy, entre los huecos de la agenda. Quitas las que no quieras y las guardas en el calendario de una vez, con un solo Deshacer. Funciona aunque Kio no esté disponible, y nada se guarda sin que lo pulses. De momento, solo en el ordenador.
- **Ajustar el plan con Kio:** lleva la propuesta al chat y dile qué cambiar, o pídele directamente «planifica mi día». Los bloques que crea quedan enlazados a su tarea.
- **Kio encuentra lo que ya hablasteis:** pregúntale «¿qué hablamos de la mudanza?» y buscará en vuestras conversaciones anteriores, con la fecha y un enlace para abrirlas. Busca por palabras. Si tu modelo es remoto, recibe los fragmentos encontrados.
- **Conversaciones y privacidad:** no salen las borradas ni nada de lo hablado después de leer o nombrar una carpeta excluida de Kio. El móvil solo busca en las suyas.
- **Copia de seguridad diaria:** elige una carpeta en Ajustes → Copias de seguridad y Kioku guardará allí una copia al día. Conserva 7 diarias, 4 semanales y 6 mensuales, y comprueba cada una antes de borrar ninguna antigua. Está apagada hasta que elijas carpeta.
- **Restaurar con calma:** antes de confirmar ves qué contiene la copia. Kioku guarda primero tu estado actual y hace el cambio al reiniciarse; si algo falla, sigues con tus notas de ahora. La carpeta anterior no se borra.
- **Avisos en las copias:** si de un día para otro desaparece más de la mitad de tus notas, la copia queda marcada para que lo revises y no sustituye a las buenas. También te avisa de los archivos que no pudo leer.
- **Lo que no va en la copia:** claves, móviles vinculados y calendarios externos. Tras restaurar tendrás que volver a añadirlos.
- **Bóvedas de versiones más nuevas:** si una versión posterior de Kioku ya cambió el formato de tus datos, esta avisa y no escribe nada.
- **Sincronizar notas nuevas del iPhone y el iPad:** el Mac recibe las notas creadas sin conexión, sin duplicarlas si se interrumpe el envío. Actualiza el Mac antes de actualizar la app móvil a `0.6.0`.

## [iOS 0.6.0 (5)] — 2026-12-26

Actualiza primero Kioku en el Mac a `0.15.0` para sincronizar las notas nuevas.

- **Escribe sin guardar a mano:** crea varias notas sin conexión y sigue editando las que estén en el dispositivo. Kioku guarda mientras escribes y sincroniza cuando el Mac vuelve a estar disponible. El primer envío de una nota nueva necesita Kioku `0.15.0` en el Mac; hasta entonces se conserva en el móvil.
- **Más sitio para escribir en el iPad:** amplía la nota para ocultar las columnas, también mientras editas. La app conserva el texto y la selección cuando cambias el tamaño de la ventana.
- **Privacidad opcional:** puedes desactivar en Ajustes la cubierta que oculta el contenido al salir de Kioku.
- **Deshacer sin cerrar la app:** puedes pegar texto, deshacer y rehacer.

## [iOS 0.5.0 (4)] — 2026-12-25

Actualiza primero Kioku en el Mac a `0.15.0`. Con una versión anterior, Inicio solo muestra lo que pide atención.

- **Inicio sustituye a Hoy:** ves tu agenda de hoy, un adelanto de mañana y, solo si hay algo, lo que pide atención: tareas para hoy o vencidas, capturas sin organizar y propuestas de Kio. Ya no salen el siguiente paso ni «Retomar».
- **Lo que fijas en el ordenador, a mano:** las notas, los proyectos y las bases fijadas salen arriba y se abren con un toque. De momento, fijar y quitar se hace desde el ordenador. Lo privado no aparece.
- **Aprovecha el iPad:** con la barra lateral, Inicio usa dos columnas y muestra el estado de cada sección.
- **También sin conexión:** Inicio muestra la última copia y su hora, y descuenta las tareas que ya marcaste en el dispositivo.

## [0.14.0] — 2026-12-23

- **Tareas que se repiten:** escribe «t Regar las plantas cada lunes» en la captura o pídeselo a Kio («cada mes», «cada lunes y jueves», «3 días después de hacerla»). Al marcarla como hecha en Kioku, se crea la siguiente con su fecha, también si la marcaste en el iPhone sin conexión, y nunca salen dos. Si la desmarcas o deshaces, la siguiente va a la papelera, salvo que ya la hayas cambiado. Marcarla desde Obsidian todavía no crea la siguiente.
- **Recordatorios por tarea:** escribe «recuérdame mañana a las 9 llamar a Ana» en Captura rápida, aunque Kio no esté disponible, o pídeselo a Kio. El Mac avisa a esa hora, y también los móviles con avisos activados en la web. Si el Mac estaba dormido, el aviso atrasado sale una vez, hasta 24 horas después; si hay varios, se agrupan. También puedes escribir «recuérdame cada lunes a las 9 sacar la basura».
- **Si no se entiende el recordatorio:** una frase sin hora clara, con una hora ya pasada o de varias líneas se guarda en la Bandeja tal como la escribiste. Si escribes a mano una hora que no vale, la ficha dice «Aviso no válido».
- **Posponer tareas:** desde la ficha, desde la nota (también en la web del móvil) o con Kio: una hora, mañana, la semana que viene o algún día. Se puede deshacer. La notificación del Mac todavía no lleva botones.
- **Avisos privados:** las tareas privadas no generan avisos en el móvil.
- **Subtareas:** las casillas de una tarea, también las anidadas, se cuentan en la lista y en la ficha («2/5»).
- **Búsqueda con operadores:** combina lo que buscas con `tag:`, `carpeta:`, `type:`, `is:tarea`, `antes:`, `después:` y frases exactas entre comillas. El buscador te sugiere etiquetas y carpetas mientras escribes, muestra cada filtro para que puedas quitarlo y explica los operadores. También funciona sin conexión en la web del móvil.
- **Fechas en la búsqueda:** `antes:` y `después:` usan la fecha en que creaste la nota o, si no la tiene, la de su último cambio. Aceptan un año, un mes (`2026-11`) o un día.
- **Buscar en la web del móvil:** las notas privadas ya no ocupan sitio en los resultados, y las sugerencias no muestran sus carpetas ni etiquetas.
- **Convertir capturas en la web:** en la Bandeja o en la propia captura, también desde el móvil, elige «Convertir», ajusta el título y decide si será tarea o nota. Puedes deshacerlo; si ya cambiaste la nota creada, Kioku te avisa y no la borra. Necesita conexión.
- **Deshacer lo que aplica Kio:** el mensaje ya no nombra un botón que en el iPhone y el iPad no existe.
- **Tus otros calendarios, en Kioku:** añade en Ajustes → Calendario el enlace privado (ICS) de Google, iCloud u Outlook y verás sus citas en Calendario y Hoy, con su color. Son solo de lectura, se actualizan cada 15 minutos y sin conexión se ven las últimas descargadas. Si el enlace deja de valer, Kioku avisa.
- **Privacidad de esos calendarios:** el enlace se guarda en este ordenador, fuera de tus notas, y no se vuelve a mostrar. Ni se envían al móvil ni avisan hasta que lo actives en cada uno. Kio puede consultarlos para buscar huecos, pero no cambiarlos. Al quitar un calendario se borran su enlace y su copia.
- **Citas que se repiten:** pídele a Kio «reunión cada martes a las 10» o «cumpleaños de Ana el 3 de mayo». Pueden repetirse por días, semanas, meses o años, con fecha de fin o número de veces. Cada serie es una sola nota en Obsidian.
- **Todo el día y zona horaria:** las vacaciones o los cumpleaños salen en una franja propia en Calendario y Hoy. Una cita puede fijarse en la hora de otra ciudad para que no cambie al viajar.
- **Cambiar una cita repetida:** en su ficha eliges «Solo esta» o «Todas» para moverla o quitarla, con opción de deshacer al quitar. Si mover toda la serie no puede hacerse con exactitud, Kioku avisa y no cambia nada.
- **Captura rápida sin Kio:** una frase como «reunión cada martes» se guarda tal cual en la Bandeja, en lugar de crear una sola cita con el título cortado.
- **Plantillas de nota y de diario:** actívalas en Ajustes → Plantillas y elige una al crear una nota, también en la versión móvil web. Rellenan `{{title}}`, `{{date}}`, `{{time}}` y `{{project}}` (o sus nombres en español) y pueden traer propiedades y etiquetas, como las de Obsidian. Diario, reuniones y proyectos pueden tener la suya por defecto.
- **Tus notas no cambian al actualizar:** si ya tenías una carpeta «Plantillas» o «Templates», sigue igual hasta que actives esta función, y puedes desactivarla cuando quieras. Las plantillas activas no salen en la búsqueda, el grafo, las tareas ni los avisos.
- **Imágenes y PDF en las notas:** pégalos o arrástralos al editor. Se guardan en `Adjuntos/`, con enlaces compatibles con Obsidian, y se ven al leer la nota, también en la versión móvil web.
- **Buscar dentro de imágenes y PDF:** con la app de Mac, su texto se lee en tu equipo y la búsqueda encuentra la nota que los enlaza, con el extracto marcado como «Adjunto». Los móviles no ven adjuntos de carpetas privadas.
- **Adjuntos y papelera:** al borrar una nota, sus archivos de `Adjuntos/` van con ella solo si ninguna otra nota ni lienzo los nombra; al restaurarla, vuelven. Mover o renombrar la nota conserva los enlaces.
- **Historial de cada nota:** en el menú «⋯» o en el panel de la nota, también en la versión móvil web, abre «Historial» para ver las versiones guardadas, qué cambiaría en cada línea y recuperar una anterior. Se puede deshacer. Mover, renombrar o borrar y restaurar la nota conserva su historial.
- **Si estropeas una nota sin querer:** su versión anterior queda guardada, también si el cambio vino de Obsidian y Kioku ya conocía la nota. Si la vaciaste, se conserva 30 días. Con el tiempo quedan menos versiones: una por hora del último día, una por día del último mes y una por semana de lo anterior.
- **Espacio y privacidad del historial:** en Ajustes → Historial ves cuánto ocupa, cambias el límite (200 MB de serie) o lo borras. Kio no lo lee, no sale en la búsqueda y los móviles no ven versiones de notas privadas.
- **Vaciar la papelera:** en el ordenador puedes borrar definitivamente una nota o vaciar la papelera, con confirmación. También se borra su historial.
- **Sin perder lo que escribes si la nota cambia fuera:** si editas una nota en el ordenador mientras Obsidian u otro programa la modifica y sales sin resolver el conflicto, o eliges la versión del disco, Kioku guarda tu texto y te lo ofrece al volver a abrirla. Antes se perdía.
- **Rutinas listas para activar:** en Kio → Rutinas hay tres, apagadas de serie: revisión semanal (lo hecho, lo pendiente, lo vencido, los proyectos parados y la Bandeja), resumen de lo que capturaste o leíste en la semana y aviso de proyectos parados. Un proyecto cuenta como parado si lleva 14 días sin cambios y no tiene tareas con fecha de hoy o posterior.
- **Cómo escriben esas rutinas:** Kioku calcula los datos y Kio solo los redacta; sin modelo disponible, llega un resumen sencillo. No cambian nada, no incluyen carpetas privadas y respetan el horario, el máximo diario y el foco. Si te pillan en foco, esperan. Con «Ejecutar ahora» salen al momento.
- **Grafo más fluido:** con miles de notas, colocarlas ya no bloquea la ventana al abrir, mover o arrastrar. El cálculo se detiene cuando el grafo se estabiliza o la pestaña queda oculta. Con «reducir movimiento» aparece ya colocado, sin animación.
- **La web abre aún antes:** la primera descarga baja de unos 346 KB de código a unos 244. Marcar tareas y editar sin conexión en el móvil funciona igual.
- **Kio con muchos recuerdos:** con miles guardados, podía tardar segundos en empezar a responder si tu mensaje usaba palabras muy comunes. Ahora los prepara en unas centésimas de segundo y elige los mismos.

## [iOS 0.4.0 (3)] — 2026-12-23

Actualiza primero Kioku en el Mac a `0.13.0`.

- **Kioku llega al iPad:** es la misma app que en el iPhone y funciona en vertical y en horizontal. Puedes abrir varias ventanas, que comparten las copias guardadas, los borradores, los envíos pendientes y la conversación con Kio. Al desconectar, se cierran todas.
- **Barra lateral en el iPad:** con la app a pantalla completa, las secciones están a un lado, junto a la captura rápida, la nota nueva, los ajustes y el estado de los envíos. En ventanas estrechas siguen las pestañas. Al girar o cambiar el tamaño no pierdes la nota abierta ni lo que estás escribiendo. En los iPhone grandes, la barra aparece en horizontal.
- **Notas en columnas en el iPad:** la lista se queda al lado de la nota, y lees y editas sin salir de ella. Puedes mirar otra nota a medias de una edición: al volver, tu texto y el cursor siguen donde estaban.
- **Kio al lado de tus notas en el iPad:** «Preguntar a Kio» lo abre junto a la nota, que queda como referencia sin cerrarse. Muéstralo u ocúltalo con ⌘⇧K y envía con ⌘↩.
- **Propuestas de Kio:** desde Hoy puedes ver lo que Kio te propuso en este dispositivo, leer cada cambio completo y aplicarlo o descartarlo con confirmación. Si ya se resolvió en el Mac, te lo dice.
- **Convertir capturas:** abre una captura de Bandeja y conviértela en tarea o nota, con el título que quieras. Necesita conexión y Kioku `0.13.0` en el Mac.
- **Papelera:** en Ajustes ves lo borrado y puedes restaurarlo a su carpeta original. Si allí ya hay otra nota, no se toca ninguna. Necesita conexión y Kioku `0.13.0` en el Mac.
- **Deshacer todo:** cuando Kio cambia varias notas en una respuesta, puedes deshacerlo de una vez desde el mismo dispositivo. Al terminar, el chat dice «Deshecho». Si alguna nota se modificó después, no se deshace nada. Necesita Kioku `0.13.0` en el Mac.
- **Tareas:** crea una con el botón `+` y edita su título, vencimiento, prioridad y proyecto desde su ficha. Necesita conexión; si la tarea cambió en el Mac, te avisa y no la sobrescribe. También puedes marcarla como por hacer, en curso, hecha o descartada, incluso sin conexión.
- **Conflictos más claros:** si una nota cambió en el Mac mientras la editabas, la propia nota te avisa y te deja abrir tu versión, que se guarda aparte. En una tarea, el aviso ya no queda tapado por el teclado, y recargarla te pide confirmación si vas a perder cambios.
- **Sin perder lo que escribes:** si cierras el formulario de una tarea con cambios sin guardar, te pregunta antes de descartarlos.
- **Detalles:** Captura rápida se abre lista para escribir, Hoy muestra las propuestas nuevas al terminar Kio y convertir una captura se confirma con un aviso.

## [0.13.0] — 2026-12-23

- **Reuniones:** nueva pestaña en Notas para crear reuniones con fecha, hora y participantes, verlas separadas en próximas y pasadas, y filtrarlas por persona. Cada una es una nota de la carpeta `Meetings`.
- **Decisiones:** nueva pestaña en Kio con lo que has decidido, tanto en tus proyectos como en general. Las que no son de un proyecto se guardan en `Kio/Decisiones.md`.
- **Kio en la web del móvil:** ya no ofrece adjuntar archivos ni usar rutinas, que solo funcionan en el ordenador. Si pegas un archivo, te dice que lo pases desde allí.
- **Carpetas privadas:** convertir una captura desde el móvil ya no puede dejarla dentro de una carpeta que tengas marcada como privada.
- **Papelera y carpetas privadas:** desde el móvil ya no se puede restaurar una nota privada usando un nombre parecido. En el iPhone y el iPad, la papelera solo enseña lo que ese dispositivo puede ver.
- **Kio recuerda cómo quieres que te responda:** si dices «a partir de ahora, dame primero la respuesta corta», lo aplica también en los chats nuevos. Puedes corregirlo o pedirle que lo olvide. «Hazlo más corto» solo cambia esa respuesta. Es privado: solo llega a tus otros dispositivos si pides compartirlo.
- **Guardar es mucho más rápido en bóvedas grandes:** Kioku actualiza solo lo que cambia, sin repasar toda la bóveda. Con 10 000 notas de prueba, guardar una pasó de unos 70 ms a unos 9.
- **Cambios hechos fuera de Kioku:** renombrar una carpeta o cambiar solo mayúsculas desde Obsidian o el Finder ya se refleja bien. Si una nota no se puede leer, queda avisado en el registro.
- **Hoy abre al momento en bóvedas grandes:** con 10 000 notas de prueba, prepararlo pasó de casi 600 ms a unos 20. El calendario lee solo los días que pides. Los resultados y su orden no cambian.
- **La web abre antes:** cada sección se descarga al entrar en ella por primera vez. Abrir Hoy pasa de unos 1.700 KB de código a unos 330, y el Kio en 3D llega justo después. En el móvil, sin conexión puedes usar las secciones que ya hayas abierto en ese dispositivo; si una no se puede cargar, un aviso te deja recargar la página.
- **Volver atrás:** si vuelves muy deprisa a una lista, ya no pierde el punto donde estabas.
- **Notas que desaparecen fuera de Kioku:** si borras o mueves una nota desde el Finder u Obsidian mientras la tienes abierta, Kioku te avisa en lugar de decir «Guardado». Si estabas escribiendo, conserva tu texto y te deja copiarlo o volver a crear la nota. Si el archivo reaparece, no lo sobrescribe.
- **Panel de Kio y formularios:** al abrir el panel ya puedes escribir, y Escape lo cierra desde el primer uso. «Nueva reunión» y «Renombrar» empiezan con el cursor en el título. Los títulos largos de las reuniones se leen en dos líneas.

## [0.12.1] — 2026-12-22

- **Escritorio 0.12.1 · Kio guarda todos los cambios de un borrador:** cuando un borrador cambia varias veces la misma nota (añadir texto, sustituir una frase, anotar decisiones o cambiar propiedades), al decir «aplícalo» se guardan todos; antes podía quedar solo el último. También vale para marcar varios días de un hábito, apuntar avance de lectura y ajustar la vista de una base. La corrección llega con la actualización del Mac, también para lo que pidas desde el iPhone; no hace falta otra build de la app del iPhone.

## [0.12.0] — 2026-12-22

- **Grafo en Mac y iPhone:** el servidor oculta por defecto las filas de bases con carpeta propia; siguen disponibles en Bases. En el Mac y la web, los filtros se separan en «Tipo» y «Carpeta» y cada uno indica cuántos elementos se ven. El control de iPhone requiere Kioku `0.12.0` en el Mac.
- **Hoy:** solo sugiere tareas vencidas, que vencen hoy o que elegiste expresamente para hoy. Cuando no hay ninguna, la sugerencia y las alternativas quedan vacías.
- **Kio en Mac y iPhone:** al pedir un plan para una meta a varios meses, Kio espera tu confirmación antes de dar de alta tareas o guardar otros cambios. La corrección llega con la actualización del Mac.
- **Kio, planes sin fechas inventadas:** al preparar un plan para una meta, las etapas quedan sin vencimiento. Solo se guardan las fechas límite concretas que hayas dicho («antes del 15 de junio»; «en junio», «empiezo el 1 de marzo» o «no vence el 15 de junio» no lo son), y el borrador muestra cada vencimiento antes de que confirmes.

## [iOS 0.3.0 (2)] — 2026-12-22

- **Proyectos en Tareas:** abre un proyecto para consultar su objetivo y separar las tareas pendientes de las de más adelante. «Siguiente paso» destaca una tarea en curso o, si no hay ninguna, una vencida o de hoy, sin repetirla en «Pendientes».
- **Tareas:** las de los próximos siete días quedan a mano. Las posteriores se agrupan por mes en «Más adelante», plegado por defecto; al buscar, las coincidencias aparecen directamente. La franja de Captura rápida evita que el texto de la lista se vea detrás del botón.
- **Grafo:** el menú permite volver a incluir las filas de bases ocultas. Para probarlo, actualiza primero Kioku en el Mac a `0.12.0`. Comprueba en el iPhone que puedes alternar el filtro y que las filas siguen disponibles en Bases.

## [0.11.1] — 2026-12-20

- **Escritorio 0.11.1 · Kio comprueba antes de escribir:** por defecto, ante una pregunta o una petición que no se reconozca como orden concreta (incluidos encargos exploratorios, ambiguos, en bloque o que mezclan notas, tareas, agenda o bases), Kio consulta primero lo que ya tienes, pregunta lo imprescindible si falta un dato y prepara un **borrador** en el chat sin escribir nada. El servidor retiene esas escrituras aunque el modelo lo intente —tampoco se cambian recuerdos ni rutinas durante un borrador—, muestra exactamente qué se añadiría o modificaría y pide una sola confirmación; al decir «aplícalo» se aplica solo lo mostrado, con un solo Deshacer, y un reintento no duplica nada ni aplica un borrador cuyo destino cambió. Las consultas de solo lectura (como «¿Qué tareas tengo pendientes?») se separan de los encargos ambiguos: bloquean cualquier intento de escritura o propuesta sin dejar nada pendiente, ni siquiera si el modelo intenta crearla, mientras que «ayúdame a organizar mis tareas» sí puede acabar en un borrador para revisar. Las órdenes concretas y pequeñas y la captura rápida siguen ejecutándose directamente, y borrar sigue necesitando aprobación. Funciona con los motores nativo y Hermes, desde el Mac y desde el iPhone vinculado.
- **Escritorio 0.11.1 · Kio con opciones y formato útil:** si hay una decisión real, Kio ofrece 2–3 opciones numeradas que puedes elegir con el número o con tus palabras; en el Mac y la web las opciones se pueden tocar sin dejar de mostrar el texto, y en el iPhone se leen como parte de la respuesta. Las comparaciones y los planes pueden usar listas, tablas o citas sencillas: el panel de Kio del Mac, la web y el iPhone las muestran legibles, también mientras se genera la respuesta y al reabrir el historial. Elegir una opción no equivale a autorizar cambios: si hay un plan concreto, se muestra como borrador y se confirma aparte con «Aplicar estos cambios» o «aplícalo». Funciona con la build iPhone `0.2.0 (1)` ya instalada; no hace falta otra build de la app nativa.
- **Escritorio 0.11.1 · Kio no escribe suposiciones:** los borradores guardan las operaciones exactas (también mover notas, cambiar bases o crear bases con filas) y cualquier destino modificado desde la propuesta aborta el lote sin tocar nada.

## [0.11.0] — 2026-12-20

- **Escritorio 0.11.0 · Kio recuerda preferencias en todos tus dispositivos:** desde el chat del Mac o del iPhone vinculado puedes pedirle a Kio que recuerde, consulte, corrija u olvide una **preferencia compartida**. Los recuerdos existentes y los privados siguen solo en el Mac; compartir uno se elige explícitamente. Un chat nuevo en el otro dispositivo la aplica sin repetirla y sigue ahí tras reiniciar. Las escrituras compartidas solo se hacen por petición explícita del mensaje (nunca por una página o un adjunto), se comprueban en el servidor y Kio solo confirma lo que quedó guardado. En el Mac, **Lo que Kio sabe de ti** permite filtrar y revisar las compartidas, corregirlas, dejar de compartirlas u olvidarlas. Funciona con los motores nativo y Hermes.
- **Escritorio 0.11.0 · Búsqueda en Internet desde el iPhone:** Kio puede buscar, abrir páginas públicas y citar fuentes desde el chat de un iPhone vinculado, con los mismos ajustes, protecciones de red y controles de Internet del Mac. Si Internet está desactivado o la búsqueda falla, lo dice claramente; si se revoca el iPhone durante la consulta, no puede seguir operando ni recibe el resultado. Funciona con la build iPhone `0.2.0 (1)` ya instalada: no hace falta otra build de la app nativa para este cambio.
- **Escritorio 0.11.0 · Fuentes autorizadas por tema:** las preferencias compartidas del tipo «para temas espirituales, bíblicos o religiosos usa solo jw.org y wol.jw.org como fuentes; para el resto busca donde convenga» se aplican en el servidor a resultados de búsqueda, páginas abiertas, redirecciones, enlaces y citas de los dos chats. Se rechazan dominios con prefijos engañosos o parecidos; si no hay resultados válidos en esas fuentes se dice sin buscar fuera, y otros temas siguen usando la búsqueda general. No hay ninguna preferencia de fuentes predeterminada.

## [iOS 0.2.0 (1)] — 2026-12-18

- **Progreso de Kio en el iPhone:** el chat muestra cuánto lleva la consulta, cuándo espera al modelo y la última actividad, como buscar notas o crear una tarea. Para ver el detalle completo, actualiza primero Kioku en el Mac a `0.9.0`. Con un Mac anterior, el chat sigue funcionando y el iPhone muestra el tiempo transcurrido.
- **Carpetas y etiquetas en el iPhone:** en Notas puedes explorar la estructura de tu bóveda y combinar una carpeta, una etiqueta y el buscador. Las carpetas incluyen sus subcarpetas y los filtros no cambian tus archivos. Requiere Kioku `0.9.0` en el Mac; con un Mac anterior puedes seguir consultando y buscando sin filtros.
- **Grafo en el iPhone:** entra en Notas → Explorar → Grafo para ver los enlaces entre tus notas y recursos. Puedes acercar, resaltar conexiones, abrir una nota o cambiar a la lista. Las notas privadas del Mac no aparecen. Necesita conexión con Kioku en el Mac, pero no una actualización del Mac para el grafo.
- **Captura rápida en el iPhone:** escribe en una hoja compacta y vuelve a lo tuyo al guardar. Si el Mac no responde, la captura queda en el iPhone y se envía al volver la conexión. Si Kio no puede organizarla, sigue en Bandeja. El permiso de un modelo externo se elige una vez en Kio o Ajustes y se puede retirar desde Ajustes. Requiere actualizar primero Kioku en el Mac a `0.9.0` para el envío directo y el ordenado; con un Mac anterior, las capturas quedan en el iPhone para reintentarlas después de actualizar.

## [0.10.0] — 2026-12-19

- **Escritorio 0.10.0 · Seguir escribiendo al volver a una nota:** si sales de una nota mientras escribes y vuelves por «Atrás» o desde Notas, se abre directamente en edición, en la misma nota y con el cursor donde lo dejaste. Pasar a lectura olvida ese estado. Funciona igual en el móvil y sigue al renombrar la nota.
- **Escritorio 0.10.0 · Volver atrás desde una nota:** si abres una nota desde un proyecto (o desde cualquier pantalla), arriba tienes «‹ Kioku», con el nombre de la pantalla de la que vienes. Te devuelve allí con el scroll que tenías. También funciona con ⌘[ o ⌥←. Si renombras la nota, «Atrás» sigue llevando al proyecto. Si no hay pantalla anterior, te lleva a su sección (Notas, Proyectos o Tareas).
- **Escritorio 0.10.0 · El diario de Kio, aparte de tus notas:** las notas que Kio escribe en `Kio/Diario/` ya no salen entre tus notas ni en el grafo. En Notas, una línea te dice cuántos días tiene y abre su propia lista, «Diario de Kio». Cada día lleva un aviso que dice quién lo escribe, que no es una nota tuya, dónde se deshacen sus cambios y que puedes borrarlo. En el iPhone ya quedaba fuera de «Tus notas» y de la búsqueda, y ahora también del grafo. Tu propio diario no cambia.
- **Escritorio 0.10.0 · Indicador de contexto que se entiende:** junto al modelo ves los tokens que ocupa la conversación y el porcentaje de la ventana, por ejemplo «8,3k · <1 %», en vez de un «1 %» que parecía no moverse. Al pasar por encima, el indicador explica qué mide, cuántos tokens de ese encargo salieron de la caché del proveedor (si el proveedor lo dice) y qué hacer si se llena. Funciona igual en el panel de Kio del Mac y en el chat web.
- **Escritorio 0.10.0 · Kio cancela citas y entiende la prioridad:** si le pides cancelar o quitar una cita o un bloque del calendario, Kio la borra (va a la papelera y se puede deshacer) en vez de renombrarla «cancelada». Al crear o cambiar una tarea entiende «prioridad alta, media o baja». Y al crear una base respeta las columnas que nombras, aunque una parezca el título.
- **Escritorio 0.10.0 · Kio más rápido:** con el mismo modelo, Kio tarda de mediana un 39 % menos por encargo y responde a un saludo o a una pregunta general en menos de 2 s. Kio usa la caché del proveedor, tiene unas instrucciones más cortas con las mismas reglas y, con deepseek en Command Code, razona en nivel bajo. Además, si le pides cambiar algo que no existe, te lo dice y pregunta antes de crearlo.
- **Escritorio 0.10.0 · Cambios de Kio plegados:** cuando Kio cambia algo, debajo de su respuesta aparece una sola línea, por ejemplo «3 cambios · Ver detalle y deshacer». Al pulsarla ves cada cambio con su «Deshacer» y «Deshacer todo», que sigue pidiendo confirmación. La respuesta de Kio queda arriba y se lee sin desplazarte. Funciona igual en el panel de Kio del Mac y en el chat web.

## [0.9.0] — 2026-12-18

### Portada actualizada
- **Portada nueva, corta y viva:** arriba, un grafo de notas que sigue al puntero y Kio flotando (tócalo y el grafo se dispersa); debajo, una conversación con Kio que explica qué es Kioku, qué pasa con tus datos y cómo instalarlo en Mac, iPhone o Linux. Se maneja solo con botones de respuesta, sin escribir. «Instalar gratis» salta directo a elegir el dispositivo. Respeta el tema claro u oscuro y «reducir movimiento». Si el enlace público de TestFlight no es válido, Kio explica que la beta va por invitación y no muestra un botón roto.

### Instalación y versiones (escritorio)
- **Canal estable de Mac y Linux:** las instalaciones configuradas para seguir releases publicadas reciben avisos por número de versión y descargan el commit exacto de la etiqueta, sin instalar las versiones de prueba.
- **Guía de instalación y publicación:** separa GitHub Releases en escritorio de TestFlight en iPhone y recoge cómo preparar cada actualización.

### Actualizar ahora instala lo que anuncia
- «Actualizar ahora» descarga el commit exacto que te ofrece (antes pedía «lo último de main», que GitHub puede servir con caché justo después de publicar y acababa instalando una versión anterior). Cada instalación guarda la fecha de su versión, así que ya no ofrece «actualizar» a una más antigua que la tuya.

### iPhone: Kio no se corta al salir de la app
- **Sal cuando quieras:** si sales, bloqueas el iPhone, pierdes la red o iOS cierra la app mientras Kio responde, el Mac termina la respuesta y la app la recoge al volver, con sus fuentes y sus acciones para deshacer. Nunca reenvía el mensaje. Retirar el acceso o cambiar la privacidad sigue cancelando la consulta.
- **Si algo falla de verdad**, se dice qué pasó y se ven los cambios que Kio llegó a hacer.
- **Escribir notas en el iPhone, sin símbolos:** al editar ves títulos, negritas, listas y casillas ya formateados; las marcas solo asoman en gris en la línea donde escribes. La barra lleva nombres (Título, Negrita, Lista, Casilla y Más) y botones de Deshacer y Rehacer; pulsar otra vez un formato lo quita, y «Título» deja elegir el nivel. Intro sigue la lista o las casillas y un Intro en vacío sale. «Nueva nota» es el mismo editor. Las casillas se marcan con un toque también al leer, la nota abierta se actualiza si cambia en el Mac, y lo que escribes se recupera si la app se cierra.
- **Tareas sin sobresaltos:** marcar una tarea que ya cambió en el Mac no crea copias; se puede marcar sin conexión aunque no abrieras su nota, y sale un aviso con «Deshacer». Hoy, Tareas y Agenda se actualizan solas al volver a la app o al recuperar la conexión.
- **Agenda sin conexión:** guarda el día para verlo sin red, mantiene siempre a mano las fechas y «Hoy», y explica bien los eventos que duran varios días o cruzan la medianoche. Mientras reintenta, el aviso de «sin conexión» se queda quieto en vez de parpadear.
- **Notas con un toque:** la lista y el buscador abren la nota directamente; la búsqueda avisa cuando hay más de 30 resultados y no enseña símbolos. «Mover a la papelera» desde la ficha ya funciona, también sin conexión.
- **Conexión con el Mac más clara:** al emparejar puedes cancelar mientras dice «Conectando…» y avisa si el Mac no contesta en 15 s. El código QR sigue valiendo sus 5 minutos aunque Kioku se reinicie en el Mac (solo se guarda su huella, nunca el código). Si retiras el acceso desde el Mac, el iPhone sale a la bienvenida enseguida. Ajustes ya no lista como pendientes los cambios enviados, y la bienvenida dice «Se borró 1 cambio» en singular.
- **Se lee mejor en el iPhone:** las bases de tablero salen agrupadas por su columna, las ideas de la Bandeja y las filas de una base ya no dicen «Sin clasificar», la tarjeta de un proyecto muestra lo último de su bitácora («Cajas del salón empaquetadas · ayer, 17:34») y las «Propiedades» de una nota usan palabras normales («Creada: 17 dic 2026») con las etiquetas como fichas.
- **Chat con Kio en el iPhone:** al reabrir la app vuelves a tu conversación y a lo que estabas escribiendo; abrir otra conversación no borra tu borrador. Botón «Detener» mientras Kio responde (solo para ese iPhone; lo que ya hizo se queda, con su Deshacer). La respuesta se ve con formato mientras llega y solo te lleva al final si ya estabas abajo («Ir al final» si subiste a leer). Los mensajes larguísimos se recortan con «Ver todo» y ya no congelan la app. Preguntar desde una nota muestra su nombre, no la ruta del archivo.
- **Escribir notas en el Mac, sin símbolos:** al editar ves la negrita, los títulos y las casillas ya formateados; los asteriscos y almohadillas solo asoman, en gris, en la línea donde escribes. Barra de botones encima del texto (Título, Negrita ⌘B, Cursiva ⌘I, Lista, Casilla, Cita, Enlace, Deshacer y Rehacer); pulsar otra vez un botón quita el formato. Intro sigue la lista o las casillas y dos Intro salen de ella. Las casillas se marcan con un clic también al leer.
- **La nota conserva su nombre:** escribir un título dentro ya no la renombra, y en la lista y el buscador no salen símbolos.
- **Arreglo en el editor de notas:** los botones de formato (Título, Negrita, Lista…) ya no te mandan al final de la nota ni borran el historial de deshacer; el cursor se queda donde estaba.
- **Arreglo:** continuar una conversación guardada desde el iPhone sigue el mismo hilo, en vez de empezar otro que no salía en la lista.

### Kio Clásico: el bot de pelo en 3D
- **Nuevo Clásico (el de por defecto):** el bot de StackD como un sólido 3D con una capa corta de pelo, pintado en vivo con WebGL. Gira la cabeza hacia el cursor y lo que escribes, parpadea, abre más los ojos al escuchar y los cierra al dormirse; el aura, los destellos y el resto de movimientos de Kio van encima como en los demás diseños. Los otros 30 diseños no cambian, y quien ya tenía elegido el Clásico lo ve nuevo sin tocar nada.
- **Ligero:** va en su propio fichero (`bot-fury.js`, ~550 KB, three.js incluido) que solo se descarga al hacer falta, comparte un único contexto WebGL entre todos los Kio de la página y en reposo no repinta. Sin GPU de verdad, o si el fichero no llega, se ve el PNG de siempre.
- **Forma y color a tu gusto:** al elegir el Clásico en Ajustes → Kio salen sus 10 formas (esfera, dodecaedro, icosaedro, cojín, píldora, arco, gota, triángulo, nube y trébol, cada una en 3D) y 6 colores más un selector libre. Los ojos no se eligen: van pintados en el pelo y cada forma coloca los suyos. Sin 3D (sin GPU) se explica y no se ofrece. Se guarda en el daemon y lo comparten la web y el Mac.
- **Kio flotante del Mac en 3D:** el panel flotante aloja el bot en un WebView transparente (mismo código que la web), con tu forma y color, y sigue gestionando él los clics, el arrastre y los archivos soltados. Sin GPU, el PNG de siempre.
- **iPhone:** la web del móvil y la app nativa muestran el Kio que elegiste en el escritorio (mismo diseño, forma y color, en 3D y animado), y lo siguen si lo cambias. La web tiene un interruptor para usar uno propio; la app lo lee con `GET /api/kio-look` (solo lectura) y lo pinta en un WebView limitado a esa página del Mac emparejado. Sin conexión, el sello de siempre.
- **Linux** sigue usando `classic.png`, ahora un fotograma exacto del bot nuevo (se regenera con `scripts/render-kio-fur.mjs`, ver `docs/kio-appearances.md`).
- Nueva dependencia: `three` (y `@types/three` para el tipado).

### Kio como punto de entrada
- **Captura rápida única:** un solo campo en lenguaje natural (`c`, la barra lateral, el botón flotante del móvil, Quick y el iPhone). Kio crea o cambia lo que haga falta y puedes seguir la conversación ahí mismo. Si no está disponible antes de empezar, el texto se guarda tal cual en «Sin organizar»; si el resultado es incierto, se avisa y no se reenvía.
- **Vistas de consulta:** Tareas, Proyectos, Calendario y Bases ya no tienen formularios, arrastre ni celdas editables. Siguen la casilla de «hecha», los filtros, el foco, la papelera y los enlaces. A mano se escriben las notas, los recursos y el diario, con un modo «Sin distracciones». Las etiquetas, el icono y las propiedades se cambian con Kio.
- **App de Mac:** «Captura rápida» (⌘N) en el menú de Kioku y en la barra superior.
- **Agenda:** Kio mueve y renombra citas y termina bloques, con Deshacer.
- **Kio te escribe primero** (opcional, en Kio → Rutinas): sugerencias a partir de tu agenda, tus recuerdos y tus intereses recientes. Como máximo dos al día, de 8:00 a 21:00, nunca durante el foco y sin cambiar nada.
- **Arreglo:** cambiar de sección justo al cargar la página ya no deja la pantalla en la sección anterior.

### Arreglos tras la revisión con diez probadores
- **Captura:** una tarea larga ya no pierde el final del texto. Las tareas añadidas desde un proyecto van siempre a ese proyecto, aunque su título lleve corchetes o esté repetido. `!pasado manana` se entiende sin ñ y Quick no guarda un prefijo vacío.
- **Kio:** si dice que ha recordado, olvidado o va a hacer algo sin usar ninguna herramienta, Kioku lo detecta y lo aclara. Al detenerlo, la respuesta a medias queda marcada como cancelada.
- **Foco:** `f` e «Iniciar foco» empiezan con la tarea sugerida. «Checkpoint guardado» solo aparece si se guardó.
- **Notas:** renombrar con espacios, acentos, `%` o `#` abre la nota en su sitio. Las notas nuevas se nombran solas también en el móvil y si el título ya existe. Lo escrito mientras se guarda no se pierde al salir. Borrar desde la nota ofrece «Deshacer».
- **Tareas:** la confirmación de borrar queda por encima del formulario, el tablero muestra todas las tarjetas («Ver N más»), reabrir devuelve el estado anterior (en ese navegador) y el filtro ignora los acentos.
- **Bases:** borrar una opción limpia los filtros que la usaban, «Agrupar por» funciona en Lista, un filtro sin valor no vacía la tabla y en el móvil el tablero va en una columna.
- **Calendario:** año en los títulos cuando hace falta, salto a una fecha, duración real al cruzar medianoche y áreas sin nombres repetidos. En el móvil ya no se ofrece editar ni borrar, que es del ordenador.
- **Búsqueda, atajos y grafo:** menos resultados sin relación, tipos en español, ayuda de atajos en tabla, más destinos en la paleta, aviso en rutas y grafos que no existen y etiquetas que no se pisan.
- **Ajustes, demo y móvil:** «Salir de la demo», «Buscar actualizaciones» no se queda bloqueado y explica los fallos de red, cada pantalla empieza arriba y los controles del móvil miden 44 px.

### Escritorio más claro, con las ideas del iPhone
- **Barra lateral:** «Anotar» y «Buscar» arriba, siempre a la vista. Debajo, lo de cada día en el mismo orden que las pestañas del iPhone (Hoy, Notas, Kio, Tareas, Calendario) y, aparte, Proyectos y Bases. Ajustes queda al pie, y Conexiones es una de sus pestañas.
- **Hoy en dos columnas:** a la izquierda la caja de Kio, el siguiente paso y lo que retomar; a la derecha la agenda de hoy (antes solo en el móvil), lo pendiente, lo que está sin organizar y los hábitos. Si no hay ancho, una columna.
- **Ficha lateral:** al pulsar una tarea (en Hoy, Tareas o un proyecto) o algo sin organizar, se abre al lado de la lista en vez de taparla. La fecha, la prioridad, el estado, el proyecto y el título se guardan al cambiarlos, y desde ella se empieza un foco, se abre la nota, se pregunta a Kio o se mueve a la papelera. Esc la cierra. En el móvil y en ventanas de menos de 721 px sigue el formulario.
- **Tareas agrupadas por cuándo tocan** (En curso, Vencidas, Hoy, Próximas, Sin fecha), como en el móvil, en lugar de una sola lista de pendientes.
- **Menú «⋯»** en filas, tarjetas y cabeceras: sustituye al botón «Borrar» repetido en cada línea y reúne abrir, preguntar a Kio, ver en el grafo, renombrar y papelera. En los tableros también mueve la tarjeta de columna sin arrastrar.
- **Preguntar a Kio** desde una fila o la ficha deja la pregunta empezada con la ruta de la nota; nunca envía nada solo.
- **Calendario:** a la vista quedan Día/Semana, moverse y crear; la vista de lista, el fin de semana, el primer día y las áreas pasan al «⋯».
- **Demo:** Kio ya responde y sus pantallas no se rompen (faltaban su estado y su conversación, y al navegar después Ajustes salía en blanco).

### CRUD de notas, tareas, proyectos y filas de bases
- **Borrar desde todas partes** (escritorio web/Mac): botones «Borrar» en Notas, Tareas (lista, tabla, tablero y formulario), Proyecto y filas de Bases; además del enlace visible en la nota. Todo va a `.kioku/trash` y ofrece **Deshacer** en escritorio.
- **Papelera visible** (`#/papelera`, pestaña de Notas): lista lo borrado con título, tipo, ruta original y fecha, y permite **Restaurar** en su carpeta original. `GET /api/trash` y `POST /api/note/restore` (solo escritorio; el móvil no lista la papelera). Cada entrada guarda metadatos para no confundir rutas con `__`.
- **Borrado en el iPhone/iPad** (PWA móvil y app nativa): botón de borrar en la ficha de elemento y en la nota, con confirmación. Usa la operación móvil `kind: "delete"` idempotente y encolable sin conexión: comprueba el `baseHash`, rechaza con 409 si la nota cambió (sin crear copia de conflicto) y mueve a la papelera de Kioku. Se puede restaurar con `POST /api/note/restore` (también desde el móvil). El borrado directo de escritorio (`POST /api/note/delete`) sigue vetado al móvil.
- **Decisión D-19 actualizada**: el rol `mobile` ya puede borrar notas mediante `/api/mobile/operation` y restaurarlas; sigue sin poder listar la papelera, usar el asistente, las rutas de mantenimiento ni tocar carpetas privadas. `D-11` se conserva: nunca se borra definitivamente del disco.

### Kioku en el iPhone (app nativa) y Kio
- **Barra de formato en el editor de notas**, pegada al teclado: título (cicla `#`, `##`, `###`), negrita, cursiva, código, lista, casilla, cita y enlace `[[…]]`. Actúan sobre la selección y, pulsadas otra vez, quitan la marca; sin selección dejan las dos marcas con el cursor en medio.
- **Los avisos de captura ya no quedan en mitad de la pantalla:** «Se guarda en el Mac» y los errores del formulario van al pie, junto al teclado.
- **Ficha de elemento:** tocar una fila de cualquier lista (tarea, evento, bloque, proyecto, nota, fila de una base) ya no abre la nota de golpe. Abre una ficha que dice qué es y ofrece abrir la nota, marcar la tarea como hecha o por hacer y preguntar a Kio.
- **Historial de conversaciones de Kio.** En el iPhone, botón «Conversaciones» en el chat: el servidor guarda cada turno del móvil en `.kioku/conversations` con su rol y su huella de privacidad, y el rol `mobile` solo lista y abre las suyas (sin `id` no hay conversación activa; fuera de su huella, 404). En el Mac, menú «Conversaciones anteriores» en el panel de Kio, que también puede abrir las del móvil. Seguir desde el Mac un hilo del móvil muestra la transcripción, pero el contexto del modelo empieza de cero allí.

### Cierre: Kio fiable con qwen3.5:9b real, búsqueda que encuentra y menos ruido
- **Ollama por su API nativa con 16.384 tokens de contexto.** Por «chat completions», Ollama ignora `num_ctx` y se queda en 4.096 tokens. El prompt de Kio con sus herramientas ya ocupa unos 3.975, así que con el modelo real casi todas las respuestas llegaban vacías («(El modelo no devolvió texto.)»). Ahora el motor nativo usa `/api/chat` con `num_ctx` (cambiable con `KIOKU_OLLAMA_NUM_CTX`). qwen3.5:9b pasa de 5,6 a 6,6 GB en memoria.
- **Kio no afirma lo que no ha hecho.** Si dice «he creado…» o «Creada la tarea…» sin haber ejecutado ninguna herramienta, Kioku se lo hace notar una vez. Si insiste, la respuesta dice claramente que no se ha cambiado nada. Si el modelo termina sin texto, Kioku resume lo que de verdad se hizo, con las rutas que devolvió Kioku. Las propuestas aparecen como «Pendiente de tu aprobación», nunca como «Hecho». Si la consulta se corta, el error dice lo que ya se había cambiado.
- **Kio conoce tu espacio:** el prompt incluye las bases, los hábitos por su nombre (para usar `log_habit` en vez de crear una nota) y qué propiedad lleva el progreso de lectura. También los próximos 7 días con su nombre, para que «este viernes» no se calcule a ojo.
- **`log_progress` (herramienta nueva de Kio):** «he leído Juan 3» guarda Juan → 3 por el nombre exacto de la fila (Juan no es 1 Juan). Guarda el mayor entre lo que había y lo nuevo, nunca pasa del total de capítulos y se puede deshacer. Con `set_props`, el modelo real llegó a escribir 21 (el libro entero).
- **Razonamiento activado** (como trae el modelo): sin él, qwen3.5:9b respondía preguntas sobre tus datos sin consultarlos y se inventó tareas y notas. Cuando anuncia una acción y se para, Kioku repite esa vuelta sin razonamiento, solo si ya leyó datos y aún no cambió nada. `KIOKU_OLLAMA_THINK=0|1` lo fuerza.
- **Menos avisos en falso:** el detector de «dice que lo hizo» ya no salta con descripciones («ninguno ha sido marcado», «los que están registrados»). En una pregunta que solo lee se queda la primera respuesta, y se quita el «Entendido.» con que el modelo contesta al aviso.
- **Llamadas a herramienta mal escritas:** a veces Ollama no entiende la llamada que escribe qwen3.5:9b («XML syntax error…») y corta la respuesta. Kioku repite la petición (hasta dos veces) en vez de enseñarte el error.
- **Búsqueda:** ya no exige que aparezcan todas las palabras. Se ignoran las palabras vacías y la lista se completa con las notas que tienen alguna, siempre por debajo de las que las tienen todas. En 32 preguntas sobre 40 notas, el acierto en el top 5 pasa de 0,47 a 1,00 con palabras clave y de 0,00 a 0,88 con preguntas naturales. Se evaluaron los embeddings locales y no se añaden por ahora: [`docs/research/03-embeddings-busqueda.md`](docs/research/03-embeddings-busqueda.md).
- **Notas sin ruido:** las filas de las bases que tienen carpeta propia (los 66 libros de la Biblia, cada hábito) ya no inundan la lista de Notas. Se ven en Bases y una línea enlaza a ellas. Los chips de carpeta solo aparecen si hay más de una carpeta.
- **El título de la nota siempre se ve** (escritorio y móvil), salvo que el texto ya empiece por él. «Hoy» muestra la fecha como «miércoles, 18 de noviembre».

### Kioku en macOS (app nativa con Kio)
- **Kioku.app nativa** (SwiftUI/AppKit, `macos/`): Kio flota sobre las ventanas en un `NSPanel` que no activa la app. Está en todos los escritorios, queda debajo de las apps a pantalla completa y nunca roba el foco. Tiene su conversación (Deshacer, propuestas con doble confirmación, Detener) y el atajo global ⌥⌘K. Incluye la ventana de Kioku (la web local en un WKWebView), un menú en la barra superior y una ventana **Estado y configuración** que guía la bóveda, el arranque con macOS, Ollama con `qwen3.5:9b` y el modelo del asistente. Mismo daemon, mismo agente y misma conversación que en Linux y la web. Guía: [`docs/macos.md`](docs/macos.md).
- **`kioku service` en macOS con launchd:** LaunchAgents `local.kioku.daemon` (puerto 47800, se relanza si cae) y `local.kioku.app` (Kio al iniciar sesión). Un arranque antiguo de Kioku (p. ej. `com.ezequiel.kioku-server`) solo se sustituye con `--replace-legacy`, y su plist se guarda para poder volver atrás.
- **`kioku assistant model ollama [modelo]`:** deja el asistente en Ollama local (por defecto `qwen3.5:9b`) con el mismo override que el panel de gestión del modelo.
- `kioku companion` en macOS gobierna Kioku.app con el mismo contrato que el overlay de Linux. Las notificaciones de escritorio en macOS usan `osascript` y le pasan el texto como argumentos. `kioku open` en macOS usa `open`.
- El instalador compila la app nativa si el Mac tiene las herramientas de Xcode; `scripts/build-macos-native.sh` la construye a mano.
- CI `macos-native`: pruebas de Swift y de Node, construcción y una prueba de humo en macOS 15 real, con launchd, un daemon aislado y un Ollama simulado.
- Corregido: un `KIOKU_HOME` vacío ya no hace que se use la carpeta actual como bóveda.

### Kioku Companion y modelo local
- **Kio, el compañero de Kioku.** El asistente tiene un personaje que refleja su actividad real (reposo, te escucha, pensando, respondiendo, espera tu decisión, hecho, error) y un panel compacto para hablarle. Vive dentro de Kioku (tecla `.`) y, en Hyprland/Omarchy, también en el escritorio.
- **`kioku companion [start|stop|toggle|focus|panel|status]`:** Kio flotando sobre tus ventanas (GTK4 + Layer Shell). Se arrastra y recuerda su sitio; solo su cuerpo recibe clics (lo transparente los deja pasar); el panel permite conversar, detener una consulta, deshacer lo que hizo y confirmar propuestas (lo que borra, mueve o reemplaza pide una segunda pulsación). Queda debajo de las aplicaciones a pantalla completa, te sigue entre escritorios virtuales y se retira cuando Kioku está en primer plano. Guía: [`docs/companion.md`](docs/companion.md).
- **Un solo agente, compartido.** La conversación, el estado y los ajustes viven en el daemon: lo que se pregunta en el escritorio aparece en la pestaña Asistente y al revés. Modos **visible**, **concentración** (mínimo y en silencio; una sesión de foco lo activa sola) y **oculto**, comunes a todas las interfaces. Rutas nuevas `GET /api/assistant/state|conversation|conversations|companion|models` y `POST /api/assistant/cancel|listening|conversation/new|conversation/select|companion|companion/presence`.
- **Credencial limitada para el escritorio** (`.kioku/secret-companion`): conversar, ver el estado, deshacer y confirmar; nada de leer o escribir notas directamente ni de cambiar el modelo. El overlay solo habla con `127.0.0.1`, se reconecta solo y no entrega la credencial si el daemon que anotó el puerto ya no vive. `kioku companion stop --revoke` la retira.
- **Motor nativo para modelos locales.** Con Ollama (o cualquier endpoint «chat completions») Kioku habla directamente con el modelo, con respuesta por fragmentos, cancelación, reintentos ante caídas y mensajes de error que dicen qué hacer; el modelo solo puede pedir herramientas de Kioku. Codex y el resto de proveedores siguen por Hermes; `"engine": "auto"|"native"|"hermes"` en `.kioku/assistant.json` lo fija. No hay cambio automático de proveedor. Guía: [`docs/assistant-local.md`](docs/assistant-local.md).
- **`kioku assistant status`** informa del motor, proveedor, modelo y destino activos (y de si es local o remoto) en vez de comprobar solo Hermes.
- Las conversaciones de escritorio se guardan en `.kioku/conversations/` (hasta 400 mensajes cada una).

### Bases (JARV-35)
- **Estructura editable desde la tabla** (solo escritorio): columna final «+» para añadir una propiedad (nombre y tipo) y menú en cada cabecera para renombrar, cambiar el tipo, ordenar, ocultar en la vista y borrar. Los cambios que reescriben notas piden confirmación y ofrecen «Deshacer». El rol móvil no puede editar la estructura (el servidor lo rechaza) y conserva el selector nativo en las celdas.
- **Opciones con color:** editor de opciones en el menú de las propiedades de selección y multiselección (renombrar, subir/bajar, borrar con la opción de conservar o vaciar el valor en las notas y «Nueva opción»). El color (paleta de 8 o sin color) y los chips coloreados en la celda de la tabla, la lista y el tablero, en tema claro y oscuro, son solo de la selección simple; la multiselección no pinta colores.
- **Selector de la celda con «Crear»:** el valor de una selección es un chip que abre un selector con filtro; si lo escrito no coincide con ninguna opción se ofrece **Crear «…»**, que la añade al esquema y la asigna a la fila.

### Asistente central (JARV-34)
- Hermes conserva el papel de agente con proveedor y modelo configurables; claves aisladas por proveedor y sin guardarlas en la configuración de la bóveda.
- Chat, Deshacer y aprobación de propuestas desde el móvil emparejado, con privacidad y memoria separadas por política de exclusiones. Sin chat offline ni preguntas en cola.
- Lanzamiento aislado en Mac mediante Docker Desktop (requiere preparación manual y validación real en macOS); Linux mantiene `bwrap`.
- Rol de organización y reflexión: no reescribe notas sin petición explícita; las acciones críticas siguen requiriendo aprobación.

## [0.8.0] — 2026-11-04

### Avisos y asistente (MVP)
- **Avisos de eventos y tareas** (escritorio y iPhone): aviso antes de cada evento o bloque (10 min por defecto) y resumen diario de tareas de hoy y vencidas (9:00 por defecto). Cada aviso sale una vez por canal y sobrevive a reinicios; configurable en `.kioku/notifications.json`.
- **Web Push al iPhone** sin dependencias: cifrado aes128gcm (RFC 8291, comprobado contra el vector del RFC), VAPID ES256, solo servicios push conocidos por https, claves en `.kioku/vapid.json` (0600). Lo privado del móvil nunca va en un aviso; si un canal no puede saber qué es privado no envía nada. `kioku pair --revoke` borra las suscripciones. Rutas nuevas para el móvil: `POST /api/push/subscribe|unsubscribe`.
- **Asistente con calendario:** herramientas `list_events` (lectura) y `create_event` (reversible con Deshacer).

### Tareas
- **Formulario de tareas en el sitio** (también desde el móvil): crear y editar una tarea (título, estado, fecha, prioridad, proyecto, área) sin salir de la lista, la tabla o el tablero. El servidor sigue rechazando carpetas privadas y relaciones ocultas para el rol móvil. Rutas `POST /api/task/create|update` añadidas a la lista blanca del móvil.

### Calendario
- **Hoja del evento en el móvil:** con una hoja o diálogo abierto el fondo no se desplaza y el scroll se queda dentro; el campo de hora «HH:mm» ya no recorta las cifras.
- **Uso diario del lateral** (JARV-27): completar una tarea sin salir del calendario, sin terminar su bloque; vencimientos legibles («hoy», «mañana», día de semana o fecha) relativos al día actual, no al día seleccionado.
- **Tareas simples desde el calendario** (JARV-27): título literal, fecha/estimación/proyecto opcionales, panel de pendientes con edición inline, arrastre a Día/Semana y alternativa «Programar». El detalle permite enlazar o crear una tarea también dentro de un evento. Las escrituras nuevas son solo de escritorio y en línea; tarea y bloque conservan su finalización independiente.
- **Prioridades con nombres** (JARV-28): Alta / Media / Baja y Sin prioridad en las propiedades; etiquetas legibles en listas, tabla y tablero. Se conservan los datos numéricos y los atajos de captura `p1/p2/p3`.
- **Guardas y teclado** (JARV-27): las nuevas operaciones de editar/enlazar validan el hash incluso si no hay cambios; cancelar la edición de una tarea devuelve el foco al botón «Editar» de la misma fila.
- **Crear y editar eventos en el sitio** (JARV-26). La vista Día tiene una cuadrícula horaria: arrastra en un hueco (o haz clic) y escribe el título + Enter, o usa la línea «Añadir rápido» con texto natural («gym mañana 18-19»). Un clic abre el panel con todos los campos editables; las actividades se mueven arrastrando, se redimensionan por el borde (pasos de 15 min, Esc cancela), se duplican y se borran con «Deshacer». La lista sigue disponible como vista alternativa. Nuevas rutas de escritorio `/api/calendar/update|delete|restore`.
- **Hora en 24 h y semana completa** (JARV-25). Los campos de inicio y fin separan fecha y hora (HH:mm), así que ya no aparece AM/PM. La vista Semana muestra de lunes a domingo; se puede ocultar el fin de semana y empezar la semana en domingo (se recuerda en el navegador).

### Despliegue
- Añadida una configuración Docker Compose para probar Kioku localmente en macOS con Docker Desktop, y otra para un despliegue privado con Dokploy y Tailscale. Las guías están en [`docs/local-macos.md`](docs/local-macos.md) y [`docs/dokploy.md`](docs/dokploy.md).

## [0.7.0] — En desarrollo

### Añadido
- Edición móvil y cambios explícitos de estado de tareas con borradores y operaciones persistentes en IndexedDB. El envío usa identificadores idempotentes y comprueba el hash; ante un conflicto conserva el original y crea una copia.
- «Más» muestra cambios pendientes, rechazos y copias de conflicto; permite confirmar el descarte de una cadena local. No hay sobrescritura forzada automática.
- El almacenamiento persistente es obligatorio para estas escrituras. La creación de notas y las demás propiedades no se ofrecen sin conexión.

### Verificación pendiente
- La integración de edición aún requiere comprobación en navegador y en iPhone real; no hay sincronización en segundo plano en iOS.

## [0.6.0] — 2026-10-28

### Añadido
- **Móvil sin conexión: lectura y captura** (JARV-14, fase 2 de 3). La PWA guarda una copia de las notas en IndexedDB (todo el vault salvo las carpetas de `.kioku/mobile.json`) y un **service worker** guarda el shell y la última respuesta de cada pantalla. Sin red se abren Hoy, Tareas, Proyectos, Bandeja y Notas con la franja «Sin conexión · datos de hace X», se abre cualquier nota y se busca en ella (búsqueda local).
- **Captura sin conexión:** si no hay red queda en una cola (insignia en «Más» y en la barra) y se envía por orden al abrir la app con red, al volver la conexión y tras cada sincronización, con espera creciente. Un rechazo definitivo (4xx) queda como «no se pudo enviar» con *Reenviar* / *Descartar*.
- **Sin duplicados:** `POST /api/capture` acepta `x-kioku-op` y deduplica por operación (`.kioku/ops.json`, 0600, 30 días, 5000 entradas), también con peticiones simultáneas o si se perdió la respuesta.
- `GET /api/sync/manifest` y `GET /api/sync/notes` (lotes de 50 notas / 1 MiB), filtrados por privacidad como el resto de lecturas del móvil.
- «Más» muestra pendientes, última sincronización, espacio usado y «Sincronizar ahora».

### Seguridad
- Lo privado nunca entra en la réplica ni en las cachés; si una carpeta pasa a privada se purga de la copia **en la siguiente sincronización con red** (sin red el teléfono no puede saberlo) y un 404 en una lectura borra su copia guardada. Con la clave revocada (401) se vacían la réplica y las lecturas guardadas (las capturas aún sin enviar se conservan). **Límite conocido (D-21):** revocar el móvil no puede borrar a distancia la copia de un teléfono sin conexión; la protege el bloqueo del iPhone.
- Ventana residual: si el daemon cae justo entre guardar la nota y anotar la operación, puede aparecer **un duplicado** en la Bandeja, nunca una captura perdida.

### Desarrollo
- `web/src/offline/` (réplica, búsqueda, cola, IndexedDB, runtime) y `web/src/sw.ts` con `sw-rules.ts`; `scripts/build-web.mjs` compila `sw.js` con un id de build que nombra la caché del shell (cada despliegue borra la anterior).
- Tests: sincronización, ops, réplica, búsqueda, cola, lector, reglas del service worker y comportamiento del worker. E2E en Chromium con el daemon detenido: 18 comprobaciones (lectura y búsqueda sin red, captura pendiente y envío único, respuesta perdida, privacidad en IndexedDB y cachés, cambio de build, purga por 401, sin errores de consola ni dominios externos).

## [0.5.1] — 2026-10-27

### Cambiado
- **Rediseño «tinta y papel»** (JARV-16): paleta cálida para el tema oscuro («tinta») y un tema claro «papel» cuidado, con **índigo (藍)** como único acento; esquinas más suaves, líneas finas y más aire. Los títulos pasan a serif (**Shippori Mincho**, empaquetada: subconjunto latino, sin cargar nada de Internet) y el texto sigue en sans.
- **Nueva marca: sello 記** (hanko) en la barra lateral, el icono de la PWA y el favicon; el kanji va como trazos, sin depender de ninguna fuente.
- Los colores por tipo del grafo salen de variables del tema (`--t-*`) y se ven bien también sobre papel. La ventana Quick usa la misma paleta.
- Las fuentes se sirven como `font/woff2` con caché de una semana; el resto sigue sin caché.
- Contraste revisado (texto ≥ 4.5:1 en ambos temas). Capturas del README renovadas.

### Corregido
- **Móvil (iOS 26):** en la app instalada aparecía una franja negra bajo la navegación inferior. Es un fallo de WebKit (301108): con `viewport-fit=cover` y barra de estado translúcida, iOS da a la web una ventana más corta que la pantalla (el alto de la barra) mientras el documento sea más bajo que ella. Ahora, en modo instalada, el documento mide como la pantalla (`min-height: min(100lvh, 100% + safe-area-inset-top)`), el contenido reserva el área segura superior y el bloqueo del scroll del documento queda solo para el navegador. Requiere reinstalar el icono en la pantalla de inicio.
- La barra inferior mide como una barra de pestañas de iOS (≈83 pt con el indicador de inicio) y el contenido y el botón «+» cuentan con esa medida.

### Desarrollo
- Nueva dependencia de desarrollo `@fontsource/shippori-mincho` 5.3.0 (licencia OFL-1.1); el build copia solo los dos pesos usados.
- `test/web-assets.test.ts`: sin recursos externos, fuente empaquetada, sello sin `<text>`, manifest/`theme-color`/fondo coherentes, colores del grafo en variables y la maquetación móvil (viewport anclado, regla de WebKit 301108, barra de 83 pt).

## [0.5.0] — 2026-10-27

### Añadido
- **Kioku en el iPhone/iPad** (JARV-13, fase 1 de 3): la interfaz funciona en pantallas estrechas (barra inferior, botón «+» para capturar, nota con su panel debajo, tableros de una columna, zoom por pellizco en el grafo) y se instala como app («Añadir a pantalla de inicio»: manifiesto e iconos). Por ahora **requiere conexión** con el portátil (sin conexión: 0.6 y 0.7).
- **Acceso por Tailscale:** `tailscale serve` publica el daemon, que sigue ligado a `127.0.0.1`. Solo acepta `Host`/`Origin` de la lista cerrada `KIOKU_ALLOWED_HOSTS` (el servicio la conserva).
- **`kioku pair` / `kioku pair --revoke`:** crea una clave solo para el móvil (`.kioku/secret-mobile`, 0600, fuera de las copias) con la dirección para abrirla (y QR si hay `qrencode`); revocarla surte efecto al instante.
- **Rol «móvil» impuesto por el servidor:** puede leer, capturar, marcar tareas y editar notas/propiedades; borrar, asistente, propuestas, foco, escritorio, mantenimiento y edición de bases devuelven 403 aunque se fuerce la petición. La interfaz oculta esos controles.
- **Carpetas privadas** (`.kioku/mobile.json`, `{"exclude": ["Privado/"]}`): nunca salen del portátil. Se aplican a todas las lecturas y escrituras del móvil (incluidos Hoy, el grafo con sus contadores, la búsqueda y los eventos en vivo) y normalizan trucos de ruta.
- La pantalla «Falta la clave» admite pegar la clave o la dirección de `kioku pair` (iOS no siempre pasa la cookie de Safari a la app instalada).
- Favicon (arregla el 404 de `/favicon.ico`).

### Cambiado
- La cookie de acceso dura un año (antes era de sesión) y lleva `Secure` cuando el acceso no es local.

## [0.4.1] — 2026-10-27

### Corregido
- **Propuestas desde la interfaz web:** «Aplicar», «Descartar» y «Revisar bandeja» fallaban con «Se requiere application/json», porque la web enviaba esos POST sin cuerpo. Solo funcionaban desde la CLI. El cliente ahora envía siempre JSON; el daemon sigue siendo estricto.
- **Asistente:** si cambiabas de pantalla mientras respondía y volvías antes de que terminase, la vista no mostraba ni el indicador ni la respuesta hasta salir y entrar otra vez. La conversación vive ahora fuera de la vista.
- Pulsar Enter en el chat mientras el asistente responde ya no borra lo que habías escrito.

## [0.4.0] — 2026-10-27

### Seguridad
- **La API local exige una clave por daemon** (JARV-1). Antes, cualquier proceso que alcanzase `127.0.0.1` —incluida la jaula del asistente, que comparte la red— podía llamar a rutas como `/api/note/delete`. Ahora todas las rutas `/api` (lecturas incluidas) piden la clave guardada en `.kioku/secret` (0600), por cookie `HttpOnly; SameSite=Strict` o cabecera `x-kioku-key`. Las herramientas del asistente siguen usando su token de sesión y `/api/health` solo devuelve `{ok:true}`.
- El secreto no entra en las copias de seguridad (`kioku export`).

### Añadido
- `kioku url`: imprime la URL de acceso (lleva la clave en `?k=`; el daemon la cambia por una cookie y redirige). `kioku open` y `kioku quick` la usan solos.
- La interfaz muestra «Falta la clave de Kioku» si se abre sin ella.

### Migrar desde 0.3.0
- Reinicia el daemon (`systemctl --user restart kioku`) y cierra las ventanas de Kioku abiertas: se reabren con `kioku open` / `kioku quick`. Si tenías la interfaz abierta en otro navegador, usa `kioku url`.

## [0.3.0] — 2026-10-27

### Cambiado
- **El proyecto pasa a llamarse Kioku** (記憶, «memoria» en japonés), antes JARVIS. Afecta a todo:
  - el comando es `kioku` (antes `jarvis`) y el paquete se llama `kioku`;
  - las variables de entorno son `KIOKU_HOME`, `KIOKU_PORT`… (antes `JARVIS_*`);
  - la carpeta interna de cada bóveda es `.kioku/` (antes `.jarvis/`) y la carpeta de datos por defecto es `~/Documents/Kioku`;
  - el servicio de usuario es `kioku.service`, y las ventanas se llaman «Kioku Quick» y «Kioku Workspace»;
  - la clase principal `Jarvis` es ahora `Kioku` (`src/core/kioku.ts`).

### Migrar desde 0.2.0 o anterior
Con el daemon parado: mueve `~/Documents/Jarvis` a `~/Documents/Kioku` y, dentro, `.jarvis` a `.kioku`; renombra `jarvis-sessions.json` a `kioku-sessions.json` en `.kioku/hermes/`; ejecuta `kioku service uninstall` con el comando antiguo y `kioku service install` con el nuevo; y actualiza tus atajos de Hyprland (`bin/kioku`).

## [0.2.0] — 2026-10-27

### Añadido
- **Bases de datos** al estilo Notion: una base es una nota Markdown (`Bases/<Nombre>.md`) cuyas filas son notas normales. Propiedades tipadas (texto, número, fecha, casilla, selección, múltiple, URL, relación), vistas **Tabla**, **Tablero** y **Lista**, filtros, orden, agrupación, columnas y vistas guardadas. Plantillas: vacía, tareas, proyectos y libros.
- Panel de propiedades genérico en cada nota: muestra y edita cualquier clave del frontmatter según su tipo.
- **Asistente** (Hermes Agent en una jaula `bwrap`): consulta y organiza el espacio por niveles (lectura / automático con **Deshacer** / propuesta con aprobación), memoria visible en texto plano y exclusión de carpetas.
- Herramientas del asistente para bases: `list_databases`, `query_database` y `create_row`.
- Licencia MIT.

### Corregido
- `createRow` ya no puede escribir fuera de la zona de usuario con una carpeta de origen con `..` u oculta.
- Guardar una vista parte del fichero (no del índice) y se serializa: no se pierden vistas escritas a mano ni al guardar en paralelo.
- Los valores editados desde la UI conservan su tipo (casillas, números, listas de relación, ceros a la izquierda) y los enlaces de celdas URL solo admiten `http(s)`.

## [0.1.0] — 2026-10-26

### Añadido
- Núcleo local-first: bóveda Markdown + frontmatter YAML, índice SQLite derivado y reconstruible.
- **Quick** (captura instantánea) y **Workspace** (Hoy, Bandeja, Proyectos, Tareas, Notas, Grafo, Propuestas, Diario).
- Sesiones de foco, tarjetas de «retomar», decisiones y checkpoints por proyecto.
- Propuestas con diff que apruebas tú; IA opcional con modelo local o API propia (ves el payload antes de enviar).
- Exportar / restaurar, importar un vault de Obsidian (copia de solo lectura) y servicio de usuario de systemd.
