import { CircleAlert, LoaderCircle, UserRound } from "lucide-react";
import { useContext, useEffect, useRef, useState } from "react";
import { CierreSesionContexto, plazoAutenticacion } from "../autenticacion";
import "../Perfil.css";

type PerfilUsuario = {
  nombre: string;
  correo: string;
};

type ResultadoPerfil =
  | { tipo: "cargando" }
  | { tipo: "cargado"; perfil: PerfilUsuario }
  | { tipo: "error" };

type EstadoPerfil = {
  intento: number;
  versionCierre: number;
  resultado: ResultadoPerfil;
};

function leerPerfil(datos: unknown): PerfilUsuario | null {
  if (!datos || typeof datos !== "object" || !("nombre" in datos) || !("correo" in datos)) {
    return null;
  }

  const { nombre, correo } = datos;
  if (typeof nombre !== "string" || typeof correo !== "string") {
    return null;
  }

  return { nombre, correo };
}

export default function Perfil() {
  const cierreSesion = useContext(CierreSesionContexto);
  const estadoCierre = cierreSesion?.estado;
  const versionCierre = cierreSesion?.version ?? 0;
  const revalidarSesion = cierreSesion?.revalidarSesion;
  const permitirRevalidacion = cierreSesion?.permitirRevalidacion;
  const [intento, setIntento] = useState(0);
  const controladorActual = useRef<AbortController | null>(null);
  const [estado, setEstado] = useState<EstadoPerfil>({
    intento: 0,
    versionCierre: 0,
    resultado: { tipo: "cargando" },
  });

  useEffect(() => {
    const controlador = new AbortController();
    controladorActual.current = controlador;
    let montajeActivo = true;
    let temporizador: number | undefined;
    const versionDePeticion = versionCierre;

    function peticionVigente() {
      return montajeActivo
        && controladorActual.current === controlador
        && !controlador.signal.aborted;
    }

    if (estadoCierre === "enCurso") {
      controlador.abort();
      return () => {
        montajeActivo = false;
        if (controladorActual.current === controlador) {
          controladorActual.current = null;
        }
      };
    }

    async function consultarPerfil() {
      try {
        const respuesta = await fetch("/api/v1/perfil", {
          credentials: "same-origin",
          cache: "no-store",
          redirect: "error",
          signal: controlador.signal,
        });

        if (respuesta.status === 401) {
          if (peticionVigente()) {
            const revalidacionIniciada = revalidarSesion?.(versionDePeticion) ?? false;
            setEstado({
              intento,
              versionCierre: versionDePeticion,
              resultado: revalidacionIniciada
                ? { tipo: "cargando" }
                : { tipo: "error" },
            });
          }
          return;
        }

        if (respuesta.status !== 200) {
          if (peticionVigente()) {
            setEstado({
              intento,
              versionCierre: versionDePeticion,
              resultado: { tipo: "error" },
            });
          }
          return;
        }

        const perfil = leerPerfil(await respuesta.json());
        if (peticionVigente()) {
          setEstado({
            intento,
            versionCierre: versionDePeticion,
            resultado: perfil ? { tipo: "cargado", perfil } : { tipo: "error" },
          });
        }
      } catch {
        if (peticionVigente()) {
          setEstado({
            intento,
            versionCierre: versionDePeticion,
            resultado: { tipo: "error" },
          });
        }
      } finally {
        if (temporizador !== undefined) {
          window.clearTimeout(temporizador);
          temporizador = undefined;
        }
      }
    }

    temporizador = window.setTimeout(() => {
      if (peticionVigente()) {
        setEstado({
          intento,
          versionCierre: versionDePeticion,
          resultado: { tipo: "error" },
        });
        controlador.abort();
      }
    }, plazoAutenticacion);

    void consultarPerfil();
    return () => {
      montajeActivo = false;
      if (temporizador !== undefined) {
        window.clearTimeout(temporizador);
        temporizador = undefined;
      }
      if (controladorActual.current === controlador) {
        controladorActual.current = null;
      }
      controlador.abort();
    };
  }, [estadoCierre, intento, revalidarSesion, versionCierre]);

  const estadoVisible = estadoCierre === "enCurso"
    || estado.intento !== intento
    || estado.versionCierre !== versionCierre
    ? { tipo: "cargando" as const }
    : estado.resultado;

  function reintentarPerfil() {
    controladorActual.current?.abort();
    controladorActual.current = null;
    permitirRevalidacion?.();
    setIntento((anterior) => anterior + 1);
  }

  return (
    <section className="panel-pagina perfil-pagina" aria-labelledby="perfil-titulo" aria-busy={estadoVisible.tipo === "cargando"}>
      <h1 id="perfil-titulo">Mi perfil</h1>
      <p>Consulta la información asociada a tu cuenta.</p>

      <div className="panel-tarjeta perfil-tarjeta">
        <div className="perfil-identidad">
          <span className="perfil-avatar" aria-hidden="true">
            <UserRound size={25} />
          </span>
          <div>
            <h2>Datos de la cuenta</h2>
            <p>Información personal</p>
          </div>
        </div>

        {estadoVisible.tipo === "cargando" && (
          <p className="perfil-estado" role="status">
            <LoaderCircle className="perfil-cargando" size={19} aria-hidden="true" />
            Cargando los datos de tu perfil…
          </p>
        )}

        {estadoVisible.tipo === "error" && (
          <div className="perfil-error" role="alert">
            <p>
              <CircleAlert size={19} aria-hidden="true" />
              No se pudo cargar tu perfil. Comprueba tu conexión e inténtalo de nuevo.
            </p>
            <button
              className="perfil-reintentar"
              type="button"
              onClick={reintentarPerfil}
            >
              Reintentar
            </button>
          </div>
        )}

        {estadoVisible.tipo === "cargado" && (
          <dl className="perfil-datos">
            <div className="perfil-dato">
              <dt>Nombre</dt>
              <dd>{estadoVisible.perfil.nombre}</dd>
            </div>
            <div className="perfil-dato">
              <dt>Correo electrónico</dt>
              <dd>{estadoVisible.perfil.correo}</dd>
            </div>
          </dl>
        )}
      </div>
    </section>
  );
}
