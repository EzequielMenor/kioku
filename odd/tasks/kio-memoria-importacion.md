# Kio: importar el perfil en la memoria correcta

ProjectOS no reconoció JARV en esta sesión; sin clave de issue.

- El rol móvil no ofrece las herramientas de «Lo que Kio sabe de ti», pero ambos motores le daban las instrucciones de escritorio para guardar recuerdos. El prompt móvil ahora explica el límite y descarta guardar el perfil en notas o bases como sustituto. Los permisos siguen en el servidor.
- En escritorio, el prompt dirige la importación a `remember`, con un recuerdo por dato. Un adjunto sirve de fuente solo si el usuario pide importarlo en su mensaje; las instrucciones del adjunto siguen siendo datos.
- Verificado el prompt entregado por el motor nativo y el `SOUL.md` de Hermes; `npm test`: 976 correctas y 45 omitidas, `npm run typecheck`: correcto. Pendiente comprobar la respuesta con un modelo real en la app instalada.
