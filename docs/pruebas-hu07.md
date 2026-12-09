# Pruebas HU-07 — plan aprobado y seguimiento

**Issue:** #14 · **Sprint:** 2 · **Base:** `5eacd0622164426552cfbcb62428d001be66474f`
**Código funcional congelado:** v5, SHA-256 `9E74A88E8F16EB9F7D0B4F67ED45594E0E127B9189BF8DD5AA5019FBF58FB631` (delta v4→v5 exclusivamente corrección CSS de E18 en `frontend/src/Perfil.css`)
**Plan aprobado:** v2, SHA-256 `A498EDE39F83667FFEA926B0A792FAF60EB98387E58399E95A980264989662F7`
**Estado definitivo de pruebas:** 394/394 formales y 45/45 repeticiones de estabilidad (439/439 automatizadas). M01/M02 aplazadas hasta validación previa al despliegue; M03 completada. No equivale a aceptación humana final.

## Aprobaciones y aclaraciones

El desarrollador aprobó expresamente el código funcional v4 (SHA-256 `92FD7081D5500C2C3B957B02C749DFA98124E0975E0BC30A7811CFFC440B673D`) y el plan de pruebas v2 (SHA-256 `A498EDE39F83667FFEA926B0A792FAF60EB98387E58399E95A980264989662F7`) para la HU y base indicadas. Autorizó PRUEBAS_REVISION. El código funcional permanece congelado. Se confirmaron estos criterios de evaluación:

- I12: contraseña enviada cuando no hace falta devuelve 400 `CONTRASENA_NO_ES_NECESARIA`; la respuesta no incluye perfil y no altera datos ni sesiones.
- Las pruebas HTTP de validación incluyen entradas Unicode, espacios y límites reales además del validador compartido.
- E10 conserva el foco natural; no debe forzarse foco en cada carga de CSRF.
- Las respuestas tardías se analizan mediante operaciones independientes y fases causales; no se simulan dos respuestas para una sola solicitud.
- S01 limita el proceso a dos operaciones scrypt activas y seis pendientes, y la cuenta a cinco fallos en quince minutos. S02 permite finalizar un PUT autenticado antes del logout y exige rechazar solicitudes posteriores a revocación. S03 considera inciertos los fallos de transporte/5xx y prohíbe reintentar PUT automáticamente; GET solo informa el estado observado.

## Catálogo aprobado

El detalle individual de precondiciones, entradas, pasos, resultados esperados, justificación, caja blanca/negra y entorno está en `.agent-evidence/plan_pruebas_hu07_v2.md` (hash indicado arriba). Este resumen conserva IDs y trazabilidad sin sustituir el plan aprobado.

| Grupo | Casos aprobados | Tipo / entorno | Ejecuciones previstas |
|---|---|---|---:|
| U01–U04 | Validación de nombre/correo Unicode, normalización, bordes y entradas inválidas | Unitarias, Node | 4 |
| U05–U10 | Límite por cuenta, concurrencia de sesiones, 2+6 capacidad, liberación, cancelación y no penalizar saturación | Unitarias, Node | 6 |
| I01–I23 | Sesión, Origin/Fetch Metadata/transporte, CSRF, inicialización/aislamiento, JSON/identidad, persistencia/reautenticación, no-op, duplicados, carreras, entorno, sesiones, privacidad, logout, saturación y errores pre/post commit | Integración HTTP/Express + MongoDB real local | 23 |
| E01–E18 | Flujo UI, cancelación/guardado, validación/foco, contraseña, errores, doble envío, timeouts, respuestas obsoletas, accesibilidad | E2E caja negra, Chromium/Firefox/WebKit | 54 |
| E19 | Responsive: 360/768/1280 px | E2E, tres motores | 9 |
| E20 | Token/password no persistidos en web storage ni UI indebida | E2E, tres motores | 3 |
| E21–E25 | Flujo integrado; sesión inválida; CSRF 403; conflicto; salida 200 inválida/incompleta | E2E, tres motores | 15 |
| E12/E13 nativos | Espera nativa de 15 s sin asumir rechazo de `fetch` | E2E, tres motores | 6 |
| Estabilidad | Repetir E12/E13/E17 cinco veces por motor | E2E, Chromium/Firefox/WebKit | 45 adicionales |
| Regresión HU-06 | 99 backend + 58 Chromium + 58 WebKit + 58 Firefox + 1 smoke | Suites existentes | 274 |
| M01�M02 | Lector de pantalla; gestor de contrase�as/pegado | Manual, no automatizada | Pendientes; no suman al total |
| M03 | Revisi�n documental de los once pendientes de seguridad | Manual documental | Completada; los once pendientes permanecen sin resolver |

**Total aprobado si se completa el plan:** 120 ejecuciones nuevas base + 274 regresión = 394 primera pasada; +45 repeticiones de estabilidad = 439 automatizadas. E2E base: 87. Las 6 esperas nativas están incluidas en esas 87. Los casos manuales quedan fuera del total.

## Matriz de trazabilidad de criterios

| Criterio | Casos aprobados |
|---|---|
| CA1 perfil y entrada a edición | E01/E21; regresión HU06-E01 |
| CA2 modificar, guardar, cancelar | I09–I13; E02–E05/E21 |
| CA3 validación/normalización | U01–U04; I07/I09–I12; E04/E06/E22 |
| CA4 contrato e identidad de sesión | I01/I07/I08 |
| CA5 atomicidad, no-op, concurrencia | I09–I13/I15/I23; E21/E24 |
| CA6 salida segura y GET conservado | I09–I11/I18/I23/E25; regresión perfil HU-06 |
| CA7 correo duplicado y carreras | I13–I15 |
| CA8 origen, sesión y CSRF | I01–I06/I19–I22; E22/E23 |
| CA9 no-store y ausencia de fuga | I01–I07/I13/I14/I18/I20–I23; E08/E20/E21 |
| CA10 UI/accesibilidad/responsive | E01–E25; M01/M02 |
| CA11 respuestas viejas/logout | I19; E10/E12/E13/E17/E22/E24/E25; regresión HU06-E03–E08 |
| CA12 timeout/5xx/transporte/reconciliación | I23; E12–E16/E24/E25; sin repetir PUT |
| CA13 no modificar password/rol/admin | I07/I08/I18; E07/E20 |
| CA14 tareas y límites documentados | U05–U10/I16–I21/E20/M03 |

## Adaptación de regresión HU06-E01

HU06-E01 sigue comprobando lectura GET y presentación sin edición activada. La expectativa anterior de cero botones de edición se adapta: ahora se espera el botón **Editar datos**, pero `.perfil-datos` sigue sin inputs hasta activarlo. Tras activar el modo edición aparecen los campos. Se conserva la comprobación de propiedad de datos. No se eliminan ni debilitan los asserts restantes de HU-06; cualquier otra incompatibilidad requiere autorización antes de modificar la prueba.

Las 274 ejecuciones son una referencia del informe aprobado de HU-06 (`docs/pruebas-hu06.md`), no resultados revalidados en esta HU.

## Seguimiento de ejecuciones — parcial, tras aprobación v4

El desarrollador aprobó v4 (`.agent-evidence/cambios_propuestos_v4.diff`, SHA-256 `92FD7081D5500C2C3B957B02C749DFA98124E0975E0BC30A7811CFFC440B673D`) y el plan v2 (SHA-256 `A498EDE39F83667FFEA926B0A792FAF60EB98387E58399E95A980264989662F7`). Base: `5eacd0622164426552cfbcb62428d001be66474f`. Código funcional congelado.

| Ejecución | Resultado observado | Evidencia y límites |
|---|---|---|
| E10 v4, confirmación corregida | Chromium y WebKit pasan ambas ramas del caso. Firefox volvió a fallar antes de `newPage` por `browserContext.newPage: Target crashed`; no hubo resultado funcional Firefox ni más reintentos en sandbox. | `.agent-evidence/frontend-hu07-e10-v4-corrected.log` y artefactos asociados. El primer intento y fallo E10 v3 se conservan como históricos. |
| Browser parcial Chromium | E01–E11: 11/11 pasaron. En el segundo run pasan E12–E16 y E21 con Mongo real; E17 tuvo un fallo técnico del harness. En el tercer run E21 real y E17 pasan. | `.agent-evidence/frontend-hu07-v4-first.log`, `frontend-hu07-v4-second.log`, `frontend-hu07-v4-third.log`; el harness E17 se ajustó sin cambiar la expectativa funcional. |
| E18 Chromium | **Fallo funcional:** el mensaje de éxito tiene contraste computado `4.316766634010459`, inferior al mínimo WCAG AA `4.5` para texto normal. La medición usa `getComputedStyle`. La ejecución se detuvo al primer defecto. | `.agent-evidence/frontend-hu07-v4-third.log`, `.agent-evidence/frontend-hu07-defecto-e18.md` y contexto Playwright bajo `frontend-hu07-v4-third-artifacts/`. No se cambió CSS ni fuente. |
| Backend HU-07 + regresión | 132/132 pasaron; 0 fallos, 0 omitidos; código de salida 0. Reviewer confirmó fidelidad U01–U10/I01–I23 antes de la corrida. | `.agent-evidence/backend-hu07-definitiva-v4-coverage.log`, `.agent-evidence/backend-hu07-final.md`, `.agent-evidence/backend-hu07-fidelidad.md`. Node con cobertura y Mongo real en base efímera con limpieza propia. |
| Cobertura backend v4 | Global: 92.41% líneas, 93.24% ramas, 93.90% funciones. | Mismo log. No hay umbral de cobertura aprobado; Node no informa sentencias por separado. |

Históricos separados: el backend parcial inicial 33/33 y la ejecución preadaptación 130/132 no se suman a la corrida definitiva 132/132. La primera corrida E10 v4 contiene un intento Chromium fallido anterior a la confirmación corregida; se conservan ambos logs. Ninguno sustituye la evidencia del caso E18.

**Estado al cierre de v4 (hist�rico): parada por el defecto funcional E18. Se necesita autorización para corregir el contraste; no se modificó CSS ni código funcional. La corrida backend está completa, pero no completa la fase. Faltan browser restante, estabilidad, smoke, Firefox real/manual, revisión independiente final y manuales. No se declara superada la fase ni se prepara aceptación final.
## Reanudación tras autorización de A-I05/A-U08

La autorización cubre solamente estas adaptaciones de regresión: A-U08 espera la proyección `{_id:1,idUsuario:1}` y conserva la aserción de expiración estricta; A-I05 espera el documento de sesión con `_id` e `idUsuario` y conserva sus comprobaciones de expiración HTTP 401 e identidad. No se autorizó debilitar otros asserts. La ejecución definitiva posterior a la adaptación y su revisión de fidelidad están registradas en el seguimiento de esta minuta: 132/132 pasaron. Los 132 resultados anteriores permanecen solo como histórico preadaptación.

La tarea de frontend es terminar el conjunto browser en Chromium y WebKit (87 por motor), estabilidad (15 por motor) y smoke. Firefox se deja para intervención real/manual agrupada posterior; los crashes previos ocurrieron antes de crear `newPage` y no se contabilizan como resultado funcional. No se realizarán más reintentos Firefox dentro del sandbox. Los conteos de esta etapa se actualizarán solo al recibir logs/resultados reales.
## Revisión manual pendiente

- M01: probar anuncios y orden de foco con lector de pantalla real (NVDA/Firefox o Narrator/Edge a decidir); cuenta ficticia únicamente.
- M02: comprobar gestor de contraseñas y pegado en navegador aprobado; verificar que cancelar y desmontar limpian la contraseña; sin credenciales reales.
- M03: verificar documentalmente las once tareas de seguridad previas al despliegue y no afirmar como comprobadas las condiciones de Safari nativo, despliegue distribuido, correo o política final de sesiones.

## Once tareas de seguridad predespliegue

Las siete tareas anteriores se mantienen y las cuatro de HU-07 se agregan; todas siguen pendientes salvo evidencia aprobada posterior.

1. Limitar intentos de autenticación con política aplicable en todas las instancias.
2. Limitar solicitudes abusivas al registro antes de que consuman scrypt.
3. Acotar concurrencia de scrypt y validar capacidad de servicio con la política acordada.
4. Mitigar enumeración de cuentas; cambiar el contrato `409` de registro requiere aprobación.
5. Validar HTTPS, proxy seguro, acceso backend por loopback, `X-Forwarded-Proto` y atributos de cookie en producción.
6. Validar `SameSite=Lax` en Safari/WebKit nativo.
7. Revisar/reforzar CSRF de `POST /api/v1/auth/logout` antes de retirar la excepción de desarrollo.
8. Verificar la nueva dirección de correo antes de habilitar cambios fuera de desarrollo local.
9. Notificar el cambio de correo a la dirección anterior.
10. Revisar revocación y rotación de sesiones tras reautenticación.
11. Reforzar el límite de intentos de reautenticación con coordinación entre instancias.

El limitador de HU-07 es por proceso; los controles locales no acreditan una cuota global distribuida ni completan las tareas 1, 3 o 11.
## Seguimiento de ejecuciones v5 — estado parcial

El código funcional v5 fue aprobado con SHA-256 `9E74A88E8F16EB9F7D0B4F67ED45594E0E127B9189BF8DD5AA5019FBF58FB631` sobre la base `5eacd0622164426552cfbcb62428d001be66474f`; el plan aprobado permanece v2 (`A498EDE39F83667FFEA926B0A792FAF60EB98387E58399E95A980264989662F7`). Se conserva íntegro el histórico v4 anterior.

| Grupo | Resultado v5 observado | Estado / límite |
|---|---|---|
| E18 Chromium y WebKit | 1/1 por motor. Estilo renderizado: `rgb(22,112,74)` sobre `rgb(234,247,239)`, contraste `5.520439741324744:1`. | Pasa el umbral aprobado 4.5:1. Evidencia: `.agent-evidence/e18_v5_chromium_webkit.md`. |
| Chromium formal | 86/86 pasan excluyendo E18; junto con E18 aislada, 87/87 pasan. La pasada incluye E10, E21 real y los dos timeouts nativos. | E22 fue instrumentada después del fallo inicial: la instrumentación aislada final pasó sus cuatro variantes y luego la suite formal pasó. El primer fallo inicial 24-pass/E22-fail se conserva como diagnóstico, sin contar como corrida final. |
| WebKit formal | 86/86 pasan excluyendo E03; E18, E21 real y dos timeouts nativos incluidos. La E03 posterior instrumentada pas� 1/1 y completa el caso �nico restante. | Las ejecuciones anteriores a la sonda autorizada (`requestfailed` ausente y `ServerResponse.close` cero) se conservan solo como diagn�stico hist�rico. La revalidaci�n instrumentada actual pas� y fue revisada independientemente. |
| Estabilidad Chromium/WebKit | 15/15 por motor. | Completadas 30 de 45 repeticiones; las 15 de Firefox siguen pendientes. |
| Smoke | 1/1. | Pasa. |
| Backend HU-07 + regresión | 132/132 aprobadas, reutilizadas por reviewer. | Fuentes backend y pruebas backend tienen los mismos hashes que v4; no se presenta como nueva ejecución. |
| Firefox browser | 0/87. | Bloqueado tras dos crashes previos del navegador antes de crear página. No se hicieron nuevos intentos Firefox. |
| M03 | Revisión documental completada: 7 tareas originales + 4 de HU-07 siguen marcadas `[ ]`. | Ver `.agent-evidence/m03_review_v5.md`; no equivale a verificación técnica ni resuelve tareas. M01 y M02 siguen pendientes de ejecución manual. |
| Lint | Limpio tras renombrar a `_omitida` y eliminar la variable local `fase` sin uso. | Ajustes no alteraron aserciones. |

- Estabilidad: 45/45 PASS (15 por navegador); las primeras ejecuciones y fallos históricos se conservan aparte.

**Estado:** parcial; no aceptaci�n final. Quedan Firefox, 15 repeticiones de estabilidad Firefox, M01/M02 y cierre/aceptaci�n humanos. E03 est� PASS tras revisi�n independiente; sus fallos previos se conservan como diagn�stico y no alteran el conteo �nico. Se preservan el fallo E18 v4, el intento inicial Chromium con E22 y las corridas hist�ricas, sin recontarlas.




## Revalidaci�n E03 posterior a la instrumentaci�n autorizada

Esta actualizaci�n supersede el estado inconcluso de E03 descrito en la primera corrida v5; mantiene aquellos fallos como hist�rico, sin borrarlos ni sumarlos. Tras autorizaci�n se a�adi� solo instrumentaci�n de pruebas: una sonda del `signal` exacto de `fetch` y observaci�n de `ServerResponse.close` en el fixture. No hubo cambios de producto ni debilitamiento de expectativas. El segundo GET mostr� abort de su se�al exacta en torno a 15 s. Resultado aislado: E03 1/1 Chromium y 1/1 WebKit; el reviewer confirm� que la sonda distingue StrictMode y no debilita las aserciones.

| Grupo | Resultado vigente de casos �nicos | Evidencia y l�mites |
|---|---|---|
| Chromium | 87/87 pass: 86 de suite formal + E18 gate aislada; E03 actual reemplaza su resultado previo. | E10 v4 ambas ramas, E21 real y dos timeouts nativos incluidos. E22 aislada pas� cuatro variantes y despu�s la suite definitiva pas�. El run diagn�stico inicial 24-pass/E22-fail se conserva, no se cuenta. Ver `.agent-evidence/frontend-hu07-v5-chromium-webkit.md`. |
| WebKit | 87/87 PASS: 86 de suite formal excluyendo E03 + E03 aislada instrumentada 1/1. | Suite incluye E18, E21 real, E10 v4 y dos timeouts nativos; revisi�n independiente confirma sonda y aserciones. |
| E03 revalidaci�n | PASS 1/1 Chromium y 1/1 WebKit; se�al exacta del segundo GET abortada alrededor de 15 s. | Reviewer confirm� diferenciaci�n de StrictMode y ausencia de weakening. `ServerResponse.close` es solo diagn�stico Vite?API. Los fallos previos quedan hist�ricos. |
| E18 | 1/1 Chromium y 1/1 WebKit; ratio `5.520439741324744:1`. | Evidencia `.agent-evidence/e18_v5_chromium_webkit.md`; no se suma de nuevo porque E18 ya est� en los 87 casos �nicos de cada motor. |
| Firefox | 0/87, sin cambios. | Dos crashes hist�ricos antes de crear p�gina; script agrupado revisado sint�cticamente pero no ejecutado; no nuevos intentos. |

Conteo de casos �nicos formal browser actualizado: Chromium 87/87; WebKit 87/87; Firefox 0/87. Estabilidad sigue 30/45 (15 Chromium +15 WebKit; 15 Firefox pendientes). Los intentos aislados repetidos de E03/E18/E22 son diagn�sticos/puertas y no aumentan el total formal ni las repeticiones de estabilidad. Backend 132/132 sigue reutilizado por hashes id�nticos, smoke 1/1. M03 documental realizada; M01 y M02 pendientes.

**Estado:** parcial por Firefox 0/87, estabilidad Firefox pendiente y M01/M02 manuales. E03 est� PASS tras revisi�n independiente; las ejecuciones RequestFailed/ServerResponse previas a la sonda autorizada permanecen como diagn�stico hist�rico. No parche final ni aceptaci�n.

### Revisi�n independiente completada para la instrumentaci�n E03

El reviewer confirm� que la sonda observa la se�al exacta de `fetch` y diferencia los GET adicionales de React StrictMode; no debilita aserciones ni cambia expectativas. `ServerResponse.close` aporta solo diagn�stico del tramo Vite?API. Se registra E03 PASS 1/1 Chromium y PASS 1/1 WebKit por el abort de la se�al exacta del segundo GET, observado alrededor de 15 s. No se modific� c�digo de producto.

Por tanto, el conjunto de casos browser �nicos est� completo para Chromium 87/87 y WebKit 87/87. Firefox permanece 0/87 y requiere ejecuci�n manual agrupada; las 15 repeticiones de estabilidad Firefox tambi�n est�n pendientes. Estabilidad general 30/45; M03 documental completada; M01/M02 manuales pendientes. Backend 132/132 reutilizado; smoke 1/1. Los fallos hist�ricos previos de E03 siguen conservados como diagn�stico y no se suman. No aceptaci�n final ni parche final.




## Intervenci�n manual Firefox y diagn�stico HU06-E03 (2026-12-09)

El desarrollador aport� la intervenci�n Firefox en `.agent-evidence/firefox-manual-20261209-210646/`. `resultado.json` registra base `5eacd0622164426552cfbcb62428d001be66474f`, c�digo v5 aprobado `9E74A88E8F16EB9F7D0B4F67ED45594E0E127B9189BF8DD5AA5019FBF58FB631`, suite formal 87, estabilidad 15, c�digos de salida suite 1 y estabilidad 0. Evidencias conservadas: `suite-firefox.log`, `estabilidad-firefox.log`, ambos `.last-run.json` y el artefacto Playwright HU06-E03 con `error-context.md`. Resultado: Firefox 86/87; las 29 ejecuciones nuevas HU-07 pasan; estabilidad Firefox 15/15. HU06-E03 sigue fallida y no se contabiliza como aprobada.

La aserci�n exacta que falla en `frontend/tests/perfil-e2e.spec.mjs:204` es `expect(eventos.some((evento) => evento.evento === "requestfailed" && evento.ms < 1_000)).toBe(true);` (Playwright reporta el wrapper catch de la l�nea 207). El artefacto muestra `request` a 84 ms, gate del servidor a 88 ms, el �nico `requestfailed` `NS_BINDING_ABORTED` a 15.081 ms, mensaje de error UI a 15.318 ms y retry GET HTTP 200 a 15.386 ms. La se�al capturada del primer fetch de perfil (cleanup React StrictMode) s� aborta antes de 1 s; la se�al del segundo GET retenido aborta al plazo de 15 s. Las aserciones de timeout, UI, privacidad tras liberar el gate, retry y recuperaci�n pasan antes de la l�nea 204.

El reviewer independiente en `.agent-evidence/review_hu06_e03_firefox.md` clasifica el resultado como diferencia de instrumentaci�n/eventos de red de Firefox, no como defecto funcional demostrado: Firefox no emiti� un evento Playwright `requestfailed` temprano para el fetch abortado por StrictMode, aunque la se�al de ese fetch confirma el aborto. El `requestfailed` observado corresponde temporalmente al GET pendiente al alcanzar el timeout. `ServerResponse.close` con `writableEnded=false` es diagn�stico del lado API detr�s del proxy Vite; no prueba por s� solo la cancelaci�n navegador?Vite. Revisi�n est�tica solamente; no ejecut� ni edit� pruebas.

Propuesta pendiente de aprobaci�n humana: quitar �nicamente la expectativa de `requestfailed < 1 s` de la l�nea 204; conservar el registro de eventos y todas las aserciones de se�ales, timeout, privacidad, error recuperable, retry y descarte de respuestas. No reemplazar por el c�digo Firefox `NS_BINDING_ABORTED` porque no es portable ni queda correlacionado con una secuencia. No se modific� ning�n test ni c�digo funcional en esta investigaci�n. No repetir toda la suite Firefox.

Conteo vigente: backend 132/132, Chromium 87/87, WebKit 87/87, Firefox 86/87, smoke 1/1 = 393/394 formales; estabilidad 45/45; automatizadas 438/439. M01 y M02 siguen pendientes de revisi�n manual; no generar a�n `cambios_finales.diff`. Estado `PRUEBAS_REVISION_PARCIAL`; pr�xima acci�n: esperar autorizaci�n para el ajuste de una aserci�n y, solo tras ello, ejecutar exclusivamente HU06-E03 en Firefox.
## Cierre Firefox y revisiones manuales aplazadas

HU06-E03 se reejecut� aisladamente en Firefox tras la adaptaci�n autorizada: 1 passed (19.1s), c�digo 0. Evidencia: `.agent-evidence/hu06-e03-firefox-retest/` (log, c�digo de salida, artefactos). La se�al StrictMode abort� inmediatamente y la se�al del GET retenido a ~15 s; el cierre prematuro del response del fixture sigue siendo diagn�stico de transporte a trav�s de Vite. El fallo previo 86/87, su artefacto y la suite con salida 1 permanecen conservados como hist�rico.

La revisi�n independiente de `.agent-evidence/revision_adaptacion_e03.md` confirma que se quit� solo la expectativa de `requestfailed <1s`, permanecen las aserciones sem�nticas y los resultados previos de Chromium/WebKit no quedan invalidados est�ticamente. Resultados consolidados: backend 132/132 (reutilizado por hashes id�nticos), Chromium 87/87, WebKit 87/87, Firefox 87/87, smoke 1/1: 394/394 formales. Estabilidad 45/45; total automatizado 439/439. Los intentos hist�ricos duplicados y de diagn�stico no suman al conteo.

El desarrollador autoriz� aplazar M01 (lector de pantalla real) y M02 (gestor de contrase�as real) hasta validaci�n previa al despliegue p�blico. Siguen pendientes, no aprobadas. M03 revisi�n documental completada. Se conservan las once tareas de seguridad pendientes.

Estado registrado: `ESPERA_ACEPTACION_FINAL`; la revisi�n independiente definitiva y la verificaci�n del parche final se completar�n antes de entregar.
## Consolidación definitiva posterior a la intervención Firefox

Esta sección supersede las cifras provisionales anteriores de Firefox y estabilidad; se mantienen aquellas como histórico del proceso. Final: backend 132/132 (reutilizado por identidad de fuentes/tests), Chromium 87/87, WebKit 87/87, Firefox 87/87 (suite 86/87 histórica más HU06-E03 aislada 1/1), smoke 1/1 = 394/394 formal. Estabilidad 45/45, total automatizado 439/439. Fallos, bloqueos y reintentos diagnósticos permanecen en `.agent-evidence/` y no se vuelven a contar.

M01 (lector de pantalla real) y M02 (gestor de contraseñas real) se aplazan a la validación previa al despliegue público; no están superadas. M03 sigue completada como revisión documental. Las once tareas de seguridad permanecen pendientes antes del despliegue público. La cobertura backend reportada se reutiliza de v4 (92.41% líneas, 93.24% ramas, 93.90% funciones); frontend sin cobertura configurada; Node no informa cobertura separada de sentencias. Código funcional congelado v5 SHA-256 `9E74A88E8F16EB9F7D0B4F67ED45594E0E127B9189BF8DD5AA5019FBF58FB631`; plan aprobado v2 SHA-256 `A498EDE39F83667FFEA926B0A792FAF60EB98387E58399E95A980264989662F7`.