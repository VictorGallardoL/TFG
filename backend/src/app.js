import express from "express";
import {
  crearMiddlewareCsrf,
  crearMiddlewareSesion,
  crearRutasAutenticacion,
  expirarCookieSesion,
  normalizarVersionCredenciales,
  validarOrigenEscritura,
} from "./autenticacion.js";
import { CorreoDuplicadoError } from "./persistencia/usuarios.js";
import { esCorreoValido, normalizarCorreo, validarRegistro } from "../../shared/validacion-registro.mjs";
import { crearHashContrasena, verificarContrasena } from "./contrasena.js";
import {
  crearLimitadorReautenticacion,
  SaturacionScryptError,
  SolicitudReautenticacionCanceladaError,
} from "./reautenticacion.js";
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

function leerDatosPerfil(peticion, respuesta, siguiente) {
  leerJson(peticion, respuesta, (error) => {
    if (error?.status >= 400 && error.status < 500) {
      return respuesta.status(400).json({
        codigo: "CUERPO_INVALIDO",
        mensaje: "Envía un cuerpo JSON válido para actualizar el perfil.",
      });
    }

    return siguiente(error);
  });
}

function leerDatosContrasena(peticion, respuesta, siguiente) {
  leerJson(peticion, respuesta, (error) => {
    if (error?.status >= 400 && error.status < 500) {
      return respuesta.status(400).json({
        codigo: "CUERPO_INVALIDO",
        mensaje: "Envía un cuerpo JSON válido para cambiar la contraseña.",
      });
    }

    return siguiente(error);
  });
}

function leerDatosPartido(peticion, respuesta, siguiente) {
  leerJson(peticion, respuesta, (error) => {
    if (error?.status >= 400 && error.status < 500) {
      return respuesta.status(400).json({
        mensaje: "Envía un cuerpo JSON válido para registrar el partido.",
      });
    }

    return siguiente(error);
  });
}

function leerDatosActualizacionPartido(peticion, respuesta, siguiente) {
  leerJson(peticion, respuesta, (error) => {
    if (error?.status >= 400 && error.status < 500) {
      return respuesta.status(400).json({
        mensaje: "Envía un cuerpo JSON válido para actualizar el partido.",
      });
    }

    return siguiente(error);
  });
}

function validarFechaPartido(fecha) {
  if (typeof fecha !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(fecha)) return false;
  const [anio, mes, dia] = fecha.split("-").map(Number);
  if (anio < 1 || mes < 1 || mes > 12) return false;

  const bisiesto = anio % 4 === 0 && (anio % 100 !== 0 || anio % 400 === 0);
  const diasPorMes = [31, bisiesto ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return dia >= 1 && dia <= diasPorMes[mes - 1];
}

function objetoExacto(datos, claves) {
  return datos !== null
    && typeof datos === "object"
    && !Array.isArray(datos)
    && Object.keys(datos).length === claves.length
    && claves.every((clave) => Object.hasOwn(datos, clave));
}

function estadisticasPublicadasValidas(estadisticas) {
  if (!objetoExacto(estadisticas, ["local", "visitante"])) return false;
  const metricas = ["lanzamientos", "golesDetectados", "pases"];
  return [estadisticas.local, estadisticas.visitante].every((equipo) => (
    objetoExacto(equipo, metricas)
      && metricas.every((metrica) => Number.isSafeInteger(equipo[metrica]) && equipo[metrica] >= 0)
  ));
}

const periodosLanzamiento = new Set([
  "primera_parte",
  "segunda_parte",
  "prorroga_1",
  "prorroga_2",
  "desempate_7m",
]);

function lanzamientosPublicadosValidos(lanzamientos) {
  if (!Array.isArray(lanzamientos)) return false;
  const identificadores = new Set();
  return lanzamientos.every((lanzamiento) => {
    if (!lanzamiento || typeof lanzamiento !== "object" || Array.isArray(lanzamiento)
      || !objetoExacto(lanzamiento, ["id", "equipo", "periodo", "resultado", "estadoPosicion", "posicion"])
      || typeof lanzamiento.id !== "string" || lanzamiento.id.length < 1 || lanzamiento.id.length > 100
      || identificadores.has(lanzamiento.id)
      || !["local", "visitante"].includes(lanzamiento.equipo)
      || !periodosLanzamiento.has(lanzamiento.periodo)
      || !["gol", "no_gol", "desconocido"].includes(lanzamiento.resultado)) return false;
    identificadores.add(lanzamiento.id);
    if (lanzamiento.estadoPosicion === "desconocida") return lanzamiento.posicion === null;
    if (lanzamiento.estadoPosicion !== "conocida"
      || !objetoExacto(lanzamiento.posicion, ["xMetros", "yMetros"])) return false;
    const { xMetros, yMetros } = lanzamiento.posicion;
    return Number.isFinite(xMetros) && xMetros >= 0 && xMetros <= 40
      && Number.isFinite(yMetros) && yMetros >= 0 && yMetros <= 20;
  });
}

function estadoLocalizaciones(analisis) {
  if (analisis.schemaVersion === 1) return "sin_datos";
  if (analisis.lanzamientos.length === 0) return "sin_lanzamientos";
  if (analisis.lanzamientos.every((lanzamiento) => lanzamiento.estadoPosicion === "desconocida")) {
    return "sin_coordenadas";
  }
  return "completo";
}

function conteosLanzamientosCoinciden(estadisticas, lanzamientos) {
  return estadisticas.local.lanzamientos === lanzamientos.filter((lanzamiento) => lanzamiento.equipo === "local").length
    && estadisticas.visitante.lanzamientos === lanzamientos.filter((lanzamiento) => lanzamiento.equipo === "visitante").length;
}

const clavesEventoCronologia = ["id", "tipo", "equipo", "periodo", "tiempoVideoMs", "tiempoPartidoMs"];

function eventosCronologiaPublicadosValidos(eventos, estadisticas) {
  if (!Array.isArray(eventos)) return false;
  const identificadores = new Set();
  const conteos = {
    local: { lanzamientos: 0, golesDetectados: 0, pases: 0 },
    visitante: { lanzamientos: 0, golesDetectados: 0, pases: 0 },
  };

  for (const evento of eventos) {
    if (!evento || typeof evento !== "object" || Array.isArray(evento)
      || typeof evento.id !== "string" || evento.id.length < 1 || evento.id.length > 100
      || identificadores.has(evento.id)
      || !["lanzamiento", "pase"].includes(evento.tipo)
      || !["local", "visitante"].includes(evento.equipo)
      || !periodosLanzamiento.has(evento.periodo)
      || (evento.tiempoVideoMs !== null && (!Number.isSafeInteger(evento.tiempoVideoMs) || evento.tiempoVideoMs < 0))
      || (evento.tiempoPartidoMs !== null && (!Number.isSafeInteger(evento.tiempoPartidoMs) || evento.tiempoPartidoMs < 0))) return false;
    identificadores.add(evento.id);

    const claves = evento.tipo === "lanzamiento"
      ? [...clavesEventoCronologia, "resultado", "estadoPosicion", "posicion"]
      : clavesEventoCronologia;
    if (!objetoExacto(evento, claves)) return false;
    if (evento.tipo === "lanzamiento") {
      if (!["gol", "no_gol", "desconocido"].includes(evento.resultado)) return false;
      const sinPosicion = evento.estadoPosicion === "desconocida" && evento.posicion === null;
      const posicionValida = evento.estadoPosicion === "conocida"
        && objetoExacto(evento.posicion, ["xMetros", "yMetros"])
        && Number.isFinite(evento.posicion.xMetros) && evento.posicion.xMetros >= 0 && evento.posicion.xMetros <= 40
        && Number.isFinite(evento.posicion.yMetros) && evento.posicion.yMetros >= 0 && evento.posicion.yMetros <= 20;
      if (!sinPosicion && !posicionValida) return false;
      conteos[evento.equipo].lanzamientos += 1;
      if (evento.resultado === "gol") conteos[evento.equipo].golesDetectados += 1;
    } else {
      conteos[evento.equipo].pases += 1;
    }
  }

  return ["local", "visitante"].every((equipo) => (
    conteos[equipo].lanzamientos === estadisticas[equipo].lanzamientos
      && conteos[equipo].golesDetectados === estadisticas[equipo].golesDetectados
      && conteos[equipo].pases === estadisticas[equipo].pases
  ));
}

function ordenarEventosCronologia(eventos) {
  const compararIds = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  return [...eventos].sort((a, b) => {
    if (a.tiempoVideoMs === null || a.tiempoVideoMs === undefined) {
      if (b.tiempoVideoMs !== null && b.tiempoVideoMs !== undefined) return 1;
      return compararIds(a.id, b.id);
    }
    if (b.tiempoVideoMs === null || b.tiempoVideoMs === undefined) return -1;
    return a.tiempoVideoMs - b.tiempoVideoMs || compararIds(a.id, b.id);
  });
}

function validarDatosPartido(datos) {
  if (!datos || typeof datos !== "object" || Array.isArray(datos)) return null;

  const propiedades = Object.keys(datos);
  const permitidas = ["equipoLocal", "equipoVisitante", "fecha", "ubicacion", "marcador"];
  if (propiedades.some((propiedad) => !permitidas.includes(propiedad))) return null;
  if (typeof datos.equipoLocal !== "string" || typeof datos.equipoVisitante !== "string") return null;

  const equipoLocal = datos.equipoLocal.trim();
  const equipoVisitante = datos.equipoVisitante.trim();
  if (!equipoLocal || [...equipoLocal].length > 100
    || !equipoVisitante || [...equipoVisitante].length > 100
    || !validarFechaPartido(datos.fecha)) return null;

  let ubicacion;
  if (Object.hasOwn(datos, "ubicacion")) {
    if (typeof datos.ubicacion !== "string") return null;
    ubicacion = datos.ubicacion.trim();
    if ([...ubicacion].length > 150) return null;
    if (!ubicacion) ubicacion = undefined;
  }

  let marcador;
  if (Object.hasOwn(datos, "marcador")) {
    if (!datos.marcador || typeof datos.marcador !== "object" || Array.isArray(datos.marcador)) return null;
    const camposMarcador = Object.keys(datos.marcador);
    if (camposMarcador.length !== 2
      || !camposMarcador.includes("local")
      || !camposMarcador.includes("visitante")) return null;

    const { local, visitante } = datos.marcador;
    if (!Number.isSafeInteger(local) || local < 0
      || !Number.isSafeInteger(visitante) || visitante < 0) return null;
    marcador = { local, visitante };
  }

  return { equipoLocal, equipoVisitante, fecha: datos.fecha, ubicacion, marcador };
}

function validarDatosPerfil(datos) {
  if (!datos || typeof datos !== "object" || Array.isArray(datos)) return null;

  const propiedades = Object.keys(datos);
  if (!propiedades.includes("nombre") || !propiedades.includes("correo")
    || propiedades.some((propiedad) => !["nombre", "correo", "contrasenaActual"].includes(propiedad))) {
    return null;
  }

  if (typeof datos.nombre !== "string" || typeof datos.correo !== "string") return null;
  const nombre = datos.nombre.trim();
  const correo = normalizarCorreo(datos.correo);
  if (!nombre || [...nombre].length > 100 || !esCorreoValido(correo)) return null;

  if (Object.hasOwn(datos, "contrasenaActual")
    && (typeof datos.contrasenaActual !== "string" || !datos.contrasenaActual
      || [...datos.contrasenaActual].length > 128 || /[\uD800-\uDFFF]/u.test(datos.contrasenaActual))) {
    return null;
  }

  return { nombre, correo, tieneContrasena: Object.hasOwn(datos, "contrasenaActual"), contrasenaActual: datos.contrasenaActual };
}

function validarDatosActualizacionUsuario(datos) {
  if (!datos || typeof datos !== "object" || Array.isArray(datos)) return null;
  const campos = Object.keys(datos);
  if (campos.length !== 2 || !campos.includes("nombre") || !campos.includes("correo")
    || typeof datos.nombre !== "string" || typeof datos.correo !== "string") return null;

  const nombre = datos.nombre.trim();
  const correo = normalizarCorreo(datos.correo);
  if (!nombre || [...nombre].length > 100 || !esCorreoValido(correo)) return null;
  return { nombre, correo };
}

function validarDatosCambioContrasena(datos) {
  if (!datos || typeof datos !== "object" || Array.isArray(datos)) return null;

  const propiedades = Object.keys(datos);
  if (propiedades.length !== 2
    || !propiedades.includes("contrasenaActual")
    || !propiedades.includes("nuevaContrasena")) return null;

  const { contrasenaActual, nuevaContrasena } = datos;
  if (typeof contrasenaActual !== "string" || !contrasenaActual
    || [...contrasenaActual].length > 128 || /[\uD800-\uDFFF]/u.test(contrasenaActual)
    || typeof nuevaContrasena !== "string") return null;

  const validacion = validarRegistro({
    nombre: "Usuario",
    correo: "usuario@example.com",
    contrasena: nuevaContrasena,
  });
  if (validacion.errores.contrasena) return null;

  return { contrasenaActual, nuevaContrasena };
}

function errorPerfil(respuesta, estado, codigo, mensaje, cabeceras = {}) {
  return respuesta.set(cabeceras).status(estado).json({ codigo, mensaje });
}

function tieneDatosEnLectura(peticion) {
  return Object.keys(peticion.query ?? {}).length > 0
    || Number(peticion.get("Content-Length") ?? 0) > 0
    || peticion.get("Transfer-Encoding") !== undefined
    || peticion.body !== undefined;
}

function serializarUsuarioPublico({ _id, nombre, correo, rol }) {
  return { id: _id.toString(), nombre, correo, rol };
}

function crearRutasUsuarios(autenticacion) {
  const rutas = express.Router();
  const consultaListado = (peticion) => peticion.path === "/";
  const mensajeDetalleError = "No se pudo consultar el detalle del usuario. Inténtalo de nuevo.";
  const mensajeCreacionError = "No se pudo confirmar la creación del usuario. El resultado podría ser incierto; consulta el listado antes de volver a intentarlo.";

  rutas.post("/",
    (_peticion, respuesta, siguiente) => {
      respuesta.set("Cache-Control", "no-store");
      siguiente();
    },
    validarOrigenEscritura(autenticacion.configuracion),
    crearMiddlewareSesion(autenticacion),
    (_peticion, respuesta, siguiente) => {
      if (respuesta.locals.usuario.rol !== "ADMIN") {
        return respuesta.status(403).json({ mensaje: "No tienes permiso para crear usuarios." });
      }
      return siguiente();
    },
    crearMiddlewareCsrf(autenticacion),
    (peticion, respuesta, siguiente) => {
      leerJson(peticion, respuesta, (error) => {
        if (error?.status >= 400 && error.status < 500) {
          return respuesta.status(400).json({ mensaje: "Envía un cuerpo JSON válido para crear el usuario." });
        }
        return siguiente(error);
      });
    },
    (peticion, respuesta, siguiente) => {
      const datos = peticion.body;
      const campos = ["nombre", "correo", "contrasena"];
      if (Object.keys(peticion.query ?? {}).length > 0
        || !datos || typeof datos !== "object" || Array.isArray(datos)
        || Object.keys(datos).length !== campos.length
        || campos.some((campo) => !Object.hasOwn(datos, campo))) {
        return respuesta.status(400).json({ mensaje: "Envía únicamente nombre, correo y contraseña, sin parámetros adicionales." });
      }
      return siguiente();
    },
    crearRegistro({ crearUsuario: (datos) => autenticacion.usuarios.crearUsuario(datos) }),
  );

  // Comprueba la sesión y el rol antes de que Express decodifique el identificador.
  rutas.get(["/", /^\/[^/]+\/?$/],
    (_peticion, respuesta, siguiente) => {
      respuesta.set("Cache-Control", "no-store");
      siguiente();
    },
    crearMiddlewareSesion(autenticacion),
    (peticion, respuesta, siguiente) => {
      if (respuesta.locals.usuario.rol !== "ADMIN") {
        const mensaje = consultaListado(peticion)
          ? "No tienes permiso para consultar el listado de usuarios."
          : "No tienes permiso para consultar el detalle del usuario.";
        return respuesta.status(403).json({ mensaje });
      }
      if (tieneDatosEnLectura(peticion)) {
        return respuesta.status(400).json({ mensaje: "La consulta no admite parámetros ni cuerpo." });
      }
      return siguiente();
    },
  );

  rutas.get("/", async (_peticion, respuesta) => {
    const documentos = await autenticacion.usuarios.listarUsuarios();
    return respuesta.status(200).json({ usuarios: documentos.map(serializarUsuarioPublico) });
  });

  rutas.get("/:idUsuario", async (peticion, respuesta) => {
    const { idUsuario } = peticion.params;
    if (idUsuario.length !== 24 || !/^[a-f0-9]+$/i.test(idUsuario)) {
      return respuesta.status(400).json({ mensaje: "El identificador del usuario no es válido." });
    }

    const usuario = await autenticacion.usuarios.buscarUsuarioPublicoPorId(idUsuario);
    if (!usuario) {
      return respuesta.status(404).json({ mensaje: "No se encontró el usuario solicitado." });
    }
    return respuesta.status(200).json(serializarUsuarioPublico(usuario));
  });

  rutas.put("/:idUsuario",
    (_peticion, respuesta, siguiente) => {
      respuesta.set("Cache-Control", "no-store");
      siguiente();
    },
    validarOrigenEscritura(autenticacion.configuracion),
    crearMiddlewareSesion(autenticacion),
    (peticion, respuesta, siguiente) => {
      if (respuesta.locals.usuario.rol !== "ADMIN") {
        return respuesta.status(403).json({ mensaje: "No tienes permiso para modificar usuarios." });
      }
      if (Object.keys(peticion.query ?? {}).length > 0) {
        return respuesta.status(400).json({ mensaje: "La modificación no admite parámetros de consulta." });
      }
      return siguiente();
    },
    crearMiddlewareCsrf(autenticacion),
    (peticion, respuesta, siguiente) => {
      leerJson(peticion, respuesta, (error) => {
        if (error?.status >= 400 && error.status < 500) {
          return respuesta.status(400).json({ mensaje: "Envía un cuerpo JSON válido para modificar el usuario." });
        }
        return siguiente(error);
      });
    },
    async (peticion, respuesta) => {
      const { idUsuario } = peticion.params;
      if (idUsuario.length !== 24 || !/^[a-f0-9]+$/i.test(idUsuario)) {
        return respuesta.status(400).json({ mensaje: "El identificador del usuario no es válido." });
      }
      if (idUsuario.toLowerCase() === respuesta.locals.idUsuario.toString().toLowerCase()) {
        return respuesta.status(403).json({ mensaje: "La modificación administrativa solo está disponible para otras cuentas." });
      }
      const datos = validarDatosActualizacionUsuario(peticion.body);
      if (!datos) {
        return respuesta.status(400).json({ mensaje: "Envía únicamente un nombre y un correo válidos." });
      }

      try {
        const anterior = await autenticacion.usuarios.buscarUsuarioPublicoPorId(idUsuario);
        if (!anterior) {
          return respuesta.status(404).json({ mensaje: "No se encontró el usuario solicitado." });
        }
        if (datos.correo !== anterior.correo && !autenticacion.configuracion.desarrolloLocal) {
          return respuesta.status(503).json({
            codigo: "VERIFICACION_CORREO_NO_DISPONIBLE",
            mensaje: "No se puede cambiar el correo en producción hasta disponer del envío de verificación. No se modificó el usuario.",
          });
        }

        const actualizado = await autenticacion.usuarios.actualizarUsuarioCondicionalmente({
          idUsuario,
          nombreAnterior: anterior.nombre,
          correoAnterior: anterior.correo,
          nombre: datos.nombre,
          correo: datos.correo,
        });
        if (!actualizado) {
          const existe = await autenticacion.usuarios.buscarUsuarioPublicoPorId(idUsuario);
          if (!existe) {
            return respuesta.status(404).json({ mensaje: "No se encontró el usuario solicitado." });
          }
          return respuesta.status(409).json({ mensaje: "El usuario cambió mientras se editaba. Vuelve a consultar sus datos." });
        }
        return respuesta.status(200).json(serializarUsuarioPublico(actualizado));
      } catch (error) {
        if (error instanceof CorreoDuplicadoError) {
          return respuesta.status(409).json({ mensaje: "No se pudo guardar ese correo. Revisa la dirección o utiliza otra." });
        }
        return respuesta.status(500).json({ mensaje: "No se pudo confirmar la modificación del usuario. Consulta sus datos antes de volver a intentarlo." });
      }
    },
  );

  rutas.delete("/:idUsuario",
    (_peticion, respuesta, siguiente) => {
      respuesta.set("Cache-Control", "no-store");
      siguiente();
    },
    validarOrigenEscritura(autenticacion.configuracion),
    crearMiddlewareSesion(autenticacion),
    (peticion, respuesta, siguiente) => {
      if (respuesta.locals.usuario.rol !== "ADMIN") {
        return respuesta.status(403).json({
          codigo: "ROL_INSUFICIENTE",
          mensaje: "No tienes permiso para eliminar usuarios.",
        });
      }
      if (Object.keys(peticion.query ?? {}).length > 0 || tieneDatosEnLectura(peticion)) {
        return respuesta.status(400).json({
          mensaje: "La eliminación no admite cuerpo ni parámetros de consulta.",
        });
      }
      return siguiente();
    },
    crearMiddlewareCsrf(autenticacion),
    async (peticion, respuesta) => {
      const { idUsuario } = peticion.params;
      if (idUsuario.length !== 24 || !/^[a-f0-9]+$/i.test(idUsuario)) {
        return respuesta.status(400).json({ mensaje: "El identificador del usuario no es válido." });
      }
      if (idUsuario.toLowerCase() === respuesta.locals.idUsuario.toString().toLowerCase()) {
        return respuesta.status(403).json({
          codigo: "AUTO_BORRADO_NO_PERMITIDO",
          mensaje: "No puedes eliminar la cuenta con la que has iniciado sesión.",
        });
      }

      try {
        const resultado = await autenticacion.usuarios.eliminarUsuarioAdministrativamente({
          idUsuario,
          idAdministrador: respuesta.locals.idUsuario,
          idSesionAdministrador: respuesta.locals.idSesion,
        });
        if (resultado.tipo === "eliminado") return respuesta.status(204).end();
        if (resultado.tipo === "noEncontrado") {
          return respuesta.status(404).json({ mensaje: "No se encontró el usuario solicitado." });
        }
        if (resultado.tipo === "sesionNoValida") {
          return respuesta.status(401).json({
            codigo: "SESION_INVALIDA",
            mensaje: "La sesión no es válida o ha caducado.",
          });
        }
        if (resultado.tipo === "partidosAsociados") {
          return respuesta.status(409).json({
            codigo: "PARTIDOS_ASOCIADOS",
            mensaje: "No se puede eliminar la cuenta porque tiene partidos asociados.",
          });
        }
        if (resultado.tipo === "ultimoAdministrador") {
          return respuesta.status(409).json({
            codigo: "ULTIMO_ADMINISTRADOR",
            mensaje: "No se puede eliminar la cuenta del último administrador.",
          });
        }
        return respuesta.status(500).json({
          codigo: "ERROR_INTERNO",
          mensaje: "No se pudo confirmar la eliminación del usuario. El resultado podría ser incierto.",
        });
      } catch (error) {
        if (error?.hasErrorLabel?.("TransientTransactionError")
          && !error?.hasErrorLabel?.("UnknownTransactionCommitResult")) {
          return respuesta.status(409).json({
            codigo: "CONFLICTO_TRANSACCION",
            mensaje: "La cuenta cambió durante la eliminación. Vuelve a consultar sus datos.",
          });
        }
        return respuesta.status(500).json({
          codigo: "ERROR_INTERNO",
          mensaje: "No se pudo confirmar la eliminación del usuario. El resultado podría ser incierto.",
        });
      }
    },
  );

  rutas.use((error, peticion, respuesta, siguiente) => {
    if (respuesta.headersSent) return siguiente(error);
    if (peticion.method === "POST") {
      return respuesta.status(500).json({ mensaje: mensajeCreacionError });
    }
    if (peticion.method === "PUT") {
      return respuesta.status(500).json({ mensaje: "No se pudo confirmar la modificación del usuario. Consulta sus datos antes de volver a intentarlo." });
    }
    if (peticion.method === "DELETE") {
      if (error instanceof URIError && error.status === 400) {
        return respuesta.status(400).json({ mensaje: "El identificador del usuario no es válido." });
      }
      return respuesta.status(500).json({
        codigo: "ERROR_INTERNO",
        mensaje: "No se pudo confirmar la eliminación del usuario. El resultado podría ser incierto.",
      });
    }
    if (error instanceof URIError && error.status === 400) {
      return respuesta.status(400).json({ mensaje: "El identificador del usuario no es válido." });
    }
    const mensaje = consultaListado(peticion)
      ? "No se pudo consultar el listado de usuarios. Inténtalo de nuevo."
      : mensajeDetalleError;
    return respuesta.status(500).json({ mensaje });
  });

  return rutas;
}

export function crearApp({ crearUsuario, autenticacion, partidos }) {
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

    app.use("/api/v1/usuarios",
      (_peticion, respuesta, siguiente) => {
        respuesta.set("Cache-Control", "no-store");
        siguiente();
      },
      crearRutasUsuarios(autenticacion),
    );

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

    const exigirSesion = crearMiddlewareSesion(autenticacion, { incluirCodigoError: true });
    const exigirOrigen = validarOrigenEscritura(autenticacion.configuracion);
    const exigirCsrf = crearMiddlewareCsrf(autenticacion);
    const limitadorReautenticacion = crearLimitadorReautenticacion();

    if (partidos) {
      app.get(
        "/api/v1/partidos",
        (_peticion, respuesta, siguiente) => {
          respuesta.set("Cache-Control", "no-store");
          siguiente();
        },
        exigirSesion,
        async (peticion, respuesta) => {
          const tieneCuerpo = Number(peticion.get("Content-Length") ?? 0) > 0
            || peticion.get("Transfer-Encoding") !== undefined
            || peticion.body !== undefined;
          if (Object.keys(peticion.query ?? {}).length > 0 || tieneCuerpo) {
            return respuesta.status(400).json({ mensaje: "La consulta no admite parámetros ni cuerpo." });
          }

          try {
            const documentos = await partidos.listarPartidos(respuesta.locals.idUsuario);
            return respuesta.status(200).json({
              partidos: documentos.map((partido) => ({
                id: partido._id.toString(),
                equipoLocal: partido.equipoLocal,
                equipoVisitante: partido.equipoVisitante,
                fecha: partido.fecha,
                ...(partido.ubicacion !== undefined ? { ubicacion: partido.ubicacion } : {}),
                ...(partido.marcador !== undefined ? {
                  marcador: {
                    local: partido.marcador.local,
                    visitante: partido.marcador.visitante,
                  },
                } : {}),
              })),
            });
          } catch {
            return respuesta.status(500).json({ mensaje: "No se pudo consultar el listado de partidos. Inténtalo de nuevo." });
          }
        },
      );

      app.get(
        "/api/v1/partidos/:idPartido/analisis-visualizacion",
        (_peticion, respuesta, siguiente) => {
          respuesta.set("Cache-Control", "no-store");
          siguiente();
        },
        exigirSesion,
        async (peticion, respuesta) => {
          const tieneCuerpo = Number(peticion.get("Content-Length") ?? 0) > 0
            || peticion.get("Transfer-Encoding") !== undefined
            || peticion.body !== undefined;
          if (Object.keys(peticion.query ?? {}).length > 0 || tieneCuerpo) {
            return respuesta.status(400).json({ mensaje: "La consulta no admite parametros ni cuerpo." });
          }

          const { idPartido } = peticion.params;
          if (!/^[a-f\d]{24}$/i.test(idPartido)) {
            return respuesta.status(400).json({ mensaje: "El identificador del partido no es valido." });
          }

          try {
            const idUsuario = respuesta.locals.idUsuario;
            const partido = await partidos.buscarPartidoPorIdYUsuario(idPartido, idUsuario);
            if (!partido) {
              return respuesta.status(404).json({ mensaje: "No se encontro el partido solicitado." });
            }

            const analisis = await partidos.buscarRevisionParaVisualizacion(idPartido, idUsuario);
            const base = {
              partidoId: partido._id.toString(),
              equipoLocal: partido.equipoLocal,
              equipoVisitante: partido.equipoVisitante,
            };
            if (!analisis) {
              return respuesta.status(200).json({
                ...base,
                estado: "sin_resultados",
                estadisticas: null,
                localizaciones: { estado: "sin_resultados", lanzamientos: null },
              });
            }

            if (analisis.estado !== "completo"
              || !Number.isSafeInteger(analisis.revision) || analisis.revision < 1
              || ![1, 2, 3].includes(analisis.schemaVersion)
              || !estadisticasPublicadasValidas(analisis.estadisticas)
              || (analisis.schemaVersion === 1 && analisis.lanzamientos !== undefined)
              || (analisis.schemaVersion === 2 && (!lanzamientosPublicadosValidos(analisis.lanzamientos)
                || !conteosLanzamientosCoinciden(analisis.estadisticas, analisis.lanzamientos)))
              || (analisis.schemaVersion === 3 && (!eventosCronologiaPublicadosValidos(analisis.eventos, analisis.estadisticas)
                || analisis.lanzamientos !== undefined))) {
              throw new Error("El documento de analisis publicado no es valido.");
            }

            const lanzamientos = analisis.schemaVersion === 2
              ? analisis.lanzamientos
              : analisis.schemaVersion === 3
                ? analisis.eventos.filter((evento) => evento.tipo === "lanzamiento").map((evento) => ({
                  id: evento.id,
                  equipo: evento.equipo,
                  periodo: evento.periodo,
                  resultado: evento.resultado,
                  estadoPosicion: evento.estadoPosicion,
                  posicion: evento.posicion,
                }))
                : null;
            const analisisLocalizaciones = analisis.schemaVersion === 3
              ? { schemaVersion: 3, lanzamientos }
              : analisis;
            return respuesta.status(200).json({
              ...base,
              estado: "completo",
              revision: analisis.revision,
              estadisticas: analisis.estadisticas,
              localizaciones: {
                estado: analisis.schemaVersion === 3
                  ? lanzamientos.length === 0
                    ? "sin_lanzamientos"
                    : lanzamientos.every((evento) => evento.estadoPosicion === "desconocida")
                      ? "sin_coordenadas"
                      : "completo"
                  : estadoLocalizaciones(analisisLocalizaciones),
                lanzamientos,
                sistemaCoordenadas: {
                  unidad: "m",
                  origen: "esquina_gol_A_banda_A",
                  ejeX: "gol_A_a_gol_B",
                  ejeY: "banda_A_a_banda_opuesta",
                  limites: { x: [0, 40], y: [0, 20] },
                },
              },
            });
          } catch {
            return respuesta.status(500).json({ mensaje: "No se pudo consultar el analisis del partido. Intentalo de nuevo." });
          }
        },
        (error, _peticion, respuesta, siguiente) => {
          if (respuesta.headersSent) return siguiente(error);
          respuesta.set("Cache-Control", "no-store");
          return respuesta.status(500).json({ mensaje: "No se pudo consultar el analisis del partido. Intentalo de nuevo." });
        },
      );

      app.get(
        "/api/v1/partidos/:idPartido/cronologia",
        (_peticion, respuesta, siguiente) => {
          respuesta.set("Cache-Control", "no-store");
          siguiente();
        },
        exigirSesion,
        async (peticion, respuesta) => {
          const tieneCuerpo = Number(peticion.get("Content-Length") ?? 0) > 0
            || peticion.get("Transfer-Encoding") !== undefined
            || peticion.body !== undefined;
          if (Object.keys(peticion.query ?? {}).length > 0 || tieneCuerpo) {
            return respuesta.status(400).json({ mensaje: "La consulta no admite parametros ni cuerpo." });
          }
          const { idPartido } = peticion.params;
          if (!/^[a-f\d]{24}$/i.test(idPartido)) {
            return respuesta.status(400).json({ mensaje: "El identificador del partido no es valido." });
          }

          try {
            const idUsuario = respuesta.locals.idUsuario;
            const partido = await partidos.buscarPartidoPorIdYUsuario(idPartido, idUsuario);
            if (!partido) return respuesta.status(404).json({ mensaje: "No se encontro el partido solicitado." });
            const base = {
              partidoId: partido._id.toString(),
              equipoLocal: partido.equipoLocal,
              equipoVisitante: partido.equipoVisitante,
            };
            const analisis = await partidos.buscarRevisionParaCronologia(idPartido, idUsuario);
            if (!analisis) {
              return respuesta.status(200).json({
                ...base,
                estado: "sin_resultados",
                estadisticas: null,
                cronologia: { estado: "sin_resultados", eventos: null },
              });
            }
            if (analisis.estado !== "completo" || !Number.isSafeInteger(analisis.revision) || analisis.revision < 1
              || ![1, 2, 3].includes(analisis.schemaVersion) || !estadisticasPublicadasValidas(analisis.estadisticas)) {
              throw new Error("El documento de analisis publicado no es valido.");
            }

            let eventos;
            let estadoCronologia;
            if (analisis.schemaVersion === 1) {
              if (analisis.lanzamientos !== undefined || analisis.eventos !== undefined) throw new Error("Revision antigua invalida.");
              eventos = null;
              estadoCronologia = "sin_eventos_individuales";
            } else if (analisis.schemaVersion === 2) {
              if (!lanzamientosPublicadosValidos(analisis.lanzamientos)
                || !conteosLanzamientosCoinciden(analisis.estadisticas, analisis.lanzamientos)
                || analisis.eventos !== undefined) throw new Error("Revision antigua invalida.");
              eventos = ordenarEventosCronologia(analisis.lanzamientos.map((lanzamiento) => ({
                ...lanzamiento,
                tipo: "lanzamiento",
                tiempoVideoMs: null,
                tiempoPartidoMs: null,
              })));
              estadoCronologia = eventos.length === 0 ? "sin_eventos" : "sin_referencias_temporales";
            } else {
              if (analisis.lanzamientos !== undefined || !eventosCronologiaPublicadosValidos(analisis.eventos, analisis.estadisticas)) {
                throw new Error("Revision schema 3 invalida.");
              }
              eventos = ordenarEventosCronologia(analisis.eventos);
              estadoCronologia = eventos.length === 0
                ? "sin_eventos"
                : eventos.some((evento) => evento.tiempoVideoMs !== null)
                  ? "disponible"
                  : "sin_referencias_temporales";
            }

            return respuesta.status(200).json({
              ...base,
              estado: "completo",
              revision: analisis.revision,
              schemaVersion: analisis.schemaVersion,
              estadisticas: analisis.estadisticas,
              cronologia: { estado: estadoCronologia, eventos },
            });
          } catch {
            return respuesta.status(500).json({ mensaje: "No se pudo consultar la cronologia del partido. Intentalo de nuevo." });
          }
        },
        (error, _peticion, respuesta, siguiente) => {
          if (respuesta.headersSent) return siguiente(error);
          respuesta.set("Cache-Control", "no-store");
          return respuesta.status(500).json({ mensaje: "No se pudo consultar la cronologia del partido. Intentalo de nuevo." });
        },
      );

      app.get(
        "/api/v1/partidos/:idPartido/estadisticas",
        (_peticion, respuesta, siguiente) => {
          respuesta.set("Cache-Control", "no-store");
          siguiente();
        },
        exigirSesion,
        async (peticion, respuesta) => {
          const tieneCuerpo = Number(peticion.get("Content-Length") ?? 0) > 0
            || peticion.get("Transfer-Encoding") !== undefined
            || peticion.body !== undefined;
          if (Object.keys(peticion.query ?? {}).length > 0 || tieneCuerpo) {
            return respuesta.status(400).json({ mensaje: "La consulta no admite parametros ni cuerpo." });
          }

          const { idPartido } = peticion.params;
          if (!/^[a-f\d]{24}$/i.test(idPartido)) {
            return respuesta.status(400).json({ mensaje: "El identificador del partido no es valido." });
          }

          try {
            const idUsuario = respuesta.locals.idUsuario;
            const partido = await partidos.buscarPartidoPorIdYUsuario(idPartido, idUsuario);
            if (!partido) {
              return respuesta.status(404).json({ mensaje: "No se encontro el partido solicitado." });
            }

            const analisis = await partidos.buscarAnalisisPublicadoMasReciente(idPartido, idUsuario);
            if (!analisis) {
              return respuesta.status(200).json({
                partidoId: partido._id.toString(),
                equipoLocal: partido.equipoLocal,
                equipoVisitante: partido.equipoVisitante,
                estado: "sin_resultados",
                estadisticas: null,
              });
            }

            if (analisis.estado !== "completo"
              || !Number.isSafeInteger(analisis.revision) || analisis.revision < 1
              || !estadisticasPublicadasValidas(analisis.estadisticas)) {
              throw new Error("El documento de analisis publicado no es valido.");
            }

            return respuesta.status(200).json({
              partidoId: partido._id.toString(),
              equipoLocal: partido.equipoLocal,
              equipoVisitante: partido.equipoVisitante,
              estado: "completo",
              revision: analisis.revision,
              estadisticas: analisis.estadisticas,
            });
          } catch {
            return respuesta.status(500).json({ mensaje: "No se pudieron consultar las estadisticas del partido. Intentalo de nuevo." });
          }
        },
        (error, _peticion, respuesta, siguiente) => {
          if (respuesta.headersSent) return siguiente(error);
          respuesta.set("Cache-Control", "no-store");
          return respuesta.status(500).json({ mensaje: "No se pudieron consultar las estadisticas del partido. Intentalo de nuevo." });
        },
      );

      app.get(
        "/api/v1/partidos/:idPartido",
        (_peticion, respuesta, siguiente) => {
          respuesta.set("Cache-Control", "no-store");
          siguiente();
        },
        exigirSesion,
        async (peticion, respuesta) => {
          const tieneCuerpo = Number(peticion.get("Content-Length") ?? 0) > 0
            || peticion.get("Transfer-Encoding") !== undefined
            || peticion.body !== undefined;
          if (Object.keys(peticion.query ?? {}).length > 0 || tieneCuerpo) {
            return respuesta.status(400).json({ mensaje: "La consulta no admite parámetros ni cuerpo." });
          }

          const { idPartido } = peticion.params;
          if (!/^[a-f\d]{24}$/i.test(idPartido)) {
            return respuesta.status(400).json({ mensaje: "El identificador del partido no es válido." });
          }

          try {
            const partido = await partidos.buscarPartidoPorIdYUsuario(idPartido, respuesta.locals.idUsuario);
            if (!partido) {
              return respuesta.status(404).json({ mensaje: "No se encontró el partido solicitado." });
            }

            return respuesta.status(200).json({
              id: partido._id.toString(),
              equipoLocal: partido.equipoLocal,
              equipoVisitante: partido.equipoVisitante,
              fecha: partido.fecha,
              ...(partido.ubicacion !== undefined ? { ubicacion: partido.ubicacion } : {}),
              ...(partido.marcador !== undefined ? {
                marcador: {
                  local: partido.marcador.local,
                  visitante: partido.marcador.visitante,
                },
              } : {}),
            });
          } catch {
            return respuesta.status(500).json({ mensaje: "No se pudo consultar el detalle del partido. Inténtalo de nuevo." });
          }
        },
        (error, _peticion, respuesta, siguiente) => {
          if (respuesta.headersSent) return siguiente(error);
          respuesta.set("Cache-Control", "no-store");
          return respuesta.status(500).json({ mensaje: "No se pudo consultar el detalle del partido. Inténtalo de nuevo." });
        },
      );

      app.delete(
        "/api/v1/partidos/:idPartido",
        (_peticion, respuesta, siguiente) => {
          respuesta.set("Cache-Control", "no-store");
          siguiente();
        },
        exigirOrigen,
        exigirSesion,
        exigirCsrf,
        (peticion, respuesta, siguiente) => {
          leerJson(peticion, respuesta, (error) => {
            if (error?.status >= 400 && error.status < 500) {
              return respuesta.status(400).json({ mensaje: "La petición de eliminación no admite un cuerpo." });
            }
            if (error) {
              return respuesta.status(500).json({ mensaje: "No se pudo eliminar el partido. Inténtalo de nuevo." });
            }
            return siguiente();
          });
        },
        async (peticion, respuesta) => {
          const tieneCuerpo = Number(peticion.get("Content-Length") ?? 0) > 0
            || peticion.get("Transfer-Encoding") !== undefined
            || peticion.body !== undefined;
          if (Object.keys(peticion.query ?? {}).length > 0 || tieneCuerpo) {
            return respuesta.status(400).json({ mensaje: "La petición de eliminación no admite parámetros ni cuerpo." });
          }

          const { idPartido } = peticion.params;
          if (!/^[a-f\d]{24}$/i.test(idPartido)) {
            return respuesta.status(400).json({ mensaje: "El identificador del partido no es válido." });
          }

          try {
            const resultado = await partidos.eliminarPartidoPorIdYUsuario(
              idPartido,
              respuesta.locals.idUsuario,
            );
            if (resultado.deletedCount === 0) {
              return respuesta.status(404).json({ mensaje: "No se encontró el partido solicitado." });
            }
            if (resultado.deletedCount !== 1) {
              throw new Error("No se pudo confirmar la eliminación del partido.");
            }

            return respuesta.status(204).end();
          } catch {
            return respuesta.status(500).json({ mensaje: "No se pudo eliminar el partido. Inténtalo de nuevo." });
          }
        },
      );

      app.put(
        "/api/v1/partidos/:idPartido",
        (_peticion, respuesta, siguiente) => {
          respuesta.set("Cache-Control", "no-store");
          siguiente();
        },
        exigirOrigen,
        exigirSesion,
        exigirCsrf,
        leerDatosActualizacionPartido,
        async (peticion, respuesta) => {
          const tieneCuerpo = Number(peticion.get("Content-Length") ?? 0) > 0
            || peticion.get("Transfer-Encoding") !== undefined
            || peticion.body !== undefined;
          if (Object.keys(peticion.query ?? {}).length > 0 || !tieneCuerpo) {
            return respuesta.status(400).json({ mensaje: "Envía los campos editables del partido sin parámetros adicionales." });
          }

          const { idPartido } = peticion.params;
          if (!/^[a-f\d]{24}$/i.test(idPartido)) {
            return respuesta.status(400).json({ mensaje: "El identificador del partido no es válido." });
          }

          const datos = validarDatosPartido(peticion.body);
          if (!datos) {
            return respuesta.status(400).json({ mensaje: "Revisa los datos del partido." });
          }

          try {
            const partido = await partidos.actualizarPartidoPorIdYUsuario(
              idPartido,
              respuesta.locals.idUsuario,
              datos,
            );
            if (!partido) {
              return respuesta.status(404).json({ mensaje: "No se encontró el partido solicitado." });
            }

            return respuesta.status(200).json({
              id: partido._id.toString(),
              equipoLocal: partido.equipoLocal,
              equipoVisitante: partido.equipoVisitante,
              fecha: partido.fecha,
              ...(partido.ubicacion !== undefined ? { ubicacion: partido.ubicacion } : {}),
              ...(partido.marcador !== undefined ? {
                marcador: {
                  local: partido.marcador.local,
                  visitante: partido.marcador.visitante,
                },
              } : {}),
            });
          } catch {
            return respuesta.status(500).json({ mensaje: "No se pudo actualizar el partido. Inténtalo de nuevo." });
          }
        },
      );
    }

    app.use("/api/v1/partidos", (error, peticion, respuesta, siguiente) => {
      if (peticion.method !== "GET") return siguiente(error);
      if (respuesta.headersSent) return siguiente(error);
      respuesta.set("Cache-Control", "no-store");
      return respuesta.status(500).json({ mensaje: "No se pudo consultar el listado de partidos. Inténtalo de nuevo." });
    });

    app.put(
      "/api/v1/perfil",
      (_peticion, respuesta, siguiente) => {
        respuesta.set("Cache-Control", "no-store");
        siguiente();
      },
      exigirOrigen,
      exigirSesion,
      exigirCsrf,
      leerDatosPerfil,
      async (peticion, respuesta) => {
        try {
          const datos = validarDatosPerfil(peticion.body);
          if (!datos) {
            return errorPerfil(respuesta, 400, "DATOS_INVALIDOS", "Revisa el nombre y el correo electrónico.");
          }

          const perfilActual = await autenticacion.usuarios.buscarPerfilParaActualizarPorId(respuesta.locals.idUsuario);
          if (!perfilActual) {
            return errorPerfil(respuesta, 401, "SESION_INVALIDA", "La sesión no es válida o ha caducado.");
          }

          const cambiaCorreo = datos.correo !== perfilActual.correo;
          if (cambiaCorreo && !autenticacion.configuracion.desarrolloLocal) {
            return errorPerfil(
              respuesta,
              403,
              "CAMBIO_CORREO_NO_DISPONIBLE",
              "El cambio de correo no está disponible en este entorno.",
            );
          }

          if (cambiaCorreo && !datos.tieneContrasena) {
            return errorPerfil(
              respuesta,
              400,
              "CONTRASENA_REQUERIDA",
              "Introduce tu contraseña actual para cambiar el correo.",
            );
          }

          if (!cambiaCorreo && datos.tieneContrasena) {
            return errorPerfil(
              respuesta,
              400,
              "CONTRASENA_NO_ES_NECESARIA",
              "La contraseña actual solo se admite al cambiar el correo.",
            );
          }

          if (cambiaCorreo) {
            const reserva = limitadorReautenticacion.reservar(respuesta.locals.idUsuario);
            if (!reserva.permitido) {
              return errorPerfil(
                respuesta,
                429,
                "REAUTENTICACION_LIMITADA",
                "Se alcanzó el límite de intentos. Espera antes de volver a intentarlo.",
                { "Retry-After": String(reserva.reintentarEn) },
              );
            }

            let contrasenaCorrecta;
            const esperaScrypt = new AbortController();
            const cancelarEsperaSiDesconectado = () => {
              if (!respuesta.writableEnded) esperaScrypt.abort();
            };
            respuesta.once("close", cancelarEsperaSiDesconectado);
            try {
              contrasenaCorrecta = await reserva.ejecutar(
                () => verificarContrasena(datos.contrasenaActual, perfilActual.hashContrasena),
                esperaScrypt.signal,
              );
            } catch (error) {
              if (error instanceof SaturacionScryptError) {
                return errorPerfil(
                  respuesta,
                  429,
                  "CAPACIDAD_REAUTENTICACION_AGOTADA",
                  "Hay demasiadas verificaciones activas. Espera un momento e inténtalo de nuevo.",
                  { "Retry-After": "1" },
                );
              }
              if (error instanceof SolicitudReautenticacionCanceladaError) return;
              throw error;
            } finally {
              respuesta.removeListener("close", cancelarEsperaSiDesconectado);
              reserva.finalizar(contrasenaCorrecta);
            }
            if (!contrasenaCorrecta) {
              return errorPerfil(
                respuesta,
                403,
                "REAUTENTICACION_RECHAZADA",
                "No se pudo verificar la contraseña actual.",
              );
            }
          }

          let perfilGuardado;
          try {
            perfilGuardado = await autenticacion.usuarios.actualizarPerfilCondicionalmente({
              idUsuario: respuesta.locals.idUsuario,
              nombreOriginal: perfilActual.nombre,
              correoOriginal: perfilActual.correo,
              versionCredenciales: respuesta.locals.versionCredenciales,
              nombre: datos.nombre,
              correo: datos.correo,
            });
          } catch (error) {
            if (error instanceof CorreoDuplicadoError) {
              return errorPerfil(respuesta, 409, "CORREO_DUPLICADO", "No se pudo guardar ese correo electrónico.");
            }
            throw error;
          }

          if (!perfilGuardado) {
            return errorPerfil(
              respuesta,
              409,
              "PERFIL_CONFLICTO",
              "El perfil cambió mientras se guardaban los datos. Vuelve a consultarlo e inténtalo de nuevo.",
            );
          }

          return respuesta.status(200).json({ nombre: perfilGuardado.nombre, correo: perfilGuardado.correo });
        } catch {
          return errorPerfil(
            respuesta,
            500,
            "ERROR_INTERNO",
            "No se pudo actualizar el perfil. Inténtalo de nuevo.",
          );
        }
      },
    );

    app.put(
      "/api/v1/perfil/contrasena",
      (_peticion, respuesta, siguiente) => {
        respuesta.set("Cache-Control", "no-store");
        siguiente();
      },
      exigirOrigen,
      exigirSesion,
      exigirCsrf,
      leerDatosContrasena,
      async (peticion, respuesta) => {
        try {
          const datos = validarDatosCambioContrasena(peticion.body);
          if (!datos) {
            return errorPerfil(
              respuesta,
              400,
              "DATOS_INVALIDOS",
              "Revisa la contraseña actual y los requisitos de la nueva contraseña.",
            );
          }

          const cuenta = await autenticacion.usuarios.buscarPerfilParaActualizarPorId(respuesta.locals.idUsuario);
          if (!cuenta) {
            return errorPerfil(respuesta, 401, "SESION_INVALIDA", "La sesión no es válida o ha caducado.");
          }

          const versionAnterior = normalizarVersionCredenciales(cuenta);
          if (versionAnterior === null || versionAnterior !== respuesta.locals.versionCredenciales) {
            return errorPerfil(respuesta, 401, "SESION_INVALIDA", "La sesión no es válida o ha caducado.");
          }

          if (versionAnterior >= Number.MAX_SAFE_INTEGER) {
            return errorPerfil(
              respuesta,
              409,
              "CAMBIO_CONTRASENA_CONFLICTO",
              "No se pudo guardar el cambio. Vuelve a consultar la sesión.",
            );
          }

          const reserva = limitadorReautenticacion.reservar(respuesta.locals.idUsuario);
          if (!reserva.permitido) {
            return errorPerfil(
              respuesta,
              429,
              "REAUTENTICACION_LIMITADA",
              "Se alcanzó el límite de intentos. Espera antes de volver a intentarlo.",
              { "Retry-After": String(reserva.reintentarEn) },
            );
          }

          let resultadoScrypt;
          const esperaScrypt = new AbortController();
          const cancelarEsperaSiDesconectado = () => {
            if (!respuesta.writableEnded) esperaScrypt.abort();
          };
          respuesta.once("close", cancelarEsperaSiDesconectado);
          try {
            resultadoScrypt = await reserva.ejecutar(async () => {
              const correcta = await verificarContrasena(datos.contrasenaActual, cuenta.hashContrasena);
              if (!correcta) return { correcta: false };
              if (datos.contrasenaActual === datos.nuevaContrasena) return { correcta: true, igual: true };

              return {
                correcta: true,
                hashContrasenaNueva: await crearHashContrasena(datos.nuevaContrasena),
              };
            }, esperaScrypt.signal);
          } catch (error) {
            if (error instanceof SaturacionScryptError) {
              return errorPerfil(
                respuesta,
                429,
                "CAPACIDAD_REAUTENTICACION_AGOTADA",
                "Hay demasiadas verificaciones activas. Espera un momento e inténtalo de nuevo.",
                { "Retry-After": "1" },
              );
            }
            if (error instanceof SolicitudReautenticacionCanceladaError) return;
            throw error;
          } finally {
            respuesta.removeListener("close", cancelarEsperaSiDesconectado);
            reserva.finalizar(resultadoScrypt?.correcta);
          }

          if (!resultadoScrypt.correcta) {
            return errorPerfil(
              respuesta,
              403,
              "REAUTENTICACION_RECHAZADA",
              "No se pudo verificar la contraseña actual.",
            );
          }

          if (resultadoScrypt.igual) {
            return errorPerfil(
              respuesta,
              400,
              "NUEVA_CONTRASENA_IGUAL",
              "La nueva contraseña debe ser distinta de la actual.",
            );
          }

          const versionNueva = versionAnterior + 1;
          const actualizado = await autenticacion.usuarios.actualizarContrasenaCondicionalmente({
            idUsuario: respuesta.locals.idUsuario,
            hashContrasenaAnterior: cuenta.hashContrasena,
            versionCredencialesAnterior: versionAnterior,
            hashContrasenaNueva: resultadoScrypt.hashContrasenaNueva,
            versionCredencialesNueva: versionNueva,
          });

          if (!actualizado) {
            return errorPerfil(
              respuesta,
              409,
              "CAMBIO_CONTRASENA_CONFLICTO",
              "La contraseña o la sesión cambió mientras se guardaba el cambio.",
            );
          }

          return expirarCookieSesion(respuesta, autenticacion.configuracion).status(204).end();
        } catch {
          return errorPerfil(
            respuesta,
            500,
            "ERROR_INTERNO",
            "No se pudo cambiar la contraseña. El resultado puede ser incierto; inicia sesión para comprobarlo.",
          );
        }
      },
    );

    app.post(
      "/api/v1/partidos",
      (_peticion, respuesta, siguiente) => {
        respuesta.set("Cache-Control", "no-store");
        siguiente();
      },
      exigirOrigen,
      exigirSesion,
      exigirCsrf,
      leerDatosPartido,
      async (peticion, respuesta) => {
        const datos = validarDatosPartido(peticion.body);
        if (!datos) {
          return respuesta.status(400).json({ mensaje: "Revisa los datos del partido." });
        }

        try {
          const partido = await partidos.crearPartido({
            ...datos,
            idUsuario: respuesta.locals.idUsuario,
            fechaRegistro: new Date(),
          });
          if (!partido) {
            return respuesta.status(401).json({
              mensaje: "La sesión no es válida o ha caducado.",
            });
          }
          return respuesta.status(201).json({
            id: partido._id.toString(),
            equipoLocal: datos.equipoLocal,
            equipoVisitante: datos.equipoVisitante,
            fecha: datos.fecha,
            ...(datos.ubicacion !== undefined ? { ubicacion: datos.ubicacion } : {}),
            ...(datos.marcador !== undefined ? { marcador: datos.marcador } : {}),
            fechaRegistro: partido.fechaRegistro.toISOString(),
          });
        } catch {
          return respuesta.status(500).json({ mensaje: "No se pudo confirmar el registro del partido. El resultado podría ser incierto." });
        }
      },
    );

    app.use("/api/v1/perfil", (_error, _peticion, respuesta, siguiente) => {
      if (respuesta.headersSent) {
        return siguiente(_error);
      }

      respuesta.set("Cache-Control", "no-store");
      return errorPerfil(
        respuesta,
        500,
        "ERROR_INTERNO",
        "No se pudo actualizar el perfil. Inténtalo de nuevo.",
      );
    });

    app.use("/api/v1/partidos", (_error, _peticion, respuesta, siguiente) => {
      if (respuesta.headersSent) {
        return siguiente(_error);
      }

      respuesta.set("Cache-Control", "no-store");
      return respuesta.status(500).json({ mensaje: "No se pudo registrar el partido. El resultado podría ser incierto." });
    });
  }

  app.use((_error, _peticion, respuesta, siguiente) => {
    if (respuesta.headersSent) {
      return siguiente(new Error(mensajeErrorInterno));
    }

    return respuesta.status(500).json({ mensaje: mensajeErrorInterno });
  });

  return app;
}
