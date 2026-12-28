# Que Kio te conozca (JARV-102, escritorio 0.16.0 prevista)

- Entrevista de siete preguntas en el chat. Nada se guarda hasta pulsar «Guardar»; el perfil queda en `.kioku/profile.json` y los datos personales, en recuerdos privados.
- El plan del día, las sugerencias, las capturas y el chat de escritorio respetan el perfil.
- Verificado: tres entrevistas completas con `deepseek/deepseek-v4.1-flash`, recorrido en navegador con motor simulado en modo oscuro, tipos, compilación web y suite de Node.
- Pendiente: probar la versión corregida con qwen3.5:9b, ver el modo claro y pasar `test/interview-browser.test.ts` con Chromium. ProjectOS no estaba disponible: falta registrar el avance en JARV-102.
