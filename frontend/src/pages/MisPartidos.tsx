import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { Link, useLocation } from "react-router";
import { CalendarDays, MapPin, Plus, Search, Shield, X } from "lucide-react";
import {
  CierreSesionContexto,
  guardarIdSesionActual,
  invalidarIdSesionActual,
  obtenerIdSesionActual,
  plazoAutenticacion,
  registrarPreparadorCierreSesion,
} from "../autenticacion";
import "../MisPartidos.css";

type Marcador = { local: number; visitante: number };
type Partido = {
  id: string;
  equipoLocal: string;
  equipoVisitante: string;
  fecha: string;
  ubicacion?: string;
  marcador?: Marcador;
};
type Estado = "cargando" | "cargado" | "vacio" | "error" | "oculto";
type Sesion = { id: string; rol: string };
type ResultadoSolicitud<T> =
  | { tipo: "respuesta"; valor: T }
  | { tipo: "timeout" }
  | { tipo: "cancelada" }
  | { tipo: "error" };

const mensajeError = "No se pudo cargar el listado de partidos. Comprueba tu conexión e inténtalo de nuevo.";

function objeto(datos: unknown): datos is Record<string, unknown> {
  return Boolean(datos && typeof datos === "object" && !Array.isArray(datos));
}

function fechaValida(fecha: unknown): fecha is string {
  if (typeof fecha !== "string") return false;
  const partes = /^(\d{4})-(\d{2})-(\d{2})$/.exec(fecha);
  if (!partes) return false;
  const anio = Number(partes[1]);
  const mes = Number(partes[2]);
  const dia = Number(partes[3]);
  if (anio < 1 || mes < 1 || mes > 12) return false;
  const bisiesto = anio % 4 === 0 && (anio % 100 !== 0 || anio % 400 === 0);
  const dias = [31, bisiesto ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return dia >= 1 && dia <= dias[mes - 1];
}

function leerPartido(datos: unknown): Partido | null {
  if (!objeto(datos)) return null;
  const permitidas = ["id", "equipoLocal", "equipoVisitante", "fecha", "ubicacion", "marcador"];
  if (Object.keys(datos).some((clave) => !permitidas.includes(clave))) return null;
  const { id, equipoLocal, equipoVisitante, fecha } = datos;
  if (typeof id !== "string" || !/^[a-f\d]{24}$/i.test(id)
    || typeof equipoLocal !== "string" || !equipoLocal.trim() || equipoLocal !== equipoLocal.trim() || [...equipoLocal].length > 100
    || typeof equipoVisitante !== "string" || !equipoVisitante.trim() || equipoVisitante !== equipoVisitante.trim() || [...equipoVisitante].length > 100
    || !fechaValida(fecha)) return null;

  let ubicacion: string | undefined;
  if (Object.hasOwn(datos, "ubicacion")) {
    if (typeof datos.ubicacion !== "string" || datos.ubicacion !== datos.ubicacion.trim() || [...datos.ubicacion].length > 150) return null;
    ubicacion = datos.ubicacion || undefined;
  }

  let marcador: Marcador | undefined;
  if (Object.hasOwn(datos, "marcador")) {
    if (!objeto(datos.marcador)
      || Object.keys(datos.marcador).length !== 2
      || !Object.hasOwn(datos.marcador, "local")
      || !Object.hasOwn(datos.marcador, "visitante")
      || !Number.isSafeInteger(datos.marcador.local) || (datos.marcador.local as number) < 0
      || !Number.isSafeInteger(datos.marcador.visitante) || (datos.marcador.visitante as number) < 0) return null;
    marcador = { local: datos.marcador.local as number, visitante: datos.marcador.visitante as number };
  }

  return { id, equipoLocal, equipoVisitante, fecha, ...(ubicacion ? { ubicacion } : {}), ...(marcador ? { marcador } : {}) };
}

function leerPartidos(datos: unknown): Partido[] | null {
  if (!objeto(datos) || Object.keys(datos).length !== 1 || !Array.isArray(datos.partidos)) return null;
  const partidos = datos.partidos.map(leerPartido);
  return partidos.some((partido) => partido === null) ? null : partidos as Partido[];
}

function leerSesion(datos: unknown): Sesion | null {
  if (!objeto(datos) || !objeto(datos.usuario)) return null;
  const { id, rol } = datos.usuario;
  return typeof id === "string" && id.length > 0 && typeof rol === "string" && rol.length > 0
    ? { id, rol }
    : null;
}

function formatearFecha(fecha: string) {
  const [anio, mes, dia] = fecha.split("-").map(Number);
  return new Intl.DateTimeFormat("es-ES", { dateStyle: "long", timeZone: "UTC" })
    .format(new Date(Date.UTC(anio, mes - 1, dia)));
}

function normalizarBusqueda(texto: string) {
  return texto.trim().normalize("NFD").replace(/\p{Diacritic}/gu, "").toLocaleLowerCase("es-ES");
}

function solicitar<T>(
  trabajo: (signal: AbortSignal) => Promise<T>,
  alTerminar: (resultado: ResultadoSolicitud<T>) => void,
) {
  const controlador = new AbortController();
  let termino = false;
  let temporizador = 0;
  let cancelar!: () => void;
  const cancelacion = new Promise<ResultadoSolicitud<T>>((resolver) => {
    cancelar = () => resolver({ tipo: "cancelada" });
  });
  const vencimiento = new Promise<ResultadoSolicitud<T>>((resolver) => {
    temporizador = window.setTimeout(() => {
      controlador.abort();
      resolver({ tipo: "timeout" });
    }, plazoAutenticacion);
  });
  const operacion = trabajo(controlador.signal)
    .then((valor): ResultadoSolicitud<T> => ({ tipo: "respuesta", valor }))
    .catch((): ResultadoSolicitud<T> => ({ tipo: "error" }));

  void Promise.race([operacion, vencimiento, cancelacion]).then((resultado) => {
    if (termino) return;
    termino = true;
    window.clearTimeout(temporizador);
    alTerminar(resultado);
  });

  return () => {
    if (termino) return;
    termino = true;
    window.clearTimeout(temporizador);
    controlador.abort();
    cancelar();
  };
}

async function leerJson(respuesta: Response) {
  return respuesta.json().catch(() => null) as Promise<unknown>;
}

export default function MisPartidos() {
  const location = useLocation();
  const cierreSesion = useContext(CierreSesionContexto);
  const [partidos, setPartidos] = useState<Partido[]>([]);
  const [estado, setEstado] = useState<Estado>("cargando");
  const [busqueda, setBusqueda] = useState("");
  const [reintento, setReintento] = useState(0);
  const [mensaje, setMensaje] = useState(mensajeError);
  const [cuentaConfirmada, setCuentaConfirmada] = useState<string | null>(null);
  const secuencia = useRef(0);
  const cancelarActual = useRef<(() => void) | null>(null);
  const reconciliacionUsada = useRef(false);
  const confirmarCuentaEnReintento = useRef(false);
  const cierreActual = useRef(cierreSesion);
  const cuentaDatos = useRef<string | null>(null);
  const cuentaBusqueda = useRef<string | null>(null);
  const estadoNavegacion = location.state as { partidoEliminado?: boolean; confirmacionEliminacion?: string; avisoPartidoNoDisponible?: boolean; cuentaId?: string } | null;
  const mismoUsuarioNavegacion = Boolean(estadoNavegacion && estadoNavegacion.cuentaId === obtenerIdSesionActual());
  const avisoEliminacion = mismoUsuarioNavegacion && estadoNavegacion?.partidoEliminado && typeof estadoNavegacion.confirmacionEliminacion === "string"
    ? estadoNavegacion.confirmacionEliminacion
    : mismoUsuarioNavegacion && estadoNavegacion?.avisoPartidoNoDisponible
      ? "El partido ya no está disponible."
      : "";

  useEffect(() => {
    cierreActual.current = cierreSesion;
  }, [cierreSesion]);

  useEffect(() => {
    const retirarPreparador = registrarPreparadorCierreSesion(() => {
      secuencia.current += 1;
      cancelarActual.current?.();
      cancelarActual.current = null;
      cuentaDatos.current = null;
      cuentaBusqueda.current = null;
      setBusqueda("");
      setCuentaConfirmada(null);
      setPartidos([]);
      setEstado("oculto");
    });
    return () => { retirarPreparador(); };
  }, []);

  const consultar = useCallback((confirmarIdentidad: boolean) => {
    const identidadConocida = obtenerIdSesionActual();
    if ((!identidadConocida && !confirmarIdentidad) || !cierreActual.current || cierreActual.current.estado === "enCurso") {
      setPartidos([]);
      setEstado("oculto");
      return;
    }

    const idSolicitud = ++secuencia.current;
    cancelarActual.current?.();
    setPartidos([]);
    setCuentaConfirmada(null);
    setEstado("cargando");
    setMensaje(mensajeError);

    let identidadConfirmada = identidadConocida;
    const actual = () => idSolicitud === secuencia.current
      && cierreActual.current?.estado !== "enCurso"
      && Boolean(identidadConfirmada)
      && cuentaDatos.current === identidadConfirmada
      && obtenerIdSesionActual() === identidadConfirmada;

    const iniciarListado = () => {
      if (idSolicitud !== secuencia.current || cierreActual.current?.estado === "enCurso") return;
      if (cuentaBusqueda.current !== identidadConfirmada) {
        cuentaBusqueda.current = identidadConfirmada;
        setBusqueda("");
      }
      cancelarActual.current = solicitar(async (signal) => {
        const respuesta = await fetch("/api/v1/partidos", {
          credentials: "same-origin",
          cache: "no-store",
          redirect: "error",
          signal,
        });
        if (respuesta.status === 401) return { status: 401, partidos: null };
        if (respuesta.status !== 200) return { status: respuesta.status, partidos: null };
        const listado = leerPartidos(await leerJson(respuesta));
        if (!listado) throw new Error("Respuesta de partidos no válida");
        return { status: 200, partidos: listado };
      }, (resultado) => {
        cancelarActual.current = null;
        if (!actual()) return;
        if (resultado.tipo !== "respuesta") {
          setPartidos([]);
          setEstado("error");
          setMensaje(resultado.tipo === "timeout"
            ? "La consulta tardó demasiado. Comprueba tu conexión e inténtalo de nuevo."
            : mensajeError);
          return;
        }
        if (resultado.valor.status === 401) {
          setPartidos([]);
          setCuentaConfirmada(null);
          setEstado("oculto");
          if (cierreActual.current?.revalidarSesion(cierreActual.current.version)) {
            confirmarCuentaEnReintento.current = true;
            setReintento((valor) => valor + 1);
          } else {
            invalidarIdSesionActual();
            cuentaDatos.current = null;
            setCuentaConfirmada(null);
            confirmarCuentaEnReintento.current = true;
            setMensaje("La sesión debe volver a comprobarse antes de mostrar tus partidos.");
            setEstado("error");
          }
          return;
        }
        if (resultado.valor.status !== 200 || !resultado.valor.partidos) {
          setPartidos([]);
          setEstado("error");
          setMensaje(mensajeError);
          return;
        }
        setPartidos(resultado.valor.partidos);
        setCuentaConfirmada(identidadConfirmada);
        setEstado(resultado.valor.partidos.length ? "cargado" : "vacio");
      });
    };

    if (!confirmarIdentidad) {
      identidadConfirmada = identidadConocida;
      cuentaDatos.current = identidadConocida;
      iniciarListado();
      return;
    }

    cancelarActual.current = solicitar(async (signal) => {
      const respuesta = await fetch("/api/v1/auth/sesion", {
        credentials: "same-origin",
        cache: "no-store",
        redirect: "error",
        signal,
      });
      if (respuesta.status !== 200) return null;
      return leerSesion(await leerJson(respuesta));
    }, (resultado) => {
      cancelarActual.current = null;
      if (idSolicitud !== secuencia.current || cierreActual.current?.estado === "enCurso") return;
      if (resultado.tipo !== "respuesta" || !resultado.valor) {
        invalidarIdSesionActual();
        cuentaDatos.current = null;
        setCuentaConfirmada(null);
        setPartidos([]);
        setEstado("error");
        setMensaje("No se pudo confirmar tu sesión. Compruébala de nuevo antes de consultar tus partidos.");
        return;
      }
      guardarIdSesionActual(resultado.valor.id);
      identidadConfirmada = resultado.valor.id;
      if (cuentaBusqueda.current !== identidadConfirmada) {
        cuentaBusqueda.current = identidadConfirmada;
        setBusqueda("");
      }
      cuentaDatos.current = resultado.valor.id;
      setCuentaConfirmada(resultado.valor.id);
      confirmarCuentaEnReintento.current = false;
      iniciarListado();
    });
  }, []);

  const estadoCierre = cierreSesion?.estado;
  const versionCierre = cierreSesion?.version;

  useEffect(() => {
    if (!estadoCierre || estadoCierre === "enCurso") return;
    if (estadoCierre === "error" && !reconciliacionUsada.current) {
      reconciliacionUsada.current = true;
      confirmarCuentaEnReintento.current = true;
    }
    const reconciliar = confirmarCuentaEnReintento.current;
    if (estadoCierre === "disponible") reconciliacionUsada.current = false;
    consultar(reconciliar);
    return () => {
      secuencia.current += 1;
      cancelarActual.current?.();
      cancelarActual.current = null;
    };
  }, [estadoCierre, versionCierre, reintento, consultar]);

  function reintentarConsulta() {
    if (estado === "error" && !cuentaDatos.current) confirmarCuentaEnReintento.current = true;
    setReintento((valor) => valor + 1);
  }

  const datosVisibles = estado !== "oculto" && cierreSesion?.estado !== "enCurso"
    && cuentaConfirmada === obtenerIdSesionActual();
  const consultaNormalizada = normalizarBusqueda(busqueda);
  const partidosFiltrados = estado === "cargado"
    ? partidos.filter((partido) => !consultaNormalizada
      || normalizarBusqueda(partido.equipoLocal).includes(consultaNormalizada)
      || normalizarBusqueda(partido.equipoVisitante).includes(consultaNormalizada))
    : [];

  return (
    <section className="panel-pagina partidos-pagina">
      <div className="partidos-encabezado">
        <div>
          <h1>Mis partidos</h1>
          <p>Consulta los partidos que has registrado.</p>
          {datosVisibles && (estado === "cargado" || estado === "vacio") && (
            <p className="mis-partidos-conteo" aria-live="polite">
              {partidos.length} {partidos.length === 1 ? "partido registrado" : "partidos registrados"}
            </p>
          )}
        </div>
        <Link className="partidos-boton partidos-boton-principal" to="/app/partidos/nuevo">
          <Plus size={18} aria-hidden="true" />
          <span>Registrar partido</span>
        </Link>
      </div>

      {datosVisibles && avisoEliminacion && (
        <p className="mis-partidos-aviso-eliminacion" role="status" aria-live="polite">{avisoEliminacion}</p>
      )}

      <section className="mis-partidos-seccion" aria-busy={estado === "cargando"}>
        {!datosVisibles && estado === "oculto" && cierreSesion?.estado !== "enCurso" && (
          <p className="partido-estado" role="status">Comprobando tu sesión…</p>
        )}
        {estado === "cargando" && cierreSesion?.estado !== "enCurso" && (
          <p className="partido-estado" role="status">Cargando tus partidos…</p>
        )}
        {datosVisibles && estado === "error" && (
          <div className="partido-mensaje partido-mensaje-error" role="alert">
            <p>{mensaje}</p>
            <button className="partidos-boton partidos-boton-secundario" type="button" onClick={reintentarConsulta}>
              Reintentar
            </button>
          </div>
        )}
        {!datosVisibles && estado === "error" && cierreSesion?.estado !== "enCurso" && (
          <div className="partido-mensaje partido-mensaje-error" role="alert">
            <p>{mensaje}</p>
            <button className="partidos-boton partidos-boton-secundario" type="button" onClick={reintentarConsulta}>
              Comprobar sesión de nuevo
            </button>
          </div>
        )}
        {datosVisibles && estado === "vacio" && (
          <div className="panel-tarjeta partidos-vacio">
            <h3>Aún no tienes partidos</h3>
            <p>Registra un partido para verlo aquí.</p>
          </div>
        )}
        {datosVisibles && estado === "cargado" && (
          <div className="mis-partidos-filtros">
            <label className="mis-partidos-busqueda-etiqueta" htmlFor="buscar-partido-equipo">
              Buscar partidos por equipo
            </label>
            <div className="mis-partidos-busqueda-campo">
              <Search size={19} aria-hidden="true" />
              <input
                id="buscar-partido-equipo"
                type="search"
                value={busqueda}
                onChange={(evento) => setBusqueda(evento.target.value)}
                placeholder="Buscar por equipo..."
                autoComplete="off"
              />
              {busqueda && (
                <button
                  type="button"
                  className="mis-partidos-busqueda-limpiar"
                  onClick={() => setBusqueda("")}
                  aria-label="Limpiar búsqueda"
                >
                  <X size={18} aria-hidden="true" />
                </button>
              )}
            </div>
            <p className="mis-partidos-resultados" aria-live="polite" aria-atomic="true">
              {partidosFiltrados.length} {partidosFiltrados.length === 1 ? "resultado encontrado" : "resultados encontrados"}
            </p>
          </div>
        )}
        {datosVisibles && estado === "cargado" && consultaNormalizada && partidosFiltrados.length === 0 && (
          <div className="mis-partidos-sin-coincidencias" role="status">
            <p>No hay partidos que coincidan con tu búsqueda.</p>
            <button type="button" className="partidos-boton partidos-boton-secundario" onClick={() => setBusqueda("")}>
              Limpiar búsqueda
            </button>
          </div>
        )}
        {datosVisibles && estado === "cargado" && partidosFiltrados.length > 0 && (
          <ul className="mis-partidos-lista" aria-label="Partidos registrados">
            {partidosFiltrados.map((partido) => (
              <li key={partido.id}>
                <Link
                  className="panel-tarjeta mis-partidos-tarjeta mis-partidos-enlace"
                  to={`/app/partidos/${partido.id}`}
                  aria-label={`Ver detalle del partido: ${partido.equipoLocal} contra ${partido.equipoVisitante}, ${formatearFecha(partido.fecha)}`}
                >
                <header className="mis-partidos-cabecera-tarjeta">
                  <CalendarDays size={17} aria-hidden="true" />
                  <time dateTime={partido.fecha}>{formatearFecha(partido.fecha)}</time>
                </header>
                <div className="mis-partidos-equipos">
                  <div className="mis-partidos-equipo mis-partidos-equipo-local">
                    <Shield size={23} strokeWidth={1.8} aria-hidden="true" />
                    <span className="mis-partidos-etiqueta">Local</span>
                    <h3>{partido.equipoLocal}</h3>
                  </div>
                  <div className={`mis-partidos-marcador${partido.marcador ? "" : " sin-marcador"}`} aria-label={partido.marcador
                    ? `Marcador: ${partido.marcador.local} a ${partido.marcador.visitante}`
                    : "Marcador desconocido"}>
                    {partido.marcador
                      ? <span>{partido.marcador.local}<span aria-hidden="true"> – </span>{partido.marcador.visitante}</span>
                      : <><span aria-hidden="true">—</span><small>Sin marcador</small></>}
                  </div>
                  <div className="mis-partidos-equipo mis-partidos-equipo-visitante">
                    <Shield size={23} strokeWidth={1.8} aria-hidden="true" />
                    <span className="mis-partidos-etiqueta">Visitante</span>
                    <h3>{partido.equipoVisitante}</h3>
                  </div>
                </div>
                <footer className="mis-partidos-pie-tarjeta">
                  {partido.ubicacion && (
                    <p><MapPin size={16} aria-hidden="true" /><span>{partido.ubicacion}</span></p>
                  )}
                </footer>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>
    </section>
  );
}
