import { useContext, useEffect, useRef, useState, type ContextType } from "react";
import { Search, UsersRound, X } from "lucide-react";
import { Link, Navigate } from "react-router";
import { CierreSesionContexto, obtenerIdSesionActual, plazoAutenticacion } from "../autenticacion";
import { normalizarBusqueda } from "../busqueda";
import { esUsuarioPublico, type UsuarioPublico } from "../usuarios";
import "../GestionUsuarios.css";

type EstadoConsulta =
  | { tipo: "cargando" }
  | { tipo: "listado"; usuarios: UsuarioPublico[] }
  | { tipo: "error"; mensaje: string };

type SesionPrivada = NonNullable<ContextType<typeof CierreSesionContexto>>;

const mensajeError = "No se pudo cargar el listado de usuarios. Inténtalo de nuevo.";

function leerListado(dato: unknown): UsuarioPublico[] {
  if (!dato || typeof dato !== "object" || Object.keys(dato).length !== 1
    || !("usuarios" in dato) || !Array.isArray(dato.usuarios) || !dato.usuarios.every(esUsuarioPublico)) {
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
  const [busqueda, setBusqueda] = useState("");
  const campoBusqueda = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (estadoCierre === "enCurso") return;

    const controlador = new AbortController();
    const signal = AbortSignal.any([
      controlador.signal,
      AbortSignal.timeout(plazoAutenticacion),
    ]);
    const retirarPreparador = registrarPreparadorCierreSesion(() => {
      controlador.abort();
      setBusqueda("");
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

  function limpiarBusqueda() {
    setBusqueda("");
    campoBusqueda.current?.focus();
  }

  const cerrandoSesion = estadoCierre === "enCurso";
  const usuarios = !cerrandoSesion && consulta.tipo === "listado" ? consulta.usuarios : null;
  const termino = normalizarBusqueda(busqueda);
  const coincidencias = termino
    ? usuarios?.filter(({ nombre, correo }) =>
      normalizarBusqueda(nombre).includes(termino) || normalizarBusqueda(correo).includes(termino))
    : usuarios;

  return (
    <section className="panel-pagina gestion-usuarios" aria-labelledby="gestion-usuarios-titulo">
      <header className="gestion-usuarios-encabezado">
        <div className="gestion-usuarios-cabecera-info">
          <h1 id="gestion-usuarios-titulo">Gestión de usuarios</h1>
          <div role="status">
            {usuarios && (
              <p className="gestion-usuarios-contador">
                {termino ? (
                  <>Mostrando <strong>{coincidencias?.length}</strong> de {usuarios.length} {usuarios.length === 1 ? "usuario" : "usuarios"}</>
                ) : (
                  <><strong>{usuarios.length}</strong> {usuarios.length === 1 ? "usuario registrado" : "usuarios registrados"}</>
                )}
              </p>
            )}
          </div>
        </div>
        {!cerrandoSesion && (
          <Link className="boton boton-principal gestion-usuarios-crear" to="/app/usuarios/nuevo">
            Crear usuario
          </Link>
        )}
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
        <div className="gestion-usuarios-busqueda">
          <label htmlFor="buscar-usuarios">Buscar usuarios por nombre o correo</label>
          <div className="gestion-usuarios-busqueda-campo">
            <Search size={19} aria-hidden="true" />
            <input
              ref={campoBusqueda}
              id="buscar-usuarios"
              type="search"
              value={busqueda}
              onChange={(evento) => setBusqueda(evento.target.value)}
              placeholder="Buscar por nombre o correo..."
              autoComplete="off"
            />
            {busqueda && (
              <button type="button" aria-label="Limpiar búsqueda" onClick={limpiarBusqueda}>
                <X size={18} aria-hidden="true" />
              </button>
            )}
          </div>
        </div>
      )}

      {usuarios && usuarios.length > 0 && coincidencias?.length === 0 && (
        <div className="panel-tarjeta gestion-usuarios-mensaje gestion-usuarios-vacio">
          <Search size={28} aria-hidden="true" />
          <p>No se encontraron usuarios que coincidan con la búsqueda.</p>
        </div>
      )}

      {coincidencias && coincidencias.length > 0 && (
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
              {coincidencias.map(({ id, nombre, correo, rol }) => (
                <tr key={id}>
                  <th scope="row">
                    <Link className="gestion-usuarios-enlace" to={`/app/usuarios/${encodeURIComponent(id)}`}>
                      {nombre}
                    </Link>
                  </th>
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
