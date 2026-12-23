import { useContext, useEffect, useState, type ContextType } from "react";
import { UsersRound } from "lucide-react";
import { Navigate } from "react-router";
import { CierreSesionContexto, obtenerIdSesionActual, plazoAutenticacion } from "../autenticacion";
import "../GestionUsuarios.css";

type UsuarioListado = {
  id: string;
  nombre: string;
  correo: string;
  rol: "ADMIN" | "USER";
};

type EstadoConsulta =
  | { tipo: "cargando" }
  | { tipo: "listado"; usuarios: UsuarioListado[] }
  | { tipo: "error"; mensaje: string };

type SesionPrivada = NonNullable<ContextType<typeof CierreSesionContexto>>;

const mensajeError = "No se pudo cargar el listado de usuarios. Inténtalo de nuevo.";

function esUsuarioListado(dato: unknown): dato is UsuarioListado {
  return Boolean(dato && typeof dato === "object"
    && Object.keys(dato).length === 4
    && "id" in dato && typeof dato.id === "string" && /^[a-f\d]{24}$/i.test(dato.id)
    && "nombre" in dato && typeof dato.nombre === "string"
    && "correo" in dato && typeof dato.correo === "string"
    && "rol" in dato && (dato.rol === "ADMIN" || dato.rol === "USER"));
}

function leerListado(dato: unknown): UsuarioListado[] {
  if (!dato || typeof dato !== "object" || Object.keys(dato).length !== 1
    || !("usuarios" in dato) || !Array.isArray(dato.usuarios) || !dato.usuarios.every(esUsuarioListado)) {
    throw new Error("Respuesta de usuarios no válida.");
  }
  return dato.usuarios;
}

function ListadoUsuarios({ sesion }: { sesion: SesionPrivada }) {
  const {
    identidad: { id },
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
    const signal = AbortSignal.any([
      controlador.signal,
      AbortSignal.timeout(plazoAutenticacion),
    ]);
    const retirarPreparador = registrarPreparadorCierreSesion(() => {
      controlador.abort();
      setConsulta({ tipo: "cargando" });
    });

    function comprobarSesion(mensaje: string) {
      if (!revalidarSesion(version)) {
        setConsulta({ tipo: "error", mensaje });
      }
    }

    async function consultarUsuarios() {
      try {
        const respuesta = await fetch("/api/v1/usuarios", {
          credentials: "same-origin",
          cache: "no-store",
          redirect: "error",
          signal,
        });
        signal.throwIfAborted();

        if (respuesta.status === 401) {
          comprobarSesion("No se pudo confirmar tu sesión para consultar los usuarios.");
          return;
        }
        if (respuesta.status === 403) {
          comprobarSesion("No se pudo autorizar la consulta de usuarios.");
          return;
        }
        if (respuesta.status !== 200) {
          setConsulta({ tipo: "error", mensaje: mensajeError });
          return;
        }

        const usuarios = leerListado(await respuesta.json());
        signal.throwIfAborted();
        if (obtenerIdSesionActual() !== id) {
          comprobarSesion("No se pudo confirmar tu sesión para consultar los usuarios.");
          return;
        }
        setConsulta({ tipo: "listado", usuarios });
      } catch {
        if (!controlador.signal.aborted) {
          setConsulta({ tipo: "error", mensaje: mensajeError });
        }
      }
    }

    void consultarUsuarios();
    return () => {
      controlador.abort();
      retirarPreparador();
    };
  }, [estadoCierre, id, intento, registrarPreparadorCierreSesion, revalidarSesion, version]);

  function reintentar() {
    permitirRevalidacion();
    setConsulta({ tipo: "cargando" });
    setIntento((anterior) => anterior + 1);
  }

  const cerrandoSesion = estadoCierre === "enCurso";
  const usuarios = !cerrandoSesion && consulta.tipo === "listado" ? consulta.usuarios : null;

  return (
    <section className="panel-pagina gestion-usuarios" aria-labelledby="gestion-usuarios-titulo">
      <header className="gestion-usuarios-encabezado">
        <h1 id="gestion-usuarios-titulo">Gestión de usuarios</h1>
        <div role="status">
          {usuarios && (
            <p className="gestion-usuarios-contador">
              <strong>{usuarios.length}</strong>{" "}
              {usuarios.length === 1 ? "usuario registrado" : "usuarios registrados"}
            </p>
          )}
        </div>
      </header>

      {!cerrandoSesion && consulta.tipo === "cargando" && (
        <div className="panel-tarjeta gestion-usuarios-mensaje" role="status">
          <p>Cargando usuarios…</p>
        </div>
      )}

      {!cerrandoSesion && consulta.tipo === "error" && (
        <div className="panel-tarjeta gestion-usuarios-mensaje gestion-usuarios-error">
          <p role="alert">{consulta.mensaje}</p>
          <button type="button" className="boton boton-secundario" onClick={reintentar}>
            Reintentar
          </button>
        </div>
      )}

      {usuarios?.length === 0 && (
        <div className="panel-tarjeta gestion-usuarios-mensaje gestion-usuarios-vacio">
          <UsersRound size={28} aria-hidden="true" />
          <p>No hay usuarios registrados.</p>
        </div>
      )}

      {usuarios && usuarios.length > 0 && (
        <div className="panel-tarjeta gestion-usuarios-tabla-contenedor">
          <table className="gestion-usuarios-tabla" aria-labelledby="gestion-usuarios-titulo">
            <thead>
              <tr>
                <th scope="col">Nombre</th>
                <th scope="col">Correo electrónico</th>
                <th scope="col">Rol</th>
              </tr>
            </thead>
            <tbody>
              {usuarios.map(({ id, nombre, correo, rol }) => (
                <tr key={id}>
                  <th scope="row">{nombre}</th>
                  <td>{correo}</td>
                  <td>
                    <span className={`gestion-usuarios-rol gestion-usuarios-rol-${rol.toLowerCase()}`}>
                      {rol}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

export default function GestionUsuarios() {
  const sesion = useContext(CierreSesionContexto);

  if (sesion?.identidad.rol !== "ADMIN") {
    return <Navigate to="/app" replace />;
  }

  return <ListadoUsuarios key={sesion.identidad.id} sesion={sesion} />;
}
