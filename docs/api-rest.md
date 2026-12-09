# Contrato REST — pendiente de incorporar tabla definitiva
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

La cookie contiene un token opaco. Tiene `HttpOnly`, `SameSite=Lax` y `Path=/`, se limita al host y es una cookie de navegador sin persistencia explícita. Con HTTPS lleva `Secure` y se llama `__Host-bmvision_sesion`. En el entorno local HTTP habilitado expresamente se llama `bmvision_sesion`.

### `GET /api/v1/auth/sesion`

Recibe la cookie de sesión. La API busca una sesión vigente y consulta la cuenta asociada para obtener su rol actual.

| Estado | Resultado |
|---|---|
| `200 OK` | Sesión válida. Responde con `{"usuario":{"id":"<idUsuario>","rol":"USER"}}`, con el rol vigente de la cuenta. |
| `401 Unauthorized` | Sesión ausente, inválida o vencida, cuenta no disponible u origen o transporte rechazado. |
| `500 Internal Server Error` | Error interno con un mensaje genérico. |

Las respuestas de error de ambas rutas tienen la forma `{"mensaje":"<mensaje>"}`. La identidad devuelta incluye el identificador de usuario y su rol. `/api/v1/perfil` y las operaciones de administración o de partidos quedan reservadas para sus historias correspondientes.
