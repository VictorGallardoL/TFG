# Pruebas HU-06 — Consulta del perfil

Issue #13 · Base `9018b01828e1a3d5539916c49ad2fd938eae75bc` · Código funcional aprobado v3 SHA-256 `67CF1EFF64B7DDF03316BF0EF1B8CFDA007A09D92C84BD9243FBCBAE18481529`.

## Resultado definitivo

Las 274 ejecuciones formales están aprobadas. El total suma 99 pruebas backend, 58 pruebas por navegador en Chromium/WebKit/Firefox y un smoke test.

| Grupo | Resultado | Evidencia |
|---|---:|---|
| Backend unitario/integración con MongoDB real | 99/99, exit 0 | `.agent-evidence/hu06-backend-full-coverage-review-final.log` |
| Chromium, suite completa con E04 causal | 58/58, exit 0 | `.agent-evidence/hu06-definitive-chromium-full.log` |
| WebKit, suite completa con E04 causal | 58/58, exit 0 | `.agent-evidence/hu06-definitive-webkit-full.log` |
| Firefox, suite completa con E04 causal | 58/58, exit 0, 127.98 s | `.agent-evidence/firefox-v3-final-20261209-133439/` |
| Smoke HTTP con MongoDB real | 1/1 aprobado, exit 0 | `.agent-evidence/hu06-v3-smoke-http.log` |

La suite Firefox final contiene `console.log`, `report.json`, `metadata.json` y `artifacts/`. El JSON registra 58 resultados aprobados, 0 fallidos y 0 omitidos. `artifacts/.last-run.json` indica `passed` y lista vacía de fallos. La ejecución confirma el commit base y SHA v3 aprobados.

El backend, los módulos compartidos y sus pruebas no cambiaron tras el resultado 99/99; por eso se conservó esa ejecución, sin repetirla.

## Cobertura backend

- Global: líneas **92,36 %**, ramas **95,45 %**, funciones **95,92 %**.
- `app.js`: 91,67 % líneas, 84,21 % ramas, 100 % funciones.
- `autenticacion.js`: 98,66 %, 98,46 %, 100 %.
- `persistencia/usuarios.js`: 100 %, 100 %, 88,89 %.
- `shared/validacion-registro.mjs`: 100 % en las tres métricas.

Frente a HU-05 (92,57 % líneas, 96,24 % ramas y 95,45 % funciones), las diferencias son −0,21, −0,79 y +0,47 puntos porcentuales. `server.js` mantiene cobertura menor por el arranque CLI no ejercitado por completo; no se añadieron pruebas artificiales para aumentar cobertura.

## Cobertura de aceptación, seguridad y accesibilidad

Las pruebas verifican la sesión actual, validación de cookie y middleware compartido, identidad obtenida exclusivamente desde la sesión, cuenta asociada inexistente, sesiones inválidas/caducadas/revocadas, proyección explícita en MongoDB, nombre/correo actualizados desde la base, errores genéricos, `Cache-Control: no-store`, aislamiento entre dos cuentas y ausencia de selección mediante query, ruta o cuerpo (incluido un GET real con JSON ajeno). También verifican que las respuestas no contienen IDs, roles, contraseñas, hashes ni tokens.

Las pruebas de interfaz/E2E cubren acceso al panel y Mi perfil, datos de solo lectura, loading/error/reintento, HTTP 401 y revalidación centralizada, respuesta antigua al cambiar de cuenta, cancelación al navegar, Atrás, logout exitoso/fallido, ocultación de datos obsoletos, móvil, teclado, foco visible, contraste y ausencia de desplazamiento horizontal. No se almacenan los datos del perfil en Web Storage.
## Trazabilidad de criterios de aceptación

| Criterio aprobado | Evidencias principales |
|---|---|
| Sesión vigente entra a Mi perfil y obtiene solo su propia cuenta | HU06-U01/I01/I02, E01, E04/E05 |
| El nombre y correo provienen de MongoDB y reflejan cambios actuales | HU06-I01 con update Mongo directo; E01 |
| La respuesta contiene únicamente nombre/correo y no expone secretos | HU06-U06, HU06-I01/I02 |
| Sesión ausente, inválida, vencida, revocada o usuario ausente produce 401; error interno 500 genérico | HU06-U02/U03/U06/U07, HU06-I03/I04/I05 |
| `Cache-Control: no-store` en todas las respuestas del perfil | HU06-U01/U02/U06, HU06-I01/I03/I04/I05 |
| Panel presenta loading, error y retry con información de solo lectura, responsive y accesible | E01/E02/E03/E09 |
| 401 revalida sesión centralmente; datos obsoletos no sobreviven a cambio de cuenta, navegación, logout o respuesta tardía | E03/E04/E05/E06/E07/E08 |
| Cierre de sesión HU-05, teclado y navegación/restauración se conservan sin edición del perfil | E07/E08/E09/E10/E11 y suites completas/regresión |

El E10 registra el valor real de `pageshow.persisted` tras la navegación del navegador. En la ejecución Firefox final informó `false`: se volvió a la ruta mediante navegación/recarga, sin confirmar restauración BFCache. E11 despacha un `pageshow` sintético y queda identificado separadamente; no se presenta como BFCache real. La disponibilidad de BFCache depende del motor y del contexto de ejecución.

## E03: defecto v2 y corrección funcional v3

En v2, `AbortSignal.timeout()` emitía su señal en WebKit, pero la petición de perfil seguía pendiente y la página permanecía cargando pasados 20 segundos. Chromium pasaba el caso. La revisión clasificó el hallazgo como alto.

La corrección funcional v3, aprobada por hash, usa un temporizador explícito de `plazoAutenticacion` (15 segundos), muestra el error recuperable y aborta el `AbortController` sin depender de que `fetch` rechace su promesa. Guards de montaje/controlador/intento/versión descartan respuestas tardías y conservan la protección ante retry, logout, cambios de sesión y HTTP 401.

E03 pasó 5/5 repeticiones por navegador (15 ejecuciones): `.agent-evidence/stability-HU06-E03-v3-chromium.log`, `...-webkit.log` y la evidencia Firefox dentro de `.agent-evidence/firefox-v3-final-20261209-133439/`. E03 también pasó en las tres suites completas.

## E04: defecto de sincronización de prueba y ajuste test-only

La suite Firefox v3 inicial registró 57/58; E04 esperó 45 segundos una respuesta 200 de perfil, mientras observó `[401,401]` para perfil, `[200,200]` para sesión y dos entradas al stub. El test previo elegía respuestas por el contador `perfiles <= 2` y registraba el waiter de sesión antes de navegar. `RutaPrivada` remonta el guard al cambiar la ruta, así que los GET de sesión observados podían corresponder a la comprobación inicial y no a la revalidación causada por el 401. Esa ejecución no probaba una secuencia causal y no permitió concluir que el código funcional tuviera un defecto.

E04 se corrigió solo en `frontend/tests/perfil-e2e.spec.mjs`. La simulación ahora sigue fases observables: respuesta 401 del perfil → GET de sesión iniciado después → respuesta 200 de ese GET → perfil real. El contador solo actúa como guard anti-bucle. La revisión independiente confirmó que el ajuste es exclusivo de la prueba y tolera solicitudes duplicadas/canceladas por React StrictMode.

La prueba causal pasó 5/5 en cada navegador (15/15): `.agent-evidence/hu06-e04-5x-chromium.log`, `...-webkit.log` y `.agent-evidence/firefox-e04-v3-20261209-132353/`. Los cuatro intentos Firefox que fallaron antes de ejecutar el test con `browserContext.newPage: Target crashed` se conservan en `hu06-e04-causal-firefox*.log`; no se cuentan como pruebas E04. E04 corregido pasó además en las tres suites completas.

## Estabilidad adicional, contabilizada aparte

- E03 v3: 5 ejecuciones por navegador, 15 en total.
- E04 causal: 5 ejecuciones por navegador, 15 en total.
- E05 y E08: 5 ejecuciones por caso en Chromium/WebKit, 20 en total. Junto con E04, los casos E04/E05/E08 suman 30 repeticiones en Chromium/WebKit.
- CFE07 de HU-05: 2 casos × 20 repeticiones × 2 navegadores = 80 ejecuciones históricas, aparte de las suites formales (`.agent-evidence/cfe07-repeat20-*`).
- Las repeticiones v2 anteriores de E04/E05/E08 y sus logs se conservan como evidencia histórica; no sustituyen las repeticiones v3.

## Limitaciones del entorno MongoDB y seguridad pendiente

Las pruebas backend/E2E usan Express y MongoDB reales en loopback con bases aleatorias, aisladas y exclusivas para HU-06, y cuentas ficticias. La actualización directa de MongoDB se comprobó antes de consultar el perfil. No se accedió a bases reales de usuarios ni se usaron credenciales reales. Estos resultados no sustituyen una validación de la instancia/proxy de despliegue.

Se mantienen pendientes, como requisito previo al despliegue público, las siete tareas técnicas de [docs/architecture.md](architecture.md#tareas-técnicas-pendientes-antes-del-despliegue-público):

1. Limitar intentos de autenticación con política aplicable en todas las instancias.
2. Limitar solicitudes abusivas al registro antes de que consuman recursos de scrypt.
3. Acotar concurrencia de scrypt y validar capacidad de servicio con la política acordada.
4. Mitigar enumeración de cuentas sin cambiar el contrato `409` sin aprobación.
5. Validar HTTPS/proxy seguro, loopback backend, `X-Forwarded-Proto` y atributos de cookie de producción.
6. Verificar `SameSite=Lax` en Safari/WebKit nativo; la simulación WebKit del sandbox no equivale a Safari nativo.
7. Revisar/reforzar CSRF de `POST /api/v1/auth/logout` antes de retirar la excepción de desarrollo.

Se conservan además los riesgos HU-05: la excepción de desarrollo de logout y su revisión CSRF, la prueba SameSite en Safari nativo pendiente y la comprobación de proxy/HTTPS. HU-06 no implementa ni cierra estas tareas.

## Resultados históricos fallidos conservados

- WebKit v2: 57/58 por el timeout E03; fallo reproducido con servidor/gate HTTP real. Se conserva junto a la corrección v3.
- Firefox v3 antes de corregir E04: 57/58 con la simulación ambigua descrita arriba. No se oculta ni se cuenta como suite final.
- Cuatro intentos dirigidos Firefox fallaron antes del caso con `Target crashed`; quedan separados de la suite final Firefox 58/58.
- Los logs y directorios de evidencia anteriores, incluidos esos fallos, permanecen bajo `.agent-evidence/` y quedan excluidos del parche.

## Verificación y revisión

Build, lint, sintaxis y `git diff --check` pasaron tras v3. La implementación funcional actual se contrastó con los object IDs Git normalizados de las ocho rutas de v3; no se detectaron cambios funcionales no autorizados. La revisión independiente final concluyó sin hallazgos bloqueantes, altos o medios y recomienda presentar HU-06 para aceptación humana. El reviewer verificó v3 normalizada, contrato/privacidad, E03, E04 test-only, las 274 pruebas y las limitaciones señaladas. El único paso restante de Definition of Done es aceptar humanamente el parche final verificado; véase `.agent-evidence/revision_codigo.md`.
