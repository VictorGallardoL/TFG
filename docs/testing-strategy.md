# Estrategia de pruebas
Solo después de la primera aprobación humana del código funcional. El agente de testing identifica herramientas y comandos reales del repo; no impone un framework nuevo. Si falta infraestructura, informa y pide aprobación para incorporarla.
- Unitarias: lógica, validación, errores y límites.
- Integración: interacción real de capas pertinentes (HTTP, persistencia, procesamiento); usa BD y servicios aislados, no producción.
- Regresión: ejecuta suites existentes relevantes y, si es viable, la suite completa, build y lint.
- Aceptación: enlaza cada criterio con prueba automática o comprobación manual pendiente.
- Seguridad: acceso sin sesión, rol incorrecto, propietario distinto, entradas inválidas y errores sin fuga de información, cuando proceda.
- Visión artificial: muestras identificadas y autorizadas, verdad terreno si existe, métricas reproducibles y límites. No simules datos como resultados reales.

Registra comando, entorno, fecha, código de salida, totales aprobados/fallidos/omitidos y evidencia. Usa null para valores desconocidos. No digas que un test pasó si no se ejecutó. No uses un umbral de cobertura inventado. Justifica pruebas no aplicables y bloqueos. Los fallos no resueltos impiden declarar listo para aceptación; el humano puede decidir excepciones documentadas.
