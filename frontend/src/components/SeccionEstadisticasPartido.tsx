import { useContext, useEffect, useRef, useState } from "react";
import { ArrowRightLeft, Circle, CircleCheck, CircleHelp } from "lucide-react";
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
type EventoCronologia = {
  id: string;
  tipo: "lanzamiento" | "pase";
  equipo: "local" | "visitante";
  periodo: string;
  tiempoVideoMs: number | null;
  tiempoPartidoMs: number | null;
  resultado?: "gol" | "no_gol" | "desconocido";
  estadoPosicion?: "conocida" | "desconocida";
  posicion?: { xMetros: number; yMetros: number } | null;
};
type GrupoMarcadorCronologia = {
  equipo: EventoCronologia["equipo"];
  eventos: EventoCronologia[];
  posicionInicio: number;
  posicionFinal: number;
};
type Localizaciones = {
  estado: "sin_resultados" | "sin_datos" | "sin_lanzamientos" | "sin_coordenadas" | "completo";
  lanzamientos: LanzamientoMapa[] | null;
};
type RespuestaEstadisticas =
  | { estado: "sin_resultados"; estadisticas: null; localizaciones: Localizaciones }
  | { estado: "completo"; revision: number; estadisticas: Estadisticas; localizaciones: Localizaciones; cronologia: { schemaVersion: 1 | 2 | 3; estado: string; eventos: EventoCronologia[] | null } };
type Estado =
  | { tipo: "cargando" }
  | { tipo: "sinResultados"; localizaciones: Localizaciones }
  | { tipo: "completo"; revision: number; estadisticas: Estadisticas; localizaciones: Localizaciones; cronologia: { schemaVersion: 1 | 2 | 3; estado: string; eventos: EventoCronologia[] | null } }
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

function compararIds(a: { id?: unknown }, b: { id?: unknown }) {
  const idA = typeof a.id === "string" ? a.id : "";
  const idB = typeof b.id === "string" ? b.id : "";
  return idA < idB ? -1 : idA > idB ? 1 : 0;
}

function leerRespuesta(
  datos: unknown,
  partidoId: string,
  equipoLocal: string,
  equipoVisitante: string,
): RespuestaEstadisticas | null {
  if (objeto(datos) && !Object.hasOwn(datos, "cronologia") && objeto(datos.localizaciones)) {
    if (datos.estado === "sin_resultados" && datos.localizaciones.estado === "sin_resultados") {
      datos = { ...datos, schemaVersion: null, cronologia: { estado: "sin_resultados", eventos: null } };
    } else if (datos.estado === "completo" && Number.isSafeInteger(datos.revision)) {
      const schemaVersion = datos.localizaciones.estado === "sin_datos" ? 1 : 2;
      const lanzamientos = schemaVersion === 1 ? null : datos.localizaciones.lanzamientos;
      if (schemaVersion === 1 || Array.isArray(lanzamientos)) {
        const lanzamientosLegacy = Array.isArray(lanzamientos) ? lanzamientos as Record<string, unknown>[] : null;
        datos = {
          ...datos,
          schemaVersion,
          cronologia: {
            estado: schemaVersion === 1 ? "sin_eventos_individuales" : lanzamientosLegacy!.length ? "sin_referencias_temporales" : "sin_eventos",
            eventos: schemaVersion === 1 ? null : lanzamientosLegacy!.map((lanzamiento) => ({
              ...lanzamiento,
              id: lanzamiento.id as string,
              tipo: "lanzamiento",
              tiempoVideoMs: null,
              tiempoPartidoMs: null,
            })).sort(compararIds),
          },
        };
      }
    }
  }
  if (!objeto(datos) || datos.partidoId !== partidoId
    || datos.equipoLocal !== equipoLocal || datos.equipoVisitante !== equipoVisitante
    || !["completo", "sin_resultados"].includes(String(datos.estado))) return null;

  if (datos.estado === "sin_resultados" && datos.estadisticas === null
    && objeto(datos.cronologia) && datos.cronologia.estado === "sin_resultados"
    && datos.cronologia.eventos === null) {
    return { estado: "sin_resultados", estadisticas: null, localizaciones: { estado: "sin_resultados", lanzamientos: null } };
  }
  if (datos.estado !== "completo" || !Number.isSafeInteger(datos.revision) || (datos.revision as number) < 1
    || !objeto(datos.estadisticas)
    || !leerEquipo(datos.estadisticas.local)
    || !leerEquipo(datos.estadisticas.visitante)
    || !objeto(datos.cronologia) || ![1, 2, 3].includes(Number(datos.schemaVersion))) return null;

  const schemaVersion = datos.schemaVersion as 1 | 2 | 3;
  const tiemposPeriodo = new Set(["primera_parte", "segunda_parte", "prorroga_1", "prorroga_2", "desempate_7m"]);
  const conteos = {
    local: { lanzamientos: 0, golesDetectados: 0, pases: 0 },
    visitante: { lanzamientos: 0, golesDetectados: 0, pases: 0 },
  };
  let eventos: EventoCronologia[] | null = null;
  if (schemaVersion === 1) {
    if (datos.cronologia.estado !== "sin_eventos_individuales" || datos.cronologia.eventos !== null) return null;
  } else {
    if (!Array.isArray(datos.cronologia.eventos)) return null;
    eventos = [];
    const ids = new Set<string>();
    for (const original of datos.cronologia.eventos) {
      if (!objeto(original) || typeof original.id !== "string" || !original.id || original.id.length > 100
        || ids.has(original.id) || !["lanzamiento", "pase"].includes(String(original.tipo))
        || !["local", "visitante"].includes(String(original.equipo)) || typeof original.periodo !== "string" || !tiemposPeriodo.has(original.periodo)
        || (original.tiempoVideoMs !== null && (!Number.isSafeInteger(original.tiempoVideoMs) || Number(original.tiempoVideoMs) < 0))
        || (original.tiempoPartidoMs !== null && (!Number.isSafeInteger(original.tiempoPartidoMs) || Number(original.tiempoPartidoMs) < 0))) return null;
      ids.add(original.id);
      const base = {
        id: original.id,
        tipo: original.tipo as EventoCronologia["tipo"],
        equipo: original.equipo as EventoCronologia["equipo"],
        periodo: original.periodo,
        tiempoVideoMs: original.tiempoVideoMs as number | null,
        tiempoPartidoMs: original.tiempoPartidoMs as number | null,
      };
      if (base.tipo === "pase") {
        if (Object.keys(original).length !== 6) return null;
        eventos.push(base);
        conteos[base.equipo].pases += 1;
        continue;
      }
      const pos = objeto(original.posicion) ? original.posicion : null;
      const desconocida = original.estadoPosicion === "desconocida" && original.posicion === null;
      const posicionValida = original.estadoPosicion === "conocida" && pos !== null && Object.keys(pos).length === 2
        && Number.isFinite(pos.xMetros) && Number(pos.xMetros) >= 0 && Number(pos.xMetros) <= 40
        && Number.isFinite(pos.yMetros) && Number(pos.yMetros) >= 0 && Number(pos.yMetros) <= 20;
      if (Object.keys(original).length !== 9 || !["gol", "no_gol", "desconocido"].includes(String(original.resultado))
        || (!desconocida && !posicionValida)) return null;
      const evento: EventoCronologia = {
        ...base,
        resultado: original.resultado as EventoCronologia["resultado"],
        estadoPosicion: desconocida ? "desconocida" : "conocida",
        posicion: posicionValida ? { xMetros: pos!.xMetros as number, yMetros: pos!.yMetros as number } : null,
      };
      eventos.push(evento);
      conteos[base.equipo].lanzamientos += 1;
      if (evento.resultado === "gol") conteos[base.equipo].golesDetectados += 1;
    }
  }

  if (eventos) {
    const ordenados = [...eventos].sort((a, b) => {
      if (a.tiempoVideoMs === null) return b.tiempoVideoMs === null ? compararIds(a, b) : 1;
      if (b.tiempoVideoMs === null) return -1;
      return a.tiempoVideoMs - b.tiempoVideoMs || compararIds(a, b);
    });
    if (eventos.some((evento, index) => evento !== ordenados[index])) return null;
    const estadoCronologia = String(datos.cronologia.estado);
    if (!["disponible", "sin_referencias_temporales", "sin_eventos"].includes(estadoCronologia)
      || (estadoCronologia === "sin_eventos") !== (eventos.length === 0)
      || (estadoCronologia === "disponible" && !eventos.some((evento) => evento.tiempoVideoMs !== null))
      || (estadoCronologia === "sin_referencias_temporales" && (eventos.length === 0 || eventos.some((evento) => evento.tiempoVideoMs !== null)))) return null;
    if (schemaVersion === 2 && eventos.some((evento) => evento.tiempoVideoMs !== null || evento.tiempoPartidoMs !== null)) return null;
  }

  const estadisticas = datos.estadisticas as Record<"local" | "visitante", EstadisticasEquipo>;
  for (const equipo of ["local", "visitante"] as const) {
    const agregado = estadisticas[equipo];
    if (eventos && conteos[equipo].lanzamientos !== agregado.lanzamientos) return null;
    if (schemaVersion === 3 && eventos
      && (conteos[equipo].golesDetectados !== agregado.golesDetectados || conteos[equipo].pases !== agregado.pases)) return null;
  }
  const lanzamientos = eventos?.filter((evento) => evento.tipo === "lanzamiento").map((evento): LanzamientoMapa => ({
    id: evento.id,
    equipo: evento.equipo,
    periodo: evento.periodo,
    resultado: evento.resultado!,
    estadoPosicion: evento.estadoPosicion!,
    posicion: evento.posicion ?? null,
  })) ?? null;
  const estadoLocalizaciones: Localizaciones["estado"] = schemaVersion === 1
    ? "sin_datos"
    : lanzamientos?.length === 0
      ? "sin_lanzamientos"
      : lanzamientos?.every((evento) => evento.estadoPosicion === "desconocida")
        ? "sin_coordenadas"
        : "completo";
  const estadoCronologia = schemaVersion === 1 ? "sin_eventos_individuales" : String(datos.cronologia.estado);

  return {
    estado: "completo",
    revision: datos.revision as number,
    localizaciones: { estado: estadoLocalizaciones, lanzamientos },
    cronologia: { schemaVersion, estado: estadoCronologia, eventos },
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

function formatoTiempo(milisegundos: number) {
  const segundos = Math.floor(milisegundos / 1000);
  return `${String(Math.floor(segundos / 60)).padStart(2, "0")}:${String(segundos % 60).padStart(2, "0")}.${String(milisegundos % 1000).padStart(3, "0")}`;
}

function pasoEjeTemporal(rango: number) {
  const pasos = [100, 200, 500, 1_000, 2_000, 5_000, 10_000, 15_000, 30_000, 60_000, 120_000, 300_000, 600_000, 900_000, 1_800_000, 3_600_000, 7_200_000];
  const objetivo = rango / 6;
  return pasos.find((paso) => paso >= objetivo) ?? pasos[pasos.length - 1];
}

function marcasEjeTemporal(inicio: number, fin: number) {
  if (inicio === fin) return [{ tiempo: inicio, paso: 0 }];
  const paso = pasoEjeTemporal(fin - inicio);
  const primeraMarca = Math.ceil(inicio / paso) * paso;
  const marcas: Array<{ tiempo: number; paso: number }> = [];
  for (let tiempo = primeraMarca; tiempo <= fin; tiempo += paso) {
    marcas.push({ tiempo, paso });
  }
  return marcas.length ? marcas : [{ tiempo: inicio, paso }, { tiempo: fin, paso }];
}

function formatoMarcaEje(milisegundos: number, paso: number) {
  if (paso < 1_000 || milisegundos % 1_000 !== 0) return formatoTiempo(milisegundos);
  const segundos = Math.floor(milisegundos / 1_000);
  return `${String(Math.floor(segundos / 60)).padStart(2, "0")}:${String(segundos % 60).padStart(2, "0")}`;
}

function formatoPeriodo(periodo: string) {
  return ({
    primera_parte: "Primera parte",
    segunda_parte: "Segunda parte",
    prorroga_1: "Primera prórroga",
    prorroga_2: "Segunda prórroga",
    desempate_7m: "Desempate de 7 m",
  } as Record<string, string>)[periodo] ?? "Período no disponible";
}

type Props = { partidoId: string; equipoLocal: string; equipoVisitante: string };

export default function SeccionEstadisticasPartido({ partidoId, equipoLocal, equipoVisitante }: Props) {
  const cierreSesion = useContext(CierreSesionContexto);
  const [estado, setEstado] = useState<{ clave: string; resultado: Estado }>({
    clave: "",
    resultado: { tipo: "cargando" },
  });
  const [reintento, setReintento] = useState(0);
  const [anchoPistaTemporal, setAnchoPistaTemporal] = useState(0);
  const [hayDesbordamientoCronologia, setHayDesbordamientoCronologia] = useState(false);
  const secuencia = useRef(0);
  const pistaTemporalRef = useRef<HTMLDivElement | null>(null);
  const scrollCronologiaRef = useRef<HTMLDivElement | null>(null);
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
        let respuesta = await fetch(`/api/v1/partidos/${encodeURIComponent(partidoId)}/cronologia`, {
          credentials: "same-origin",
          cache: "no-store",
          redirect: "error",
          signal: controlador.signal,
        });
        if (respuesta.status === 404) {
          respuesta = await fetch(`/api/v1/partidos/${encodeURIComponent(partidoId)}/analisis-visualizacion`, {
            credentials: "same-origin",
            cache: "no-store",
            redirect: "error",
            signal: controlador.signal,
          });
        }
        if (respuesta.status !== 200) throw new Error("Respuesta de estadísticas no disponible");
        const datos = leerRespuesta(await leerJson(respuesta), partidoId, equipoLocal, equipoVisitante);
        if (!datos) throw new Error("Respuesta de estadísticas no válida");
        if (!esActual()) return;
        setEstado({
          clave: claveConsulta,
          resultado: datos.estado === "sin_resultados"
            ? { tipo: "sinResultados", localizaciones: datos.localizaciones }
            : { tipo: "completo", revision: datos.revision, estadisticas: datos.estadisticas, localizaciones: datos.localizaciones, cronologia: datos.cronologia },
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

  useEffect(() => {
    const pista = pistaTemporalRef.current;
    const scroll = scrollCronologiaRef.current;
    if (!pista || !scroll) return;
    const canvas = scroll.querySelector<HTMLElement>(".cronologia-partido-canvas");
    const actualizarAnchos = () => {
      setAnchoPistaTemporal(pista.clientWidth);
      setHayDesbordamientoCronologia(scroll.scrollWidth > scroll.clientWidth + 1);
    };
    actualizarAnchos();
    const observador = new ResizeObserver(actualizarAnchos);
    observador.observe(pista);
    observador.observe(scroll);
    if (canvas) observador.observe(canvas);
    return () => observador.disconnect();
  }, [estado.clave, estado.resultado.tipo, estadoCierre, identidad]);

  if (!identidad || !cierreSesion || estadoCierre === "enCurso") return null;
  const estadoVisible: Estado = estado.clave === claveConsulta ? estado.resultado : { tipo: "cargando" };
  const eventos = estadoVisible.tipo === "completo" ? estadoVisible.cronologia.eventos ?? [] : [];
  const lanzamientosTemporizados = eventos.filter((evento) => evento.tipo === "lanzamiento" && evento.tiempoVideoMs !== null);
  const tiemposVideo = lanzamientosTemporizados.map((evento) => evento.tiempoVideoMs!);
  const tiempoInicial = tiemposVideo.length ? Math.min(...tiemposVideo) : null;
  const tiempoFinal = tiemposVideo.length ? Math.max(...tiemposVideo) : null;
  const marcasTemporales = tiempoInicial === null || tiempoFinal === null
    ? []
    : marcasEjeTemporal(tiempoInicial, tiempoFinal);
  const umbralSeparacionVisual = (126 / Math.max(anchoPistaTemporal, 652)) * 100;
  const gruposMarcadores: GrupoMarcadorCronologia[] = [];
  if (tiempoInicial !== null && tiempoFinal !== null) {
    const posicionEnEje = (tiempo: number) => tiempoInicial === tiempoFinal
      ? 50
      : ((tiempo - tiempoInicial) / (tiempoFinal - tiempoInicial)) * 100;
    for (const equipo of ["local", "visitante"] as const) {
      const porTiempo = lanzamientosTemporizados
        .filter((evento) => evento.equipo === equipo)
        .sort((a, b) => a.tiempoVideoMs! - b.tiempoVideoMs! || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      for (const evento of porTiempo) {
        const posicion = posicionEnEje(evento.tiempoVideoMs!);
        const ultimoGrupo = gruposMarcadores.at(-1);
        if (ultimoGrupo?.equipo === equipo && posicion - ultimoGrupo.posicionInicio <= umbralSeparacionVisual) {
          ultimoGrupo.eventos.push(evento);
          ultimoGrupo.posicionFinal = posicion;
        } else {
          gruposMarcadores.push({ equipo, eventos: [evento], posicionInicio: posicion, posicionFinal: posicion });
        }
      }
    }
  }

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
      <section className="cronologia-partido" aria-labelledby="cronologia-partido-titulo">
        <div className="cronologia-partido-encabezado">
          <div>
            <h3 id="cronologia-partido-titulo">Cronología del partido</h3>
            <p>Lanzamientos por equipo; el registro conserva también los pases.</p>
          </div>
        </div>
        {estadoVisible.tipo === "cargando" && <p className="cronologia-partido-mensaje" role="status" aria-live="polite">Cargando cronología…</p>}
        {estadoVisible.tipo === "error" && <p className="cronologia-partido-vacio" role="status">No se pudo cargar la cronología de esta revisión.</p>}
        {estadoVisible.tipo === "sinResultados" && <p className="cronologia-partido-vacio" role="status">No hay resultados de análisis para consultar eventos.</p>}
        {estadoVisible.tipo === "completo" && estadoVisible.cronologia.schemaVersion === 1 && (
          <p className="cronologia-partido-vacio" role="status">La revisión {estadoVisible.revision} no contiene eventos individuales para consultar.</p>
        )}
        {estadoVisible.tipo === "completo" && estadoVisible.cronologia.schemaVersion !== 1 && eventos.length === 0 && (
          <p className="cronologia-partido-vacio" role="status">La revisión {estadoVisible.revision} no registra eventos.</p>
        )}
        {estadoVisible.tipo === "completo" && estadoVisible.cronologia.schemaVersion !== 1 && eventos.length > 0 && (
          <>
            {lanzamientosTemporizados.length === 0 ? (
              <p className="cronologia-partido-vacio" role="status">No hay lanzamientos con referencia de vídeo conocida para situar en el eje. Los eventos se conservan en el registro.</p>
            ) : (
              <div className="cronologia-partido-grafico">
                <div className="cronologia-partido-scroll" ref={scrollCronologiaRef} role="region" aria-label="Eje temporal compartido por los dos equipos" tabIndex={0}>
                  <div className="cronologia-partido-canvas" role="group" aria-label="Cronología horizontal de lanzamientos">
                    <div className="cronologia-partido-equipo cronologia-partido-equipo-local" role="group" aria-label={`Equipo local: ${equipoLocal}`} title={equipoLocal}>
                      <span>Local</span><strong>{equipoLocal}</strong>
                    </div>
                    <div className="cronologia-partido-equipo cronologia-partido-equipo-visitante" role="group" aria-label={`Equipo visitante: ${equipoVisitante}`} title={equipoVisitante}>
                      <span>Visitante</span><strong>{equipoVisitante}</strong>
                    </div>
                    <div
                      className="cronologia-partido-pista-compartida"
                      ref={pistaTemporalRef}
                      data-ancho-pista={anchoPistaTemporal}
                      data-tiempo-inicial-ms={tiempoInicial ?? ""}
                      data-tiempo-final-ms={tiempoFinal ?? ""}
                    >
                      <span className="cronologia-partido-zona cronologia-partido-zona-local" aria-hidden="true" />
                      <span className="cronologia-partido-zona cronologia-partido-zona-visitante" aria-hidden="true" />
                      <span className="cronologia-partido-eje-central" aria-hidden="true" />
                      {marcasTemporales.map((marca, indice) => {
                        const posicion = tiempoInicial === tiempoFinal ? 50 : ((marca.tiempo - tiempoInicial!) / (tiempoFinal! - tiempoInicial!)) * 100;
                        const alineacion = indice === 0 ? " inicio" : indice === marcasTemporales.length - 1 ? " final" : "";
                        return (
                          <span className={`cronologia-partido-tick${alineacion}`} style={{ left: `${posicion}%` }} key={`${indice}-${Math.round(marca.tiempo)}`}>
                            <span>{formatoMarcaEje(Math.round(marca.tiempo), marca.paso)}</span>
                          </span>
                        );
                      })}
                    {gruposMarcadores.map((grupo, indice) => {
                      const nombre = grupo.equipo === "local" ? equipoLocal : equipoVisitante;
                      const inicio = grupo.eventos[0].tiempoVideoMs!;
                      const fin = grupo.eventos[grupo.eventos.length - 1].tiempoVideoMs!;
                      const anchoRangoPx = ((grupo.posicionFinal - grupo.posicionInicio) * Math.max(anchoPistaTemporal, 652)) / 100;
                      const goles = grupo.eventos.filter((evento) => evento.resultado === "gol").length;
                      const desconocidos = grupo.eventos.filter((evento) => evento.resultado === "desconocido").length;
                      const sinGol = grupo.eventos.length - goles - desconocidos;
                      const claseResultado = grupo.eventos.length === 1
                        ? grupo.eventos[0].resultado
                        : goles > 0 ? "grupo-gol" : desconocidos > 0 ? "grupo-desconocido" : "grupo-no_gol";
                      const detalleGrupo = grupo.eventos.length === 1
                        ? grupo.eventos[0].resultado === "gol" ? "gol" : grupo.eventos[0].resultado === "no_gol" ? "lanzamiento sin gol" : "resultado desconocido"
                        : `${grupo.eventos.length} lanzamientos agrupados; ${goles} goles, ${sinGol} sin gol y ${desconocidos} resultados desconocidos`;
                      const intervalo = grupo.eventos.length === 1
                        ? `instante ${formatoTiempo(inicio)}`
                        : `intervalo de ${formatoTiempo(inicio)} a ${formatoTiempo(fin)}`;
                      const etiquetaMarcador = `${nombre}: ${detalleGrupo}; ${intervalo}. Los instantes individuales figuran en el registro.`;
                      return (
                        <span
                          className={`cronologia-partido-grupo cronologia-partido-grupo-${grupo.equipo} cronologia-partido-grupo-${claseResultado}${grupo.eventos.length > 1 ? " multiple" : ""}`}
                          style={{ left: `calc(${grupo.posicionInicio}% - 63px)`, width: "126px" }}
                          data-tiempo-video-inicio-ms={inicio}
                          data-tiempo-video-fin-ms={fin}
                          data-posicion-eje-inicio={grupo.posicionInicio}
                          key={`${grupo.equipo}-${indice}-${grupo.eventos[0].id}`}
                          role="img"
                          tabIndex={0}
                          aria-label={etiquetaMarcador}
                          title={etiquetaMarcador}
                        >
                          <span className="cronologia-partido-conector" aria-hidden="true" />
                          {anchoRangoPx > 0 && <span className="cronologia-partido-rango-grupo" style={{ width: `${anchoRangoPx}px` }} aria-hidden="true" />}
                          <span className="cronologia-partido-marcador" aria-hidden="true">
                            {grupo.eventos.length > 1 ? (
                              <span className="cronologia-partido-composicion">
                                <span className="cronologia-partido-composicion-goles"><CircleCheck size={10} strokeWidth={2.8} />{goles}</span>
                                <span className="cronologia-partido-composicion-sin-gol"><Circle size={9} strokeWidth={2} />{sinGol}</span>
                                <span className="cronologia-partido-composicion-desconocidos"><CircleHelp size={10} strokeWidth={2.2} />{desconocidos}</span>
                              </span>
                            )
                              : grupo.eventos[0].resultado === "gol" ? <CircleCheck size={19} strokeWidth={2.7} />
                                : grupo.eventos[0].resultado === "no_gol" ? <Circle size={12} strokeWidth={1.8} />
                                  : <CircleHelp size={18} strokeWidth={2.2} />}
                          </span>
                        </span>
                      );
                    })}
                  </div>
                  </div>
                </div>
                <ul className="cronologia-partido-leyenda" aria-label="Leyenda de resultados">
                  <li><span className="cronologia-partido-leyenda-gol"><CircleCheck size={17} aria-hidden="true" /></span>Gol</li>
                  <li><span className="cronologia-partido-leyenda-no-gol"><Circle size={16} aria-hidden="true" /></span>Lanzamiento sin gol</li>
                  <li><span className="cronologia-partido-leyenda-desconocido"><CircleHelp size={17} aria-hidden="true" /></span>Resultado desconocido</li>
                </ul>
                <p className="cronologia-partido-nota-eje">El eje abarca desde el primer hasta el último lanzamiento con tiempo de vídeo disponible.</p>
              </div>
            )}
            {hayDesbordamientoCronologia && lanzamientosTemporizados.length > 0 && (
              <p className="cronologia-partido-aviso-scroll" role="status">Desliza horizontalmente para recorrer el eje.</p>
            )}
            <div className="cronologia-partido-registro-encabezado">
              <h4 id="cronologia-partido-registro-titulo">Registro detallado de eventos</h4>
              <span>{formatoNumero(eventos.length)} eventos</span>
            </div>
            <div className="cronologia-partido-registro" role="region" aria-labelledby="cronologia-partido-registro-titulo" tabIndex={0}>
              <ol className="cronologia-partido-registro-lista">
                {eventos.map((evento) => {
                  const nombreEquipo = evento.equipo === "local" ? equipoLocal : equipoVisitante;
                  const esGol = evento.tipo === "lanzamiento" && evento.resultado === "gol";
                  const sinGol = evento.tipo === "lanzamiento" && evento.resultado === "no_gol";
                  const resultadoDesconocido = evento.tipo === "lanzamiento" && evento.resultado === "desconocido";
                  const etiquetaResultado = esGol ? "Gol" : sinGol ? "Sin gol" : resultadoDesconocido ? "Resultado desconocido" : null;
                  return (
                    <li className="cronologia-partido-registro-fila" key={evento.id}>
                      <span className={`cronologia-partido-registro-icono${esGol ? " es-gol" : sinGol ? " sin-gol" : resultadoDesconocido ? " resultado-desconocido" : " es-pase"}`} aria-hidden="true">
                        {evento.tipo === "pase" ? <ArrowRightLeft size={17} />
                          : esGol ? <CircleCheck size={18} />
                            : sinGol ? <Circle size={16} /> : <CircleHelp size={17} />}
                      </span>
                      <span className="cronologia-partido-registro-detalle">
                        <strong>{evento.tipo === "pase" ? "Pase" : "Lanzamiento"}</strong>
                        <span className={`cronologia-partido-registro-equipo cronologia-partido-registro-equipo-${evento.equipo}`}>{nombreEquipo}{evento.periodo ? ` · ${formatoPeriodo(evento.periodo)}` : ""}</span>
                      </span>
                      <span className="cronologia-partido-registro-tiempos">
                        {evento.tiempoVideoMs === null
                          ? <span>Vídeo no disponible</span>
                          : <time dateTime={`PT${(evento.tiempoVideoMs / 1000).toFixed(3)}S`}>Vídeo {formatoTiempo(evento.tiempoVideoMs)}</time>}
                        {evento.tiempoPartidoMs !== null && <time dateTime={`PT${(evento.tiempoPartidoMs / 1000).toFixed(3)}S`}>Partido {formatoTiempo(evento.tiempoPartidoMs)}</time>}
                      </span>
                      {etiquetaResultado && <span className={`cronologia-partido-registro-resultado${esGol ? " es-gol" : sinGol ? " sin-gol" : " desconocido"}`}>{etiquetaResultado}</span>}
                    </li>
                  );
                })}
              </ol>
            </div>
          </>
        )}
      </section>
    </section>
  );
}
