import { useCallback, useEffect, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { Navigate, useLocation } from "react-router";
import { CierreSesionContexto, registrarPreparadorCierreSesion, useCierreSesion, useComprobacionSesion } from "../autenticacion";
import "../App.css";
import "../Registro.css";

function ComprobarSesion({
  children,
  estadoCierre,
  versionCierre,
  cerrarSesion,
}: {
  children: ReactNode;
  estadoCierre: "disponible" | "enCurso" | "error";
  versionCierre: number;
  cerrarSesion: () => void;
}) {
  const {
    estado,
    identidad,
    reintentar,
    revalidarSesion,
    permitirRevalidacion,
  } = useComprobacionSesion();
  const [suspendida, setSuspendida] = useState(false);

  useEffect(() => {
    permitirRevalidacion();
  }, [permitirRevalidacion, versionCierre]);

  const revalidarPerfil = useCallback((versionEsperada: number) => {
    if (estadoCierre === "enCurso" || versionEsperada !== versionCierre) {
      return false;
    }
    return revalidarSesion();
  }, [estadoCierre, revalidarSesion, versionCierre]);

  function reintentarComprobacion() {
    permitirRevalidacion();
    reintentar();
  }

  useEffect(() => {
    function ocultarPanel(evento: PageTransitionEvent) {
      if (evento.persisted) {
        flushSync(() => setSuspendida(true));
      }
    }

    function comprobarAlRestaurar(evento: PageTransitionEvent) {
      if (evento.persisted) {
        permitirRevalidacion();
        reintentar();
        setSuspendida(false);
      }
    }

    window.addEventListener("pagehide", ocultarPanel);
    window.addEventListener("pageshow", comprobarAlRestaurar);
    return () => {
      window.removeEventListener("pagehide", ocultarPanel);
      window.removeEventListener("pageshow", comprobarAlRestaurar);
    };
  }, [permitirRevalidacion, reintentar]);

  const esperandoCierre = estadoCierre === "enCurso" && estado === "invalida";
  const estadoVisible = suspendida || esperandoCierre ? "comprobando" : estado;

  if (estadoVisible === "valida" && identidad) {
    return (
      <CierreSesionContexto.Provider
        value={{
          identidad,
          estado: estadoCierre,
          version: versionCierre,
          cerrarSesion,
          revalidarSesion: revalidarPerfil,
          permitirRevalidacion,
          registrarPreparadorCierreSesion,
        }}
      >
        {children}
      </CierreSesionContexto.Provider>
    );
  }

  if (estadoVisible === "invalida") {
    return <Navigate to="/login" replace />;
  }

  return (
    <main className="registro-pagina">
      <div className="contenedor registro">
        <div className="registro-tarjeta">
          <h1>Tu espacio personal</h1>
          <div role="status">
            {estadoVisible === "comprobando" && <p>Comprobando tu sesión…</p>}
          </div>
          {estadoVisible === "error" && (
            <>
              <p className="registro-error" role="alert">
                No se pudo comprobar tu sesión. Comprueba tu conexión e inténtalo de nuevo.
              </p>
              <button className="boton boton-principal registro-enviar" type="button" onClick={reintentarComprobacion}>
                Reintentar
              </button>
            </>
          )}
        </div>
      </div>
    </main>
  );
}

export default function RutaPrivada({ children }: { children: ReactNode }) {
  const ubicacion = useLocation();
  const { estado, version, cerrarSesion } = useCierreSesion();

  if (estado === "cerrada") {
    return <Navigate to="/" replace />;
  }

  return (
    <ComprobarSesion
      key={ubicacion.key}
      estadoCierre={estado}
      versionCierre={version}
      cerrarSesion={cerrarSesion}
    >
      {children}
    </ComprobarSesion>
  );
}
