# Pruebas de HU-04 — Inicio de sesión

## Entorno

Ejecuta los comandos desde la raíz con Node.js 22.12 o posterior, las dependencias fijadas por los lockfiles y MongoDB local en `127.0.0.1:27017`. Para las suites de navegador, prepara los ejecutables de Chromium, Firefox y WebKit correspondientes a la versión instalada de Playwright. Las pruebas utilizan cuentas ficticias, bases de datos dedicadas y servicios HTTP en loopback. Consulta la [preparación de dependencias y navegadores](pruebas-hu03.md).

Las suites de backend distinguen las pruebas unitarias, las de interacción HTTP con MongoDB real y las de regresión de registro. Las suites de navegador distinguen respuestas controladas para validar estados de la interfaz y el flujo de sesión con Express y MongoDB. Las métricas de Node cubren líneas, ramas y funciones de los módulos del backend y la validación compartida.

## Backend y cobertura

```powershell
node --test --test-reporter=tap backend/test/registro.unit.test.mjs
node --test --test-reporter=tap backend/test/registro.integration.test.mjs
node --test --test-reporter=tap backend/test/autenticacion.unit.test.mjs
node --test --test-reporter=tap backend/test/autenticacion.integration.test.mjs
node --test --experimental-test-coverage --test-reporter=tap '--test-coverage-include=backend/src/**' '--test-coverage-include=shared/validacion-registro.mjs' backend/test/registro.unit.test.mjs backend/test/registro.integration.test.mjs backend/test/autenticacion.unit.test.mjs backend/test/autenticacion.integration.test.mjs
```

## Adaptaciones de las pruebas de registro

- **FE13** conserva la comprobación de las anclas de Inicio, el panel, las secciones y la ruta inexistente. Adapta el enlace principal a `/login` y distingue la navegación con sesión y sin sesión mediante respuestas controladas de autenticación.
- **I08 e I09** conservan la comprobación de la conexión fallida, la salida segura del proceso, el arranque real y el alta de usuario. El proceso de prueba recibe la configuración obligatoria de autenticación mediante su entorno.

## Alcance de las comprobaciones de accesibilidad

La automatización puede verificar la navegación por teclado, el orden de tabulación, el foco, las etiquetas y nombres accesibles, la asociación de errores, los atributos de autocompletado y el ajuste horizontal del formulario. La revisión con lector de pantalla y gestores de contraseñas reales requiere comprobación manual en los entornos que utilicen las personas destinatarias.

## Diagnosticos puntuales de Chromium y WebKit

- **LFE07:** usa el reloj controlado de Playwright. La prueba espera el evento de solicitud, comprueba el estado antes de los 15 segundos virtuales y verifica el mensaje de expiracion despues del umbral, conservando los campos. Se ejecuto individualmente y en el grupo corregido en ambos motores.
- **LFE08:** La ejecucion Firefox `firefox-manual-rerun-02` detecto que el reintento no recibia 401. La simulacion dejo de depender del numero de solicitudes de React StrictMode y ahora usa dos fases explicitas: en la primera, toda comprobacion falla por transporte; antes del clic en `Reintentar`, pasa a una fase que responde 401 a cada comprobacion. La prueba registra solicitudes, respuestas y fallos de red con fase, metodo, ruta, fallo y estado HTTP, sin cabeceras ni cuerpos. Verifica una solicitud nueva tras el clic, que su respuesta corresponde a esa solicitud y es 401, y la redireccion a `/login`. Conserva URL/encabezado `/app`, alerta privada exacta, ausencia del panel y boton. No usa `first()` ni `nth()` ni aumenta el timeout. `LFE08b` permanece intacta.
- **SameSite:** LE2E01 examina el atributo `SameSite=Lax` de `Set-Cookie` recibido y conserva las comprobaciones de `HttpOnly` y `Secure` mediante el almacen de cookies del navegador. La reproduccion aislada en `.agent-evidence/samesite-repro/` demuestra que Express emite el atributo y Vite lo conserva. Chromium bloquea la cookie en subrecursos cross-site; el WebKit de Playwright informa `None` y la envia en esos subrecursos, tanto en GET como POST. Las guardas de autenticacion rechazan solicitudes cross-site aun con cookie valida (401 para sesion, 400 para login); ese comportamiento se verifico con las rutas Express en `app-guard-*`. La reproduccion no permite determinar si la discrepancia pertenece al motor WebKit embebido o a su configuracion. No se afirma que WebKit aplique Lax. La excepcion de navegacion superior cross-site GET queda permitida por Lax; las operaciones futuras que modifiquen datos requieren sus propias defensas CSRF.
- Evidencias de la ejecucion corregida: `.agent-evidence/testing-frontend/individual-LFE07/`, `individual-LFE08-network/`, `individual-LFE08-401/`, `final-LFE07-LFE08/`, `samesite-header-fix-02/` y `final-login-e2e-chromium-webkit/`.
- Firefox no se ejecuto en el entorno restringido de Codex. La primera corrida manual completa paso 33/34; tras la correccion, el desarrollador ejecuto la suite completa: 34/34, codigo 0. Evidencia: `.agent-evidence/testing-frontend/firefox-final-regression-completa-01/`.
- Las suites completas de los cuatro archivos UI/E2E/regresion pasaron en Chromium y WebKit: 68/68 (34 por motor), codigo de salida 0. Evidencia final: `.agent-evidence/testing-frontend/final-regression-chromium-webkit/`.
- Estabilidad adicional, separada del recuento de casos: 20/20 repeticiones de LFE08/LFE08b en Chromium/WebKit y 5/5 repeticiones de LFE08 en Firefox; 25 ejecuciones superadas. Evidencias: `.agent-evidence/testing-frontend/lfe08-repeat5-chromium-webkit/` y `.agent-evidence/testing-frontend/firefox-lfe08-repeat5/`.
- Recuento formal final: 49 unitarias, 24 de integración, 34 Chromium, 34 Firefox, 34 WebKit y 1 smoke: 176/176 ejecuciones superadas. El TAP combinado backend confirma 73/73; desglosa las 38 unitarias y 9 de integración HU-03, más las 11 unitarias y 15 de integración HU-04.
- En `lfe08-repeat5-chromium-webkit/playwright.json` se conservan 10 trazas sanitizadas de LFE08: fase 1 termina en `requestfailed`; fase 2 incluye solicitud nueva y respuesta 401.

- La estabilidad adicional se informa separada de las ejecuciones formales: 20 repeticiones de LFE08/LFE08b en Chromium/WebKit y 5 repeticiones de LFE08 en Firefox, 25/25 en total. No se cuentan como casos nuevos.

## Riesgos pendientes de despliegue

La prioridad y el alcance de las seis tareas de seguridad pendientes constan en la [arquitectura](architecture.md#tareas-técnicas-pendientes-antes-del-despliegue-público). Las pruebas de HU-04 no acreditan controles aún pendientes de implementación.
