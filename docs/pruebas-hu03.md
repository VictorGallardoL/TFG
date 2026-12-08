# Ejecución reproducible de pruebas de HU-03

Requiere Node.js 22.12 o posterior, npm y MongoDB local en `127.0.0.1:27017`. Usa únicamente cuentas ficticias y bases de datos dedicadas con prefijos `bmvision_hu03_automated_test_backend_` y `bmvision_hu03_automated_test_e2e_`.

## Instalación limpia

Desde la raíz del repositorio, instala cada paquete usando su lockfile:

```powershell
npm --prefix backend ci
npm --prefix frontend ci
npm --prefix frontend exec --no -- playwright install chromium firefox webkit
```

`@playwright/test` está fijado en `frontend/package.json` y `frontend/package-lock.json` a `1.65.2`. La instalación de los binarios de navegador se gestiona por separado y requiere que estén disponibles localmente o que el desarrollador permita su descarga. En entornos sin red, prepara el caché de npm y los navegadores Playwright antes de ejecutar estos comandos.

Para mantener explícitamente deshabilitado el acceso a la red, una vez precargado el caché completo de npm usa `npm --prefix backend ci --offline --no-audit` y `npm --prefix frontend ci --offline --no-audit`. No ejecutes `playwright install` en ese entorno; comprueba previamente los navegadores disponibles con `npm --prefix frontend exec --no -- playwright install --list`. Una instalación limpia sin los paquetes en caché requiere que el desarrollador proporcione un caché preparado o autorice instalar desde una terminal con acceso al registro.

## Pruebas automatizadas

Los comandos siguientes se ejecutan desde la raíz:

```powershell
node --test --test-reporter=tap backend/test/registro.unit.test.mjs
node --test --test-reporter=tap backend/test/registro.integration.test.mjs
node --test --experimental-test-coverage --test-reporter=tap '--test-coverage-include=backend/src/**' '--test-coverage-include=shared/validacion-registro.mjs' backend/test/registro.unit.test.mjs backend/test/registro.integration.test.mjs
npm --prefix frontend run test:browser
npm --prefix frontend run test:e2e
npm --prefix frontend run test:ui
npm --prefix frontend run test:fe14
node frontend/tests/smoke-http.mjs
npm --prefix frontend run build
npm --prefix frontend run lint
```

Las pruebas de integración y E2E necesitan MongoDB real y permiso para abrir puertos loopback. Las suites crean y limpian únicamente sus bases dedicadas. Si el sandbox impide conexiones locales, ejecuta las pruebas desde una terminal autorizada con MongoDB operativo; no apuntes la URI a una base de producción.

La suite de navegador cubre Chromium, Firefox y WebKit según `frontend/tests/playwright.config.mjs`. Para seleccionar un motor, ejecuta el script `test:browser` agregando `-- --project=webkit`, `-- --project=firefox` o `-- --project=chromium`. Para FE14 cinco veces en WebKit:

```powershell
npm --prefix frontend exec --no -- playwright test --config tests/playwright.config.mjs --project=webkit --grep FE14 --repeat-each=5
```

Los artefactos generados por Playwright quedan en `.agent-evidence/browser-output/` y no se incluyen en el parche.

## Comprobaciones manuales de accesibilidad

No se consideran superadas por ejecutar los tests automatizados. Usa un perfil de navegador de pruebas y datos ficticios.

1. **Teclado:** recarga la página y usa Tab/Mayús+Tab desde la cabecera hasta el formulario y los controles finales. Comprueba el orden lógico, activación con Enter/Espacio, visibilidad de foco y que los enlaces del menú móvil cerrado no reciban foco. Ábrelo con teclado, recorre sus enlaces y ciérralo.
2. **Lector de pantalla:** con Narrator o NVDA, recorre etiquetas, instrucciones, errores y confirmación de alta. Envía un formulario inválido y corrígelo; comprueba que los errores asociados y el resultado del registro se anuncian y que los nombres de los botones de visibilidad son comprensibles.
3. **Gestor de contraseñas:** en un perfil de prueba, usa el gestor del navegador o el gestor objetivo para completar nombre, correo y ambos campos de contraseña. Verifica que completar/pegar no queda bloqueado, que la confirmación puede completarse y que el formulario registra correctamente. No uses credenciales reales.

## Riesgos de seguridad previos a despliegue público

HU-03 no implementa estas tareas; deben planificarse como decisiones técnicas independientes:

- **Limitación de solicitudes al registro:** definir límites por IP y otras señales, ventana, respuestas, almacenamiento de contadores y comportamiento ante proxy, y luego implementarlos y probarlos en el backend.
- **Mitigación de enumeración de cuentas:** revisar el contrato de conflictos HTTP 409, que permite inferir si un correo está registrado; decidir una respuesta compatible con producto y seguridad antes de cambiar el contrato, y agregar pruebas de seguridad/regresión.
