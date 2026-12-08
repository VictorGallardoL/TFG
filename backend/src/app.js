import express from "express";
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

export function crearApp({ crearUsuario }) {
  const app = express();
  app.disable("x-powered-by");

  app.post(
    "/api/v1/auth/registro",
    leerDatosRegistro,
    crearRegistro({ crearUsuario }),
  );

  app.use((_error, _peticion, respuesta, siguiente) => {
    if (respuesta.headersSent) {
      return siguiente(new Error(mensajeErrorInterno));
    }

    return respuesta.status(500).json({ mensaje: mensajeErrorInterno });
  });

  return app;
}
