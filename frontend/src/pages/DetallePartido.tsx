import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { Link, useLocation, useParams } from "react-router";
import { ArrowLeft, CalendarDays, MapPin, Pencil, Shield } from "lucide-react";
import {
  CierreSesionContexto,
  guardarIdSesionActual,
  invalidarIdSesionActual,
  obtenerIdSesionActual,
  plazoAutenticacion,
  registrarPreparadorCierreSesion,
} from "../autenticacion";
import "../DetallePartido.css";
import "../EditarPartido.css";

type Partido = {
  id: string;
  equipoLocal: string;
  equipoVisitante: string;
  fecha: string;
  ubicacion?: string;
  marcador?: { local: number; visitante: number };
};
type Sesion = { id: string; rol: string };
type Estado = "cargando" | "cargado" | "error" | "noEncontrado" | "oculto";
type ResultadoSolicitud<T> =
  | { tipo: "respuesta"; valor: T }
  | { tipo: "timeout" }
  | { tipo: "cancelada" }
  | { tipo: "error" };
type ResultadoConsulta =
  | { status: 200; partido: Partido; identidad: string }
  | { status: 401; partido: null; identidad: string | null }
  | { status: 404 | 400; partido: null; identidad: string }
  | { status: number; partido: null; identidad: string };

const mensajeError = "No se pudo cargar el partido. Comprueba tu conexión e inténtalo de nuevo.";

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

function leerPartido(datos: unknown, idSolicitado: string): Partido | null {
  if (!objeto(datos)) return null;
  const permitidas = ["id", "equipoLocal", "equipoVisitante", "fecha", "ubicacion", "marcador"];
  if (Object.keys(datos).some((clave) => !permitidas.includes(clave))) return null;
  const { id, equipoLocal, equipoVisitante, fecha } = datos;
  if (typeof id !== "string" || !/^[a-f\d]{24}$/i.test(id) || id.toLowerCase() !== idSolicitado.toLowerCase()
    || typeof equipoLocal !== "string" || !equipoLocal.trim() || equipoLocal !== equipoLocal.trim() || [...equipoLocal].length > 100
    || typeof equipoVisitante !== "string" || !equipoVisitante.trim() || equipoVisitante !== equipoVisitante.trim() || [...equipoVisitante].length > 100
    || !fechaValida(fecha)) return null;

  let ubicacion: string | undefined;
  if (Object.hasOwn(datos, "ubicacion")) {
    if (typeof datos.ubicacion !== "string" || datos.ubicacion !== datos.ubicacion.trim() || [...datos.ubicacion].length > 150) return null;
    ubicacion = datos.ubicacion || undefined;
  }

  let marcador: Partido["marcador"];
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

function solicitar<T>(trabajo: (signal: AbortSignal) => Promise<T>, alTerminar: (resultado: ResultadoSolicitud<T>) => void) {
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

export default function DetallePartido() {
  const { idPartido = "" } = useParams();
  const location = useLocation();
  const cierreSesion = useContext(CierreSesionContexto);
  const [partido, setPartido] = useState<Partido | null>(null);
  const [estado, setEstado] = useState<Estado>("cargando");
  const [reintento, setReintento] = useState(0);
  const [mensaje, setMensaje] = useState(mensajeError);
  const [cuentaConfirmada, setCuentaConfirmada] = useState<string | null>(null);
  const secuencia = useRef(0);
  const cancelarActual = useRef<(() => void) | null>(null);
  const cierreActual = useRef(cierreSesion);
  const cuentaDatos = useRef<string | null>(null);
  const confirmarCuentaEnReintento = useRef(false);
  const reconciliacionUsada = useRef(false);
  const estadoNavegacion = location.state as { partidoActualizado?: boolean; escrituraConfirmada?: boolean; avisoActualizacion?: string } | null;
  const errorAlRecuperarDetalle = estado === "error" || estado === "noEncontrado";
  const avisoActualizacion = !estadoNavegacion?.partidoActualizado
    ? ""
    : estadoNavegacion.escrituraConfirmada
      ? estado === "cargado"
        ? "Los cambios se guardaron correctamente."
        : errorAlRecuperarDetalle
          ? "Los cambios se guardaron correctamente, pero no se pudo recuperar el detalle actualizado."
          : "Los cambios se guardaron correctamente. El detalle se está actualizando."
      : estadoNavegacion.avisoActualizacion ?? "La consulta observó el estado del partido; una petición anterior aún podría finalizar después.";

  useEffect(() => { cierreActual.current = cierreSesion; }, [cierreSesion]);

  useEffect(() => {
    const retirarPreparador = registrarPreparadorCierreSesion(() => {
      secuencia.current += 1;
      cancelarActual.current?.();
      cancelarActual.current = null;
      cuentaDatos.current = null;
      setCuentaConfirmada(null);
      setPartido(null);
      setEstado("oculto");
    });
    return () => { retirarPreparador(); };
  }, []);

  const consultar = useCallback((confirmarIdentidad: boolean) => {
    const identidadConocida = obtenerIdSesionActual();
    if ((!identidadConocida && !confirmarIdentidad) || !cierreActual.current || cierreActual.current.estado === "enCurso") {
      setPartido(null);
      setEstado("oculto");
      return;
    }

    const idSolicitud = ++secuencia.current;
    cancelarActual.current?.();
    setPartido(null);
    setCuentaConfirmada(null);
    setEstado("cargando");
    setMensaje(mensajeError);

    const identidadAlIniciar = identidadConocida;
    let identidadConfirmada = identidadConocida;
    const actual = () => idSolicitud === secuencia.current
      && cierreActual.current?.estado !== "enCurso"
      && obtenerIdSesionActual() === (identidadConfirmada ?? identidadAlIniciar)
      && Boolean(identidadConfirmada)
      && cuentaDatos.current === identidadConfirmada;

    const iniciarDetalle = () => {
      if (idSolicitud !== secuencia.current || cierreActual.current?.estado === "enCurso" || !identidadConfirmada) return;
      cancelarActual.current = solicitar(async (signal): Promise<ResultadoConsulta> => {
        const respuesta = await fetch(`/api/v1/partidos/${encodeURIComponent(idPartido)}`, {
          credentials: "same-origin",
          cache: "no-store",
          redirect: "error",
          signal,
        });
        if (respuesta.status === 401) return { status: 401, partido: null, identidad: identidadConfirmada! };
        if (respuesta.status === 404 || respuesta.status === 400) return { status: respuesta.status, partido: null, identidad: identidadConfirmada! };
        if (respuesta.status !== 200) return { status: respuesta.status, partido: null, identidad: identidadConfirmada! };
        const datos = await leerJson(respuesta);
        const leido = leerPartido(datos, idPartido);
        if (!leido) throw new Error("Respuesta de detalle no válida");
        return { status: 200, partido: leido, identidad: identidadConfirmada! };
      }, (resultado) => {
        cancelarActual.current = null;
        if (!actual()) return;
        if (resultado.tipo === "cancelada") return;
        if (resultado.tipo !== "respuesta") {
          setPartido(null);
          setEstado("error");
          setMensaje(resultado.tipo === "timeout"
            ? "La consulta tardó demasiado. Comprueba tu conexión e inténtalo de nuevo."
            : mensajeError);
          return;
        }
        const valor = resultado.valor;
        if (valor.status === 401) {
          setPartido(null);
          setCuentaConfirmada(null);
          setEstado("oculto");
          if (cierreActual.current?.revalidarSesion(cierreActual.current.version)) {
            confirmarCuentaEnReintento.current = true;
            setReintento((anterior) => anterior + 1);
          } else {
            invalidarIdSesionActual();
            cuentaDatos.current = null;
            setMensaje("La sesión debe volver a comprobarse antes de mostrar este partido.");
            setEstado("error");
          }
          return;
        }
        if (valor.status === 404 || valor.status === 400) {
          setPartido(null);
          setCuentaConfirmada(valor.identidad);
          setEstado("noEncontrado");
          return;
        }
        if (valor.status !== 200) {
          setPartido(null);
          setEstado("error");
          setMensaje(mensajeError);
          return;
        }
        setPartido(valor.partido);
        setCuentaConfirmada(valor.identidad);
        setEstado("cargado");
      });
    };

    if (!confirmarIdentidad) {
      identidadConfirmada = identidadConocida;
      cuentaDatos.current = identidadConocida;
      iniciarDetalle();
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
      if (idSolicitud !== secuencia.current || cierreActual.current?.estado === "enCurso"
        || obtenerIdSesionActual() !== identidadAlIniciar) return;
      if (resultado.tipo !== "respuesta" || !resultado.valor) {
        invalidarIdSesionActual();
        cuentaDatos.current = null;
        setCuentaConfirmada(null);
        setPartido(null);
        setEstado("error");
        setMensaje("No se pudo confirmar tu sesión. Compruébala de nuevo antes de consultar el partido.");
        return;
      }
      guardarIdSesionActual(resultado.valor.id);
      identidadConfirmada = resultado.valor.id;
      cuentaDatos.current = resultado.valor.id;
      confirmarCuentaEnReintento.current = false;
      iniciarDetalle();
    });
  }, [idPartido]);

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

  const reintentarConsulta = () => {
    if (estado === "error" && !cuentaDatos.current) confirmarCuentaEnReintento.current = true;
    setReintento((anterior) => anterior + 1);
  };
  const datosVisibles = estado !== "oculto" && cierreSesion?.estado !== "enCurso"
    && cuentaConfirmada === obtenerIdSesionActual();

  return (
    <section className="panel-pagina detalle-partido-pagina" aria-busy={estado === "cargando"}>
      <Link className="detalle-partido-volver" to="/app/partidos">
        <ArrowLeft size={18} aria-hidden="true" />
        <span>Volver a Mis partidos</span>
      </Link>
      <div className="detalle-partido-encabezado">
        <h1>Detalle del partido</h1>
        {datosVisibles && estado === "cargado" && partido && partido.id.toLowerCase() === idPartido.toLowerCase() && (
          <Link className="partidos-boton partidos-boton-principal detalle-partido-editar" to={`/app/partidos/${encodeURIComponent(idPartido)}/editar`}>
            <Pencil size={17} aria-hidden="true" />
            <span>Editar partido</span>
          </Link>
        )}
      </div>

      {avisoActualizacion && <p className={`detalle-partido-aviso-actualizacion${errorAlRecuperarDetalle && estadoNavegacion?.escrituraConfirmada ? " detalle-partido-aviso-actualizacion-fallo" : ""}`} role="status" aria-live="polite">{avisoActualizacion}</p>}

      {estado === "cargando" && cierreSesion?.estado !== "enCurso" && (
        <p className="detalle-partido-estado" role="status">Cargando el partido…</p>
      )}
      {!datosVisibles && estado === "oculto" && cierreSesion?.estado !== "enCurso" && (
        <p className="detalle-partido-estado" role="status">Comprobando tu sesión…</p>
      )}
      {datosVisibles && estado === "error" && (
        <div className="detalle-partido-mensaje" role="alert">
          <p>{mensaje}</p>
          <button type="button" className="partidos-boton partidos-boton-secundario" onClick={reintentarConsulta}>Reintentar</button>
        </div>
      )}
      {!datosVisibles && estado === "error" && cierreSesion?.estado !== "enCurso" && (
        <div className="detalle-partido-mensaje" role="alert">
          <p>{mensaje}</p>
          <button type="button" className="partidos-boton partidos-boton-secundario" onClick={reintentarConsulta}>Comprobar sesión de nuevo</button>
        </div>
      )}
      {datosVisibles && estado === "noEncontrado" && (
        <div className="detalle-partido-mensaje" role="status">
          <p>No se encontró este partido.</p>
        </div>
      )}
      {datosVisibles && estado === "cargado" && partido && partido.id.toLowerCase() === idPartido.toLowerCase() && (
        <article className="panel-tarjeta detalle-partido-tarjeta">
          <div className="detalle-partido-enfrentamiento">
            <div className="detalle-partido-equipo detalle-partido-local">
              <Shield size={40} strokeWidth={1.6} aria-hidden="true" />
              <span>Local</span>
              <h2>{partido.equipoLocal}</h2>
            </div>
            <div className={`detalle-partido-marcador${partido.marcador ? "" : " desconocido"}`}
              aria-label={partido.marcador
                ? `Marcador: ${partido.marcador.local} a ${partido.marcador.visitante}`
                : "Marcador desconocido"}>
              {partido.marcador
                ? <><span>{partido.marcador.local}</span><span className="detalle-partido-separador" aria-hidden="true">–</span><span>{partido.marcador.visitante}</span></>
                : <><span aria-hidden="true">—</span><small>Marcador desconocido</small></>}
            </div>
            <div className="detalle-partido-equipo detalle-partido-visitante">
              <Shield size={40} strokeWidth={1.6} aria-hidden="true" />
              <span>Visitante</span>
              <h2>{partido.equipoVisitante}</h2>
            </div>
          </div>
          <dl className="detalle-partido-datos">
            <div>
              <dt><CalendarDays size={17} aria-hidden="true" /> Fecha</dt>
              <dd><time dateTime={partido.fecha}>{formatearFecha(partido.fecha)}</time></dd>
            </div>
            {partido.ubicacion && (
              <div>
                <dt><MapPin size={17} aria-hidden="true" /> Ubicación</dt>
                <dd>{partido.ubicacion}</dd>
              </div>
            )}
          </dl>
        </article>
      )}
    </section>
  );
}
