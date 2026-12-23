# Estrategia de pruebas

## Aprobación y alcance

El plan formal se redacta después de la aprobación humana del código y debe recibir aprobación humana antes de ejecutar la batería. Durante el análisis se puede anticipar su alcance como propuesta. Antes de aprobar el código se permiten build, lint y comprobaciones técnicas preliminares, pero sus resultados no sustituyen las pruebas formales del plan.

El especialista identifica las herramientas y comandos reales del repositorio; no incorpora un framework nuevo sin aprobación. Diseña comprobaciones proporcionales a dificultad y riesgo, trazadas a criterios de aceptación. Orientaciones flexibles: cambios visuales, 2–4 comprobaciones; consultas/búsquedas/filtros, 5–8; creación/modificación/eliminación, 8–15; autenticación/seguridad, 15–25. No son mínimos ni cuotas: evita redundancias y combinaciones innecesarias. No impongas porcentajes arbitrarios de cobertura. Esta simplificación no se aplica automáticamente a la evaluación de modelos de visión por computador.

## Selección de comprobaciones

- Unitarias: lógica, validación, errores y límites pertinentes.
- Integración: interacción real de las capas afectadas; usa base de datos y servicios aislados, nunca producción.
- Regresión: empieza por suites focalizadas en los componentes y contratos afectados. Amplía el alcance cuando el riesgo, dependencias o resultados lo justifiquen; no ejecutes una regresión completa por defecto.
- Seguridad: conserva comprobaciones esenciales de sesión, autorización, propiedad, aislamiento, persistencia y errores sin fuga cuando apliquen. La proporción no permite eliminar ni debilitar pruebas existentes.
- Aceptación: enlaza cada criterio con una comprobación automática o manual, o justifica su no aplicabilidad.
- Visión por computador: define evaluación específica con muestras identificadas y autorizadas, verdad terreno si existe, métricas reproducibles y límites. No presentes datos ficticios como resultados reales.
- Historias exclusivamente documentales o de configuración del proceso: verifica coherencia, ausencia de contradicciones, integridad de archivos, trazabilidad y revisión independiente. No exijas pruebas funcionales ni capturas si no cambia la aplicación.

## Navegadores y ejecución

Chromium es el navegador predeterminado de la metodología: los comandos habituales de Playwright deben seleccionar explícitamente `--project=chromium`. La configuración conserva disponibles Chromium, Firefox y WebKit. Incluye Firefox o WebKit cuando haya una necesidad justificada o autorización expresa; registra la razón y el alcance. Evita repetir pruebas con evidencia aún válida y no ejecutes pruebas de estabilidad por defecto.

Para reducir ambigüedad de argumentos en PowerShell/cmd, cuando sea necesario ejecuta directamente `node.exe` con el CLI local de Playwright y separa argumentos de selección. Antes de ejecutar, confirma rutas absolutas y existencia de archivos; usa `--list` para revisar la selección exacta. Registra inmediatamente el código de salida de cada comando antes de procesar informes. En PowerShell 5.1 evita transformaciones JSON complejas o recursivas innecesarias; conserva el resultado original. No repitas una prueba satisfactoria por un error posterior al transformar o leer el informe.

Prefiere esperas por condiciones observables a pausas arbitrarias y selectores inequívocos. Considera cancelaciones de React StrictMode, timeouts y respuestas asíncronas obsoletas al diseñar pruebas. Ante crashes reiterados conocidos de Firefox en el sandbox, detén los reintentos locales y registra el bloqueo; no presentes un fallo previo al caso como resultado funcional.

## Entorno, resultados y seguridad

Usa datos ficticios y recursos aislados. Para casos visuales, cuando corresponda, usa la aplicación real con React, Express, MongoDB aislado y proxy Vite. Los informes distinguen aprobado, intento fallido y diagnóstico; conservan comando, entorno, fecha, código de salida y enlaces a logs/capturas. No digas que una prueba pasó si no se ejecutó. No uses JSON o automatización PowerShell frágiles como requisito para interpretar un resultado ya registrado. Justifica omisiones, no aplicabilidad y bloqueos.

Los fallos funcionales no resueltos se informan y bloquean la declaración de listo; el humano puede decidir excepciones documentadas. La estrategia de pruebas no cierra tareas de seguridad pendientes para producción ni altera contratos.
