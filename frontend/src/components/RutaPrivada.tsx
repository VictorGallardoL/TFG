import { useEffect, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { Navigate, useLocation } from "react-router";
import { CierreSesionContexto, useCierreSesion, useComprobacionSesion } from "../autenticacion";
import "../App.css";
import "../Registro.css";

function ComprobarSesion({
  children,
  cerrandoSesion,
}: {
  children: ReactNode;
  cerrandoSesion: boolean;
}) {
  const { estado, reintentar } = useComprobacionSesion();
  const [suspendida, setSuspendida] = useState(false);

  useEffect(() => {
    function ocultarPanel(evento: PageTransitionEvent) {
      if (evento.persisted) {
        flushSync(() => setSuspendida(true));
      }
    }

    function comprobarAlRestaurar(evento: PageTransitionEvent) {
      if (evento.persisted) {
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
  }, [reintentar]);

  const esperandoCierre = cerrandoSesion && estado === "invalida";
  const estadoVisible = suspendida || esperandoCierre ? "comprobando" : estado;

  if (estadoVisible === "valida") {
    return children;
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
              <button className="boton boton-principal registro-enviar" type="button" onClick={reintentar}>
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
  const { estado, cerrarSesion } = useCierreSesion();

  if (estado === "cerrada") {
    return <Navigate to="/" replace />;
  }

  return (
    <CierreSesionContexto.Provider value={{ estado, cerrarSesion }}>
      <ComprobarSesion key={ubicacion.key} cerrandoSesion={estado === "enCurso"}>
        {children}
      </ComprobarSesion>
    </CierreSesionContexto.Provider>
  );
}
