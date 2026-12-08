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
