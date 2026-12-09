# Modelo de dominio — contexto parcial
El partido contiene su marcador. Las estadísticas y análisis (posesión, mapas de calor y otros) se vinculan al partido según el modelo aprobado. Cada partido pertenece al usuario que lo registra. No inventar cardinalidades, entidades, tablas ni atributos a partir de esta guía.

Incorporar el UML final acordado con el tutor o una referencia a su ubicación. Para cada HU, contrastar el modelo real y documentar discrepancias antes de implementar. No realizar migraciones ni cambios de dominio no aprobados.

## Usuario (HU-03)

La cuenta se guarda en la colección `usuarios` de MongoDB.

| Atributo | Descripción |
|---|---|
| `_id` | Identificador único generado automáticamente por MongoDB. |
| `nombre` | Nombre obligatorio de hasta 100 caracteres Unicode una vez eliminados los espacios exteriores. |
| `correo` | Correo obligatorio, almacenado en minúsculas y sin espacios exteriores. Un índice único en MongoDB garantiza que dos cuentas no compartan correo. |
| `hashContrasena` | Hash scrypt de la contraseña en formato que conserva los parámetros y la sal aleatoria necesarios para verificarlo. La contraseña original no se almacena. |
| `rol` | Valor `USER` asignado por el servidor en el registro público. |

La contraseña original tiene entre 12 y 128 caracteres Unicode e incluye al menos una mayúscula, una minúscula y un número o un signo de puntuación o símbolo. Los espacios se conservan al validar y calcular el hash. La confirmación de contraseña pertenece únicamente al formulario.

## Sesión de autenticación (HU-04)

La colección `sesiones` de MongoDB guarda una sesión por inicio de sesión correcto. Cada sesión referencia una cuenta de `usuarios` mediante `idUsuario`. Una cuenta puede tener varias sesiones. Al consultar una sesión, el backend obtiene el rol vigente de la cuenta referenciada.

| Atributo | Descripción |
|---|---|
| `_id` | Identificador único generado por MongoDB. |
| `idUsuario` | Identificador del documento asociado en `usuarios`, del mismo tipo que `usuarios._id`. |
| `hashToken` | Digest SHA-256 en hexadecimal del token opaco emitido al navegador. El token se genera a partir de 32 bytes aleatorios. |
| `fechaCreacion` | Fecha BSON en que se crea la sesión. |
| `fechaExpiracion` | Fecha BSON de vencimiento, calculada al crear la sesión a partir de `AUTH_DURACION_SEGUNDOS`, con 28 800 segundos por defecto. |

La colección tiene un índice único sobre `hashToken` y un índice TTL sobre `fechaExpiracion` con `expireAfterSeconds: 0`. El backend verifica que `fechaExpiracion` sea posterior al instante de consulta. El índice TTL elimina documentos vencidos y actúa de forma independiente de esa comprobación. La caducidad es absoluta y no se renueva al consultar la sesión.
