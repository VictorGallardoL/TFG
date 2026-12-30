import { useContext, useEffect, useRef, useState } from "react";
import {
  CierreSesionContexto,
  obtenerIdSesionActual,
  plazoAutenticacion,
  registrarPreparadorCierreSesion,
} from "../autenticacion";
import SeccionMapaLanzamientos, { type LanzamientoMapa } from "./SeccionMapaLanzamientos";

type EstadisticasEquipo = {
  lanzamientos: number;
  golesDetectados: number;
  pases: number;
};
type Estadisticas = { local: EstadisticasEquipo; visitante: EstadisticasEquipo };
type Localizaciones = {
  estado: "sin_resultados" | "sin_datos" | "sin_lanzamientos" | "sin_coordenadas" | "completo";
  lanzamientos: LanzamientoMapa[] | null;
};
type RespuestaEstadisticas =
  | { estado: "sin_resultados"; estadisticas: null; localizaciones: Localizaciones }
  | { estado: "completo"; revision: number; estadisticas: Estadisticas; localizaciones: Localizaciones };
type Estado =
  | { tipo: "cargando" }
  | { tipo: "sinResultados"; localizaciones: Localizaciones }
  | { tipo: "completo"; revision: number; estadisticas: Estadisticas; localizaciones: Localizaciones }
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

  if (datos.estado === "sin_resultados" && datos.estadisticas === null
    && objeto(datos.localizaciones) && datos.localizaciones.estado === "sin_resultados"
    && datos.localizaciones.lanzamientos === null) {
    return { estado: "sin_resultados", estadisticas: null, localizaciones: { estado: "sin_resultados", lanzamientos: null } };
  }
  if (datos.estado !== "completo" || !Number.isSafeInteger(datos.revision) || (datos.revision as number) < 1
    || !objeto(datos.estadisticas)
    || !leerEquipo(datos.estadisticas.local)
    || !leerEquipo(datos.estadisticas.visitante)
    || !objeto(datos.localizaciones)
    || !["sin_datos", "sin_lanzamientos", "sin_coordenadas", "completo"].includes(String(datos.localizaciones.estado))) return null;

  const estadoLocalizaciones = datos.localizaciones.estado as Localizaciones["estado"];
  let lanzamientos: LanzamientoMapa[] | null = null;
  if (estadoLocalizaciones === "sin_datos") {
    if (datos.localizaciones.lanzamientos !== null) return null;
  } else {
    if (!Array.isArray(datos.localizaciones.lanzamientos)) return null;
    const leidos: LanzamientoMapa[] = [];
    for (const lanzamiento of datos.localizaciones.lanzamientos) {
      if (!objeto(lanzamiento) || Object.keys(lanzamiento).length !== 6
        || typeof lanzamiento.id !== "string" || !lanzamiento.id
        || !["local", "visitante"].includes(String(lanzamiento.equipo))
        || typeof lanzamiento.periodo !== "string"
        || !["gol", "no_gol", "desconocido"].includes(String(lanzamiento.resultado))) return null;
      const desconocida = lanzamiento.estadoPosicion === "desconocida" && lanzamiento.posicion === null;
      const posicionValida = lanzamiento.estadoPosicion === "conocida" && objeto(lanzamiento.posicion)
        && Object.keys(lanzamiento.posicion).length === 2
        && Number.isFinite(lanzamiento.posicion.xMetros) && Number(lanzamiento.posicion.xMetros) >= 0 && Number(lanzamiento.posicion.xMetros) <= 40
        && Number.isFinite(lanzamiento.posicion.yMetros) && Number(lanzamiento.posicion.yMetros) >= 0 && Number(lanzamiento.posicion.yMetros) <= 20;
      if (!desconocida && !posicionValida) return null;
      const posicion = posicionValida ? lanzamiento.posicion as Record<string, unknown> : null;
      leidos.push({
        id: lanzamiento.id,
        equipo: lanzamiento.equipo as LanzamientoMapa["equipo"],
        periodo: lanzamiento.periodo,
        resultado: lanzamiento.resultado as LanzamientoMapa["resultado"],
        estadoPosicion: desconocida ? "desconocida" : "conocida",
        posicion: posicion ? {
          xMetros: posicion.xMetros as number,
          yMetros: posicion.yMetros as number,
        } : null,
      });
    }
    const tieneCoordenadas = leidos.some((evento) => evento.estadoPosicion === "conocida");
    if (leidos.filter((evento) => evento.equipo === "local").length !== datos.estadisticas.local.lanzamientos
      || leidos.filter((evento) => evento.equipo === "visitante").length !== datos.estadisticas.visitante.lanzamientos
      || (estadoLocalizaciones === "sin_lanzamientos" && leidos.length !== 0)
      || (estadoLocalizaciones === "sin_coordenadas" && (leidos.length === 0 || tieneCoordenadas))
      || (estadoLocalizaciones === "completo" && !tieneCoordenadas)) return null;
    lanzamientos = leidos;
  }

  return {
    estado: "completo",
    revision: datos.revision as number,
    localizaciones: { estado: estadoLocalizaciones, lanzamientos },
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
        const respuesta = await fetch(`/api/v1/partidos/${encodeURIComponent(partidoId)}/analisis-visualizacion`, {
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
            ? { tipo: "sinResultados", localizaciones: datos.localizaciones }
            : { tipo: "completo", revision: datos.revision, estadisticas: datos.estadisticas, localizaciones: datos.localizaciones },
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
      {estadoVisible.tipo === "sinResultados" && (
        <SeccionMapaLanzamientos estado="sin_resultados" lanzamientos={null} equipoLocal={equipoLocal} equipoVisitante={equipoVisitante} />
      )}
      {estadoVisible.tipo === "completo" && (
        <SeccionMapaLanzamientos
          estado={estadoVisible.localizaciones.estado === "sin_resultados" ? "sin_datos" : estadoVisible.localizaciones.estado}
          lanzamientos={estadoVisible.localizaciones.lanzamientos}
          equipoLocal={equipoLocal}
          equipoVisitante={equipoVisitante}
        />
      )}
    </section>
  );
}
