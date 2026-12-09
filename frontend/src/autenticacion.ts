import { createContext, useCallback, useEffect, useRef, useState } from "react";

export const plazoAutenticacion = 15_000;

type EstadoCierre = "disponible" | "enCurso" | "error" | "cerrada";
// La ruta privada puede desmontarse mientras el navegador espera al servidor.
let solicitudCierrePendiente: Promise<boolean> | null = null;

export const CierreSesionContexto = createContext<{
  estado: Exclude<EstadoCierre, "cerrada">;
  version: number;
  cerrarSesion: () => void;
  revalidarSesion: (versionEsperada: number) => boolean;
  permitirRevalidacion: () => void;
} | null>(null);

async function solicitarCierreSesion() {
  try {
    const respuesta = await fetch("/api/v1/auth/logout", {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(plazoAutenticacion),
    });
    return respuesta.status === 204;
  } catch {
    return false;
  }
}

export function useCierreSesion() {
  const [cierre, setCierre] = useState<Exclude<EstadoCierre, "enCurso"> | Promise<boolean>>(
    () => solicitudCierrePendiente ?? "disponible",
  );
  const [version, setVersion] = useState(0);

  useEffect(() => {
    if (typeof cierre === "string") {
      return;
    }

    let montajeActivo = true;
    void cierre.then((exitoso) => {
      if (montajeActivo) {
        setCierre(exitoso ? "cerrada" : "error");
      }
    });
    return () => {
      montajeActivo = false;
    };
  }, [cierre]);

  function cerrarSesion() {
    if (typeof cierre !== "string" || cierre === "cerrada") {
      return;
    }

    solicitudCierrePendiente ??= solicitarCierreSesion().finally(() => {
      solicitudCierrePendiente = null;
    });
    setVersion((anterior) => anterior + 1);
    setCierre(solicitudCierrePendiente);
  }

  const estado: EstadoCierre = typeof cierre === "string" ? cierre : "enCurso";
  return { estado, version, cerrarSesion };
}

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

type ResultadoSesion = "valida" | "invalida" | "error";

export function useComprobacionSesion() {
  const [intento, setIntento] = useState(0);
  const [comprobacion, setComprobacion] = useState<{ intento: number; resultado: ResultadoSesion }>();
  const revalidacionPerfilUsada = useRef(false);

  useEffect(() => {
    const controlador = new AbortController();
    const signal = AbortSignal.any([
      controlador.signal,
      AbortSignal.timeout(plazoAutenticacion),
    ]);

    async function consultarSesion() {
      let resultado: ResultadoSesion = "error";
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
        setComprobacion({ intento, resultado });
      }
    }

    void consultarSesion();
    return () => controlador.abort();
  }, [intento]);

  const reintentar = useCallback(() => {
    setIntento((anterior) => anterior + 1);
  }, []);

  const estado = comprobacion?.intento === intento ? comprobacion.resultado : "comprobando";
  const revalidarSesion = useCallback(() => {
    if (estado !== "valida" || revalidacionPerfilUsada.current) {
      return false;
    }

    revalidacionPerfilUsada.current = true;
    reintentar();
    return true;
  }, [estado, reintentar]);
  const permitirRevalidacion = useCallback(() => {
    revalidacionPerfilUsada.current = false;
  }, []);

  return { estado, reintentar, revalidarSesion, permitirRevalidacion };
}
