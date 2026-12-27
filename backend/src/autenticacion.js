import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { Router } from "express";
import { SignJWT, jwtVerify } from "jose";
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
  const sitioPeticion = peticion.get("Sec-Fetch-Site")?.trim().toLowerCase();
  return (origenPeticion === origen || (!requiereOrigen && origenPeticion === undefined))
    && sitioPeticion !== "cross-site" && sitioPeticion !== "same-site";
}

function identificarUsuario({ _id, rol }) {
  return { id: _id.toString(), rol };
}

export function normalizarVersionCredenciales(documento) {
  if (!documento || typeof documento !== "object") return null;
  if (!Object.hasOwn(documento, "versionCredenciales")) return 0;

  const version = documento.versionCredenciales;
  return Number.isSafeInteger(version) && version >= 0 ? version : null;
}

function opcionesCookieSesion(configuracion) {
  return {
    httpOnly: true,
    sameSite: "lax",
    secure: configuracion.cookieSegura,
    path: "/",
  };
}

export function expirarCookieSesion(respuesta, configuracion) {
  return respuesta.clearCookie(configuracion.nombreCookie, opcionesCookieSesion(configuracion));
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
  return token.length <= 2048 && /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token)
    ? token
    : null;
}

function identificadorJwtValido(valor) {
  if (typeof valor !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(valor)) return false;
  const bytes = Buffer.from(valor, "base64url");
  return bytes.length === 32 && bytes.toString("base64url") === valor;
}

async function verificarTokenSesion(token, configuracion) {
  try {
    const { payload, protectedHeader } = await jwtVerify(token, configuracion.claveFirma, {
      algorithms: ["HS256"],
      issuer: configuracion.emisor,
      audience: configuracion.audiencia,
      requiredClaims: ["iss", "aud", "sub", "exp", "iat", "jti"],
    });
    const clavesPermitidas = new Set(["iss", "aud", "sub", "exp", "iat", "jti"]);
    const clavesCabeceraPermitidas = new Set(["alg", "typ"]);
    if (protectedHeader.alg !== "HS256" || protectedHeader.typ !== "JWT"
      || Object.keys(protectedHeader).some((clave) => !clavesCabeceraPermitidas.has(clave))
      || Object.keys(payload).some((clave) => !clavesPermitidas.has(clave))
      || typeof payload.sub !== "string" || !payload.sub
      || !Number.isSafeInteger(payload.exp) || !Number.isSafeInteger(payload.iat)
      || payload.exp <= payload.iat
      || payload.iat > Math.floor(Date.now() / 1000)
      || !identificadorJwtValido(payload.jti)) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}

export function crearMiddlewareSesion({ configuracion, usuarios, sesiones }, { incluirCodigoError = false } = {}) {
  return async function exigirSesion(peticion, respuesta, siguiente) {
    if (!origenPermitido(peticion, configuracion, false)) {
      return respuesta.status(401).json(incluirCodigoError
        ? { codigo: "SESION_INVALIDA", mensaje: mensajeSesion }
        : { mensaje: mensajeSesion });
    }

    const token = leerToken(peticion.get("Cookie"), configuracion.nombreCookie);
    if (!token) {
      return respuesta.status(401).json(incluirCodigoError
        ? { codigo: "SESION_INVALIDA", mensaje: mensajeSesion }
        : { mensaje: mensajeSesion });
    }

    const claims = await verificarTokenSesion(token, configuracion);
    if (!claims) {
      return respuesta.status(401).json(incluirCodigoError
        ? { codigo: "SESION_INVALIDA", mensaje: mensajeSesion }
        : { mensaje: mensajeSesion });
    }

    const sesion = await sesiones.buscarSesionVigente({ hashToken: calcularHashToken(token), ahora: new Date() });
    if (!sesion || sesion.idUsuario?.toString() !== claims.sub) {
      return respuesta.status(401).json(incluirCodigoError
        ? { codigo: "SESION_INVALIDA", mensaje: mensajeSesion }
        : { mensaje: mensajeSesion });
    }
    const usuario = sesion && await usuarios.buscarIdentidadPorId(sesion.idUsuario);
    const versionSesion = normalizarVersionCredenciales(sesion);
    const versionUsuario = normalizarVersionCredenciales(usuario);
    if (!usuario || versionSesion === null || versionUsuario === null || versionSesion !== versionUsuario) {
      return respuesta.status(401).json(incluirCodigoError
        ? { codigo: "SESION_INVALIDA", mensaje: mensajeSesion }
        : { mensaje: mensajeSesion });
    }

    respuesta.locals.usuario = identificarUsuario(usuario);
    respuesta.locals.idUsuario = sesion.idUsuario;
    respuesta.locals.idSesion = sesion._id;
    respuesta.locals.versionCredenciales = versionUsuario;
    return siguiente();
  };
}

export function validarOrigenEscritura(configuracion) {
  return function exigirOrigenEscritura(peticion, respuesta, siguiente) {
    if (!origenPermitido(peticion, configuracion, true)) {
      return respuesta.status(403).json({
        codigo: "ORIGEN_NO_PERMITIDO",
        mensaje: "No se pudo validar el origen de la solicitud.",
      });
    }

    return siguiente();
  };
}

function tokenCsrfCoincide(recibido, esperado) {
  if (typeof recibido !== "string" || typeof esperado !== "string"
    || !/^[A-Za-z0-9_-]{43}$/.test(recibido)
    || !/^[A-Za-z0-9_-]{43}$/.test(esperado)) {
    return false;
  }

  const bufferRecibido = Buffer.from(recibido, "base64url");
  const bufferEsperado = Buffer.from(esperado, "base64url");
  if (bufferRecibido.length !== 32 || bufferEsperado.length !== 32
    || bufferRecibido.toString("base64url") !== recibido
    || bufferEsperado.toString("base64url") !== esperado) {
    return false;
  }

  return timingSafeEqual(bufferRecibido, bufferEsperado);
}

export function crearMiddlewareCsrf({ sesiones }) {
  return async function exigirTokenCsrf(peticion, respuesta, siguiente) {
    const token = peticion.get("X-CSRF-Token");
    const vigente = await sesiones.buscarTokenCsrfVigente(respuesta.locals.idSesion, new Date());
    if (!tokenCsrfCoincide(token, vigente)) {
      return respuesta.status(403).json({
        codigo: "CSRF_INVALIDO",
        mensaje: "No se pudo validar la solicitud. Actualiza la página e inténtalo de nuevo.",
      });
    }

    return siguiente();
  };
}

export function crearRutasAutenticacion(autenticacion, leerJson) {
  const { configuracion, usuarios, sesiones } = autenticacion;
  const rutas = Router();
  const opcionesCookie = opcionesCookieSesion(configuracion);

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
    const versionCredenciales = normalizarVersionCredenciales(usuario);
    const coincide = await verificarContrasena(contrasena, usuario?.hashContrasena);
    if (!usuario || versionCredenciales === null || !coincide) {
      return respuesta.status(401).json({ mensaje: mensajeCredenciales });
    }

    const identidad = identificarUsuario(usuario);
    const fechaCreacion = new Date();
    const iat = Math.floor(fechaCreacion.getTime() / 1000);
    const fechaExpiracion = new Date(fechaCreacion.getTime() + configuracion.duracionMs);
    const exp = Math.floor(fechaExpiracion.getTime() / 1000);
    const token = await new SignJWT({})
      .setProtectedHeader({ alg: "HS256", typ: "JWT" })
      .setIssuer(configuracion.emisor)
      .setAudience(configuracion.audiencia)
      .setSubject(identidad.id)
      .setJti(randomBytes(32).toString("base64url"))
      .setIssuedAt(iat)
      .setExpirationTime(exp)
      .sign(configuracion.claveFirma);
    const hashToken = calcularHashToken(token);
    const sesionCreada = await sesiones.crearSesion({
      idUsuario: usuario._id,
      hashToken,
      versionCredenciales,
      fechaCreacion,
      fechaExpiracion,
    });
    if (sesionCreada === false) {
      return respuesta.status(401).json({ mensaje: mensajeCredenciales });
    }

    let usuarioConfirmado;
    try {
      usuarioConfirmado = await usuarios.buscarPerfilParaActualizarPorId(usuario._id);
    } catch (error) {
      try {
        await sesiones.eliminarSesionPorHashToken(hashToken);
      } catch {
        // Sin cookie emitida, una sesión huérfana no revela el token original.
      }
      throw error;
    }

    const versionConfirmada = normalizarVersionCredenciales(usuarioConfirmado);
    if (!usuarioConfirmado || usuarioConfirmado.hashContrasena !== usuario.hashContrasena
      || versionConfirmada !== versionCredenciales) {
      try {
        await sesiones.eliminarSesionPorHashToken(hashToken);
      } catch {
        // La versión vieja impide autenticar la sesión aunque no pueda borrarse aquí.
      }
      return respuesta.status(401).json({ mensaje: mensajeCredenciales });
    }

    return respuesta.cookie(configuracion.nombreCookie, token, opcionesCookie)
      .status(200).json({ usuario: identidad });
  });

  const exigirSesion = crearMiddlewareSesion(autenticacion);
  rutas.get("/sesion", evitarCache, exigirSesion, (_peticion, respuesta) => {
    return respuesta.status(200).json({ usuario: respuesta.locals.usuario });
  });

  rutas.get("/csrf", evitarCache, exigirSesion, async (_peticion, respuesta) => {
    const token = await sesiones.obtenerOCrearTokenCsrf(respuesta.locals.idSesion, new Date());
    if (!token) {
      return respuesta.status(401).json({ mensaje: mensajeSesion });
    }

    return respuesta.status(200).json({ token });
  });

  rutas.post("/logout", evitarCache, async (peticion, respuesta) => {
    if (!origenPermitido(peticion, configuracion, true)) {
      return respuesta.status(400).json({ mensaje: "No se pudo procesar la solicitud de cierre de sesión." });
    }

    const token = leerToken(peticion.get("Cookie"), configuracion.nombreCookie);
    if (token) {
      await sesiones.eliminarSesionPorHashToken(calcularHashToken(token));
    }

    return expirarCookieSesion(respuesta, configuracion).status(204).end();
  });

  rutas.use((_error, _peticion, respuesta, siguiente) => {
    if (respuesta.headersSent) {
      return siguiente(new Error(mensajeErrorInterno));
    }

    return respuesta.status(500).json({ mensaje: mensajeErrorInterno });
  });

  return rutas;
}
