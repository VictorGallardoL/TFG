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

### Puesta en marcha local

Para ejecutar ambas capas con la misma versión, usa Node.js 22.12 o superior. El backend por sí solo requiere Node.js 22.9 o superior y una instancia de MongoDB. Desde la raíz del proyecto:

1. Instala las dependencias con `npm --prefix backend install`.
2. Si todavía no hay un archivo `backend/.env`, créalo a partir de `backend/.env.example`. Configura `MONGODB_URI` y `MONGODB_DB` para tu instancia de desarrollo. `HOST` y `PORT` son opcionales y sus valores predeterminados son `127.0.0.1` y `3000`. Mantén ambos valores para usar el proxy local de Vite.
3. Ejecuta `npm --prefix backend start`. El comando carga `backend/.env` si existe. Las variables ya definidas en la terminal tienen prioridad.
4. En otra terminal, inicia el frontend con `npm --prefix frontend run dev` tras instalar sus dependencias.

### Diagnóstico manual del registro

- Si el backend no muestra «API de BMVISION iniciada», revisa primero las dependencias y las variables de la terminal o de `backend/.env`. Comprueba después que MongoDB acepta conexiones y que las credenciales de desarrollo permiten crear el índice e insertar usuarios. La API solo escucha después de conectar e inicializar el índice.
- Si la API arranca, comprueba que escucha en la dirección configurada en Vite. Con datos ficticios, revisa en la pestaña Red del navegador la petición `POST /api/v1/auth/registro`. Ante un fallo de transporte o una respuesta sin el JSON esperado, comprueba el proxy o el enrutamiento del despliegue. Un `500` con el JSON de la API indica que Express respondió y que el fallo ocurrió al procesar el alta.

### Posibles mejoras futuras

Antes de scrypt se podría aplicar un límite de solicitudes por origen combinado con un límite global. Si hay varias instancias, un contador compartido permitiría aplicar el mismo límite en todas. Su política de despliegue y su respuesta HTTP quedan pendientes de decisión. También se podría validar la contraseña en el servidor con una lista local y actualizable de contraseñas comunes o comprometidas.
