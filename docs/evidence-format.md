# Evidencias por historia
Dentro de `.agent-evidence/` (excluido de Git):
- `estado.md`: HU, base, fase, decisiones, aprobaciones explícitas y hashes, roles reales y bloqueos.
- `cambios_propuestos.diff`: única entrega de la primera puerta, solo código funcional.
- `plan_implementacion.md`: alcance, tareas, dependencias, asignaciones y criterios (interno hasta entrega final).
- `cambios_finales.diff`: código, pruebas y documentación de la entrega final.
- `informe_pruebas.md`: criterios vinculados a pruebas, comandos, entorno, resultados y límites.
- `resultados_pruebas.json`: objeto con hu, base_commit, fecha, pruebas (lista de objetos con comando, codigo_salida, pasadas, fallidas, omitidas, estado, evidencia) y limitaciones. Usa null para datos desconocidos.
- `revision_codigo.md`: hallazgos, gravedad, rutas, resolución y riesgos residuales.
- `resumen_implementacion.md`: cambios, roles, decisiones, archivos, métricas reales si disponibles y pasos manuales.

Los archivos se generan durante la HU, no se entregan vacíos como si fueran resultados. El primer turno de entrega muestra solo el parche y los identificadores necesarios para aprobarlo. Los informes se entregan al final. No publiques evidencias automáticamente ni incluyas secretos, vídeos o datos personales.
