import { createContext, useCallback, useEffect, useRef, useState } from "react";

export const plazoAutenticacion = 15_000;

type EstadoCierre = "disponible" | "enCurso" | "error" | "cerrada";
type IdentidadSesion = { id: string; rol: string };
// La ruta privada puede desmontarse mientras el navegador espera al servidor.
let solicitudCierrePendiente: Promise<number | null> | null = null;
const preparadoresCierreSesion = new Set<() => void>();
const observadoresResultadoCierreSesion = new Set<(status: number | null, version: number) => void>();
let idSesionActual: string | null = null;

export function obtenerIdSesionActual() {
  return idSesionActual;
}

export function invalidarIdSesionActual() {
  idSesionActual = null;
}

export function guardarIdSesionActual(id: string) {
  idSesionActual = id;
}

export function registrarPreparadorCierreSesion(preparar: () => void) {
  preparadoresCierreSesion.add(preparar);
  return () => preparadoresCierreSesion.delete(preparar);
}

export function observarResultadoCierreSesion(observar: (status: number | null, version: number) => void): () => void {
  observadoresResultadoCierreSesion.add(observar);
  return () => { observadoresResultadoCierreSesion.delete(observar); };
}

export const CierreSesionContexto = createContext<{
  identidad: IdentidadSesion;
  estado: Exclude<EstadoCierre, "cerrada">;
  version: number;
  cerrarSesion: () => void;
  revalidarSesion: (versionEsperada: number) => boolean;
  permitirRevalidacion: () => void;
  registrarPreparadorCierreSesion: (preparar: () => void) => () => void;
} | null>(null);

async function solicitarCierreSesion(): Promise<number | null> {
  try {
    const respuesta = await fetch("/api/v1/auth/logout", {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(plazoAutenticacion),
    });
    if (respuesta.status === 204 || respuesta.status === 401) invalidarIdSesionActual();
    return respuesta.status;
  } catch {
    return null;
  }
}

export function useCierreSesion() {
  const [cierre, setCierre] = useState<Exclude<EstadoCierre, "enCurso"> | Promise<number | null>>(
    () => solicitudCierrePendiente ?? "disponible",
  );
  const [version, setVersion] = useState(0);

  useEffect(() => {
    if (typeof cierre === "string") {
      return;
    }

    let montajeActivo = true;
    void cierre.then((status) => {
      if (!montajeActivo) return;
      for (const observar of [...observadoresResultadoCierreSesion]) observar(status, version);
      setCierre(status === 204 ? "cerrada" : "error");
    });
    return () => {
      montajeActivo = false;
    };
  }, [cierre, version]);

  function cerrarSesion() {
    if (typeof cierre !== "string" || cierre === "cerrada") {
      return;
    }

    solicitudCierrePendiente ??= solicitarCierreSesion().finally(() => {
      solicitudCierrePendiente = null;
    });
    for (const preparar of [...preparadoresCierreSesion]) {
      preparar();
    }
    setVersion((anterior) => anterior + 1);
    setCierre(solicitudCierrePendiente);
  }

  const estado: EstadoCierre = typeof cierre === "string" ? cierre : "enCurso";
  return { estado, version, cerrarSesion };
}

export async function leerIdentidadSesion(respuesta: Response, registrar = true): Promise<IdentidadSesion | null> {
  const cuerpo = await respuesta.text();
  let datos: unknown;
  try {
    datos = JSON.parse(cuerpo);
  } catch {
    return null;
  }
  if (!datos || typeof datos !== "object" || !("usuario" in datos)) {
    return null;
  }

  const usuario = datos.usuario;
  if (
    usuario && typeof usuario === "object"
    && "id" in usuario && typeof usuario.id === "string" && usuario.id
    && "rol" in usuario && typeof usuario.rol === "string" && usuario.rol
  ) {
    if (registrar) guardarIdSesionActual(usuario.id);
    return { id: usuario.id, rol: usuario.rol };
  }
  return null;
}

export async function contieneIdentidad(respuesta: Response) {
  return Boolean(await leerIdentidadSesion(respuesta));
}

type ResultadoSesion =
  | { estado: "valida"; identidad: IdentidadSesion }
  | { estado: "invalida" | "error" };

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
      let resultado: ResultadoSesion = { estado: "error" };
      try {
        const respuesta = await fetch("/api/v1/auth/sesion", {
          credentials: "same-origin",
          cache: "no-store",
          redirect: "error",
          signal,
        });
        if (controlador.signal.aborted) return;

        if (respuesta.status === 401) {
          invalidarIdSesionActual();
          resultado = { estado: "invalida" };
        } else if (respuesta.status === 200) {
          const identidad = await leerIdentidadSesion(respuesta, false);
          if (identidad && !controlador.signal.aborted) {
            guardarIdSesionActual(identidad.id);
            resultado = { estado: "valida", identidad };
          }
        }
      } catch {
        resultado = { estado: "error" };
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

  const resultado = comprobacion?.intento === intento ? comprobacion.resultado : null;
  const estado = resultado?.estado ?? "comprobando";
  const identidad = resultado?.estado === "valida" ? resultado.identidad : null;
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

  return { estado, identidad, reintentar, revalidarSesion, permitirRevalidacion };
}
