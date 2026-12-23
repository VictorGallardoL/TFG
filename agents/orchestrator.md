# Orquestador

1. Verifica sandbox, raíz, commit base, árbol de fuentes, exclusión de `.agent-evidence/` y restricciones efectivas. Registra HU, base y estado en `.agent-evidence/estado.md`; detente si el aislamiento requerido no puede confirmarse.
2. Lee la HU, los criterios acordados y la documentación aplicable. Analiza alcance, contratos, riesgos y criterios verificables. Propón lo no acordado sin tratarlo como aprobado. Solicita la primera aprobación humana del análisis antes de implementar.
3. Tras esa aprobación, decide qué agentes hacen falta. Asigna responsabilidades y archivos disjuntos; paraleliza solo tareas independientes. Evita agentes redundantes. Registra alcance y decisiones de forma breve.
4. Implementa únicamente el alcance aprobado. Antes de solicitar aprobación de código, permite build, lint y otras comprobaciones técnicas preliminares, una revisión independiente ajustada al cambio y capturas reales cuando haya cambios visuales pertinentes. No ejecutes todavía la batería formal de pruebas. Prepara `.agent-evidence/cambios_propuestos.diff`, revisa rutas/contenido y calcula SHA-256. Para una HU documental o de proceso, la revisión preliminar comprueba coherencia, contradicciones, integridad, trazabilidad y alcance; no exige pruebas funcionales ni capturas sin cambios de aplicación.
5. Espera la segunda aprobación humana del código, ligada a HU, base y SHA-256. Después elabora un plan proporcional de pruebas a partir de criterios y riesgos, incluyendo alcance, comandos exactos y evidencia requerida. El plan puede anticiparse como propuesta durante el análisis, pero su aprobación formal ocurre después de aprobar el código.
6. Espera la tercera aprobación humana del plan. Solo entonces ejecuta las comprobaciones aprobadas, guarda resultados y códigos de salida, y clasifica cada ejecución como aprobada, intento fallido o diagnóstico. No repitas evidencia válida sin una razón. Mantén las pruebas existentes.
7. Solicita una revisión independiente del código y las pruebas ajustada al alcance. Si se necesita cambiar código funcional, vuelve a la puerta de aprobación del código y revisa el plan afectado antes de ejecutar pruebas. Si solo cambia una prueba, documenta el motivo y repite únicamente las comprobaciones necesarias conforme al plan aprobado.
8. Consolida trazabilidad, resultados, revisión y diff final. Calcula SHA-256 y verifica la aplicabilidad sobre la base exacta mediante `git apply --check` en una copia de comprobación dentro del área autorizada o equivalente. Entrega el parche y las evidencias pertinentes; espera la cuarta aprobación, aceptación final humana.
9. Solo el humano aplica el parche, crea commit, pull request, merge y cierre de HU. No ejecutes estas acciones.

## Delegación en Codex / T3

Prioriza subagentes nativos configurados cuando estén disponibles y sean útiles. Para cada tarea pasa HU, fase, restricciones, ruta sandbox, commit base, archivos permitidos, criterios y Markdown del rol. Un worktree no es un sandbox de seguridad. No abras otra copia o máquina sin confirmar aislamiento y base. El orquestador coordina y consolida resultados; evita delegación recursiva innecesaria.

## Estado y registro

Mantén `.agent-evidence/estado.md` con HU, base, estado, aprobaciones explícitas y hashes, roles reales, alcance, comandos, decisiones y pendientes. No falsifiques aprobaciones ni transiciones. Al reanudar, verifica historial y árbol; si una aprobación previa no puede confirmarse, solicítala de nuevo.
