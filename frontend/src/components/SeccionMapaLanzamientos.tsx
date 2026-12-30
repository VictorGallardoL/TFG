import { useMemo, useState } from "react";

export type LanzamientoMapa = {
  id: string;
  equipo: "local" | "visitante";
  periodo: string;
  resultado: "gol" | "no_gol" | "desconocido";
  estadoPosicion: "conocida" | "desconocida";
  posicion: { xMetros: number; yMetros: number } | null;
};

type Props = {
  estado: "sin_resultados" | "sin_datos" | "sin_lanzamientos" | "sin_coordenadas" | "completo";
  lanzamientos: LanzamientoMapa[] | null;
  equipoLocal: string;
  equipoVisitante: string;
};

const lanzamientosVacios: LanzamientoMapa[] = [];

type PuntoVisual = { lanzamiento: LanzamientoMapa; x: number; y: number; origenX: number; origenY: number; separado: boolean };

function puntosSeparados(lanzamientos: LanzamientoMapa[]): PuntoVisual[] {
  const ubicados = lanzamientos.filter((lanzamiento) => lanzamiento.estadoPosicion === "conocida" && lanzamiento.posicion);
  const pendientes = new Set(ubicados);
  const grupos: LanzamientoMapa[][] = [];
  while (pendientes.size > 0) {
    const primero = pendientes.values().next().value as LanzamientoMapa;
    pendientes.delete(primero);
    const grupo = [primero];
    for (let indice = 0; indice < grupo.length; indice += 1) {
      const actual = grupo[indice].posicion!;
      for (const candidato of [...pendientes]) {
        const posicion = candidato.posicion!;
        if (Math.hypot(actual.xMetros - posicion.xMetros, actual.yMetros - posicion.yMetros) <= 0.9) {
          pendientes.delete(candidato);
          grupo.push(candidato);
        }
      }
    }
    grupos.push(grupo);
  }

  const puntos: PuntoVisual[] = [];
  const ocupadas: Array<{ x: number; y: number }> = [];
  const separacionMinima = 1.5;
  const distanciaValida = (x: number, y: number, otras: Array<{ x: number; y: number }>) =>
    x >= 0.66 && x <= 39.34 && y >= 0.66 && y <= 19.34
    && otras.every((punto) => Math.hypot(x - punto.x, y - punto.y) >= separacionMinima);
  const buscarEnReticula = (otras: Array<{ x: number; y: number }>) => {
    for (let fila = 0; fila < 13; fila += 1) {
      for (let columna = 0; columna < 26; columna += 1) {
        const x = 0.66 + columna * 1.52;
        const y = 0.66 + fila * 1.52;
        if (distanciaValida(x, y, otras)) return { x, y };
      }
    }
    return null;
  };

  for (const grupo of grupos) {
    if (grupo.length === 1) {
      const lanzamiento = grupo[0];
      const posicion = lanzamiento.posicion!;
      const libre = distanciaValida(posicion.xMetros, posicion.yMetros, ocupadas)
        ? { x: posicion.xMetros, y: posicion.yMetros }
        : buscarEnReticula(ocupadas);
      if (!libre) continue;
      puntos.push({ lanzamiento, x: libre.x, y: libre.y, origenX: posicion.xMetros, origenY: posicion.yMetros, separado: libre.x !== posicion.xMetros || libre.y !== posicion.yMetros });
      ocupadas.push(libre);
      continue;
    }

    const centro = grupo.reduce((total, lanzamiento) => ({
      x: total.x + lanzamiento.posicion!.xMetros / grupo.length,
      y: total.y + lanzamiento.posicion!.yMetros / grupo.length,
    }), { x: 0, y: 0 });
    const radioNecesario = separacionMinima / (2 * Math.sin(Math.PI / grupo.length));
    const usarReticula = radioNecesario > 9.1;
    const radio = usarReticula ? 0 : radioNecesario;
    const centroX = Math.max(radio + 0.66, Math.min(39.34 - radio, centro.x));
    const centroY = Math.max(radio + 0.66, Math.min(19.34 - radio, centro.y));
    let colocados: Array<{ x: number; y: number }> | null = null;
    if (!usarReticula) {
      for (let fase = 0; fase < 16 && !colocados; fase += 1) {
        const candidatos = grupo.map((_, indice) => {
          const angulo = (2 * Math.PI * indice) / grupo.length - Math.PI / 2 + (fase * Math.PI) / 8;
          return { x: centroX + Math.cos(angulo) * radio, y: centroY + Math.sin(angulo) * radio };
        });
        const propuesta = [...ocupadas];
        const valida = candidatos.every((punto) => {
          const aceptable = distanciaValida(punto.x, punto.y, propuesta);
          if (aceptable) propuesta.push(punto);
          return aceptable;
        });
        if (valida) colocados = candidatos;
      }
    }
    if (!colocados) {
      colocados = [];
      for (const _lanzamiento of grupo) {
        const libre = buscarEnReticula([...ocupadas, ...colocados]);
        if (!libre) break;
        colocados.push(libre);
      }
    }
    grupo.forEach((lanzamiento, indice) => {
      const posicion = lanzamiento.posicion!;
      const punto = colocados![indice];
      if (!punto) return;
      puntos.push({
        lanzamiento,
        x: punto.x,
        y: punto.y,
        origenX: posicion.xMetros,
        origenY: posicion.yMetros,
        separado: true,
      });
      ocupadas.push(punto);
    });
  }
  return puntos;
}

function MarcaLanzamiento({ punto, indice }: { punto: PuntoVisual; indice: number }) {
  const { lanzamiento } = punto;
  const color = lanzamiento.equipo === "local" ? "#116db4" : "#5b778f";
  const relleno = lanzamiento.resultado === "gol" ? color : "#ffffff";
  const guion = lanzamiento.resultado === "desconocido" ? "2 1" : undefined;
  const etiquetaResultado = lanzamiento.resultado === "gol" ? "gol"
    : lanzamiento.resultado === "no_gol" ? "no gol" : "resultado desconocido";
  const etiquetaEquipo = lanzamiento.equipo === "local" ? "local" : "visitante";
  const nombre = `Lanzamiento ${indice + 1}, ${etiquetaEquipo}, ${etiquetaResultado}, ${lanzamiento.posicion?.xMetros} metros de gol A y ${lanzamiento.posicion?.yMetros} metros de banda A${punto.separado ? ", símbolo separado visualmente de otro lanzamiento cercano; coordenada original conservada" : ""}`;

  return (
    <g className="mapa-lanzamientos-punto" role="img" aria-label={nombre} tabIndex={0}>
      {punto.separado && (
        <>
          <line x1={punto.origenX} y1={punto.origenY} x2={punto.x} y2={punto.y} className="mapa-lanzamientos-guia" aria-hidden="true" />
          <circle cx={punto.origenX} cy={punto.origenY} r="0.13" className="mapa-lanzamientos-anclaje" aria-hidden="true" />
        </>
      )}
      {lanzamiento.equipo === "local" ? (
        <circle className="mapa-lanzamientos-marca" cx={punto.x} cy={punto.y} r="0.34" fill={relleno} stroke={color} strokeWidth="0.14" strokeDasharray={guion} />
      ) : (
        <path className="mapa-lanzamientos-marca" d={`M ${punto.x} ${punto.y - 0.42} L ${punto.x + 0.38} ${punto.y} L ${punto.x} ${punto.y + 0.42} L ${punto.x - 0.38} ${punto.y} Z`} fill={relleno} stroke={color} strokeWidth="0.14" strokeDasharray={guion} />
      )}
    </g>
  );
}

export default function SeccionMapaLanzamientos({ estado, lanzamientos, equipoLocal, equipoVisitante }: Props) {
  const [filtro, setFiltro] = useState<"ambos" | "local" | "visitante">("ambos");
  const eventos = lanzamientos ?? lanzamientosVacios;
  const eventosFiltrados = useMemo(() => eventos.filter((evento) => filtro === "ambos" || evento.equipo === filtro), [eventos, filtro]);
  const visibles = useMemo(() => eventosFiltrados.filter((evento) => evento.estadoPosicion === "conocida" && evento.posicion !== null), [eventosFiltrados]);
  const puntos = useMemo(() => puntosSeparados(visibles), [visibles]);
  const sinRepresentar = visibles.length - puntos.length;
  const desconocidos = eventosFiltrados.filter((evento) => evento.estadoPosicion === "desconocida").length;
  const hayFiltros = eventos.length > 0 && (estado === "completo" || estado === "sin_coordenadas");

  return (
    <section className="mapa-lanzamientos" aria-labelledby="mapa-lanzamientos-titulo">
      <div className="mapa-lanzamientos-encabezado">
        <div>
          <h3 id="mapa-lanzamientos-titulo">Localización de lanzamientos</h3>
          <p>Posición de origen sobre una pista de 40 × 20 m.</p>
        </div>
        {hayFiltros && <div className="mapa-lanzamientos-filtros" role="group" aria-label="Filtrar lanzamientos por equipo">
          {([
            ["ambos", "Ambos", "Ambos equipos"],
            ["local", "Local", `Equipo local: ${equipoLocal}`],
            ["visitante", "Visitante", `Equipo visitante: ${equipoVisitante}`],
          ] as const).map(([valor, etiqueta]) => (
            <button
              key={valor}
              type="button"
              aria-label={etiqueta}
              aria-pressed={filtro === valor}
              className={`mapa-lanzamientos-filtro${filtro === valor ? " activo" : ""}`}
              onClick={() => setFiltro(valor)}
            ><span aria-hidden="true">{etiqueta}</span></button>
          ))}
        </div>}
      </div>

      {estado === "sin_resultados" && <div className="estadisticas-partido-vacio mapa-lanzamientos-vacio" role="status"><p>No hay resultados de análisis para localizar lanzamientos.</p></div>}
      {estado === "sin_datos" && <div className="estadisticas-partido-vacio mapa-lanzamientos-vacio" role="status"><p>El análisis disponible no incluye ubicaciones de lanzamientos.</p></div>}
      {estado === "sin_lanzamientos" && <div className="estadisticas-partido-vacio mapa-lanzamientos-vacio" role="status"><p>El análisis está disponible, pero no registra lanzamientos.</p></div>}
      {estado === "sin_coordenadas" && (
        <div className="estadisticas-partido-vacio mapa-lanzamientos-vacio" role="status">
          <p>{eventosFiltrados.length} lanzamiento{eventosFiltrados.length === 1 ? "" : "s"} registrado{eventosFiltrados.length === 1 ? "" : "s"}, sin coordenadas de origen disponibles.</p>
          <p className="mapa-lanzamientos-resumen">Representados: 0 · Sin posición: {desconocidos}</p>
        </div>
      )}
      {estado === "completo" && (
        <>
          <div className="mapa-lanzamientos-leyenda" aria-label="Leyenda de la pista">
            <span><i className="mapa-leyenda-marca local" aria-hidden="true" />{equipoLocal}</span>
            <span><i className="mapa-leyenda-marca visitante" aria-hidden="true" />{equipoVisitante}</span>
            <span><i className="mapa-leyenda-marca gol" aria-hidden="true" />Gol</span>
            <span><i className="mapa-leyenda-marca no-gol" aria-hidden="true" />No gol</span>
            <span><i className="mapa-leyenda-marca desconocido" aria-hidden="true" />Resultado desconocido</span>
          </div>
          <div className="mapa-lanzamientos-pista-contenedor">
            <svg className="mapa-lanzamientos-svg" viewBox="0 0 40 20" role="group" aria-labelledby="pista-titulo pista-descripcion">
              <title id="pista-titulo">Pista de balonmano, 40 por 20 metros</title>
              <desc id="pista-descripcion">El origen está en la esquina de la portería A y la banda A. El eje X va hacia la portería B y el eje Y hacia la banda opuesta. Cada vano de portería mide 3 metros; los trazos cortos hacia el interior solo ilustran el marco y no añaden líneas reglamentarias.</desc>
              <rect className="pista-fondo" x="0" y="0" width="40" height="20" />
              <path className="pista-area-sombreada" d="M 0 2.5 A 6 6 0 0 1 6 8.5 V 11.5 A 6 6 0 0 1 0 17.5 Z M 40 2.5 A 6 6 0 0 0 34 8.5 V 11.5 A 6 6 0 0 0 40 17.5 Z" />
              <path className="pista-linea" d="M 20 0 V 20 M 0 0 H 40 V 20 H 0 Z" />
              <path className="pista-linea-area" d="M 0 2.5 A 6 6 0 0 1 6 8.5 V 11.5 A 6 6 0 0 1 0 17.5 M 40 2.5 A 6 6 0 0 0 34 8.5 V 11.5 A 6 6 0 0 0 40 17.5" />
              <path className="pista-linea-discontinua" d="M 2.958 0 A 9 9 0 0 1 9 8.5 V 11.5 A 9 9 0 0 1 2.958 20 M 37.042 0 A 9 9 0 0 0 31 8.5 V 11.5 A 9 9 0 0 0 37.042 20" />
              <path className="pista-linea-corta" d="M 7 9.5 V 10.5 M 33 9.5 V 10.5 M 4 9.925 V 10.075 M 36 9.925 V 10.075" />
              <path className="pista-porteria" d="M 0 8.5 V 11.5 M 40 8.5 V 11.5" />
              <path className="pista-poste" d="M 0 8.5 H 0.42 M 0 11.5 H 0.42 M 40 8.5 H 39.58 M 40 11.5 H 39.58" />
              {puntos.map((punto, indice) => <MarcaLanzamiento key={punto.lanzamiento.id} punto={punto} indice={indice} />)}
            </svg>
          </div>
          <p className="mapa-lanzamientos-resumen" role="status" aria-live="polite">Representados con este filtro: {puntos.length} · Sin posición: {desconocidos}</p>
          {desconocidos > 0 && <p className="mapa-lanzamientos-desconocidos" role="status">{desconocidos} lanzamiento{desconocidos === 1 ? "" : "s"} sin coordenadas; no se representa{desconocidos === 1 ? "" : "n"} sobre la pista.</p>}
          {sinRepresentar > 0 && <p className="mapa-lanzamientos-desconocidos" role="status">{sinRepresentar} lanzamiento{sinRepresentar === 1 ? "" : "s"} con coordenadas no tiene{sinRepresentar === 1 ? "" : "n"} espacio visual libre en la pista; sus coordenadas reales se conservan en el análisis.</p>}
          {puntos.length === 0 && visibles.length === 0 && desconocidos === 0 && <p className="mapa-lanzamientos-mensaje" role="status">No hay lanzamientos para el equipo seleccionado.</p>}
          <details className="mapa-lanzamientos-ayuda">
            <summary>Cómo leer la pista</summary>
            <p>La posición se mide desde la esquina de la portería A y la banda A. El eje X recorre la pista hacia la portería B (0–40 m); el eje Y cruza hacia la banda opuesta (0–20 m). Esta orientación se mantiene durante todo el partido, incluso después del descanso. Los trazos cortos junto a cada portería solo resaltan su marco.</p>
          </details>
        </>
      )}
    </section>
  );
}
