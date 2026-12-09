import { createHash, randomBytes } from "node:crypto";
import { Router } from "express";
import { esCorreoValido, normalizarCorreo } from "../../shared/validacion-registro.mjs";
import { verificarContrasena } from "./contrasena.js";

const mensajeCredenciales = "El correo electrónico o la contraseña no son correctos.";
const mensajeSesion = "La sesión no es válida o ha caducado.";
const mensajeSolicitud = "No se pudo procesar la solicitud de inicio de sesión.";
const mensajeErrorInterno = "No se pudo completar la solicitud. Inténtalo de nuevo.";

function evitarCache(_peticion, respuesta, siguiente) {
  respuesta.set("Cache-Control", "no-store");
  siguiente();
}

function origenPermitido(peticion, { origen, cookieSegura }, requiereOrigen) {
  if (cookieSegura && !peticion.secure) {
    return false;
  }

  const origenPeticion = peticion.get("Origin");
  const sitioPeticion = peticion.get("Sec-Fetch-Site");
  return (origenPeticion === origen || (!requiereOrigen && origenPeticion === undefined))
    && sitioPeticion !== "cross-site" && sitioPeticion !== "same-site";
}

function identificarUsuario({ _id, rol }) {
  return { id: _id.toString(), rol };
}

function calcularHashToken(token) {
  return createHash("sha256").update(token).digest("hex");
}

function leerToken(cabeceraCookie, nombre) {
  const prefijo = `${nombre}=`;
  const cookies = cabeceraCookie?.split(";").map((cookie) => cookie.trim()) ?? [];
  const coincidencias = cookies.filter((cookie) => cookie.startsWith(prefijo));
  if (coincidencias.length !== 1) {
    return null;
  }

  const token = coincidencias[0].slice(prefijo.length);
  return /^[A-Za-z0-9_-]{43}$/.test(token) ? token : null;
}

export function crearMiddlewareSesion({ configuracion, usuarios, sesiones }) {
  return async function exigirSesion(peticion, respuesta, siguiente) {
    if (!origenPermitido(peticion, configuracion, false)) {
      return respuesta.status(401).json({ mensaje: mensajeSesion });
    }

    const token = leerToken(peticion.get("Cookie"), configuracion.nombreCookie);
    if (!token) {
      return respuesta.status(401).json({ mensaje: mensajeSesion });
    }

    const sesion = await sesiones.buscarSesionVigente({ hashToken: calcularHashToken(token), ahora: new Date() });
    const usuario = sesion && await usuarios.buscarIdentidadPorId(sesion.idUsuario);
    if (!usuario) {
      return respuesta.status(401).json({ mensaje: mensajeSesion });
    }

    respuesta.locals.usuario = identificarUsuario(usuario);
    respuesta.locals.idUsuario = sesion.idUsuario;
    return siguiente();
  };
}

export function crearRutasAutenticacion(autenticacion, leerJson) {
  const { configuracion, usuarios, sesiones } = autenticacion;
  const rutas = Router();
  const opcionesCookie = {
    httpOnly: true,
    sameSite: "lax",
    secure: configuracion.cookieSegura,
    path: "/",
  };

  function leerLogin(peticion, respuesta, siguiente) {
    if (!origenPermitido(peticion, configuracion, true)) {
      return respuesta.status(400).json({ mensaje: mensajeSolicitud });
    }

    return leerJson(peticion, respuesta, (error) => {
      if (error?.status >= 400 && error.status < 500) {
        return respuesta.status(400).json({ mensaje: mensajeSolicitud });
      }

      return siguiente(error);
    });
  }

  rutas.post("/login", evitarCache, leerLogin, async (peticion, respuesta) => {
    const correo = normalizarCorreo(peticion.body?.correo);
    const contrasena = peticion.body?.contrasena;
    if (!esCorreoValido(correo) || typeof contrasena !== "string" || !contrasena
      || /[\uD800-\uDFFF]/u.test(contrasena)) {
      return respuesta.status(400).json({ mensaje: "Introduce un correo electrónico válido y tu contraseña." });
    }

    const usuario = await usuarios.buscarUsuarioPorCorreo(correo);
    const coincide = await verificarContrasena(contrasena, usuario?.hashContrasena);
    if (!usuario || !coincide) {
      return respuesta.status(401).json({ mensaje: mensajeCredenciales });
    }

    const identidad = identificarUsuario(usuario);
    const token = randomBytes(32).toString("base64url");
    const fechaCreacion = new Date();
    await sesiones.crearSesion({
      idUsuario: usuario._id,
      hashToken: calcularHashToken(token),
      fechaCreacion,
      fechaExpiracion: new Date(fechaCreacion.getTime() + configuracion.duracionMs),
    });

    return respuesta.cookie(configuracion.nombreCookie, token, opcionesCookie)
      .status(200).json({ usuario: identidad });
  });

  const exigirSesion = crearMiddlewareSesion(autenticacion);
  rutas.get("/sesion", evitarCache, exigirSesion, (_peticion, respuesta) => {
    return respuesta.status(200).json({ usuario: respuesta.locals.usuario });
  });

  rutas.post("/logout", evitarCache, async (peticion, respuesta) => {
    if (!origenPermitido(peticion, configuracion, true)) {
      return respuesta.status(400).json({ mensaje: "No se pudo procesar la solicitud de cierre de sesión." });
    }

    const token = leerToken(peticion.get("Cookie"), configuracion.nombreCookie);
    if (token) {
      await sesiones.eliminarSesionPorHashToken(calcularHashToken(token));
    }

    return respuesta.clearCookie(configuracion.nombreCookie, opcionesCookie).status(204).end();
  });

  rutas.use((_error, _peticion, respuesta, siguiente) => {
    if (respuesta.headersSent) {
      return siguiente(new Error(mensajeErrorInterno));
    }

    return respuesta.status(500).json({ mensaje: mensajeErrorInterno });
  });

  return rutas;
}
