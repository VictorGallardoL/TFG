# Evidencias por historia

Guarda evidencias locales en `.agent-evidence/`, excluido de Git. Mantén un formato breve, suficiente para reanudar y revisar:

- `estado.md`: HU, commit base, fase, decisiones, aprobaciones explícitas y hashes, roles reales, comprobaciones realizadas y pendientes.
- `cambios_propuestos.diff`: diff de los archivos de alcance aprobado para revisión del código; sin informes ni pruebas añadidas en esta entrega.
- `plan_pruebas.md`: alcance proporcional, criterios/IDs, comandos, entorno y evidencias previstas. Se aprueba después del código y antes de ejecutar la batería formal.
- `cambios_finales.diff`: conjunto aprobado de código, pruebas y documentación; excluye artefactos de evidencia.
- `informe.md`: resumen conciso por comprobación con identificador, criterio de aceptación, resultado esperado, resultado obtenido, estado (`aprobado`, `intento fallido`, `diagnóstico` o `no ejecutado`), comando/código de salida cuando aplique y vínculo a evidencia.
- `revision_independiente.md`: alcance revisado, hallazgos con gravedad y referencias, correcciones o riesgos residuales.
- `capturas/`: de 3 a 5 imágenes revisadas para historias con cambios visuales cuando resulte pertinente. Usa escritorio 1920 × 1080 y móvil 390 × 844 cuando corresponda. Usa la aplicación real y datos ficticios. Muéstralas antes de solicitar aprobación del código. No las incluyas en el parche ni las regeneres si siguen siendo válidas.

Adapta los artefactos a la historia: las historias documentales pueden usar una lista breve de coherencia, integridad, trazabilidad y revisión, sin pruebas funcionales ni capturas. No generes archivos vacíos ni documentación duplicada. Conserva logs y capturas que sustenten resultados o fallos; no publiques evidencias automáticamente ni incluyas secretos, vídeos originales, datos personales o dependencias instaladas.
