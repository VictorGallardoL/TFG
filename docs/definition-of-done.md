# Definition of Done

## Puertas humanas obligatorias

1. Aprobación del análisis antes de implementar.
2. Aprobación del código después de verificaciones preliminares y antes de formalizar el plan.
3. Aprobación del plan proporcional después de aprobar el código y antes de la batería formal.
4. Aceptación final después de pruebas aprobadas, revisión independiente y parche final.

## Listo para aceptación final (agentes)

- [ ] HU, criterios, alcance y contratos trazados.
- [ ] Implementación aislada; diff de código aprobado con HU, base y SHA-256.
- [ ] Plan de pruebas aprobado antes de ejecutar la batería formal; comprobaciones aplicables ejecutadas según alcance.
- [ ] Resultados reales registrados, incluidos fallos, omisiones, bloqueos y evidencia pertinente.
- [ ] Revisión independiente del código y pruebas ajustada al alcance; documentación necesaria coherente.
- [ ] Diff final con SHA-256 y aplicabilidad verificada o limitación informada.
- [ ] Capturas revisadas disponibles cuando hay cambios visuales pertinentes; evidencias de proceso preservadas y excluidas del parche.
- [ ] No hay cambios funcionales posteriores sin nueva aprobación del código.

Para historias exclusivamente documentales o de configuración del proceso, sustituye pruebas funcionales y capturas no aplicables por verificación de coherencia, contradicciones, integridad, trazabilidad y revisión independiente.

## Integración (solo desarrollador)

- [ ] Aceptación manual del diff final.
- [ ] El desarrollador aplica el parche, revisa CI y decide commit, pull request, merge y cierre.
