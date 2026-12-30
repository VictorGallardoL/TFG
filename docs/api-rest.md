# Contrato REST
Conservar las URI y métodos del diseño aprobado por el tutor y la implementación vigente. No usar PATCH según el acuerdo previo ni inventar alternativas sin autorización. Las rutas de partidos y estadísticas deben verificar propiedad del recurso, incluso cuando se accede por ID o exportación. No confundir autenticación con autorización.

Antes de implementar una HU REST, identifica el contrato exacto (método, URI, cuerpo, respuesta, códigos de estado y autorización) en los documentos aprobados o en el código existente. Si falta o hay discrepancias, detente y consulta. Esta guía no contiene la tabla completa; incorporar la versión aprobada cuando esté disponible.

## Registro de cuenta (HU-03)

`POST /api/v1/auth/registro` es público y recibe un objeto JSON con tres cadenas obligatorias. Envía la petición con `Content-Type: application/json`.

| Campo | Validación |
|---|---|
| `nombre` | Se eliminan los espacios exteriores. El resultado debe tener entre 1 y 100 caracteres Unicode. |
| `correo` | Se eliminan los espacios exteriores y se convierte a minúsculas. Debe tener un formato válido y ser único. |
| `contrasena` | Entre 12 y 128 caracteres Unicode, con al menos una mayúscula, una minúscula y un número o un signo de puntuación o símbolo. Los espacios se admiten y se conservan. |

El servidor asigna el rol `USER`. La confirmación de contraseña se valida en la interfaz. Cada respuesta del registro contiene un objeto JSON con el campo `mensaje` y omite contraseñas, hashes y sales.

| Estado | Resultado |
|---|---|
| `201 Created` | Cuenta registrada. |
| `400 Bad Request` | Faltan campos obligatorios o hay datos inválidos. |
| `409 Conflict` | Conflicto de correo. El mensaje pide revisar la dirección o utilizar otra. |
| `500 Internal Server Error` | Error interno con un mensaje genérico. |

El estado `409` permite distinguir si existe una cuenta con ese correo aunque el mensaje sea prudente. Eliminar esa posibilidad requeriría cambiar el contrato mediante una decisión posterior del desarrollador.

`/api/v1/usuarios` y `/api/v1/usuarios/{idUsuario}` se reservan para administradores y quedan fuera del alcance de la HU-03.

## Listado de usuarios (HU-17)

### `GET /api/v1/usuarios`

Lectura del mismo origen, exclusiva del rol `ADMIN`. La API comprueba la cookie de sesión con el middleware vigente de HU-22 y verifica el rol actual de la cuenta en MongoDB antes de consultar el listado. Se aplican los controles de origen y transporte de las lecturas autenticadas. La petición no admite cuerpo ni parámetros de consulta y no requiere token CSRF.

| Estado | Resultado |
|---|---|
| `200 OK` | `{"usuarios":[{"id":"<idUsuario>","nombre":"<nombre>","correo":"<correo>","rol":"ADMIN"}]}`. Si la consulta devuelve cero documentos, `{"usuarios":[]}`. |
| `400 Bad Request` | Una petición autorizada incluye cuerpo o parámetros de consulta. |
| `401 Unauthorized` | La sesión está ausente, inválida, caducada o revocada, o se rechazan los controles de origen o transporte de lectura. |
| `403 Forbidden` | La sesión es válida y el rol vigente carece de acceso administrativo. |
| `500 Internal Server Error` | La consulta falla y la respuesta contiene un mensaje genérico. |

Todas las respuestas llevan `Cache-Control: no-store`. Los errores usan `{"mensaje":"<mensaje>"}`. La consulta incluye las cuentas `ADMIN` y `USER` en orden ascendente de correo. La proyección de MongoDB y la serialización limitan cada fila a los cuatro campos del contrato. `id` es el identificador público de la cuenta, obtenido al serializar `_id` como cadena. El alcance del listado de usuarios es independiente de las reglas de propiedad de partidos.

## Consulta individual de usuario (HU-18)

### `GET /api/v1/usuarios/{idUsuario}`

Lectura del mismo origen, exclusiva del rol `ADMIN`. El middleware de HU-22 verifica la sesión y obtiene el rol vigente de la cuenta autenticada en MongoDB antes de validar la entrada o buscar la cuenta solicitada. Se aplican los controles de origen y transporte de HU-17. La petición no admite cuerpo ni parámetros de consulta y no requiere token CSRF.

`idUsuario` es el identificador público del listado de HU-17. Debe contener exactamente 24 caracteres hexadecimales. La búsqueda usa el índice `_id` existente y proyecta solo `_id`, `nombre`, `correo` y `rol`. El `200 OK` devuelve el siguiente objeto directo.

```json
{
  "id": "507f1f77bcf86cd799439011",
  "nombre": "Alba Martín",
  "correo": "alba@example.test",
  "rol": "USER"
}
```

| Estado | Resultado |
|---|---|
| `200 OK` | Cuenta `ADMIN` o `USER` encontrada. |
| `400 Bad Request` | Identificador inválido, cuerpo o parámetros de consulta en una petición autorizada. |
| `401 Unauthorized` | Sesión ausente, inválida, caducada o revocada, versión de credenciales obsoleta, o rechazo de los controles de origen o transporte de lectura. |
| `403 Forbidden` | Sesión válida con rol vigente distinto de `ADMIN`. |
| `404 Not Found` | Identificador válido sin cuenta asociada. |
| `500 Internal Server Error` | Fallo interno con mensaje genérico. |

Todas las respuestas llevan `Cache-Control: no-store`. Los errores usan `{"mensaje":"<mensaje>"}`. El detalle excluye contraseñas, hashes, tokens, sesiones y versiones de credenciales. Las rutas de partidos mantienen el filtro por propietario autenticado, también para administradores.

## Modificación de usuarios (HU-20)

### `PUT /api/v1/usuarios/{idUsuario}`

Ruta de escritura exclusiva de `ADMIN` según el rol vigente comprobado por el middleware de sesión. El ID debe contener exactamente 24 caracteres hexadecimales. Requiere `Content-Type: application/json`, origen y transporte permitidos, controles vigentes de `Sec-Fetch-Site` y `X-CSRF-Token` asociado a la sesión autenticada. No acepta parámetros de consulta. El cuerpo debe contener exactamente `nombre` y `correo`; no admite `rol`, contraseña, identificadores ni campos adicionales. No requiere la contraseña de la cuenta objetivo ni la expone.

El nombre se recorta y admite de 1 a 100 caracteres Unicode. El correo se recorta, normaliza a minúsculas y debe cumplir la regla compartida de formato y longitud. La respuesta `200` devuelve el objeto público directo (`id`, `nombre`, `correo`, `rol`). Todas las respuestas, incluidos errores de middleware, llevan `Cache-Control: no-store`.

| Estado | Resultado |
|---|---|
| `200 OK` | Usuario actualizado; objeto público directo. |
| `400 Bad Request` | ID, cuerpo, campos o valores inválidos; propiedad adicional; parámetros no admitidos. No se modifica la cuenta. |
| `401 Unauthorized` | Sesión ausente, inválida, revocada, caducada o con versión de credenciales obsoleta. |
| `403 Forbidden` | Rol vigente distinto de `ADMIN`, objetivo igual a la cuenta administradora autenticada, o rechazo de origen, transporte, `Sec-Fetch-Site` o CSRF. |
| `404 Not Found` | Cuenta no encontrada. |
| `409 Conflict` | Correo duplicado o modificación concurrente; no se aplica una actualización parcial. |
| `500 Internal Server Error` | Error genérico. El cliente no reenvía automáticamente una escritura ambigua. |
| `503 Service Unavailable` | En producción, se solicitó cambiar el correo y aún no existe infraestructura de envío/verificación. No se modifica nombre ni correo en esa petición. |

La operación de MongoDB condiciona la actualización al ID y a los valores de nombre y correo leídos previamente; el índice único existente garantiza la exclusividad final del correo. En desarrollo local el administrador puede guardar directamente un correo normalizado distinto, sin pedir ni enviar la contraseña de la cuenta objetivo. En producción, el correo activo no se cambia: hasta que exista un remitente real y un flujo aprobado de token de un solo uso, aleatorio, caducable y consumible, un cambio de correo responde `503`. No se guarda un correo pendiente ni se presenta la dirección como verificada. El nombre se puede modificar en ambos entornos cuando el correo enviado coincide con el activo.

## Inicio de sesión y consulta de sesión (HU-04)

Ambas rutas se consumen desde el mismo origen que el frontend y responden con `Cache-Control: no-store`. En HTTPS, la API verifica que el transporte público sea seguro. `POST` exige una cabecera `Origin` igual a `AUTH_ORIGEN`. `GET` comprueba esa igualdad si la cabecera está presente, ya que el navegador puede omitirla. Se rechazan las solicitudes marcadas como `same-site` o `cross-site` en `Sec-Fetch-Site`.

### `POST /api/v1/auth/login`

Envía `Content-Type: application/json` y un objeto con las cadenas obligatorias `correo` y `contrasena`. Se eliminan los espacios exteriores del correo, se convierte a minúsculas y se valida su formato. La contraseña se verifica tal como llega con el hash scrypt existente. El tamaño máximo del cuerpo JSON es de 16 KiB.

| Estado | Resultado |
|---|---|
| `200 OK` | Credenciales válidas. Responde con `{"usuario":{"id":"<idUsuario>","rol":"USER"}}` y establece la cookie de sesión. El valor de `rol` procede de la cuenta. |
| `400 Bad Request` | Cuerpo JSON inválido, datos no válidos u origen o transporte rechazado. |
| `401 Unauthorized` | Credenciales incorrectas. El mismo mensaje cubre correo inexistente y contraseña incorrecta. |
| `500 Internal Server Error` | Error interno con un mensaje genérico. |

La cookie contiene un JWT firmado mediante JWS con HS256. Tiene `HttpOnly`, `SameSite=Lax` y `Path=/`, se limita al host y es una cookie de navegador sin persistencia explícita. Con HTTPS lleva `Secure` y se llama `__Host-bmvision_sesion`. En el entorno local HTTP habilitado expresamente se llama `bmvision_sesion`. La API valida firma, algoritmo, emisor, audiencia, sujeto, identificador y expiración; después confirma en MongoDB la sesión asociada al hash SHA-256 del token completo y consulta el rol actual de la cuenta. El payload no se cifra y no incluye datos personales ni roles.

### `GET /api/v1/auth/sesion`

Recibe la cookie de sesión. La API busca una sesión vigente y consulta la cuenta asociada para obtener su rol actual.

| Estado | Resultado |
|---|---|
| `200 OK` | Sesión válida. Responde con `{"usuario":{"id":"<idUsuario>","rol":"USER"}}`, con el rol vigente de la cuenta. |
| `401 Unauthorized` | Sesión ausente, inválida o vencida, cuenta no disponible u origen o transporte rechazado. |
| `500 Internal Server Error` | Error interno con un mensaje genérico. |

Las respuestas de error de ambas rutas tienen la forma `{"mensaje":"<mensaje>"}`. La identidad devuelta incluye el identificador de usuario y su rol. `/api/v1/perfil` y las operaciones de administración o de partidos quedan reservadas para sus historias correspondientes.

## Cierre de sesión (HU-05)

`POST /api/v1/auth/logout` se consume desde el mismo origen que el frontend y se envía sin cuerpo. La API identifica la sesión exclusivamente por el JWT de la cookie de autenticación y usa el hash SHA-256 del token completo para eliminar únicamente la sesión correspondiente en MongoDB. La cuenta y sus demás sesiones se conservan. La operación es idempotente y se realiza exclusivamente mediante `POST`.

Antes de modificar la sesión o devolver una cookie expirada, la API exige que `Origin` coincida exactamente con `AUTH_ORIGEN` y rechaza los valores `same-site` y `cross-site` de `Sec-Fetch-Site`. El transporte público debe ser HTTPS, con la excepción explícita de HTTP local descrita en la [configuración del backend](architecture.md#configuración-del-backend).

| Estado | Resultado |
|---|---|
| `204 No Content` | La sesión se ha eliminado o ya está ausente. También se devuelve si falta la cookie o su formato es inválido. La respuesta no tiene cuerpo y expira la cookie con el mismo nombre, ámbito y atributos de seguridad del inicio de sesión. |
| `400 Bad Request` | Origen ausente, nulo, inválido o distinto del configurado, o rechazo por transporte o por `Sec-Fetch-Site`. No se modifica la sesión ni la cookie. |
| `500 Internal Server Error` | Error interno. Si MongoDB no confirma la operación, la API devuelve un mensaje genérico, conserva la cookie y permite reintentar. |

Todas estas respuestas llevan `Cache-Control: no-store`. Las respuestas de error tienen la forma `{"mensaje":"<mensaje>"}`.

Durante el desarrollo, esta ruta tiene una excepción temporal al requisito de token CSRF ligado a la sesión. La validación estricta de origen y transporte sigue siendo obligatoria. La protección de esta ruta debe revisarse y reforzarse antes del despliegue público. [Decisión y tareas pendientes](architecture.md#tareas-técnicas-pendientes-antes-del-despliegue-público)

## Consulta del perfil (HU-06)

`GET /api/v1/perfil` consulta únicamente el perfil asociado a la sesión vigente de la cookie. No recibe identificadores de usuario en parámetros, query string ni cuerpo. Reutiliza las validaciones de sesión, origen y transporte de las rutas autenticadas de HU-04.

Todas las respuestas llevan `Cache-Control: no-store`. Los errores usan el formato `{"mensaje":"<mensaje>"}`.

| Estado | Resultado |
|---|---|
| `200 OK` | Responde exclusivamente con `{"nombre":"<nombre>","correo":"<correo>"}`, obtenidos de la cuenta actual en MongoDB. |
| `401 Unauthorized` | Sesión ausente, inválida o vencida; cuenta asociada no disponible; o rechazo de origen/transporte según la política de lectura autenticada. |
| `500 Internal Server Error` | Error interno con un mensaje genérico, sin detalles de persistencia. |

La respuesta omite identificadores internos, roles, contraseñas, hashes y tokens.

## Token CSRF de sesión (HU-07)

### `GET /api/v1/auth/csrf`

Ruta autenticada de solo lectura. Usa la cookie JWT y confirma la sesión vigente en MongoDB. Conserva la política de lecturas autenticadas: `Origin`, cuando está presente, debe coincidir exactamente con `AUTH_ORIGEN`; se rechazan `Sec-Fetch-Site: same-site` y `cross-site`, y se mantienen las restricciones de transporte. No exige que un GET legítimo incluya `Origin`.

Todas las respuestas llevan `Cache-Control: no-store`.

| Estado | Resultado |
|---|---|
| `200 OK` | Devuelve exclusivamente `{"token":"<tokenCsrf>"}`. El token aleatorio tiene al menos 32 bytes generados criptográficamente, es independiente por sesión y permanece estable durante la sesión. |
| `401 Unauthorized` | Sesión ausente, inválida, revocada o caducada, cuenta no disponible u origen/transporte rechazado según política de lectura. |
| `500 Internal Server Error` | Error genérico sin detalles de persistencia. |

El token se asocia a la sesión en MongoDB y se inicializa de forma atómica si una sesión existente todavía no lo tiene. La revocación o expiración de la sesión invalida el token. El cliente lo mantiene solo en memoria; no se envía por URL ni se almacena en almacenamiento persistente del navegador.

## Modificación del perfil (HU-07)

### `PUT /api/v1/perfil`

Actualiza el perfil de la sesión autenticada. No acepta identificadores de usuario en ruta, query o cuerpo. El objeto JSON debe incluir las cadenas `nombre` y `correo`; opcionalmente puede incluir `contrasenaActual` cuando el correo normalizado solicitado sea distinto del almacenado. Se rechazan propiedades adicionales. El servidor obtiene el usuario exclusivamente de la sesión vigente.

El nombre y correo utilizan las reglas compartidas con el registro: nombre recortado de 1 a 100 caracteres Unicode; correo recortado, convertido a minúsculas, válido y de hasta 254 caracteres. El correo mantiene el índice único de MongoDB.

Toda respuesta lleva `Cache-Control: no-store`. La respuesta satisfactoria contiene exclusivamente el perfil público:

```json
{"nombre":"Nombre actualizado","correo":"persona@example.com"}
```

| Estado | Resultado |
|---|---|
| `200 OK` | Perfil actualizado, incluidos casos sin cambios; responde nombre y correo persistidos. |
| `400 Bad Request` | JSON/cuerpo inválido, campos requeridos o valores inválidos, propiedad no permitida, o contraseña requerida no proporcionada. |
| `401 Unauthorized` | Sesión inexistente, inválida, revocada o caducada, o cuenta asociada no disponible. |
| `403 Forbidden` | Origin ausente, nulo, malformado o distinto de `AUTH_ORIGEN`; rechazo de transporte/Fetch Metadata; token CSRF ausente, inválido o perteneciente a otra sesión; contraseña incorrecta; o cambio de correo no disponible en producción. |
| `409 Conflict` | Correo duplicado o valores originales modificados concurrentemente antes de la actualización. No se aplica una actualización parcial. |
| `429 Too Many Requests` | `REAUTENTICACION_LIMITADA` indica que se agotaron los cinco intentos fallidos por cuenta en quince minutos. `CAPACIDAD_REAUTENTICACION_AGOTADA` indica saturación transitoria del límite local compartido de scrypt. Incluye `Retry-After` para indicar cuándo reintentar. |
| `500 Internal Server Error` | Error interno genérico; no revela detalles de MongoDB ni secretos. |

Los errores de HU-07 incluyen `{"codigo":"<codigoSeguro>","mensaje":"<mensaje>"}` para que el cliente pueda distinguir acciones recuperables. Códigos definidos por condición: `CUERPO_INVALIDO`, `DATOS_INVALIDOS`, `SESION_INVALIDA`, `CONTRASENA_REQUERIDA`, `CONTRASENA_NO_ES_NECESARIA`, `ORIGEN_NO_PERMITIDO`, `CSRF_INVALIDO`, `REAUTENTICACION_RECHAZADA`, `CAMBIO_CORREO_NO_DISPONIBLE`, `CORREO_DUPLICADO`, `PERFIL_CONFLICTO`, `REAUTENTICACION_LIMITADA`, `CAPACIDAD_REAUTENTICACION_AGOTADA` y `ERROR_INTERNO`. No incluyen valores enviados, contraseñas, tokens, hashes, identificadores internos ni detalles del titular de otra cuenta.

Antes de cualquier modificación, la API exige sesión vigente, `Origin` presente e idéntico a `AUTH_ORIGEN`, transporte permitido, rechazo de `Sec-Fetch-Site: same-site`/`cross-site` cuando esté presente, y `X-CSRF-Token` igual al token asociado a esa sesión, comprobado con comparación segura. El token se obtiene con `GET /api/v1/auth/csrf`. No se amplía la excepción CSRF temporal de HU-05 ni CORS.

Si el correo normalizado cambia, la contraseña actual es obligatoria y se verifica con el hash scrypt existente. La modificación del nombre por sí sola no requiere contraseña. Los fallos no modifican ningún campo. El límite inicial es cinco intentos fallidos por cuenta cada quince minutos; su almacenamiento en memoria coordina sesiones concurrentes del mismo proceso, no instancias distribuidas. El agotamiento de capacidad de scrypt es distinto: la cola local compartida admite como máximo dos verificaciones activas y seis pendientes. Cuando está llena, responde `429 CAPACIDAD_REAUTENTICACION_AGOTADA` con `Retry-After: 1`; es una saturación transitoria del proceso, no indica que la contraseña sea incorrecta ni consume un intento fallido de esa cuenta. El cliente puede reintentar después del intervalo indicado. Este límite no constituye una cuota global entre instancias.

El cambio de correo está habilitado únicamente en desarrollo local; en producción se rechaza hasta contar con verificación de la nueva dirección. Durante el desarrollo se conservan las sesiones existentes, que siguen asociadas al identificador de usuario. Los nuevos inicios de sesión usan el nuevo correo.

La persistencia cambia nombre y correo con una sola operación atómica condicionada por el identificador autenticado y los valores originales leídos por el servidor. El índice único resuelve carreras de duplicidad. Las escrituras sucesivas entre pestañas no tienen versionado de perfil: si otra escritura altera los valores originales antes de la actualización, la petición devuelve `409 PERFIL_CONFLICTO`; una escritura posterior que observe esos nuevos valores puede continuar.

`GET /api/v1/perfil` mantiene sin cambios el contrato de HU-06.
## Listado de partidos (HU-10)

### `GET /api/v1/partidos`

Ruta privada de solo lectura. La identidad y el propietario proceden exclusivamente de la sesión vigente, incluida la cuenta con rol de administrador. No admite cuerpo ni parámetros de consulta. Los parámetros desconocidos y los identificadores de propietario enviados por el cliente se rechazan con `400 Bad Request`. No requiere token CSRF; conserva las comprobaciones existentes de sesión, origen de lectura y transporte.

Todas las respuestas llevan `Cache-Control: no-store`. Los errores conservan el formato y códigos de los middlewares existentes (`401` para sesión inválida, `401`/`403` cuando corresponda a origen o transporte, `400` para parámetros no admitidos y `500` genérico ante error interno).

| Estado | Resultado |
|---|---|
| `200 OK` | `{"partidos":[...]}`; array vacío si la cuenta no tiene partidos. Cada elemento contiene exclusivamente `id`, `equipoLocal`, `equipoVisitante`, `fecha`, y opcionalmente `ubicacion` y `marcador`. |
| `400 Bad Request` | La petición contiene cuerpo o parámetros no admitidos, incluidos identificadores de propietario. |
| `401 Unauthorized` / `403 Forbidden` | Se mantienen los códigos de la sesión y comprobaciones de origen/transporte existentes. |
| `500 Internal Server Error` | Error genérico sin detalles de persistencia. |

MongoDB limita la consulta al `idUsuario` de la sesión, proyecta los campos públicos y ordena por `fecha` descendente y `_id` descendente para desempatar. El índice compuesto es `{ idUsuario: 1, fecha: -1, _id: -1 }`. Esta historia devuelve todos los partidos del usuario; el coste de memoria y transferencia puede crecer con la colección. La paginación por cursor usando fecha e identificador queda como mejora futura.

## Registro de partido (HU-11)

### `POST /api/v1/partidos`

Ruta privada que registra un partido para el usuario de la sesión vigente. Requiere `Content-Type: application/json`, sesión autenticada, origen permitido y `X-CSRF-Token` válido ligado a esa sesión. La API toma `idUsuario` exclusivamente del middleware de sesión. El cuerpo rechaza cualquier propiedad adicional, incluidos identificadores de propietario.

| Campo | Requisito |
|---|---|
| `equipoLocal` | Obligatorio, cadena recortada de 1 a 100 caracteres Unicode. |
| `equipoVisitante` | Obligatorio, cadena recortada de 1 a 100 caracteres Unicode. |
| `fecha` | Obligatoria, fecha de calendario válida en formato `YYYY-MM-DD`. |
| `ubicacion` | Opcional, cadena recortada de hasta 150 caracteres. Si queda vacía tras recortarla, se omite. |
| `marcador` | Opcional. Si aparece, debe ser un objeto exacto con `local` y `visitante`, ambos enteros seguros no negativos. No se admiten valores parciales. Omitir el objeto significa que el resultado es desconocido; `0-0` es un marcador explícito. |

La respuesta satisfactoria incluye el identificador público `id`, los campos proporcionados y `fechaRegistro` generada por el servidor. No expone `idUsuario` ni acepta su valor desde el cliente. Las respuestas llevan `Cache-Control: no-store`; los errores mantienen el objeto `{"mensaje":"<mensaje>"}`.

| Estado | Resultado |
|---|---|
| `201 Created` | Partido registrado. |
| `400 Bad Request` | Cuerpo JSON inválido, campos ausentes o inválidos, marcador parcial o propiedad adicional. No se persiste el partido. |
| `401 Unauthorized` | Sesión ausente, inválida, revocada o caducada. |
| `403 Forbidden` | Origen/transporte o token CSRF rechazado por los middlewares existentes. |
| `500 Internal Server Error` | Error interno genérico, sin detalles de persistencia. El resultado de la escritura puede ser incierto si se pierde la confirmación. |

El endpoint no lista, busca, modifica ni elimina partidos. Las historias posteriores deben filtrar toda operación por ID de partido y propietario autenticado.

## Consulta individual de partido (HU-12)

### `GET /api/v1/partidos/{idPartido}`

Ruta privada de solo lectura. El identificador debe contener exactamente 24 caracteres hexadecimales. La identidad y el propietario proceden exclusivamente de la sesión vigente, también para administradores. La API consulta MongoDB una sola vez mediante `_id` e `idUsuario` conjuntamente y proyecta solo los campos públicos. Un partido inexistente y uno de otro usuario producen la misma respuesta `404`. No requiere token CSRF; conserva las comprobaciones existentes de sesión, origen de lectura, transporte y versión de credenciales.

No admite cuerpo ni parámetros de consulta. Todas las respuestas, incluidos los rechazos y errores, llevan `Cache-Control: no-store`. Los errores usan `{"mensaje":"<mensaje>"}` y no exponen información interna ni datos de otros usuarios.

La respuesta `200 OK` es el objeto directo, sin envoltura adicional:

```json
{
  "id": "507f1f77bcf86cd799439011",
  "equipoLocal": "Equipo local",
  "equipoVisitante": "Equipo visitante",
  "fecha": "2026-03-10",
  "ubicacion": "Pabellón",
  "marcador": { "local": 0, "visitante": 0 }
}
```

Solo se incluyen `id`, `equipoLocal`, `equipoVisitante`, `fecha` y, si existen, `ubicacion` y `marcador`. Se omiten `fechaRegistro`, `idUsuario` y atributos internos. Un marcador ausente indica resultado desconocido; `{ "local": 0, "visitante": 0 }` es un resultado explícito de 0-0.

| Estado | Resultado |
|---|---|
| `200 OK` | Partido propio encontrado; responde con el objeto público descrito. |
| `400 Bad Request` | Identificador inválido, cuerpo presente o parámetros de consulta no admitidos. |
| `401 Unauthorized` / `403 Forbidden` | Se mantienen los estados de sesión y las comprobaciones de origen/transporte de los middlewares existentes. |
| `404 Not Found` | Partido inexistente o perteneciente a otra cuenta; mismo estado y cuerpo en ambos casos. |
| `500 Internal Server Error` | Error interno genérico, sin detalles de persistencia. |

La búsqueda por `_id` aprovecha el índice único existente de MongoDB; se conserva el índice compuesto de HU-10 y no se añaden índices ni campos al modelo.

## Modificación de partido (HU-13)

### `PUT /api/v1/partidos/{idPartido}`

Ruta privada que actualiza un partido propio. El identificador debe contener exactamente 24 caracteres hexadecimales. La identidad y el propietario proceden exclusivamente de la sesión vigente, también para administradores. La API rechaza cuerpo JSON inválido, identificadores inválidos y propiedades no permitidas. El cuerpo representa todos los campos editables:

| Campo | Requisito |
|---|---|
| `equipoLocal` | Obligatorio, cadena recortada de 1 a 100 caracteres Unicode. |
| `equipoVisitante` | Obligatorio, cadena recortada de 1 a 100 caracteres Unicode. |
| `fecha` | Obligatoria, fecha de calendario válida en formato `YYYY-MM-DD`. |
| `ubicacion` | Opcional, cadena recortada de hasta 150 caracteres. Si se omite o queda vacía tras recortarla, se elimina la ubicación almacenada. |
| `marcador` | Opcional. Si se incluye, debe ser un objeto exacto con `local` y `visitante`, ambos enteros seguros no negativos. Si se omite, se elimina el marcador almacenado. Un marcador omitido representa resultado desconocido; `{ "local": 0, "visitante": 0 }` es un resultado explícito de 0-0. |

Se rechazan propiedades adicionales, incluidos `id`, `_id`, `idUsuario`, `fechaRegistro` y cualquier otro atributo interno. La escritura requiere `Content-Type: application/json`, sesión autenticada, origen permitido, transporte admitido, controles existentes de `Sec-Fetch-Site` y `X-CSRF-Token` válido ligado a la sesión. No requiere ni utiliza `PATCH`.

La respuesta satisfactoria es el objeto público directo descrito en HU-12: `id`, los dos equipos, la fecha y, cuando existan, ubicación y marcador. Omite `idUsuario`, `fechaRegistro` y cualquier atributo interno. Todas las respuestas, incluidos los errores de parseo y los rechazos de middleware, llevan `Cache-Control: no-store`. Los errores usan `{"mensaje":"<mensaje>"}` y no exponen información interna.

| Estado | Resultado |
|---|---|
| `200 OK` | Partido actualizado; responde con la representación pública actualizada. |
| `400 Bad Request` | Identificador, cuerpo JSON, campos o valores inválidos; propiedad adicional; cuerpo o parámetros no admitidos. No se modifica el partido. |
| `401 Unauthorized` | Sesión ausente, inválida, revocada o caducada, según los middlewares existentes. |
| `403 Forbidden` | Origen, transporte, `Sec-Fetch-Site` o token CSRF rechazado, según los middlewares existentes. |
| `404 Not Found` | Partido inexistente o perteneciente a otra cuenta; ambos casos tienen la misma respuesta. |
| `500 Internal Server Error` | Error interno genérico. Si se pierde la confirmación, el resultado de escritura puede ser incierto. |

MongoDB actualiza atómicamente un documento con una única operación filtrada por `_id` e `idUsuario` de la sesión. Utiliza `$set` y `$unset` exclusivamente sobre los campos editables y devuelve la representación pública desde la propia operación. No reemplaza el documento, cambia su esquema ni añade índices. La política es *last write wins*: no se detectan cambios concurrentes desde otras pestañas o dispositivos y no se devuelve `409` por concurrencia.

Ante timeout, error de transporte o respuesta ambigua, el cliente no repite automáticamente la escritura y consulta `GET /api/v1/partidos/{idPartido}` para reconciliar el estado observado antes de permitir otro envío. Esa lectura no garantiza que una escritura anterior todavía en curso no finalice después.

## Eliminación de partido (HU-14)

### `DELETE /api/v1/partidos/{idPartido}`

Ruta privada que elimina un partido propio. El identificador debe contener exactamente 24 caracteres hexadecimales. La identidad y el propietario proceden exclusivamente de la sesión autenticada, también para administradores. Requiere origen permitido, transporte admitido, comprobaciones existentes de `Sec-Fetch-Site` y token `X-CSRF-Token` válido ligado a la sesión vigente. No acepta cuerpo ni parámetros de consulta; se rechazan con `400 Bad Request`. No admite identificador de propietario en la petición.

Todas las respuestas, incluidos los rechazos de middleware y errores, llevan `Cache-Control: no-store`. Los errores mantienen el formato `{"mensaje":"<mensaje>"}` y no exponen información interna. La respuesta satisfactoria es `204 No Content` sin cuerpo.

| Estado | Resultado |
|---|---|
| `204 No Content` | Partido propio eliminado. No hay cuerpo de respuesta. |
| `400 Bad Request` | Identificador inválido, cuerpo presente o parámetros de consulta no admitidos. |
| `401 Unauthorized` | Sesión ausente, inválida, revocada o caducada. |
| `403 Forbidden` | Origen, transporte, `Sec-Fetch-Site` o token CSRF rechazado por los middlewares existentes. |
| `404 Not Found` | Partido inexistente o perteneciente a otra cuenta; ambos casos tienen la misma respuesta. |
| `500 Internal Server Error` | Error interno genérico, sin detalles de persistencia. La confirmación de la escritura puede haberse perdido y el resultado ser incierto. |

MongoDB elimina el partido y los análisis referenciados por su `partidoId` dentro de una transacción multi-documento. El partido se filtra por `_id` e `idUsuario` de la sesión; la purga se filtra por `partidoId` para asegurar que tampoco quede un documento asociado mal formado con propietario copiado inconsistente. Una transacción fallida no confirma ninguna de las dos operaciones y no existe fallback no transaccional. La respuesta REST conserva `204` y `404`; esta operación requiere MongoDB replica set. HU-21 sigue bloqueando el borrado de usuarios con partidos asociados.

La interfaz presenta **Eliminar partido** en el detalle. Antes de enviar la petición muestra un diálogo con los dos equipos y advierte que la acción es permanente; cancelar no modifica datos. Solo la confirmación expresa envía `DELETE`, y la interfaz impide envíos duplicados. Tras `204`, vuelve a "Mis partidos", que consulta su listado actualizado, y anuncia la confirmación de forma accesible.

Ante timeout, error de transporte o respuesta ambigua, el cliente no reenvía automáticamente `DELETE` y consulta `GET /api/v1/partidos/{idPartido}` para reconciliar el estado observado. Un `200` indica que el partido sigue disponible en el momento de la consulta, sin garantizar que la eliminación anterior haya terminado. Un `404` con sesión válida indica que el partido ya no está disponible, sin atribuir necesariamente su desaparición a esa petición. Si la consulta no puede confirmar el estado, el cliente conserva la incertidumbre. Las respuestas obsoletas de otra cuenta o partido se descartan y se ocultan los datos privados al iniciar el cierre de sesión.

## Eliminación de usuarios (HU-21)

### `DELETE /api/v1/usuarios/{idUsuario}`

Ruta privada exclusiva de un `ADMIN` vigente. El identificador debe tener exactamente 24 caracteres hexadecimales. No acepta cuerpo ni parámetros de consulta. La cuenta objetivo no puede ser la cuenta de la sesión autenticada. La operación requiere origen/transporte permitidos, controles vigentes de `Sec-Fetch-Site` y `X-CSRF-Token` ligado a la sesión. Todas las respuestas, incluidos los rechazos de middleware, llevan `Cache-Control: no-store`.

La cuenta solo se elimina si no tiene partidos asociados y, si tiene rol `ADMIN`, si queda al menos otro administrador. MongoDB ejecuta una transacción que revalida esas condiciones, elimina la cuenta y revoca todas sus sesiones. La transacción actualiza el documento de coordinación compartido de borrados administrativos y una revisión del documento de usuario. La creación de partidos y sesiones participa en la misma coordinación por cuenta, evitando huérfanos o nuevas sesiones frente a un borrado concurrente. No hay eliminación en cascada de partidos.

| Estado | Resultado |
|---|---|
| `204 No Content` | Cuenta eliminada y sesiones revocadas; respuesta sin cuerpo. |
| `400 Bad Request` | ID inválido, cuerpo presente o parámetros de consulta no admitidos. |
| `401 Unauthorized` | Sesión ausente, inválida, revocada o caducada. |
| `403 Forbidden` | Rol vigente distinto de `ADMIN`, auto-borrado o rechazo de origen, transporte, `Sec-Fetch-Site` o CSRF. |
| `404 Not Found` | Cuenta inexistente. |
| `409 Conflict` | La cuenta tiene partidos (`PARTIDOS_ASOCIADOS`), es el último administrador (`ULTIMO_ADMINISTRADOR`) o una condición concurrente impidió confirmar la operación (`CONFLICTO_TRANSACCION`). No se borra parcialmente la cuenta. |
| `500 Internal Server Error` | Error genérico; si se pierde la confirmación, el resultado puede ser incierto. El cliente no reenvía automáticamente el borrado. |

Los errores usan `{"codigo":"<codigo>","mensaje":"<mensaje>"}` cuando se necesita distinguir el conflicto; los errores genéricos mantienen `{"mensaje":"<mensaje>"}`. La API requiere una topología MongoDB con transacciones multi-documento, sin alternativa no transaccional.

## Consulta de estadísticas de partido (HU-27)

### `GET /api/v1/partidos/{idPartido}/estadisticas`

Ruta privada de solo lectura. El ID debe contener exactamente 24 caracteres hexadecimales. La API obtiene el propietario exclusivamente de la sesión y comprueba el partido por `_id` e `idUsuario`, también para ADMIN. Partido inexistente y ajeno responden con el mismo `404`. No acepta cuerpo ni parámetros de consulta y no requiere CSRF; conserva las comprobaciones vigentes de sesión, origen de lectura, transporte y versión de credenciales. Todas las respuestas, incluidos errores y rechazos de middleware, llevan `Cache-Control: no-store`.

Si existe una revisión publicada completa, se devuelve la de mayor `revision`. La respuesta `200` contiene `partidoId`, nombres actuales de ambos equipos, `estado: "completo"`, `revision` y seis conteos enteros seguros no negativos bajo `estadisticas.local` y `estadisticas.visitante`: `lanzamientos`, `golesDetectados` y `pases`. Si no existe análisis publicado para el partido propio, devuelve `200` con `estado: "sin_resultados"` y `estadisticas: null`; no se infieren ceros. Los errores usan `{"mensaje":"<mensaje>"}`.

| Estado | Resultado |
|---|---|
| `200 OK` | Partido propio con el resumen publicado más reciente, o con `sin_resultados` si no existe. |
| `400 Bad Request` | ID inválido, cuerpo presente o parámetros no admitidos. |
| `401 Unauthorized` / `403 Forbidden` | Se mantienen los estados de sesión y las comprobaciones de origen/transporte de los middlewares existentes. |
| `404 Not Found` | Partido inexistente o perteneciente a otra cuenta; misma respuesta. |
| `500 Internal Server Error` | Error interno genérico, sin detalles de persistencia. |

Los goles detectados son un agregado del análisis y no modifican ni sustituyen el marcador registrado manualmente en el documento de partido.

## Visualización de estadísticas y lanzamientos (HU-29)

### `GET /api/v1/partidos/{idPartido}/analisis-visualizacion`

Ruta privada de solo lectura que consulta una única revisión publicada completa y devuelve conjuntamente las estadísticas y sus eventos de lanzamiento, para que ambos bloques visibles correspondan a la misma `revision`. El identificador del partido debe contener exactamente 24 caracteres hexadecimales. La API obtiene `idUsuario` exclusivamente de la sesión y busca el partido por `_id` e `idUsuario`, también para ADMIN. Partido inexistente y ajeno responden con el mismo `404`. No acepta cuerpo ni parámetros; mantiene controles de sesión, origen, transporte y versión de credenciales, no requiere CSRF y todas las respuestas llevan `Cache-Control: no-store`.

La respuesta `200` devuelve `partidoId`, nombres actuales de equipos y estado. `sin_resultados` representa ausencia de análisis: `estadisticas: null` y `localizaciones: { estado: "sin_resultados", lanzamientos: null }`. `completo` incluye `revision`, las estadísticas publicadas y `localizaciones` de esa misma revisión. Schema 1 (HU-27/HU-28) se conserva y responde `localizaciones.estado: "sin_datos"`, `lanzamientos: null`; no se infieren lanzamientos ni posiciones desde los agregados. Schema 2 contiene `lanzamientos` explícitos: lista vacía significa `sin_lanzamientos`; lista no vacía sin ninguna posición conocida significa `sin_coordenadas`; al menos una coordenada conocida significa `completo`. Eventos sin posición se conservan con `estadoPosicion: "desconocida"` y `posicion: null`.

Cada evento schema 2 contiene `id`, `equipo` (`local|visitante`), `periodo`, `resultado` (`gol|no_gol|desconocido`), `estadoPosicion` y `posicion`. Los totales de eventos de cada equipo deben coincidir con `estadisticas.*.lanzamientos` de esa misma revisión. Posición conocida requiere números finitos en metros: `xMetros` de 0 a 40 y `yMetros` de 0 a 20, ambos inclusivos. El plano fijo parte de la esquina de gol A y banda A; X va de gol A a gol B y Y de banda A a banda opuesta. El servidor rechaza documentos publicados inválidos como error interno genérico; no recorta coordenadas ni los convierte en posiciones desconocidas.

| Estado | Resultado |
|---|---|
| `200 OK` | Sin análisis o revisión completa con agregados y localizaciones de esa revisión. |
| `400 Bad Request` | ID inválido, cuerpo o parámetros no admitidos. |
| `401 Unauthorized` / `403 Forbidden` | Estados de sesión y controles de origen/transporte vigentes. |
| `404 Not Found` | Partido inexistente o perteneciente a otra cuenta; misma respuesta. |
| `500 Internal Server Error` | Error genérico sin detalle de persistencia. |

La vista filtra equipo en cliente y no altera los agregados ni `partidos.marcador`. La geometría respeta el área IHF: línea frontal de 3 m a 6 m, dos cuartos de círculo de 6 m medidos desde las esquinas interiores de los postes, línea discontinua exterior con segmentos y huecos de 15 cm, marca de 7 m de 1 m y marca de 4 m de 15 cm. HU-29 no añade operaciones de escritura, publicación de eventos ni procesamiento por visión artificial. La eliminación transaccional HU-14 sigue borrando todas las revisiones de análisis por `partidoId` junto con el partido.

### Integridad al borrar un partido

HU-14 elimina el partido y los documentos asociados en `analisisPartidos` dentro de una misma transacción multi-documento. El partido se filtra por ID y propietario de la sesión; la purga se filtra por `partidoId` y limpia todas sus revisiones, incluso si algún documento tiene un propietario copiado inconsistente. Si la transacción falla, no se confirma ningún borrado y no existe fallback no transaccional. La respuesta REST conserva `204` para el borrado confirmado y `404` para partido inexistente/ajeno. Esta operación requiere MongoDB replica set; no se cambia la política HU-21 de impedir la eliminación de usuarios con partidos asociados.
