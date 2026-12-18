# Política de privacidad de Kioku para iPhone

Fecha de entrada en vigor: 18 de diciembre de 2026.

Kioku para iPhone es una app local-first que te permite consultar y editar tus notas, tareas y agenda alojadas en tu propio Mac, y conversar con Kio. Esta política describe cómo trata la app tus datos.

## Qué datos recopila Kioku

**Kioku para iPhone no recopila, transmite ni vende datos personales al desarrollador ni a terceros.** No incluye analítica, publicidad, rastreadores ni SDK de terceros.

- La app se conecta únicamente al Mac que tú emparejas, a través de la dirección HTTPS de tu red privada Tailscale.
- Las notas, tareas, conversaciones y cambios pendientes que ves en el iPhone se intercambian solo entre la app y tu Mac. La copia local se guarda cifrada por la protección de datos de iOS, se excluye de las copias de seguridad y se borra al desconectar el iPhone o cuando el Mac retira el acceso.
- La credencial de emparejamiento se guarda en el llavero de iOS y solo se envía en la cabecera `x-kioku-key` hacia tu Mac.
- La cámara solo se usa para leer el código QR de emparejamiento. La imagen se procesa en el dispositivo y no se guarda ni se envía.
- La preferencia de apariencia de Kio se guarda localmente en el iPhone para mostrarla sin conexión.
- Cuando conversas con Kio, el mensaje se envía a tu Mac. Si en tu Mac has configurado un proveedor externo para Kio, será tu Mac quien se comunique con ese proveedor según tu configuración y tus permisos; la app del iPhone no se conecta directamente a ningún proveedor externo.
- La página de Kio que se muestra en la app se carga desde tu propio Mac en una vista web sin cookies ni almacenamiento persistente.

## Tus derechos y control

Tus datos viven en tu Mac y en tu iPhone. Puedes desconectar el iPhone en cualquier momento desde **Ajustes → Desconectar este iPhone**, lo que borra la credencial y las copias locales del dispositivo, y puedes eliminar el dispositivo desde Kioku en tu Mac. Como el desarrollador no recibe tus datos, no tiene nada que conservar ni que entregar o suprimir.

## Contacto

Kioku es un proyecto de código abierto. Para dudas sobre privacidad puedes abrir un issue en el repositorio: <https://github.com/EzequielMenor/kioku/issues>.

## Cambios

Si esta política cambia, se actualizará esta página y la fecha de entrada en vigor. Los cambios importantes se indicarán en las notas de la versión.
