# Arquitectura
- Plataforma web de análisis de partidos de balonmano.
- Frontend React, backend Node.js/Express y módulo de visión artificial Python (YOLO/OpenCV según implementación real).
- Persistencia de estadísticas y datos de usuario; no almacenamiento permanente del vídeo original.
- Usuario normal y administrador. Los partidos pertenecen a quien los registra.

Estos son acuerdos previos de alto nivel, no una auditoría del repositorio. Antes de cambiar código, inspecciona estructura, dependencias, configuración y contratos efectivos. No presupongas motor de BD, ORM, proveedor de identidad, JWT, infraestructura ni versiones. Anota discrepancias y consulta si afectan a la HU. No rediseñes el sistema sin autorización.

## Registro de cuenta (HU-03)

- React y Vite sirven el formulario público en `/registro`. La interfaz envía JSON a la API REST bajo `/api/v1`.
- El backend en `backend/` usa Express. Separa el punto de entrada, la validación del registro, el hash con `node:crypto` y la persistencia mediante el controlador oficial de MongoDB.
- Frontend y backend comparten las reglas de nombre, correo y contraseña en `shared/validacion-registro.mjs`. La confirmación se valida en el navegador y el servidor vuelve a validar los datos antes de crear la cuenta.
- El backend comprueba la conexión e inicializa el índice único de correo antes de aceptar solicitudes.
- En desarrollo, Vite reenvía `/api/v1` al backend en `http://127.0.0.1:3000`. En despliegue, sirve el frontend y enruta ese prefijo a la API en el mismo origen.

## Autenticación por sesión (HU-04)

- `/login` inicia sesión mediante `POST /api/v1/auth/login`. El backend verifica la contraseña con el hash scrypt de la cuenta y emite una cookie `HttpOnly`, `SameSite=Lax`, sin atributo `Domain` y con `Secure` en HTTPS.
- El backend emite un JWT firmado como JWS con HS256 y almacena en `sesiones` el hash SHA-256 del token completo, junto con el identificador de usuario y las fechas de creación y vencimiento. En cada solicitud verifica el JWT y consulta MongoDB para confirmar sesión, usuario y versión de credenciales; el rol actual procede de la cuenta. Comprueba el vencimiento y utiliza un índice TTL para limpiar documentos vencidos. La [descripción de la colección](domain-model.md) detalla sus índices y campos.
- El frontend consulta `GET /api/v1/auth/sesion` para resolver el acceso a `/login` y a `/app`. La API comprueba la sesión y obtiene el rol de la cuenta en cada consulta autenticada. Se mantienen los requisitos de autorización de las operaciones reservadas a administradores. Cada usuario, incluido el administrador, solo puede acceder a sus propios partidos y estadísticas.
- El cliente y la API comparten origen. La API valida `Origin` contra `AUTH_ORIGEN` según el [contrato REST](api-rest.md) y comprueba el transporte HTTPS cuando corresponde.
- Las futuras operaciones autenticadas de escritura deberán verificar que `Origin` coincide exactamente con `AUTH_ORIGEN` y exigir en una cabecera un token CSRF ligado a la sesión. Las operaciones `GET` seguirán siendo de solo lectura.
- El arranque normal requiere una configuración de autenticación válida antes de conectar con MongoDB o escuchar solicitudes. La API inicializa los índices de usuarios y sesiones antes de aceptar peticiones. Los fixtures aislados de registro pueden construir la aplicación directamente mediante `crearApp({ crearUsuario })`.

### Cierre de sesión (HU-05)

- El panel privado envía `POST /api/v1/auth/logout`. Express reutiliza los controles de origen y transporte de la autenticación para exigir el `Origin` exacto, rechazar solicitudes `same-site` y `cross-site` según `Sec-Fetch-Site` y exigir HTTPS salvo que esté habilitado HTTP local. La validación precede a cualquier cambio en la sesión o la cookie. [Contrato REST](api-rest.md#cierre-de-sesión-hu-05)
- El backend elimina como máximo un documento de `sesiones` por el hash SHA-256 del token de la cookie. Espera la confirmación de MongoDB antes de expirar la cookie. Las demás sesiones de la cuenta se conservan. Si la cookie falta o es inválida, se devuelve el mismo `204` sin solicitar un borrado a MongoDB.
- Tras recibir `204`, el frontend vuelve al inicio mediante reemplazo de la entrada de historial. La guarda vuelve a consultar la API al regresar a una ruta privada o al restaurar la página desde la caché de navegación.
- La excepción temporal al token CSRF ligado a la sesión se limita a este cierre de sesión durante el desarrollo. La ruta mantiene la validación obligatoria de origen y transporte además de los atributos de la cookie. Las futuras escrituras autenticadas siguen sujetas al requisito general de token CSRF.

### Consulta del perfil (HU-06)

- `GET /api/v1/perfil` comparte el middleware de sesión con la consulta de sesión de HU-04. La identidad procede de la sesión vigente; la persistencia busca la cuenta por ese ID y proyecta solo nombre y correo.
- La ruta devuelve `Cache-Control: no-store` y no acepta identificadores del cliente para seleccionar cuentas.
- Si la lectura del perfil responde `401`, el cliente solicita a la guarda privada volver a consultar `GET /api/v1/auth/sesion`; solo esa comprobación determina si mantiene el panel o lo redirige al inicio de sesión. Los fallos de red y `5xx` del perfil permanecen como errores recuperables.
- El cliente invalida solicitudes al iniciar el cierre de sesión y etiqueta los datos por versión de cierre. Si el cierre falla, oculta la información previa hasta que una nueva lectura confirme el perfil de la sesión actual.

### Edición del perfil (HU-07)

- `PUT /api/v1/perfil` actualiza únicamente el nombre y el correo de la cuenta vinculada a la sesión. La identidad procede del middleware central; la persistencia aplica una sola actualización condicional por identificador y valores originales. El índice único de correo sigue siendo la garantía final frente a duplicados. Si otra escritura cambia los valores entre lectura y actualización, se responde con conflicto y no se modifica parcialmente el perfil.
- La operación autenticada exige `Origin` presente e idéntico a `AUTH_ORIGEN`, transporte permitido, rechazo de `Sec-Fetch-Site: same-site` y `cross-site` si se envía, y `X-CSRF-Token` válido para la sesión vigente. Ninguna comprobación fallida permite modificar datos. La excepción temporal CSRF de HU-05 sigue limitada a `POST /api/v1/auth/logout`.
- `GET /api/v1/auth/csrf` reutiliza la sesión vigente y la política de lectura: permite que `Origin` falte en un GET legítimo, pero rechaza un origen ajeno y valores `same-site`/`cross-site`. Devuelve el token únicamente con `Cache-Control: no-store`. Cada sesión tiene un token aleatorio independiente, de al menos 32 bytes criptográficos, estable durante su vigencia. Se inicializa de forma atómica si falta en sesiones preexistentes y se invalida con la revocación/caducidad de la sesión. El frontend solo lo conserva en memoria.
- Nombre y correo usan las reglas compartidas de validación/normalización. Si el correo normalizado solicitado cambia, se exige la contraseña actual y se comprueba mediante scrypt. La contraseña no se almacena, registra ni devuelve. Una cuenta puede realizar hasta cinco intentos fallidos de reautenticación durante quince minutos; el contador/reserva en memoria protege sesiones concurrentes de esa cuenta dentro del mismo proceso, pero no ofrece límite coordinado entre instancias ni protección global contra consumo de scrypt.
- El cambio de correo no verificado se permite provisionalmente solo en desarrollo local y queda deshabilitado en producción. No se envían correos de verificación ni notificación en HU-07. Las sesiones actuales se conservan provisionalmente; siguen referenciando `idUsuario`, y los inicios de sesión nuevos usan el correo actualizado. La verificación, notificación y política de rotación/revocación tras reautenticación deben resolverse antes del despliegue público.
- Las respuestas de HU-07 son `no-store`; los errores de cliente incluyen un código seguro además del mensaje para distinguir validación, reautenticación, CSRF, duplicidad, conflicto y límite de intentos. La respuesta satisfactoria solo expone nombre y correo.

### Modificación administrativa de usuarios (HU-20)

- `PUT /api/v1/usuarios/{idUsuario}` permite a un `ADMIN` vigente cambiar nombre y correo de otra cuenta; excluye su propia cuenta, que conserva el flujo HU-07. Se conservan el middleware central de sesión, JWS/JWT, versión de credenciales, origen, transporte, `Sec-Fetch-Site` y token CSRF. El cuerpo no acepta rol, contraseña ni campos adicionales y no requiere la contraseña de la cuenta objetivo.
- La modificación del nombre está disponible en desarrollo y producción. En desarrollo local el correo se modifica directamente con normalización y el índice único existente. En producción, mientras falte un remitente real y el flujo de tokens de verificación, un intento de cambiar el correo responde `503` antes de modificar cualquier campo; el correo activo permanece intacto. No se genera ni se expone un token en la respuesta.
- La interfaz descarta las respuestas de otra identidad, ruta o sesión y no repite automáticamente una escritura cuyo resultado sea ambiguo. Todas las respuestas de la ruta son `no-store`.

### Límites y concurrencia de HU-07

- **S01 — reautenticación:** el control local permite como máximo dos verificaciones scrypt activas y seis pendientes en el proceso, además del límite de cinco intentos fallidos por cuenta cada quince minutos. Es una protección por proceso, no una cuota global coordinada entre instancias; se mantiene como pendiente el refuerzo distribuido y siguen vigentes las tareas de seguridad anteriores.
- **S02 — logout concurrente:** una nueva solicitud que llegue después de revocar la sesión se rechaza. Una modificación que ya superó autenticación y CSRF puede finalizar aunque otra petición cierre la sesión mientras sigue en curso. El frontend descarta la respuesta privada antigua tras iniciar el cierre. Abortar la petición desde el navegador no garantiza que el servidor cancele la escritura ya admitida.
- **S03 — resultado incierto:** un `5xx` o fallo de transporte puede ocurrir después de que MongoDB haya persistido la modificación, por lo que el frontend no afirma que la escritura haya fallado y no la repite automáticamente. La consulta GET posterior solo informa el estado observado al responder; una escritura anterior que siga en curso todavía podría terminar después de esa lectura. Se conserva la opción de consultar de nuevo para reconciliar el estado.

### Modificación de partido (HU-13)

- `PUT /api/v1/partidos/{idPartido}` actualiza la representación completa de los campos editables del partido. Reutiliza validaciones y normalizaciones de HU-11; rechaza propiedades no permitidas. Omitir `ubicacion` o `marcador` elimina el valor almacenado correspondiente; el marcador omitido sigue siendo distinto del 0-0 explícito.
- La escritura utiliza sesión vigente, versión de credenciales, origen, transporte, `Sec-Fetch-Site` y token CSRF existentes. El propietario se obtiene exclusivamente de la sesión. La consulta y actualización se limitan conjuntamente a identificador y propietario, también para administradores; partido inexistente y ajeno responden con el mismo `404`.
- MongoDB realiza una sola actualización atómica con `$set` y `$unset` sobre los campos editables y devuelve la representación pública mediante esa operación. No se reemplaza el documento ni se cambia esquema o índices. La política *last write wins* no detecta modificaciones concurrentes desde otras pestañas o dispositivos y no define `409` de concurrencia.
- Todas las respuestas llevan `Cache-Control: no-store`, incluidos errores de parseo y rechazos de middleware. Una respuesta ambigua no provoca un reenvío automático: el cliente consulta el `GET` individual para reconciliar el estado antes de permitir otro envío. Como en S03, esa lectura no es una barrera frente a una escritura anterior que siga en curso.
- La ruta de edición es privada y directa/recargable. La página precarga el partido solicitado, mantiene "Mis partidos" seleccionado, protege campos modificados frente a salidas accidentales y no bloquea logout ni la retirada de información privada. Tras guardar vuelve al detalle y consulta los datos actuales.

### Eliminación de partido (HU-14)

- `DELETE /api/v1/partidos/{idPartido}` reutiliza sesión vigente, versión de credenciales, origen, transporte, `Sec-Fetch-Site` y token CSRF. Todas las respuestas llevan `Cache-Control: no-store`; los errores mantienen `{"mensaje":"<mensaje>"}`. La ruta rechaza identificador inválido, cuerpo o parámetros de consulta no admitidos con `400`, sesión inválida con `401`, y controles de seguridad rechazados con `403`.
- El backend obtiene el propietario exclusivamente de la sesión, también para administradores. MongoDB realiza una sola operación de eliminación filtrada por `_id` e `idUsuario`. `204` confirma la eliminación sin cuerpo; la ausencia de coincidencia responde `404` de igual forma para partido inexistente o ajeno. No se incorporan dependencias, índices, colecciones ni eliminaciones en cascada.
- El detalle ofrece un diálogo de confirmación con los equipos y aviso de permanencia. Cancelar no modifica datos; la confirmación explícita inicia la petición y se bloquean envíos duplicados. El diálogo permite teclado, enfoca inicialmente Cancelar y devuelve el foco al control disparador al cerrarse. Tras `204`, la interfaz regresa al listado actualizado y anuncia el resultado accesiblemente.
- Ante timeout, fallo de transporte o resultado ambiguo, el cliente no repite `DELETE` y reconcilia con el `GET` individual. Si `GET` devuelve `200`, comunica que el partido seguía disponible al consultar, sin afirmar que la escritura anterior haya finalizado. Si devuelve `404` con sesión válida, comunica que el partido ya no está disponible, sin atribuir su desaparición a esa escritura. Si no puede comprobarse, mantiene el estado incierto. Las respuestas obsoletas se descartan y los datos privados se ocultan durante el cierre de sesión.
### Configuración del backend

| Variable | Configuración |
|---|---|
| `AUTH_ORIGEN` | Obligatoria. Origen público exacto del frontend, con esquema, host y puerto cuando corresponda, sin ruta ni barra final. En producción debe ser HTTPS. |
| `AUTH_PERMITIR_HTTP_LOCAL` | Habilita HTTP con el valor `true` fuera de `NODE_ENV=production` y exige que el origen y el backend usen loopback. Omite esta variable en producción. |
| `AUTH_DURACION_SEGUNDOS` | Duración absoluta de la sesión en segundos, con un entero positivo y un valor predeterminado de `28800` (ocho horas). |
| `AUTH_JWT_SECRET` | Obligatoria. Clave aleatoria en Base64URL, decodificada a un mínimo de 32 bytes. Se mantiene fuera del repositorio. |
| `AUTH_JWT_ISSUER` | Emisor JWT esperado y emitido por la API. |
| `AUTH_JWT_AUDIENCE` | Audiencia JWT esperada y emitida por la API. |

Para generar una clave local, ejecuta `node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"` y guarda la salida únicamente en el entorno local protegido. Para rotarla, genera una clave nueva, sustituye `AUTH_JWT_SECRET` y reinicia la API. Los JWT firmados con la clave anterior dejan de validarse y sus sesiones deben iniciarse de nuevo. No se conserva una clave anterior ni se implementa rotación automática.

`MONGODB_URI` y `MONGODB_DB` seleccionan la instancia y la base de datos. `HOST` y `PORT` son opcionales y, por defecto, valen `127.0.0.1` y `3000`. `npm --prefix backend start` carga `backend/.env` cuando está presente. Las variables de la terminal tienen prioridad.

### Puesta en marcha local

Para ejecutar ambas capas con la misma versión, usa Node.js 22.12 o superior. El backend por sí solo requiere Node.js 22.9 o superior y una instancia de MongoDB. Con MongoDB local en marcha, ejecuta estos comandos desde la raíz del proyecto.

```powershell
npm --prefix backend ci
npm --prefix frontend ci
if (-not (Test-Path backend/.env)) { Copy-Item backend/.env.example backend/.env }
npm --prefix backend start
```

El ejemplo usa `AUTH_ORIGEN=http://127.0.0.1:5173`, `AUTH_PERMITIR_HTTP_LOCAL=true` y el backend en `127.0.0.1:3000`. Si ya tenías `backend/.env`, incorpora las variables de autenticación JWT y genera un valor local para `AUTH_JWT_SECRET`; ajusta `MONGODB_URI` y `MONGODB_DB` a tu instancia. Inicia el frontend en otra terminal.

```powershell
npm --prefix frontend run dev -- --host 127.0.0.1 --port 5173 --strictPort
```

Abre el frontend en `http://127.0.0.1:5173` para coincidir con `AUTH_ORIGEN`. Vite reenvía las peticiones a la API desde ese mismo origen.

### Puesta en marcha en producción

Configura `NODE_ENV=production` y `AUTH_ORIGEN` con el origen público HTTPS exacto. Proporciona la configuración de MongoDB desde el entorno de despliegue. Mantén el backend accesible solo en loopback. El proxy inmediato termina HTTPS, escucha en el origen público, sirve `frontend/dist` y reenvía `/api/v1` al backend desde loopback, sobrescribiendo `X-Forwarded-Proto` con el protocolo público. El backend confía en ese proxy de loopback para comprobar HTTPS. Configura las rutas del cliente, entre ellas `/login` y `/app`, para que sirvan la entrada del frontend al navegar directamente.

La topología MongoDB de producción debe ser un replica set compatible con transacciones multi-documento. HU-21 usa transacciones explícitas para coordinar el borrado de cuenta/sesiones con la creación de partidos y sesiones y para serializar borrados administrativos. No se permite degradar estas operaciones a escrituras independientes.

La compilación del frontend necesita las dependencias de desarrollo, aunque `NODE_ENV` ya esté configurado como `production`.

```powershell
npm --prefix frontend ci --include=dev
npm --prefix frontend run build
npm --prefix backend ci --omit=dev
npm --prefix backend start
```

### Diagnóstico manual del registro

- Si el backend no muestra «API de BMVISION iniciada», revisa primero las dependencias y las variables de la terminal o de `backend/.env`. Comprueba después que MongoDB acepta conexiones y que las credenciales de desarrollo permiten crear los índices de usuarios y sesiones e insertar sus documentos.
- Si la API arranca, comprueba que escucha en la dirección configurada en Vite. Con datos ficticios, revisa en la pestaña Red del navegador la petición `POST /api/v1/auth/registro`. Ante un fallo de transporte o una respuesta sin el JSON esperado, comprueba el proxy o el enrutamiento del despliegue. Un `500` con el JSON de la API indica que Express respondió y que el fallo ocurrió al procesar el alta.

### Tareas técnicas pendientes antes del despliegue público

Las siete tareas originales siguen pendientes y son un requisito previo al despliegue público. Las cuatro tareas específicas de HU-07 que siguen se añaden a esa lista y también son obligatorias antes del despliegue público.

- [ ] Limitar los intentos de autenticación con una política aplicable en todas las instancias.
- [ ] Limitar las solicitudes abusivas al registro antes de que consuman recursos de scrypt.
- [ ] Acotar la concurrencia de scrypt y validar la capacidad de servicio con la política acordada.
- [ ] Mitigar la enumeración de cuentas. El `409` del registro permite distinguir un correo existente y cualquier cambio de ese contrato requiere aprobación.
- [ ] Validar HTTPS y la configuración segura del proxy, incluidos el acceso al backend por loopback, la sobrescritura de `X-Forwarded-Proto` y los atributos de la cookie en producción.
- [ ] Validar `SameSite=Lax` en Safari/WebKit nativo. Playwright/WebKit de este sandbox adjunta cookies Lax en subrecursos cross-site aunque Express emita el atributo y el proxy lo conserve; las rutas de autenticación actuales rechazan esos envíos, pero falta comprobar Safari nativo antes del despliegue.
- [ ] Revisar y reforzar la protección CSRF de `POST /api/v1/auth/logout` antes de retirar la excepción de desarrollo.

- [ ] Verificar la nueva dirección de correo antes de habilitar los cambios de correo fuera del desarrollo local.
- [ ] Notificar el cambio de correo a la dirección anterior.
- [ ] Revisar la política de revocación y rotación de sesiones tras reautenticación.
- [ ] Reforzar la limitación de intentos de reautenticación con un mecanismo coordinado entre instancias.
Como mejora de registro separada, se podría validar la contraseña en el servidor con una lista local y actualizable de contraseñas comunes o comprometidas.

### Eliminación administrativa de usuarios (HU-21)

- `DELETE /api/v1/usuarios/{idUsuario}` elimina una cuenta distinta de la sesión ADMIN vigente solo si no tiene partidos asociados y no es el último administrador. Revoca sus sesiones dentro de la misma transacción; no elimina partidos ni otros datos en cascada.
- Las transacciones actualizan una revisión operativa del documento de usuario. La creación de un partido y la creación de sesión actualizan la misma revisión dentro de sus transacciones, de modo que no puedan confirmar una escritura huérfana junto con el borrado. Los borrados administrativos también actualizan un documento común en `controlesSistema` antes de contar administradores, evitando write skew entre borrados concurrentes.
- La interfaz exige confirmación accesible, impide envíos duplicados y descarta respuestas obsoletas de otra ruta, identidad o sesión. No reintenta automáticamente una operación cuyo resultado sea ambiguo.

### Estadísticas del partido (HU-27)

- `GET /api/v1/partidos/{idPartido}/estadisticas` devuelve los conteos de lanzamientos, goles detectados y pases de ambos equipos desde la revisión publicada completa más reciente. Un partido propio sin revisión responde `200` con `sin_resultados`; un cero persistido se conserva como `0`. El marcador manual permanece separado.
- Los análisis se almacenan en `analisisPartidos` con propietario y revisión; no se procesa ni sube vídeo en HU-27. Los datos sintéticos se limitan a desarrollo/pruebas. La futura escritura desde visión por computador requiere su propio contrato de publicación y coordinación concurrente.

### Mapa de lanzamientos (HU-29)

- `GET /api/v1/partidos/{idPartido}/analisis-visualizacion` lee partido y análisis del propietario autenticado y devuelve estadísticas y eventos desde una sola revisión publicada. La tarjeta existente conserva su comparativa HU-27/HU-28 y presenta después el mapa SVG, antes de la tarjeta de vídeo.
- Las revisiones schema 1 siguen mostrando sus agregados sin posiciones inventadas. Schema 2 puede añadir eventos; posición desconocida se conserva como `null`. El cliente valida el contrato y escala metros al SVG de 40 × 20 sin librerías ni imágenes externas.
- El marco de coordenadas es fijo entre mitades: origen gol A/banda A, X hacia gol B, Y hacia banda opuesta. La orientación del equipo se mantiene como contexto de evento y no altera la coordenada física.
- La interfaz diferencia ausencia de análisis, análisis sin lanzamientos, lanzamientos sin coordenadas y eventos ubicados. Equipo y resultado usan formas/estilos distintos; coincidencias se separan solo en pantalla con guía al origen real.
- HU-29 no publica ni detecta eventos. La política de propiedad y el borrado de partido/análisis en una transacción multi-documento de HU-14 permanecen vigentes.
- Las áreas de pista siguen las medidas IHF: segmento de 3 m a 6 m, cuartos de círculo de radio 6 m desde las esquinas interiores de postes, línea libre a 9 m con guiones y huecos de 15 cm, y marcas de 7 m/4 m de 1 m/15 cm. Grosores de línea en el SVG usan metros para escalar junto con el plano.
- HU-14 elimina análisis asociados y partido dentro de la misma transacción. Un error aborta la unidad completa y no activa fallback no atómico. La API de borrado conserva sus estados y controles. Esta operación depende de MongoDB replica set; la política HU-21 para cuentas con partidos no cambia.
