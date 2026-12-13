import { once } from "node:events";
import { crearApp } from "./app.js";
import { ErrorConfiguracionAutenticacion, leerConfiguracionAutenticacion } from "./configuracion-autenticacion.js";
import { conectarUsuarios } from "./persistencia/usuarios.js";

async function iniciar() {
  const uri = process.env.MONGODB_URI?.trim();
  const nombreBase = process.env.MONGODB_DB?.trim();
  const host = process.env.HOST ?? "127.0.0.1";
  const puerto = Number(process.env.PORT ?? "3000");

  if (!uri || !nombreBase) {
    console.error("Configura MONGODB_URI y MONGODB_DB antes de iniciar la API.");
    process.exitCode = 1;
    return;
  }

  if (!Number.isInteger(puerto) || puerto < 1 || puerto > 65535) {
    console.error("PORT debe ser un puerto válido.");
    process.exitCode = 1;
    return;
  }

  const configuracion = leerConfiguracionAutenticacion(process.env, host);
  const usuarios = await conectarUsuarios({ uri, nombreBase });
  try {
    const autenticacion = { configuracion, usuarios, sesiones: await usuarios.conectarSesiones() };
    const partidos = await usuarios.conectarPartidos();
    const app = crearApp({ crearUsuario: usuarios.crearUsuario, autenticacion, partidos });
    const servidor = app.listen(puerto, host);
    await once(servidor, "listening");
    console.info("API de BMVISION iniciada.");

    let cerrando = false;
    function detener() {
      if (cerrando) return;
      cerrando = true;
      servidor.close(() => {
        usuarios.cerrar().catch(() => {
          console.error("No se pudo cerrar la conexión con MongoDB.");
          process.exitCode = 1;
        });
      });
    }

    process.once("SIGINT", detener);
    process.once("SIGTERM", detener);
  } catch (error) {
    await usuarios.cerrar();
    throw error;
  }
}

iniciar().catch((error) => {
  const mensaje = error instanceof ErrorConfiguracionAutenticacion
    ? error.message
    : "No se pudo iniciar la API de BMVISION.";
  console.error(mensaje);
  process.exitCode = 1;
});
