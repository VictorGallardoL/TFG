import { validarRegistro } from "../../shared/validacion-registro.mjs";
import { crearHashContrasena } from "./contrasena.js";
import { CorreoDuplicadoError } from "./persistencia/usuarios.js";

export function crearRegistro({ crearUsuario }) {
  return async (peticion, respuesta) => {
    const { nombre, correo, contrasena, errores } = validarRegistro(peticion.body);
    const mensaje = errores.nombre ?? errores.correo ?? errores.contrasena;
    if (mensaje) {
      return respuesta.status(400).json({ mensaje });
    }

    const hashContrasena = await crearHashContrasena(contrasena);
    try {
      await crearUsuario({ nombre, correo, hashContrasena });
    } catch (error) {
      if (error instanceof CorreoDuplicadoError) {
        return respuesta.status(409).json({
          mensaje: "No se pudo registrar con este correo. Revisa la dirección o utiliza otra.",
        });
      }
      throw error;
    }

    return respuesta.status(201).json({ mensaje: "La cuenta se ha creado correctamente." });
  };
}
