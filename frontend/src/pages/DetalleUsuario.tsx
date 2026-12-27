import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type ContextType } from "react";
import { ArrowLeft, Mail, Pencil, Shield, Trash2, TriangleAlert, UserRound, UserRoundX } from "lucide-react";
import { Link, Navigate, useNavigate, useParams } from "react-router";
import { CierreSesionContexto, obtenerIdSesionActual, plazoAutenticacion } from "../autenticacion";
import { esUsuarioPublico, type UsuarioPublico } from "../usuarios";
import "../GestionUsuarios.css";
import "../DetalleUsuario.css";

type SesionPrivada = NonNullable<ContextType<typeof CierreSesionContexto>>;
type EstadoConsulta =
  | { tipo: "cargando" | "noEncontrado" | "identificadorInvalido" }
  | { tipo: "cargado"; usuario: UsuarioPublico }
  | { tipo: "error"; mensaje: string };

const mensajeError = "No se pudo cargar el detalle del usuario. Inténtalo de nuevo.";

function ConsultaUsuario({ idUsuario, sesion }: { idUsuario: string; sesion: SesionPrivada }) {
  const navegar = useNavigate();
  const {
    identidad: { id: idSesion },
    estado: estadoCierre,
    version,
    registrarPreparadorCierreSesion,
    revalidarSesion,
    permitirRevalidacion,
  } = sesion;
  const [consulta, setConsulta] = useState<EstadoConsulta>({ tipo: "cargando" });
  const [intento, setIntento] = useState(0);
  const [dialogoEliminacionAbierto, setDialogoEliminacionAbierto] = useState(false);
  const [eliminando, setEliminando] = useState(false);
  const [errorEliminacion, setErrorEliminacion] = useState("");
  const [avisoBorrado, setAvisoBorrado] = useState("");
  const [requiereReconciliacion, setRequiereReconciliacion] = useState(false);
  const solicitudEliminacion = useRef<AbortController | null>(null);
  const secuenciaEliminacion = useRef(0);
  const eliminacionEnCurso = useRef(false);
  const reconciliacionBorradoPendiente = useRef(false);
  const botonEliminar = useRef<HTMLButtonElement>(null);
  const botonCancelarEliminacion = useRef<HTMLButtonElement>(null);
  const dialogoEliminacion = useRef<HTMLDivElement>(null);
  const dialogoAbiertoAnterior = useRef(false);

  useEffect(() => {
    if (estadoCierre === "enCurso") return;

    const controlador = new AbortController();
    const signal = AbortSignal.any([controlador.signal, AbortSignal.timeout(plazoAutenticacion)]);
    const retirarPreparador = registrarPreparadorCierreSesion(() => {
      controlador.abort();
      setConsulta({ tipo: "cargando" });
    });

    function comprobarSesion(mensaje: string) {
      if (!revalidarSesion(version)) {
        setConsulta({ tipo: "error", mensaje });
      }
    }

    async function consultarUsuario() {
      try {
        const respuesta = await fetch(`/api/v1/usuarios/${encodeURIComponent(idUsuario)}`, {
          credentials: "same-origin",
          cache: "no-store",
          redirect: "error",
          signal,
        });
        signal.throwIfAborted();

        if (respuesta.status === 401 || obtenerIdSesionActual() !== idSesion) {
          comprobarSesion("No se pudo confirmar tu sesión para consultar el usuario.");
          return;
        }
        if (respuesta.status === 403) {
          comprobarSesion("No se pudo autorizar la consulta del usuario.");
          return;
        }
        if (respuesta.status === 404) {
          if (reconciliacionBorradoPendiente.current) {
            reconciliacionBorradoPendiente.current = false;
            setRequiereReconciliacion(false);
            setAvisoBorrado("La cuenta ya no está disponible. No se puede confirmar qué solicitud la eliminó.");
          }
          setConsulta({ tipo: "noEncontrado" });
          return;
        }
        if (respuesta.status === 400) {
          setConsulta({ tipo: "identificadorInvalido" });
          return;
        }
        if (respuesta.status !== 200) {
          setConsulta({ tipo: "error", mensaje: mensajeError });
          return;
        }

        const usuario: unknown = await respuesta.json();
        signal.throwIfAborted();
        if (obtenerIdSesionActual() !== idSesion) {
          comprobarSesion("No se pudo confirmar tu sesión para consultar el usuario.");
          return;
        }
        if (!esUsuarioPublico(usuario) || usuario.id.toLowerCase() !== idUsuario.toLowerCase()) {
          setConsulta({ tipo: "error", mensaje: mensajeError });
          return;
        }
        if (reconciliacionBorradoPendiente.current) {
          reconciliacionBorradoPendiente.current = false;
          setRequiereReconciliacion(false);
          setAvisoBorrado("La cuenta estaba disponible al consultar. La solicitud anterior aún podría finalizar; no se reenvió automáticamente.");
        }
        setConsulta({ tipo: "cargado", usuario });
      } catch {
        if (!controlador.signal.aborted) {
          setConsulta({ tipo: "error", mensaje: mensajeError });
        }
      }
    }

    void consultarUsuario();
    return () => {
      controlador.abort();
      retirarPreparador();
    };
  }, [estadoCierre, idSesion, idUsuario, intento, registrarPreparadorCierreSesion, revalidarSesion, version]);

  useLayoutEffect(() => {
    if (dialogoEliminacionAbierto) {
      if (eliminando) dialogoEliminacion.current?.focus();
      else botonCancelarEliminacion.current?.focus();
    } else if (dialogoAbiertoAnterior.current && estadoCierre !== "enCurso") {
      botonEliminar.current?.focus();
    }
    dialogoAbiertoAnterior.current = dialogoEliminacionAbierto;
  }, [dialogoEliminacionAbierto, eliminando, estadoCierre, idUsuario]);

  useEffect(() => {
    const retirarPreparador = registrarPreparadorCierreSesion(() => {
      secuenciaEliminacion.current += 1;
      eliminacionEnCurso.current = false;
      solicitudEliminacion.current?.abort();
      solicitudEliminacion.current = null;
      setDialogoEliminacionAbierto(false);
      setEliminando(false);
      setErrorEliminacion("");
      setAvisoBorrado("");
      setRequiereReconciliacion(false);
    });
    return () => { retirarPreparador(); };
  }, [registrarPreparadorCierreSesion]);

  useEffect(() => () => {
    secuenciaEliminacion.current += 1;
    eliminacionEnCurso.current = false;
    solicitudEliminacion.current?.abort();
    solicitudEliminacion.current = null;
  }, [idUsuario]);

  const manejarTecladoDialogo = useCallback((evento: globalThis.KeyboardEvent) => {
    if (!dialogoEliminacionAbierto) return;
    if (evento.key === "Escape" && !eliminando) {
      evento.preventDefault();
      setDialogoEliminacionAbierto(false);
      return;
    }
    if (evento.key !== "Tab") return;
    const objetivos = dialogoEliminacion.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)");
    if (!objetivos?.length) {
      evento.preventDefault();
      dialogoEliminacion.current?.focus();
      return;
    }
    const primero = objetivos[0];
    const ultimo = objetivos[objetivos.length - 1];
    if (!dialogoEliminacion.current?.contains(document.activeElement)) {
      evento.preventDefault();
      (evento.shiftKey ? ultimo : primero).focus();
    } else if (evento.shiftKey && document.activeElement === primero) {
      evento.preventDefault();
      ultimo.focus();
    } else if (!evento.shiftKey && document.activeElement === ultimo) {
      evento.preventDefault();
      primero.focus();
    }
  }, [dialogoEliminacionAbierto, eliminando]);

  useEffect(() => {
    if (!dialogoEliminacionAbierto) return;
    document.addEventListener("keydown", manejarTecladoDialogo, true);
    return () => document.removeEventListener("keydown", manejarTecladoDialogo, true);
  }, [dialogoEliminacionAbierto, manejarTecladoDialogo]);

  function cancelarDialogoEliminacion() {
    if (!eliminando) setDialogoEliminacionAbierto(false);
  }

  async function confirmarEliminacion() {
    if (eliminacionEnCurso.current || consulta.tipo !== "cargado"
      || requiereReconciliacion
      || consulta.usuario.id.toLowerCase() === idSesion.toLowerCase()
      || estadoCierre === "enCurso" || obtenerIdSesionActual() !== idSesion) return;

    const controlador = new AbortController();
    const signal = AbortSignal.any([controlador.signal, AbortSignal.timeout(plazoAutenticacion)]);
    const numeroSolicitud = ++secuenciaEliminacion.current;
    const identidad = idSesion;
    const clave = `${identidad}/${version}/${idUsuario.toLowerCase()}`;
    let deleteEnviado = false;
    const vigente = () => numeroSolicitud === secuenciaEliminacion.current
      && obtenerIdSesionActual() === identidad
      && !controlador.signal.aborted
      && clave === `${idSesion}/${version}/${idUsuario.toLowerCase()}`;

    eliminacionEnCurso.current = true;
    solicitudEliminacion.current = controlador;
    setEliminando(true);
    setErrorEliminacion("");
    setAvisoBorrado("");
    setRequiereReconciliacion(false);

    try {
      const csrf = await fetch("/api/v1/auth/csrf", {
        credentials: "same-origin",
        cache: "no-store",
        redirect: "error",
        signal,
      });
      signal.throwIfAborted();
      if (!vigente()) return;
      const datosCsrf: unknown = await csrf.json().catch(() => null);
      const token = datosCsrf && typeof datosCsrf === "object" && "token" in datosCsrf
        && typeof datosCsrf.token === "string" && datosCsrf.token
        ? datosCsrf.token
        : null;
      if (csrf.status !== 200 || !token) {
        if (csrf.status === 401 || csrf.status === 403) sesion.revalidarSesion(version);
        setErrorEliminacion(csrf.status === 401 || csrf.status === 403
          ? "No se pudo preparar la protección de seguridad. Comprueba tu sesión antes de continuar."
          : "No se pudo preparar la protección de seguridad. No se envió la eliminación.");
        return;
      }

      deleteEnviado = true;
      const respuesta = await fetch(`/api/v1/usuarios/${encodeURIComponent(idUsuario)}`, {
        method: "DELETE",
        credentials: "same-origin",
        cache: "no-store",
        redirect: "error",
        headers: { "X-CSRF-Token": token },
        signal,
      });
      signal.throwIfAborted();
      if (!vigente()) return;

      if (respuesta.status === 204) {
        eliminacionEnCurso.current = false;
        navegar("/app/usuarios", { replace: true });
        return;
      }
      if (respuesta.status === 409) {
        const dato: unknown = await respuesta.json().catch(() => null);
        const codigo = dato && typeof dato === "object" && "codigo" in dato && typeof dato.codigo === "string"
          ? dato.codigo
          : "";
        const mensaje = dato && typeof dato === "object" && "mensaje" in dato && typeof dato.mensaje === "string"
          ? dato.mensaje
          : "No se puede eliminar esta cuenta por un conflicto con sus datos o permisos.";
        if (codigo === "PARTIDOS_ASOCIADOS") {
          setErrorEliminacion("No se puede eliminar esta cuenta porque tiene partidos asociados. No se eliminó la cuenta ni sus sesiones.");
        } else if (codigo === "ULTIMO_ADMINISTRADOR") {
          setErrorEliminacion("No se puede eliminar esta cuenta porque dejaría el sistema sin administradores.");
        } else {
          setErrorEliminacion(mensaje);
        }
        setDialogoEliminacionAbierto(false);
        return;
      }
      if (respuesta.status === 404) {
        setDialogoEliminacionAbierto(false);
        setConsulta({ tipo: "noEncontrado" });
        return;
      }
      if (respuesta.status === 401 || respuesta.status === 403) {
        sesion.revalidarSesion(version);
        setDialogoEliminacionAbierto(false);
        setErrorEliminacion("No se pudo autorizar la eliminación. Comprueba tu sesión y vuelve a consultar la cuenta.");
        return;
      }
      if (respuesta.status === 400) {
        setDialogoEliminacionAbierto(false);
        setErrorEliminacion("La solicitud de eliminación no era válida. Vuelve a consultar los datos de la cuenta.");
        return;
      }

      reconciliacionBorradoPendiente.current = true;
      setRequiereReconciliacion(true);
      setDialogoEliminacionAbierto(false);
      setAvisoBorrado("No se pudo confirmar el resultado. No se reenviará la eliminación automáticamente; consulta el estado de la cuenta.");
    } catch {
      if (!vigente()) return;
      if (deleteEnviado) {
        reconciliacionBorradoPendiente.current = true;
        setRequiereReconciliacion(true);
        setDialogoEliminacionAbierto(false);
        setAvisoBorrado("No se pudo confirmar el resultado. No se reenviará la eliminación automáticamente; consulta el estado de la cuenta.");
      } else {
        setErrorEliminacion(signal.aborted
          ? "La preparación de seguridad tardó demasiado. No se envió la eliminación."
          : "No se pudo preparar la protección de seguridad. No se envió la eliminación.");
      }
    } finally {
      if (numeroSolicitud === secuenciaEliminacion.current) {
        eliminacionEnCurso.current = false;
        if (solicitudEliminacion.current === controlador) solicitudEliminacion.current = null;
        setEliminando(false);
      }
    }
  }

  function reintentar() {
    permitirRevalidacion();
    setConsulta({ tipo: "cargando" });
    setIntento((anterior) => anterior + 1);
  }

  return (
    <section className="panel-pagina detalle-usuario" aria-labelledby="detalle-usuario-titulo">
      <Link className="gestion-usuarios-enlace detalle-usuario-volver" to="/app/usuarios">
        <ArrowLeft size={18} aria-hidden="true" />
        Volver al listado de usuarios
      </Link>
      <header className="detalle-usuario-encabezado">
        <h1 id="detalle-usuario-titulo">Detalle de usuario</h1>
      </header>

      {estadoCierre !== "enCurso" && (
        <>
          <div role="status">
            {consulta.tipo === "cargando" && (
              <div className="panel-tarjeta"><p>Cargando usuario…</p></div>
            )}
            {consulta.tipo === "noEncontrado" && (
              <div className="panel-tarjeta detalle-usuario-no-encontrado">
                <UserRoundX size={28} aria-hidden="true" />
                <p>No se encontró el usuario solicitado.</p>
              </div>
            )}
          </div>
          {consulta.tipo === "identificadorInvalido" && (
            <div className="panel-tarjeta detalle-usuario-error">
              <p role="alert">El identificador del usuario no es válido.</p>
            </div>
          )}
          {consulta.tipo === "error" && (
            <div className="panel-tarjeta detalle-usuario-error">
              <p role="alert">{consulta.mensaje}</p>
              <button type="button" className="boton boton-secundario" onClick={reintentar}>
                Reintentar
              </button>
            </div>
          )}
          {consulta.tipo === "cargado" && (
            <div className="panel-tarjeta">
              <dl className="detalle-usuario-datos">
                <div>
                  <dt><UserRound size={18} aria-hidden="true" /> Nombre</dt>
                  <dd>{consulta.usuario.nombre}</dd>
                </div>
                <div>
                  <dt><Mail size={18} aria-hidden="true" /> Correo electrónico</dt>
                  <dd>{consulta.usuario.correo}</dd>
                </div>
                <div>
                  <dt><Shield size={18} aria-hidden="true" /> Rol</dt>
                  <dd>
                    <span className={`gestion-usuarios-rol gestion-usuarios-rol-${consulta.usuario.rol.toLowerCase()}`}>
                      {consulta.usuario.rol}
                    </span>
                  </dd>
                </div>
              </dl>
              {consulta.usuario.id.toLowerCase() !== idSesion.toLowerCase() && (
                <div className="detalle-usuario-acciones">
                  <Link className="boton boton-principal detalle-usuario-editar" to={`/app/usuarios/${encodeURIComponent(consulta.usuario.id)}/editar`}>
                    <Pencil size={17} aria-hidden="true" /> Modificar usuario
                  </Link>
                  <button
                    ref={botonEliminar}
                    type="button"
                    className="boton detalle-usuario-eliminar"
                    disabled={requiereReconciliacion}
                    onClick={() => {
                      setErrorEliminacion("");
                      setDialogoEliminacionAbierto(true);
                    }}
                  >
                    <Trash2 size={17} aria-hidden="true" /> Eliminar usuario
                  </button>
                </div>
              )}
            </div>
          )}
          {errorEliminacion && (
            <div className="panel-tarjeta detalle-usuario-error" role="alert">
              <p>{errorEliminacion}</p>
              {requiereReconciliacion && (
                <button type="button" className="boton boton-secundario" onClick={reintentar}>
                  Consultar estado de la cuenta
                </button>
              )}
            </div>
          )}
          {avisoBorrado && (
            <div className="panel-tarjeta detalle-usuario-aviso" role="status">
              <p>{avisoBorrado}</p>
              {requiereReconciliacion && (
                <button type="button" className="boton boton-secundario" onClick={reintentar}>
                  Consultar estado de la cuenta
                </button>
              )}
            </div>
          )}
        </>
      )}

      {dialogoEliminacionAbierto && consulta.tipo === "cargado"
        && consulta.usuario.id.toLowerCase() !== idSesion.toLowerCase()
        && estadoCierre !== "enCurso" && (
        <div className="detalle-usuario-dialogo-fondo">
          <div
            ref={dialogoEliminacion}
            className="detalle-usuario-dialogo"
            role="alertdialog"
            tabIndex={-1}
            aria-modal="true"
            aria-labelledby="eliminar-usuario-titulo"
            aria-describedby="eliminar-usuario-identidad eliminar-usuario-descripcion"
          >
            <div className="detalle-usuario-dialogo-icono" aria-hidden="true"><TriangleAlert size={25} /></div>
            <h2 id="eliminar-usuario-titulo">¿Eliminar usuario?</h2>
            <p id="eliminar-usuario-identidad" className="detalle-usuario-dialogo-identidad">
              {consulta.usuario.nombre}<br />{consulta.usuario.correo} · {consulta.usuario.rol}
            </p>
            <p id="eliminar-usuario-descripcion">
              Se eliminará la cuenta y se revocarán sus sesiones. No se puede deshacer. Si tiene partidos asociados o es el último administrador, la operación se rechazará y conservará sus datos.
            </p>
            {errorEliminacion && <p className="detalle-usuario-dialogo-error" role="alert">{errorEliminacion}</p>}
            {eliminando && <p className="detalle-usuario-dialogo-estado" role="status">Eliminando cuenta…</p>}
            <div className="detalle-usuario-dialogo-acciones">
              <button
                ref={botonCancelarEliminacion}
                type="button"
                className="boton boton-secundario"
                onClick={cancelarDialogoEliminacion}
                disabled={eliminando}
              >Cancelar</button>
              <button
                type="button"
                className="boton detalle-usuario-eliminar"
                onClick={confirmarEliminacion}
                disabled={eliminando}
              >{eliminando ? "Eliminando…" : "Eliminar usuario"}</button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

export default function DetalleUsuario() {
  const sesion = useContext(CierreSesionContexto);
  const { idUsuario = "" } = useParams();

  if (sesion?.identidad.rol !== "ADMIN") {
    return <Navigate to="/app" replace />;
  }

  return (
    <ConsultaUsuario
      key={`${sesion.identidad.id}/${sesion.version}/${idUsuario}`}
      idUsuario={idUsuario}
      sesion={sesion}
    />
  );
}
