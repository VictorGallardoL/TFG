import express from "express";
import { crearMiddlewareSesion, crearRutasAutenticacion } from "./autenticacion.js";
import { crearRegistro } from "./registro.js";

const leerJson = express.json({ limit: "16kb" });
const mensajeErrorInterno = "No se pudo completar el registro. Inténtalo de nuevo.";

function leerDatosRegistro(peticion, respuesta, siguiente) {
  leerJson(peticion, respuesta, (error) => {
    if (error?.status >= 400 && error.status < 500) {
      return respuesta.status(400).json({ mensaje: "Envía un cuerpo JSON válido para el registro." });
    }

    return siguiente(error);
  });
}

export function crearApp({ crearUsuario, autenticacion }) {
  const app = express();
  app.disable("x-powered-by");

  app.post(
    "/api/v1/auth/registro",
    leerDatosRegistro,
    crearRegistro({ crearUsuario }),
  );

  if (autenticacion) {
    if (autenticacion.configuracion.cookieSegura) {
      app.set("trust proxy", "loopback");
    }
    app.use("/api/v1/auth", crearRutasAutenticacion(autenticacion, leerJson));

    app.get(
      "/api/v1/perfil",
      (peticion, respuesta, siguiente) => {
        respuesta.set("Cache-Control", "no-store");
        siguiente();
      },
      crearMiddlewareSesion(autenticacion),
      async (_peticion, respuesta) => {
        try {
          const perfil = await autenticacion.usuarios.buscarPerfilPorId(respuesta.locals.idUsuario);
          if (!perfil) {
            return respuesta.status(401).json({ mensaje: "La sesión no es válida o ha caducado." });
          }

          return respuesta.status(200).json({ nombre: perfil.nombre, correo: perfil.correo });
        } catch {
          return respuesta.status(500).json({ mensaje: "No se pudo completar la consulta del perfil. Inténtalo de nuevo." });
        }
      },
      (_error, _peticion, respuesta, siguiente) => {
        if (respuesta.headersSent) {
          return siguiente(_error);
        }

        return respuesta.status(500).json({ mensaje: "No se pudo completar la consulta del perfil. Inténtalo de nuevo." });
      },
    );
  }

  app.use((_error, _peticion, respuesta, siguiente) => {
    if (respuesta.headersSent) {
      return siguiente(new Error(mensajeErrorInterno));
    }

    return respuesta.status(500).json({ mensaje: mensajeErrorInterno });
  });

  return app;
}
