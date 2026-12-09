import { useEffect, useState } from "react";

export const plazoAutenticacion = 15_000;

export async function contieneIdentidad(respuesta: Response) {
  const cuerpo = await respuesta.text();
  let datos: unknown;
  try {
    datos = JSON.parse(cuerpo);
  } catch {
    return false;
  }
  if (!datos || typeof datos !== "object" || !("usuario" in datos)) {
    return false;
  }

  const usuario = datos.usuario;
  return Boolean(
    usuario && typeof usuario === "object"
    && "id" in usuario && typeof usuario.id === "string" && usuario.id
    && "rol" in usuario && typeof usuario.rol === "string" && usuario.rol,
  );
}

type EstadoSesion = "comprobando" | "valida" | "invalida" | "error";

export function useComprobacionSesion() {
  const [estado, setEstado] = useState<EstadoSesion>("comprobando");
  const [intento, setIntento] = useState(0);

  useEffect(() => {
    const controlador = new AbortController();
    const signal = AbortSignal.any([
      controlador.signal,
      AbortSignal.timeout(plazoAutenticacion),
    ]);

    async function consultarSesion() {
      let resultado: EstadoSesion = "error";
      try {
        const respuesta = await fetch("/api/v1/auth/sesion", {
          credentials: "same-origin",
          cache: "no-store",
          redirect: "error",
          signal,
        });
        if (respuesta.status === 401) {
          resultado = "invalida";
        } else if (respuesta.status === 200 && await contieneIdentidad(respuesta)) {
          resultado = "valida";
        }
      } catch {
        resultado = "error";
      }

      if (!controlador.signal.aborted) {
        setEstado(resultado);
      }
    }

    void consultarSesion();
    return () => controlador.abort();
  }, [intento]);

  function reintentar() {
    setEstado("comprobando");
    setIntento((anterior) => anterior + 1);
  }

  return { estado, reintentar };
}
