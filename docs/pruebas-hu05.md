# Pruebas de HU-05 — Cierre de sesión

## Entorno y alcance

La ejecución se realizó en el sandbox de HU-05, sobre la base `d6c487da1aac0a385052d6f20d7f74fd238f246e`, con Node.js 24.21.0, Playwright 1.65.2 y MongoDB local. Las cuentas y bases fueron ficticias y aisladas. La v2 funcional aprobada conserva SHA-256 `e19cac8353c524b878e035751f71b7ffbaf6510bd2cbd113c69b14f909272e82`.

## Resultados formales

Se superaron 227/227 ejecuciones formales, sin fallos ni omisiones.

| Grupo | Pasadas | Fallidas | Omitidas |
|---|---:|---:|---:|
| Pruebas backend unitarias y de integración, HU-03/04/05 | 85 | 0 | 0 |
| Playwright Chromium, regresión HU-03/04 y HU-05 | 47 | 0 | 0 |
| Playwright WebKit, regresión HU-03/04 y HU-05 | 47 | 0 | 0 |
| Playwright Firefox, regresión HU-03/04 y HU-05 | 47 | 0 | 0 |
| Smoke HTTP con Vite, Express y MongoDB | 1 | 0 | 0 |
| **Total** | **227** | **0** | **0** |

Por separado, las pruebas de estabilidad CFE07 se ejecutaron cinco veces para cada uno de sus dos casos en Chromium y WebKit. Pasaron 20/20. Verificaron que el POST pendiente sobrevive al desmontaje del panel, que no se envía un segundo POST, que el indicador permanece visible y que el 204 completa la redirección. La interfaz libera el estado ante error y permite reintentar. Estas 20 repeticiones no forman parte del total formal.

La prueba E2E verifica HTTP 204 y `Cache-Control: no-store`. Comprueba que `Content-Length` sea `0` cuando el encabezado está presente y permite que esté ausente. No lee directamente el cuerpo de la respuesta después de navegar. La comprobación E2E, por tanto, no examina por sí sola el cuerpo vacío. Las pruebas de integración HTTP leen el cuerpo y confirman que es una cadena vacía.

## Backend y cobertura

La regresión backend superó 56 pruebas unitarias y 29 de integración, 85 en total. Las 49 pruebas anteriores de HU-03/04 permanecen incluidas. El backend funcional y las pruebas previas coinciden con la versión v1 aprobada, por lo que se reutilizó esa ejecución para v2.

Cobertura consolidada de Node.js.

| Alcance | Líneas | Ramas | Funciones |
|---|---:|---:|---:|
| Backend y módulo compartido | 92,57 % | 96,24 % | 95,45 % |
| `backend/src/autenticacion.js` | 98,61 % | 98,39 % | 100 % |
| `backend/src/persistencia/sesiones.js` | 100 % | 100 % | 100 % |
| `shared/validacion-registro.mjs` | 100 % | 100 % | 100 % |

La integración usó Express y MongoDB real. Un proxy TCP local aislado permitió interrumpir y recuperar la conexión de API a MongoDB. La invalidación falló con 500 y sin expirar la cookie. Tras restaurar el mismo canal, el reintento completó el borrado. Se comprobó la sesión correspondiente, el token revocado, una segunda sesión de la misma cuenta y la conservación de la cuenta.

## Frontend, seguridad e historial

Playwright verificó teclado, foco visible, nombre accesible, estado de carga, prevención de solicitudes duplicadas, fallos HTTP y de conexión, timeout de 15 segundos, reintento, responsive sin desplazamiento horizontal, login posterior, dos contextos independientes, conservación de la segunda sesión, acceso directo a `/app` e historial.

CE2E02 intentó una navegación entre documentos y registró el valor real de `pageshow.persisted`. Ninguno de Chromium, WebKit ni Firefox restauró realmente la página desde BFCache. En los tres, `persisted` fue `false` y la navegación regresó mediante recarga sin mostrar contenido privado. Los resultados constan en los adjuntos `restauracion-documento.json` de cada navegador. CFE05, separada, comprueba la lógica de la guarda simulando `pagehide` y `pageshow`.

La revisión de origen y transporte, el GET no autorizado, el alcance por cookie, la idempotencia, `no-store`, los atributos de cookie y la ausencia de secretos en errores y evidencias se cubren con pruebas de backend. No se afirma que exista protección CSRF mediante token. La excepción temporal aprobada para logout sigue pendiente de revisión antes del despliegue público.

## Incidencia y corrección de CFE07

La primera ejecución de CFE07 en Chromium con la v1 reveló que salir del panel y volver con Atrás permitía iniciar un segundo POST mientras el primero seguía pendiente. Se conservaron la consola y el informe JSON del fallo. El desarrollador autorizó la corrección y aprobó el parche v2. La solicitud pendiente ahora se comparte mientras está activa, aunque el componente se desmonte, y el nuevo montaje recibe su resultado.

La v2 pasó cinco repeticiones de ambos casos CFE07 en Chromium y WebKit, y las suites completas de esos motores. No se cambió el backend funcional para resolver el defecto.

La prueba CE2E01 se ajustó después de un fallo exclusivo de WebKit al leer el cuerpo de un 204 tras navegación. La corrección permite que `Content-Length` esté ausente y exige valor `0` si está presente. La prueba E2E no lee el cuerpo después de navegar. Las pruebas de integración HTTP verifican el cuerpo vacío directamente. Se conservaron las aserciones de POST, 204, `no-store`, redirección, revocación y sesión paralela.

## Revisión independiente y límites

La revisión independiente no encontró defectos bloqueantes en la implementación v2 ni en las suites consolidadas. Se verificaron el contrato REST, el borrado individual confirmado por hash, la cookie, las rutas privadas, el estado compartido de logout, el historial, la documentación y la integridad del parche. Se observó el defecto v1 de CFE07 y se confirmó su corrección en v2.

La cobertura refleja las suites indicadas, no mide el frontend. La prueba de navegación no obtuvo ninguna restauración real BFCache. La lógica BFCache se comprobó mediante eventos simulados. La verificación de SameSite en Safari nativo sigue pendiente.

## Requisitos de seguridad antes del despliegue público

Se mantienen las siete tareas indicadas en la [arquitectura](architecture.md#tareas-técnicas-pendientes-antes-del-despliegue-público), incluida la revisión y el refuerzo CSRF de logout. Las pruebas de HU-05 no cierran esas tareas.

## Evidencias

Los comandos, versiones, códigos de salida, duración y resultados JSON están conservados en `.agent-evidence/`. Las evidencias CFE07 originalmente guardadas bajo `frontend/.agent-evidence/` se copiaron a `.agent-evidence/frontend-originales/`; los archivos originales se mantienen en el sandbox y ninguna carpeta de evidencia se incluye en el diff final.
