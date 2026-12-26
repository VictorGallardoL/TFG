import { useContext, useEffect, useState, type ContextType } from "react";
import { ArrowLeft, Mail, Pencil, Shield, UserRound, UserRoundX } from "lucide-react";
import { Link, Navigate, useParams } from "react-router";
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
                <Link className="boton boton-principal detalle-usuario-editar" to={`/app/usuarios/${encodeURIComponent(consulta.usuario.id)}/editar`}>
                  <Pencil size={17} aria-hidden="true" /> Modificar usuario
                </Link>
              )}
            </div>
          )}
        </>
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
