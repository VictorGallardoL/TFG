import { type ReactNode } from "react";
import { Navigate, useLocation } from "react-router";
import { useComprobacionSesion } from "../autenticacion";
import "../App.css";
import "../Registro.css";

function ComprobarSesion({ children }: { children: ReactNode }) {
  const { estado, reintentar } = useComprobacionSesion();

  if (estado === "valida") {
    return children;
  }

  if (estado === "invalida") {
    return <Navigate to="/login" replace />;
  }

  return (
    <main className="registro-pagina">
      <div className="contenedor registro">
        <div className="registro-tarjeta">
          <h1>Tu espacio personal</h1>
          <div role="status">
            {estado === "comprobando" && <p>Comprobando tu sesión…</p>}
          </div>
          {estado === "error" && (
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
  return <ComprobarSesion key={ubicacion.key}>{children}</ComprobarSesion>;
}
