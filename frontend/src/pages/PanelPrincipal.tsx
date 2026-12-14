import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { CalendarDays, MapPin, Plus, Shield } from "lucide-react";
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
type Resultado<T> = { tipo: "respuesta"; valor: T } | { tipo: "timeout" | "error" | "cancelada" };

const mensajeError = "No se pudieron cargar tus partidos. Comprueba tu conexión e inténtalo de nuevo.";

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
  const claves = ["id", "equipoLocal", "equipoVisitante", "fecha", "ubicacion", "marcador"];
  if (Object.keys(datos).some((clave) => !claves.includes(clave))) return null;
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
    if (!objeto(datos.marcador) || Object.keys(datos.marcador).length !== 2
      || !Object.hasOwn(datos.marcador, "local") || !Object.hasOwn(datos.marcador, "visitante")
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

function leerSesion(datos: unknown): string | null {
  if (!objeto(datos) || !objeto(datos.usuario)) return null;
  return typeof datos.usuario.id === "string" && datos.usuario.id ? datos.usuario.id : null;
}

function formatearFecha(fecha: string) {
  const [anio, mes, dia] = fecha.split("-").map(Number);
  return new Intl.DateTimeFormat("es-ES", { dateStyle: "long", timeZone: "UTC" })
    .format(new Date(Date.UTC(anio, mes - 1, dia)));
}

function solicitar<T>(trabajo: (signal: AbortSignal) => Promise<T>, terminar: (resultado: Resultado<T>) => void) {
  const controlador = new AbortController();
  let finalizada = false;
  let temporizador = 0;
  let cancelar!: () => void;
  const cancelacion = new Promise<Resultado<T>>((resolver) => { cancelar = () => resolver({ tipo: "cancelada" }); });
  const timeout = new Promise<Resultado<T>>((resolver) => {
    temporizador = window.setTimeout(() => {
      controlador.abort();
      resolver({ tipo: "timeout" });
    }, plazoAutenticacion);
  });
  const operacion = trabajo(controlador.signal)
    .then((valor): Resultado<T> => ({ tipo: "respuesta", valor }))
    .catch((): Resultado<T> => ({ tipo: "error" }));
  void Promise.race([operacion, timeout, cancelacion]).then((resultado) => {
    if (finalizada) return;
    finalizada = true;
    window.clearTimeout(temporizador);
    terminar(resultado);
  });
  return () => {
    if (finalizada) return;
    finalizada = true;
    window.clearTimeout(temporizador);
    controlador.abort();
    cancelar();
  };
}

async function leerJson(respuesta: Response) {
  return respuesta.json().catch(() => null) as Promise<unknown>;
}

export default function PanelPrincipal() {
  const cierreSesion = useContext(CierreSesionContexto);
  const [partidos, setPartidos] = useState<Partido[]>([]);
  const [estado, setEstado] = useState<Estado>("cargando");
  const [mensaje, setMensaje] = useState(mensajeError);
  const [reintento, setReintento] = useState(0);
  const [cuentaConfirmada, setCuentaConfirmada] = useState<string | null>(null);
  const secuencia = useRef(0);
  const cancelarActual = useRef<(() => void) | null>(null);
  const cierreActual = useRef(cierreSesion);
  const cuentaDatos = useRef<string | null>(null);
  const confirmarIdentidad = useRef(false);

  useEffect(() => { cierreActual.current = cierreSesion; }, [cierreSesion]);

  useEffect(() => {
    const retirarPreparador = registrarPreparadorCierreSesion(() => {
      secuencia.current += 1;
      cancelarActual.current?.();
      cancelarActual.current = null;
      cuentaDatos.current = null;
      setCuentaConfirmada(null);
      setPartidos([]);
      setEstado("oculto");
    });
    return () => { retirarPreparador(); };
  }, []);

  const consultar = useCallback((verificarSesion: boolean) => {
    const identidadConocida = obtenerIdSesionActual();
    if (!cierreActual.current || cierreActual.current.estado === "enCurso") {
      setPartidos([]);
      setCuentaConfirmada(null);
      setEstado("oculto");
      return;
    }
    const solicitudId = ++secuencia.current;
    cancelarActual.current?.();
    cancelarActual.current = null;
    setPartidos([]);
    setCuentaConfirmada(null);
    setEstado("cargando");
    setMensaje(mensajeError);
    let identidad = identidadConocida;

    const sigueVigente = () => solicitudId === secuencia.current
      && cierreActual.current?.estado !== "enCurso"
      && Boolean(identidad)
      && cuentaDatos.current === identidad
      && obtenerIdSesionActual() === identidad;

    const cargarPartidos = () => {
      if (solicitudId !== secuencia.current || cierreActual.current?.estado === "enCurso") return;
      cuentaDatos.current = identidad;
      cancelarActual.current = solicitar(async (signal) => {
        const respuesta = await fetch("/api/v1/partidos", {
          credentials: "same-origin", cache: "no-store", redirect: "error", signal,
        });
        if (respuesta.status !== 200) return { status: respuesta.status, partidos: null };
        const listado = leerPartidos(await leerJson(respuesta));
        if (!listado) throw new Error("Respuesta de partidos no válida");
        return { status: 200, partidos: listado };
      }, (resultado) => {
        cancelarActual.current = null;
        if (!sigueVigente()) return;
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
            confirmarIdentidad.current = true;
            setReintento((actual) => actual + 1);
          } else {
            invalidarIdSesionActual();
            cuentaDatos.current = null;
            setEstado("error");
            setMensaje("La sesión debe volver a comprobarse antes de mostrar tus partidos.");
          }
          return;
        }
        if (resultado.valor.status !== 200 || !resultado.valor.partidos) {
          setPartidos([]);
          setEstado("error");
          setMensaje(mensajeError);
          return;
        }
        // HU-10 entrega el listado completo; el panel solo presenta sus tres primeros resultados.
        const recientes = resultado.valor.partidos.slice(0, 3);
        setPartidos(recientes);
        setCuentaConfirmada(identidad);
        setEstado(recientes.length ? "cargado" : "vacio");
      });
    };

    if (verificarSesion || !identidad) {
      cancelarActual.current = solicitar(async (signal) => {
        const respuesta = await fetch("/api/v1/auth/sesion", {
          credentials: "same-origin", cache: "no-store", redirect: "error", signal,
        });
        if (respuesta.status !== 200) return null;
        return leerSesion(await leerJson(respuesta));
      }, (resultado) => {
        cancelarActual.current = null;
        if (solicitudId !== secuencia.current || cierreActual.current?.estado === "enCurso") return;
        if (resultado.tipo !== "respuesta" || !resultado.valor) {
          invalidarIdSesionActual();
          cuentaDatos.current = null;
          setPartidos([]);
          setCuentaConfirmada(null);
          setEstado("error");
          setMensaje("No se pudo confirmar tu sesión. Compruébala de nuevo antes de consultar tus partidos.");
          return;
        }
        identidad = resultado.valor;
        guardarIdSesionActual(identidad);
        cuentaDatos.current = identidad;
        confirmarIdentidad.current = false;
        cargarPartidos();
      });
      return;
    }
    cuentaDatos.current = identidad;
    cargarPartidos();
  }, []);

  const estadoCierre = cierreSesion?.estado;
  const versionCierre = cierreSesion?.version;
  useEffect(() => {
    if (!estadoCierre || estadoCierre === "enCurso") return;
    const comprobarSesion = confirmarIdentidad.current || estadoCierre === "error";
    consultar(comprobarSesion);
    return () => {
      secuencia.current += 1;
      cancelarActual.current?.();
      cancelarActual.current = null;
    };
  }, [estadoCierre, versionCierre, reintento, consultar]);

  const reintentar = () => {
    confirmarIdentidad.current = estado === "error" && !cuentaDatos.current;
    setReintento((actual) => actual + 1);
  };
  const datosVisibles = estado !== "oculto" && cierreSesion?.estado !== "enCurso"
    && cuentaConfirmada === obtenerIdSesionActual();

  return (
    <section className="panel-pagina partidos-pagina">
      <header className="partidos-encabezado">
        <div><h1>Panel principal</h1></div>
      </header>
      <section className="mis-partidos-seccion panel-recientes" aria-busy={estado === "cargando"}>
        <div className="panel-recientes-encabezado">
          <h2>Partidos recientes</h2>
          <Link className="panel-recientes-todos" to="/app/partidos">Ver todos los partidos</Link>
        </div>
        {!datosVisibles && estado === "oculto" && cierreSesion?.estado !== "enCurso" && (
          <p className="partido-estado" role="status">Comprobando tu sesión…</p>
        )}
        {estado === "cargando" && cierreSesion?.estado !== "enCurso" && (
          <p className="partido-estado" role="status">Cargando tus partidos…</p>
        )}
        {estado === "error" && (
          <div className="partido-mensaje partido-mensaje-error" role="alert">
            <p>{mensaje}</p>
            <button className="partidos-boton partidos-boton-secundario" type="button" onClick={reintentar}>
              {datosVisibles ? "Reintentar" : "Comprobar sesión de nuevo"}
            </button>
          </div>
        )}
        {datosVisibles && estado === "vacio" && (
          <div className="panel-tarjeta partidos-vacio">
            <h3>Aún no tienes partidos</h3>
            <Link className="partidos-boton partidos-boton-principal" to="/app/partidos/nuevo">
              <Plus size={18} aria-hidden="true" /><span>Registrar partido</span>
            </Link>
          </div>
        )}
        {datosVisibles && estado === "cargado" && (
          <ul className="mis-partidos-lista" aria-label="Partidos recientes">
            {partidos.map((partido) => (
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
                    {partido.ubicacion && <p><MapPin size={16} aria-hidden="true" /><span>{partido.ubicacion}</span></p>}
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
