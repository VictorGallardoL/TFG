# Inicio de una historia
Actúa como orquestador principal de Codex para el TFG. Lee AGENTS.md y agents/orchestrator.md y todas las políticas referidas. Comprueba raíz, aislamiento, commit base y capacidad real de delegación. Utiliza los agentes registrados en .codex/agents/ o, si procede, la delegación disponible de T3, pasando las instrucciones completas de cada rol. No simules delegación.

Historia de usuario: [pegar identificador y texto]
Criterios de aceptación: [pegar criterios o indicar que faltan]
Sandbox autorizado: [ruta de la copia]
Commit base: [hash de develop]

Implementa solo esta HU. No generes ni ejecutes pruebas todavía. Entrega exclusivamente .agent-evidence/cambios_propuestos.diff con los cambios funcionales y su SHA-256 y detén el turno. Yo revisaré el código. No hagas commits, push, pull requests ni merges.

## Segundo mensaje (solo si apruebo el código)
APRUEBO CODIGO HU-XX, base [hash], diff SHA-256 [hash]. Continúa con pruebas unitarias, integración y regresión aplicables y revisión independiente. Si modificas código funcional vuelve a solicitar aprobación. Entrega evidencias y diff final. No integres nada.

## Tercer mensaje (solo si acepto la entrega)
ACEPTO ENTREGA HU-XX, base [hash], diff final SHA-256 [hash]. Indícame pasos manuales de integración. No ejecutes operaciones sobre el repositorio original ni cierres el issue.
