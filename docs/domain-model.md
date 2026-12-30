# Modelo de dominio — contexto parcial
Un partido pertenece al usuario que lo registra. Para HU-11, el partido contiene los datos aprobados descritos abajo. Las estadísticas y análisis (posesión, mapas de calor y otros) se vinculan al partido según historias posteriores y no se crean en HU-11.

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
| `hashToken` | Digest SHA-256 en hexadecimal del JWT firmado emitido al navegador. MongoDB conserva el hash del token completo, no el token. El JWT lleva claims mínimos `iss`, `aud`, `sub`, `iat`, `exp` y `jti`; la identidad y vigencia se verifican también contra esta sesión persistida. |
| `fechaCreacion` | Fecha BSON en que se crea la sesión. |
| `fechaExpiracion` | Fecha BSON de vencimiento, calculada al crear la sesión a partir de `AUTH_DURACION_SEGUNDOS`, con 28 800 segundos por defecto. |

La colección tiene un índice único sobre `hashToken` y un índice TTL sobre `fechaExpiracion` con `expireAfterSeconds: 0`. El backend verifica que `fechaExpiracion` sea posterior al instante de consulta. El índice TTL elimina documentos vencidos y actúa de forma independiente de esa comprobación. La caducidad es absoluta y no se renueva al consultar la sesión.

## Token CSRF de sesión (HU-07)

El documento de `sesiones` puede incluir `tokenCsrf`, un valor aleatorio independiente asociado a esa sesión. Tiene al menos 32 bytes de entropía criptográfica y permanece estable durante la sesión para soportar varias pestañas y peticiones concurrentes. Las sesiones creadas antes de HU-07 lo inicializan de forma atómica al solicitar el token por primera vez. El token deja de ser válido cuando la sesión se elimina o caduca; el índice TTL existente elimina el documento de sesión.

El token CSRF no es el JWT de autenticación ni sustituye la cookie HttpOnly. El cliente lo mantiene solo en memoria y lo envía en `X-CSRF-Token` para operaciones autenticadas de escritura.

## Modificación del perfil (HU-07)

La colección `usuarios` conserva sus campos; no se añade un identificador de usuario enviado por el cliente ni un estado de verificación de correo en esta historia. El cambio actualiza conjuntamente `nombre` y `correo`, con normalización del correo y el índice único existente. La reautenticación de correo usa internamente `hashContrasena`; nunca devuelve ni almacena la contraseña actual enviada.

Las sesiones siguen referenciando `_id` del usuario mediante `idUsuario`, no su correo. Las sesiones existentes se conservan provisionalmente en desarrollo tras el cambio. La rotación/revocación de sesiones tras reautenticación debe revisarse antes del despliegue público. El correo sin verificar solo puede cambiarse en desarrollo local; se requiere un flujo de verificación antes de habilitar el cambio en producción.

La revocación impide autenticar nuevas solicitudes; no cancela una actualización que ya superó la autenticación y está ejecutándose. Esa operación admitida puede finalizar después del logout, mientras que el frontend debe descartar su respuesta privada antigua. Un aborto en el navegador solo interrumpe la espera del cliente y no garantiza cancelar la escritura del servidor.

## Modificación administrativa de usuario (HU-20)

HU-20 permite que un administrador modifique `nombre` y `correo` de una cuenta. No modifica `rol`, `hashContrasena`, `versionCredenciales` ni documentos de sesión. La escritura usa la cuenta identificada por la ruta y condiciona el cambio a sus valores de nombre y correo leídos previamente. El índice único vigente de `correo` sigue siendo la garantía final frente a duplicados. El cambio de nombre está permitido en desarrollo y producción; en desarrollo local el correo se puede actualizar directamente y de forma normalizada.

El repositorio no contiene proveedor de envío ni almacenamiento/contrato de tokens de verificación de correo. Por ello, en producción no actualiza el correo activo ni persiste un correo pendiente: una solicitud que intente cambiarlo se rechaza sin modificar la cuenta. Antes de habilitarlo hace falta un remitente real y una implementación aprobada que mantenga activo el correo anterior hasta consumir un token aleatorio de un solo uso, caducable y asociado a la cuenta y dirección pendientes. La confirmación deberá volver a comprobar unicidad y consumir el token atómicamente.

Si la respuesta de escritura se pierde o llega un `5xx`, una lectura posterior de perfil devuelve el estado observado en ese instante. No actúa como barrera frente a una actualización anterior que todavía esté en curso y pueda completarse después; el cliente puede necesitar repetir la lectura para reconciliar el estado.

## Eliminación administrativa de usuario (HU-21)

Los documentos de usuario pueden incluir `revisionOperacionesHU21`, un contador interno incrementado dentro de transacciones que crean partidos o sesiones. El borrado actualiza ese mismo documento antes de revalidar el objetivo y comprobar partidos; las escrituras concurrentes sobre la cuenta quedan serializadas por el conflicto de escritura de MongoDB. El campo no forma parte de respuestas públicas.

La colección `controlesSistema` contiene el documento coordinador `_id: "hu21-borrado-usuarios"` con una revisión incrementada por cada transacción de borrado administrativo. Esta escritura común serializa el conteo de administradores y evita que dos transacciones distintas borren en conjunto al último administrador. La transacción elimina el documento de usuario y todos los documentos de `sesiones` con su `idUsuario`, únicamente si no existe ningún partido asociado y sigue quedando al menos otro `ADMIN` cuando el objetivo tiene ese rol.

La aplicación requiere un replica set MongoDB con transacciones multi-documento tanto en pruebas como en cualquier despliegue futuro. No se usa fallback sin transacciones. Los partidos asociados bloquean el borrado; HU-21 no los elimina en cascada.
## Consulta de partidos (HU-10)

HU-10 reutiliza los documentos de la colección `partidos` creados en HU-11; no añade atributos ni cambia la forma almacenada. La consulta limita los resultados directamente por el `idUsuario` obtenido de la sesión autenticada, también para administradores, y proyecta solo los campos necesarios para el listado. La API expone `_id` como `id`, pero no expone `idUsuario`, `fechaRegistro` ni otros atributos internos en esta respuesta.

El orden es `fecha` descendente y `_id` descendente como desempate determinista. MongoDB mantiene el índice compuesto `{ idUsuario: 1, fecha: -1, _id: -1 }`. El listado no tiene paginación en HU-10; si el volumen crece, la paginación por cursor sobre fecha e identificador es una mejora futura para controlar memoria y transferencia.

## Partido (HU-11)

Los partidos se guardan en la colección MongoDB `partidos`. No se crean colecciones independientes para equipos o marcadores.

| Atributo | Descripción |
|---|---|
| `_id` | Identificador generado por el servidor y expuesto en la API como `id`. |
| `idUsuario` | Referencia al `_id` de `usuarios`, obtenida exclusivamente de la sesión autenticada. Cada partido pertenece a un único usuario, incluidos los administradores. |
| `equipoLocal` | Texto obligatorio de 1 a 100 caracteres Unicode tras eliminar espacios exteriores. |
| `equipoVisitante` | Texto obligatorio de 1 a 100 caracteres Unicode tras eliminar espacios exteriores. |
| `fecha` | Fecha de calendario válida con formato `YYYY-MM-DD`. |
| `ubicacion` | Texto opcional de hasta 150 caracteres tras eliminar espacios exteriores. |
| `marcador` | Objeto opcional con `local` y `visitante`, ambos enteros seguros no negativos. Si se proporciona, ambos valores son obligatorios. Un marcador omitido representa resultado desconocido y no equivale a `0-0`. |
| `fechaRegistro` | Fecha generada por el servidor al registrar el partido. |

HU-11 no almacena vídeos ni crea datos de procesamiento, estadísticas o análisis.

## Consulta individual (HU-12)

HU-12 reutiliza el documento de partido de HU-11 sin cambiar su esquema ni sus índices. La consulta busca conjuntamente `_id` e `idUsuario`; este último se obtiene exclusivamente de la sesión autenticada, también para administradores. Una proyección explícita limita la lectura a `_id`, `equipoLocal`, `equipoVisitante`, `fecha`, `ubicacion` y los componentes `marcador.local` y `marcador.visitante`. La API expone `_id` como `id` y omite `idUsuario`, `fechaRegistro` y otros atributos internos. El marcador ausente sigue representando resultado desconocido, distinto de 0-0.

La búsqueda puntual usa el índice único `_id` existente para localizar el documento y comprobar el propietario en la misma consulta. El índice compuesto `{ idUsuario: 1, fecha: -1, _id: -1 }` de HU-10 se conserva sin cambios; HU-12 no requiere un índice nuevo.

## Modificación de partido (HU-13)

HU-13 actualiza el documento de partido existente sin modificar su esquema ni sus índices. La API permite modificar `equipoLocal`, `equipoVisitante`, `fecha`, `ubicacion` y `marcador`; conserva `_id`, `idUsuario`, `fechaRegistro` y cualquier atributo ajeno a la historia. La identidad del propietario procede de la sesión, incluidos los accesos de administradores.

La actualización se realiza en una sola operación MongoDB atómica filtrada por `_id` e `idUsuario`. `$set` aplica los valores validados y `$unset` elimina `ubicacion` o `marcador` cuando se omiten en el cuerpo o la ubicación queda vacía tras normalizarla. La representación pública actualizada se obtiene de esa operación. La omisión del marcador significa resultado desconocido; el objeto `{ "local": 0, "visitante": 0 }` representa 0-0.

La política de escritura es *last write wins*. No se almacena versión ni se detectan modificaciones concurrentes desde otras pestañas o dispositivos. No se añaden campos ni índices para control de concurrencia.

## Eliminación de partido (HU-14)

La eliminación retira el partido propio y sus análisis asociados en una transacción MongoDB. El partido se filtra por `_id` e `idUsuario` autenticado; los análisis se purgan por `partidoId` dentro de la misma sesión, sin fallback no atómico. La API sigue ocultando partido ajeno e inexistente con el mismo `404`. HU-21 mantiene intacta la regla de que una cuenta con partidos no se puede eliminar.

## Análisis de partido (HU-27)

Los resúmenes publicados viven en la colección independiente `analisisPartidos`; los documentos no se editan una vez publicados. Cada documento contiene `_id` (ObjectId), `partidoId` (ObjectId de `partidos._id`), `idUsuario` (ObjectId propietario copiado del partido), `revision` (entero positivo), `estado: "completo"`, `schemaVersion: 1`, `motor` (`pipeline`, `versionPipeline`, `modelo`, `versionModelo`, `versionOpenCV`), `procesadoEn` (BSON Date) y `estadisticas` con objetos `local` y `visitante`, cada uno con `lanzamientos`, `golesDetectados` y `pases` como enteros seguros no negativos. El índice único es `{ partidoId: 1, idUsuario: 1, revision: 1 }`.

La consulta selecciona la mayor revisión completa del partido propio. Si no existe, la API expresa `sin_resultados`; ausencia no equivale a cero. El marcador manual opcional permanece en `partidos.marcador` y no se sincroniza con los goles detectados.

Al borrar un partido, HU-14 elimina sus documentos de análisis referenciados por `partidoId` en la misma transacción MongoDB. El partido se filtra por ID y propietario; la purga abarca todas las revisiones que referencian ese partido, incluso ante un propietario copiado inconsistente. Una transacción fallida no confirma borrados parciales ni recurre a operaciones independientes. La aplicación ya requiere un replica set MongoDB con transacciones multi-documento. HU-21 conserva sin cambios su regla de que una cuenta con partidos asociados no se puede eliminar.

La futura publicación de revisiones queda fuera de HU-27. Antes de habilitarla, debe coordinar en una transacción una escritura del documento del partido y la inserción inmutable del análisis, de modo que la publicación y el borrado compitan sobre el documento del partido y no quede una revisión asociada a un partido eliminado. No se añade ahora el campo `revisionAnalisis`.

## Localizaciones de lanzamientos (HU-29)

Las revisiones `schemaVersion: 1` de HU-27/HU-28 permanecen válidas y sin migración; sus agregados no permiten reconstruir posiciones. Las revisiones futuras `schemaVersion: 2` pueden incluir `lanzamientos` como arreglo junto a `estadisticas`, dentro del mismo documento inmutable y bajo el mismo `partidoId`, `idUsuario` y `revision`. HU-29 solo lee y muestra; no publica eventos ni coordina escritores futuros. Cualquier publicador de otra HU debe conservar la publicación atómica coordinada con el documento de partido para que HU-14 no deje análisis huérfanos.

Cada evento tiene `id` estable dentro de la revisión, `equipo` (`local|visitante`), `periodo`, `resultado` (`gol|no_gol|desconocido`), `estadoPosicion` (`conocida|desconocida`) y `posicion`. La cantidad de eventos por equipo coincide con el agregado de lanzamientos de ese equipo en la misma revisión. Una posición conocida es `{ xMetros, yMetros }`; una desconocida se almacena como `null`, no como coordenadas ficticias o centinela. La validación exige números finitos dentro de X `[0,40]` y Y `[0,20]`, límites inclusivos. Los eventos sin coordenadas se conservan y no se dibujan.

El marco fijo representa la pista completa: origen en la esquina donde se unen gol A y banda A; eje X longitudinal desde gol A hacia gol B; eje Y transversal desde banda A hacia la banda opuesta; unidad metro. El cambio de lado al descanso no refleja ni cambia las coordenadas del suelo. El periodo y el lado de ataque, cuando futuros contratos lo proporcionen, expresan contexto táctico separado de la posición física. La transformación de perspectiva futura puede mapear puntos de imagen al plano métrico mediante homografía, sin depender de píxeles de pantalla; HU-29 no implementa YOLO, OpenCV ni calibración.

En la lectura, un arreglo vacío explícito indica ausencia de lanzamientos; lanzamientos presentes sin posición conocida indican ausencia de coordenadas; ausencia de documento indica ausencia de análisis. La ausencia del campo en schema 1 se etiqueta como datos de localización no disponibles, nunca como cero lanzamientos.
