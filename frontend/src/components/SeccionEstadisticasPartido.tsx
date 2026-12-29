import { useContext, useEffect, useRef, useState } from "react";
import {
  CierreSesionContexto,
  obtenerIdSesionActual,
  plazoAutenticacion,
  registrarPreparadorCierreSesion,
} from "../autenticacion";

type EstadisticasEquipo = {
  lanzamientos: number;
  golesDetectados: number;
  pases: number;
};
type Estadisticas = { local: EstadisticasEquipo; visitante: EstadisticasEquipo };
type RespuestaEstadisticas =
  | { estado: "sin_resultados"; estadisticas: null }
  | { estado: "completo"; revision: number; estadisticas: Estadisticas };
type Estado =
  | { tipo: "cargando" }
  | { tipo: "sinResultados" }
  | { tipo: "completo"; revision: number; estadisticas: Estadisticas }
  | { tipo: "error"; mensaje: string };

const mensajeError = "No se pudieron obtener estadísticas válidas para este partido. Inténtalo de nuevo.";

function objeto(datos: unknown): datos is Record<string, unknown> {
  return Boolean(datos && typeof datos === "object" && !Array.isArray(datos));
}

function leerConteo(datos: unknown): datos is number {
  return Number.isSafeInteger(datos) && (datos as number) >= 0;
}

function leerEquipo(datos: unknown): datos is EstadisticasEquipo {
  return objeto(datos)
    && Object.keys(datos).length === 3
    && Object.hasOwn(datos, "lanzamientos")
    && Object.hasOwn(datos, "golesDetectados")
    && Object.hasOwn(datos, "pases")
    && leerConteo(datos.lanzamientos)
    && leerConteo(datos.golesDetectados)
    && datos.golesDetectados <= datos.lanzamientos
    && leerConteo(datos.pases);
}

function leerRespuesta(
  datos: unknown,
  partidoId: string,
  equipoLocal: string,
  equipoVisitante: string,
): RespuestaEstadisticas | null {
  if (!objeto(datos) || datos.partidoId !== partidoId
    || datos.equipoLocal !== equipoLocal || datos.equipoVisitante !== equipoVisitante
    || !["completo", "sin_resultados"].includes(String(datos.estado))) return null;

  if (datos.estado === "sin_resultados" && datos.estadisticas === null) {
    return { estado: "sin_resultados", estadisticas: null };
  }
  if (datos.estado !== "completo" || !Number.isSafeInteger(datos.revision) || (datos.revision as number) < 1
    || !objeto(datos.estadisticas)
    || !leerEquipo(datos.estadisticas.local)
    || !leerEquipo(datos.estadisticas.visitante)) return null;

  return {
    estado: "completo",
    revision: datos.revision as number,
    estadisticas: {
      local: {
        lanzamientos: datos.estadisticas.local.lanzamientos,
        golesDetectados: datos.estadisticas.local.golesDetectados,
        pases: datos.estadisticas.local.pases,
      },
      visitante: {
        lanzamientos: datos.estadisticas.visitante.lanzamientos,
        golesDetectados: datos.estadisticas.visitante.golesDetectados,
        pases: datos.estadisticas.visitante.pases,
      },
    },
  };
}

function leerJson(respuesta: Response) {
  return respuesta.json().catch(() => null) as Promise<unknown>;
}

function formatoNumero(valor: number) {
  return new Intl.NumberFormat("es-ES").format(valor);
}

function eficaciaEquipo(equipo: EstadisticasEquipo) {
  if (equipo.lanzamientos === 0) return null;
  return (equipo.golesDetectados / equipo.lanzamientos) * 100;
}

function formatoPorcentaje(valor: number) {
  return `${new Intl.NumberFormat("es-ES", { maximumFractionDigits: 1 }).format(valor)}\u00a0%`;
}

type Props = { partidoId: string; equipoLocal: string; equipoVisitante: string };

export default function SeccionEstadisticasPartido({ partidoId, equipoLocal, equipoVisitante }: Props) {
  const cierreSesion = useContext(CierreSesionContexto);
  const [estado, setEstado] = useState<{ clave: string; resultado: Estado }>({
    clave: "",
    resultado: { tipo: "cargando" },
  });
  const [reintento, setReintento] = useState(0);
  const secuencia = useRef(0);
  const estadoCierre = cierreSesion?.estado;
  const versionCierre = cierreSesion?.version;
  const identidad = obtenerIdSesionActual();
  const claveConsulta = JSON.stringify([
    identidad,
    partidoId,
    equipoLocal,
    equipoVisitante,
    estadoCierre,
    versionCierre,
    reintento,
  ]);

  useEffect(() => {
    if (!identidad || estadoCierre === undefined || estadoCierre === "enCurso") return;

    const idSolicitud = ++secuencia.current;
    const controlador = new AbortController();
    let vigente = true;
    const esActual = () => vigente
      && idSolicitud === secuencia.current
      && !controlador.signal.aborted
      && obtenerIdSesionActual() === identidad;

    const temporizador = window.setTimeout(() => {
      if (esActual()) {
        setEstado({
          clave: claveConsulta,
          resultado: { tipo: "error", mensaje: "La consulta tardó demasiado. Comprueba tu conexión e inténtalo de nuevo." },
        });
      }
      controlador.abort();
    }, plazoAutenticacion);

    const retirarPreparador = registrarPreparadorCierreSesion(() => {
      vigente = false;
      secuencia.current += 1;
      window.clearTimeout(temporizador);
      controlador.abort();
    });

    void (async () => {
      try {
        const respuesta = await fetch(`/api/v1/partidos/${encodeURIComponent(partidoId)}/estadisticas`, {
          credentials: "same-origin",
          cache: "no-store",
          redirect: "error",
          signal: controlador.signal,
        });
        if (respuesta.status !== 200) throw new Error("Respuesta de estadísticas no disponible");
        const datos = leerRespuesta(await leerJson(respuesta), partidoId, equipoLocal, equipoVisitante);
        if (!datos) throw new Error("Respuesta de estadísticas no válida");
        if (!esActual()) return;
        setEstado({
          clave: claveConsulta,
          resultado: datos.estado === "sin_resultados"
            ? { tipo: "sinResultados" }
            : { tipo: "completo", revision: datos.revision, estadisticas: datos.estadisticas },
        });
      } catch {
        if (esActual() && !controlador.signal.aborted) {
          setEstado({ clave: claveConsulta, resultado: { tipo: "error", mensaje: mensajeError } });
        }
      } finally {
        window.clearTimeout(temporizador);
      }
    })();

    return () => {
      vigente = false;
      window.clearTimeout(temporizador);
      controlador.abort();
      retirarPreparador();
    };
  }, [claveConsulta, estadoCierre, equipoLocal, equipoVisitante, identidad, partidoId]);

  if (!identidad || !cierreSesion || estadoCierre === "enCurso") return null;
  const estadoVisible: Estado = estado.clave === claveConsulta ? estado.resultado : { tipo: "cargando" };

  return (
    <section className="estadisticas-partido" aria-labelledby="estadisticas-partido-titulo">
      <div className="estadisticas-partido-encabezado">
        <div>
          <h2 id="estadisticas-partido-titulo">Estadísticas del partido</h2>
          <p>Comparativa de lanzamientos, goles detectados, eficacia y pases.</p>
        </div>
      </div>

      {estadoVisible.tipo === "cargando" && (
        <p className="estadisticas-partido-mensaje estadisticas-partido-carga" role="status" aria-live="polite">
          Cargando estadísticas…
        </p>
      )}

      {estadoVisible.tipo === "sinResultados" && (
        <div className="estadisticas-partido-vacio" role="status">
          <p>No hay resultados de análisis disponibles para este partido.</p>
        </div>
      )}

      {estadoVisible.tipo === "error" && (
        <div className="estadisticas-partido-error" role="alert">
          <p>{estadoVisible.mensaje}</p>
          <button
            type="button"
            className="partidos-boton partidos-boton-secundario"
            onClick={() => setReintento((anterior) => anterior + 1)}
          >Reintentar</button>
        </div>
      )}

      {estadoVisible.tipo === "completo" && (
        <>
        <div className="estadisticas-partido-comparativa" role="table" aria-label="Comparativa de estadísticas por equipo">
          <div className="estadisticas-partido-equipos" role="row">
            <span role="columnheader" className="estadisticas-partido-equipo-local">{equipoLocal}</span>
            <span className="estadisticas-partido-equipo-visitante" role="columnheader">{equipoVisitante}</span>
          </div>
          {([
            ["Lanzamientos", "lanzamientos"],
            ["Goles detectados", "golesDetectados"],
          ] as const).map(([etiqueta, campo]) => {
            const local = estadoVisible.estadisticas.local[campo];
            const visitante = estadoVisible.estadisticas.visitante[campo];
            const total = local + visitante;
            const anchoLocal = total === 0 ? 0 : (local / total) * 100;
            const anchoVisitante = total === 0 ? 0 : (visitante / total) * 100;
            return (
              <div className="estadisticas-partido-fila" role="row" key={campo}>
                <span className="estadisticas-partido-valor estadisticas-partido-valor-local" role="cell">{formatoNumero(local)}</span>
                <span className="estadisticas-partido-etiqueta" role="rowheader">{etiqueta}</span>
                <span className="estadisticas-partido-valor estadisticas-partido-valor-visitante" role="cell">{formatoNumero(visitante)}</span>
                <div className="estadisticas-partido-barra-fondo" aria-hidden="true">
                  <span className="estadisticas-partido-barra estadisticas-partido-barra-local" style={{ width: `${anchoLocal}%` }} />
                  <span className="estadisticas-partido-barra estadisticas-partido-barra-visitante" style={{ width: `${anchoVisitante}%` }} />
                </div>
              </div>
            );
          })}
          {(() => {
            const eficaciaLocal = eficaciaEquipo(estadoVisible.estadisticas.local);
            const eficaciaVisitante = eficaciaEquipo(estadoVisible.estadisticas.visitante);
            return (
              <>
                <div className="estadisticas-partido-fila-eficacia" role="row">
                  <span
                    className="estadisticas-partido-valor estadisticas-partido-valor-local"
                    role="cell"
                    aria-label={eficaciaLocal === null ? "Sin lanzamientos" : `Eficacia local: ${formatoPorcentaje(eficaciaLocal)}`}
                  >
                    {eficaciaLocal === null ? "—" : formatoPorcentaje(eficaciaLocal)}
                  </span>
                  <span className="estadisticas-partido-etiqueta" role="rowheader">Eficacia de lanzamiento</span>
                  <span
                    className="estadisticas-partido-valor estadisticas-partido-valor-visitante"
                    role="cell"
                    aria-label={eficaciaVisitante === null ? "Sin lanzamientos" : `Eficacia visitante: ${formatoPorcentaje(eficaciaVisitante)}`}
                  >
                    {eficaciaVisitante === null ? "—" : formatoPorcentaje(eficaciaVisitante)}
                  </span>
                </div>
                <div className="estadisticas-partido-eficacia-barras" aria-hidden="true">
                  <span className="estadisticas-partido-eficacia-pista">
                    <span className="estadisticas-partido-barra-local" style={{ width: `${eficaciaLocal ?? 0}%` }} />
                  </span>
                  <span className="estadisticas-partido-eficacia-pista">
                    <span className="estadisticas-partido-barra-visitante" style={{ width: `${eficaciaVisitante ?? 0}%` }} />
                  </span>
                </div>
              </>
            );
          })()}
          {(() => {
            const local = estadoVisible.estadisticas.local.pases;
            const visitante = estadoVisible.estadisticas.visitante.pases;
            const total = local + visitante;
            const anchoLocal = total === 0 ? 0 : (local / total) * 100;
            const anchoVisitante = total === 0 ? 0 : (visitante / total) * 100;
            return (
              <div className="estadisticas-partido-fila" role="row" key="pases">
                <span className="estadisticas-partido-valor estadisticas-partido-valor-local" role="cell">{formatoNumero(local)}</span>
                <span className="estadisticas-partido-etiqueta" role="rowheader">Pases</span>
                <span className="estadisticas-partido-valor estadisticas-partido-valor-visitante" role="cell">{formatoNumero(visitante)}</span>
                <div className="estadisticas-partido-barra-fondo" aria-hidden="true">
                  <span className="estadisticas-partido-barra estadisticas-partido-barra-local" style={{ width: `${anchoLocal}%` }} />
                  <span className="estadisticas-partido-barra estadisticas-partido-barra-visitante" style={{ width: `${anchoVisitante}%` }} />
                </div>
              </div>
            );
          })()}
        </div>
        <p className="estadisticas-partido-revision">Revisión del análisis · versión {estadoVisible.revision}</p>
        </>
      )}
    </section>
  );
}
