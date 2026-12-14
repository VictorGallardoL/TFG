import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { ArrowLeft } from "lucide-react";
import {
  CierreSesionContexto,
  guardarIdSesionActual,
  invalidarIdSesionActual,
  obtenerIdSesionActual,
  plazoAutenticacion,
  registrarPreparadorCierreSesion,
} from "../autenticacion";
import "../RegistroPartido.css";
import "../EditarPartido.css";

type Partido = { id: string; equipoLocal: string; equipoVisitante: string; fecha: string; ubicacion?: string; marcador?: { local: number; visitante: number } };
type Campos = { equipoLocal: string; equipoVisitante: string; fecha: string; ubicacion: string; marcadorLocal: string; marcadorVisitante: string };
type Errores = Partial<Record<keyof Campos, string>>;
type Solicitud<T> = { tipo: "respuesta"; valor: T } | { tipo: "timeout" } | { tipo: "cancelada" } | { tipo: "error" };
type ResultadoDetalle = { status: number; partido: Partido | null; identidad: string };
type ResultadoEscritura = { status: number; partido: Partido | null; mensaje: string | null };

const vacios: Campos = { equipoLocal: "", equipoVisitante: "", fecha: "", ubicacion: "", marcadorLocal: "", marcadorVisitante: "" };
const mensajeCarga = "No se pudo cargar el partido. Comprueba tu conexión e inténtalo de nuevo.";

function objeto(datos: unknown): datos is Record<string, unknown> { return Boolean(datos && typeof datos === "object" && !Array.isArray(datos)); }
function longitud(texto: string) { return [...texto].length; }
function fechaValida(fecha: unknown): fecha is string {
  if (typeof fecha !== "string") return false;
  const partes = /^(\d{4})-(\d{2})-(\d{2})$/.exec(fecha);
  if (!partes) return false;
  const anio = Number(partes[1]); const mes = Number(partes[2]); const dia = Number(partes[3]);
  if (anio < 1 || mes < 1 || mes > 12) return false;
  const bisiesto = anio % 4 === 0 && (anio % 100 !== 0 || anio % 400 === 0);
  return dia >= 1 && dia <= [31, bisiesto ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][mes - 1];
}
function leerPartido(datos: unknown, idEsperado: string): Partido | null {
  if (!objeto(datos)) return null;
  const claves = ["id", "equipoLocal", "equipoVisitante", "fecha", "ubicacion", "marcador"];
  if (Object.keys(datos).some((clave) => !claves.includes(clave))) return null;
  const { id, equipoLocal, equipoVisitante, fecha } = datos;
  if (typeof id !== "string" || !/^[a-f\d]{24}$/i.test(id) || id.toLowerCase() !== idEsperado.toLowerCase()
    || typeof equipoLocal !== "string" || equipoLocal !== equipoLocal.trim() || !equipoLocal || longitud(equipoLocal) > 100
    || typeof equipoVisitante !== "string" || equipoVisitante !== equipoVisitante.trim() || !equipoVisitante || longitud(equipoVisitante) > 100
    || !fechaValida(fecha)) return null;
  let ubicacion: string | undefined;
  if (Object.hasOwn(datos, "ubicacion")) {
    if (typeof datos.ubicacion !== "string" || datos.ubicacion !== datos.ubicacion.trim() || longitud(datos.ubicacion) > 150) return null;
    ubicacion = datos.ubicacion || undefined;
  }
  let marcador: Partido["marcador"];
  if (Object.hasOwn(datos, "marcador")) {
    if (!objeto(datos.marcador) || Object.keys(datos.marcador).sort().join("|") !== "local|visitante"
      || !Number.isSafeInteger(datos.marcador.local) || (datos.marcador.local as number) < 0
      || !Number.isSafeInteger(datos.marcador.visitante) || (datos.marcador.visitante as number) < 0) return null;
    marcador = { local: datos.marcador.local as number, visitante: datos.marcador.visitante as number };
  }
  return { id, equipoLocal, equipoVisitante, fecha, ...(ubicacion ? { ubicacion } : {}), ...(marcador ? { marcador } : {}) };
}
function camposDesde(partido: Partido): Campos {
  return { equipoLocal: partido.equipoLocal, equipoVisitante: partido.equipoVisitante, fecha: partido.fecha, ubicacion: partido.ubicacion ?? "", marcadorLocal: partido.marcador ? String(partido.marcador.local) : "", marcadorVisitante: partido.marcador ? String(partido.marcador.visitante) : "" };
}
function validar(campos: Campos): Errores {
  const errores: Errores = {};
  const local = campos.equipoLocal.trim(); const visitante = campos.equipoVisitante.trim(); const ubicacion = campos.ubicacion.trim();
  if (!local) errores.equipoLocal = "Introduce el equipo local."; else if (longitud(local) > 100) errores.equipoLocal = "El equipo local admite hasta 100 caracteres.";
  if (!visitante) errores.equipoVisitante = "Introduce el equipo visitante."; else if (longitud(visitante) > 100) errores.equipoVisitante = "El equipo visitante admite hasta 100 caracteres.";
  if (!fechaValida(campos.fecha)) errores.fecha = "Introduce una fecha de partido válida.";
  if (longitud(ubicacion) > 150) errores.ubicacion = "La ubicación admite hasta 150 caracteres.";
  const localVacio = campos.marcadorLocal === ""; const visitanteVacio = campos.marcadorVisitante === "";
  if (localVacio !== visitanteVacio) {
    errores.marcadorLocal = localVacio ? "Introduce el resultado local o deja ambos vacíos." : undefined;
    errores.marcadorVisitante = visitanteVacio ? "Introduce el resultado visitante o deja ambos vacíos." : undefined;
  }
  for (const [clave, valor] of [["marcadorLocal", campos.marcadorLocal], ["marcadorVisitante", campos.marcadorVisitante]] as const) {
    if (valor && (!/^\d+$/.test(valor) || !Number.isSafeInteger(Number(valor)))) errores[clave] = "Introduce un entero seguro igual o mayor que cero.";
  }
  return errores;
}
function jsonResponse(respuesta: Response) { return respuesta.json().catch(() => null) as Promise<unknown>; }
function mensajeDe(datos: unknown) { return objeto(datos) && typeof datos.mensaje === "string" ? datos.mensaje : null; }
function idSesion(datos: unknown): string | null { return objeto(datos) && objeto(datos.usuario) && typeof datos.usuario.id === "string" ? datos.usuario.id : null; }

function solicitar<T>(trabajo: (signal: AbortSignal) => Promise<T>, terminar: (resultado: Solicitud<T>) => void) {
  const controlador = new AbortController(); let fin = false; let temporizador = 0; let cancelar!: () => void;
  const cancelacion = new Promise<Solicitud<T>>((resolver) => { cancelar = () => resolver({ tipo: "cancelada" }); });
  const timeout = new Promise<Solicitud<T>>((resolver) => { temporizador = window.setTimeout(() => { controlador.abort(); resolver({ tipo: "timeout" }); }, plazoAutenticacion); });
  const operacion = trabajo(controlador.signal).then((valor): Solicitud<T> => ({ tipo: "respuesta", valor })).catch((): Solicitud<T> => ({ tipo: "error" }));
  void Promise.race([operacion, timeout, cancelacion]).then((resultado) => { if (fin) return; fin = true; window.clearTimeout(temporizador); terminar(resultado); });
  return () => { if (fin) return; fin = true; window.clearTimeout(temporizador); controlador.abort(); cancelar(); };
}

export default function EditarPartido() {
  const { idPartido = "" } = useParams(); const navegar = useNavigate(); const cierre = useContext(CierreSesionContexto);
  const estadoCierre = cierre?.estado; const versionSesion = cierre?.version; const revalidarSesion = cierre?.revalidarSesion;
  const [campos, setCampos] = useState<Campos>(vacios); const [base, setBase] = useState<Campos>(vacios);
  const [errores, setErrores] = useState<Errores>({}); const [intento, setIntento] = useState(false);
  const [estado, setEstado] = useState<"cargando" | "listo" | "error" | "oculto" | "noEncontrado">("cargando");
  const [mensaje, setMensaje] = useState(""); const [token, setToken] = useState<string | null>(null); const [csrf, setCsrf] = useState<"cargando" | "listo" | "error">("cargando");
  const [enviando, setEnviando] = useState(false); const [incierto, setIncierto] = useState(false); const [reconciliando, setReconciliando] = useState(false);
  const [observado, setObservado] = useState<Partido | null>(null); const [guardado, setGuardado] = useState(false); const [reintento, setReintento] = useState(0);
  const montado = useRef(false); const secuencia = useRef(0); const cancelarActual = useRef<(() => void) | null>(null);
  const envioActivo = useRef(false);
  const versionCierreActual = useRef(versionSesion); const identidadConfirmada = useRef<string | null>(null);
  const confirmarCuentaEnReintento = useRef(false);
  const [identidadVisible, setIdentidadVisible] = useState<string | null>(null);
  const dirtyActual = useRef(false); const bypassLogout = useRef(false); const primero = useRef<HTMLInputElement | null>(null); const resumen = useRef<HTMLDivElement | null>(null);
  const focoSalida = useRef<HTMLButtonElement | null>(null);
  const [destinoPendiente, setDestinoPendiente] = useState<string | null>(null);
  const cambios = JSON.stringify(campos) !== JSON.stringify(base) && estado === "listo" && !guardado;

  useLayoutEffect(() => { dirtyActual.current = cambios; }, [cambios]);

  useLayoutEffect(() => {
    const anterior = versionCierreActual.current; versionCierreActual.current = versionSesion;
    if (anterior === versionSesion) return;
    secuencia.current += 1; envioActivo.current = false; cancelarActual.current?.(); cancelarActual.current = null;
    setIdentidadVisible(null); identidadConfirmada.current = null; setCampos(vacios); setBase(vacios); setErrores({}); setIntento(false);
    setEstado("oculto"); setToken(null); setCsrf("cargando"); setEnviando(false); setIncierto(false); setReconciliando(false); setObservado(null); setGuardado(false); setMensaje("");
  }, [versionSesion]);

  useEffect(() => {
    montado.current = true;
    return () => { montado.current = false; secuencia.current += 1; envioActivo.current = false; cancelarActual.current?.(); cancelarActual.current = null; };
  }, []);

  const confirmarSesion = useCallback((signal: AbortSignal) => fetch("/api/v1/auth/sesion", { credentials: "same-origin", cache: "no-store", redirect: "error", signal }).then(async (respuesta) => {
    if (respuesta.status !== 200) return null;
    return idSesion(await jsonResponse(respuesta));
  }), []);

  const cargarToken = useCallback((version: number, solicitudId: number) => {
    const vigente = () => montado.current && secuencia.current === solicitudId && versionCierreActual.current === version && estadoCierre !== "enCurso";
    cancelarActual.current = solicitar(async (signal) => {
      const respuesta = await fetch("/api/v1/auth/csrf", { credentials: "same-origin", cache: "no-store", redirect: "error", signal });
      const datos = await jsonResponse(respuesta);
      return { status: respuesta.status, datos };
    }, (resultado) => {
      if (!vigente()) return; cancelarActual.current = null;
      if (resultado.tipo !== "respuesta" || resultado.valor.status !== 200 || !objeto(resultado.valor.datos) || typeof resultado.valor.datos.token !== "string" || !resultado.valor.datos.token) {
        setToken(null); setCsrf("error"); setMensaje(resultado.tipo === "timeout" ? "La preparación de seguridad tardó demasiado." : "No se pudo preparar la protección de seguridad."); return;
      }
      setToken(resultado.valor.datos.token); setCsrf("listo");
    });
  }, [estadoCierre]);

  useEffect(() => {
    const retirar = registrarPreparadorCierreSesion(() => {
      bypassLogout.current = true; dirtyActual.current = false; envioActivo.current = false; setDestinoPendiente(null);
      secuencia.current += 1; cancelarActual.current?.(); cancelarActual.current = null;
      setIdentidadVisible(null); identidadConfirmada.current = null; setCampos(vacios); setBase(vacios); setToken(null); setCsrf("cargando"); setEstado("oculto");
    });
    return () => { retirar(); };
  }, []);

  useEffect(() => {
    function interceptarNavegacion(evento: MouseEvent) {
      if (!dirtyActual.current || bypassLogout.current || evento.defaultPrevented || evento.button !== 0
        || evento.metaKey || evento.ctrlKey || evento.shiftKey || evento.altKey) return;
      const elemento = evento.target instanceof Element ? evento.target.closest("a[href]") : null;
      if (!(elemento instanceof HTMLAnchorElement) || (elemento.target && elemento.target !== "_self")
        || elemento.hasAttribute("download")) return;
      const destino = new URL(elemento.href, window.location.href);
      if (destino.origin !== window.location.origin) return;
      const siguiente = `${destino.pathname}${destino.search}${destino.hash}`;
      const actual = `${window.location.pathname}${window.location.search}${window.location.hash}`;
      if (siguiente === actual) return;
      evento.preventDefault();
      evento.stopImmediatePropagation();
      setDestinoPendiente(siguiente);
    }
    document.addEventListener("click", interceptarNavegacion, true);
    return () => document.removeEventListener("click", interceptarNavegacion, true);
  }, []);

  useEffect(() => {
    const beforeUnload = (evento: BeforeUnloadEvent) => {
      if (!dirtyActual.current || estadoCierre === "enCurso" || bypassLogout.current) return;
      evento.preventDefault(); evento.returnValue = "";
    };
    window.addEventListener("beforeunload", beforeUnload);
    return () => window.removeEventListener("beforeunload", beforeUnload);
  }, [estadoCierre]);

  useEffect(() => { if (destinoPendiente) focoSalida.current?.focus(); }, [destinoPendiente]);

  function prepararNuevaConsulta(estadoInicial: "cargando" | "oculto") {
    dirtyActual.current = false; envioActivo.current = false;
    setIdentidadVisible(null); identidadConfirmada.current = null;
    setCampos(vacios); setBase(vacios); setErrores({}); setIntento(false);
    setEstado(estadoInicial); setMensaje(""); setToken(null); setCsrf("cargando");
    setEnviando(false); setIncierto(false); setReconciliando(false); setObservado(null); setGuardado(false);
  }

  function reintentarCarga() {
    prepararNuevaConsulta("cargando");
    if (!obtenerIdSesionActual()) confirmarCuentaEnReintento.current = true;
    setReintento((anterior) => anterior + 1);
  }

  const cargarPartido = useCallback((confirmar: boolean) => {
    const version = versionSesion; const solicitudId = ++secuencia.current; cancelarActual.current?.();
    const identidadConocida = obtenerIdSesionActual();
    if ((!identidadConocida && !confirmar) || estadoCierre === "enCurso") return;
    let identidad = identidadConocida;
    const vigente = () => montado.current && solicitudId === secuencia.current && versionCierreActual.current === version;
    const cargarDetalle = () => {
      if (!identidad || !vigente()) return;
      identidadConfirmada.current = identidad;
      cancelarActual.current = solicitar(async (signal): Promise<ResultadoDetalle> => {
        const respuesta = await fetch(`/api/v1/partidos/${encodeURIComponent(idPartido)}`, { credentials: "same-origin", cache: "no-store", redirect: "error", signal });
        const datos = respuesta.status === 200 ? await jsonResponse(respuesta) : null;
        const partido = respuesta.status === 200 ? leerPartido(datos, idPartido) : null;
        if (respuesta.status === 200 && !partido) throw new Error("Respuesta de detalle no válida");
        return { status: respuesta.status, partido, identidad: identidad! };
      }, (resultado) => {
        cancelarActual.current = null; if (!vigente()) return;
        if (resultado.tipo === "cancelada") return;
        if (resultado.tipo !== "respuesta") { setEstado("error"); setMensaje(resultado.tipo === "timeout" ? "La consulta tardó demasiado. Inténtalo de nuevo." : mensajeCarga); return; }
        if (resultado.valor.status === 401) {
          if (revalidarSesion?.(version!)) {
            confirmarCuentaEnReintento.current = true;
            prepararNuevaConsulta("oculto");
            setReintento((n) => n + 1);
            return;
          }
          invalidarIdSesionActual(); identidadConfirmada.current = null; setEstado("error"); setMensaje("La sesión debe volver a comprobarse antes de mostrar este partido."); return;
        }
        if (resultado.valor.status === 404 || resultado.valor.status === 400) { setEstado("noEncontrado"); return; }
        if (resultado.valor.status !== 200 || !resultado.valor.partido) { setEstado("error"); setMensaje(mensajeCarga); return; }
        if (obtenerIdSesionActual() !== resultado.valor.identidad) return;
        const inicial = camposDesde(resultado.valor.partido); bypassLogout.current = false; setIdentidadVisible(resultado.valor.identidad); setCampos(inicial); setBase(inicial); setEstado("listo"); setIntento(false); cargarToken(version!, solicitudId);
      });
    };
    if (!confirmar) { identidad = identidadConocida; cargarDetalle(); return; }
    cancelarActual.current = solicitar(async (signal) => confirmarSesion(signal), (resultado) => {
      cancelarActual.current = null; if (!vigente()) return;
      if (resultado.tipo !== "respuesta" || !resultado.valor) { confirmarCuentaEnReintento.current = true; invalidarIdSesionActual(); setIdentidadVisible(null); setEstado("error"); setMensaje("No se pudo confirmar tu sesión. Compruébala de nuevo antes de editar el partido."); return; }
      identidad = resultado.valor; guardarIdSesionActual(identidad); confirmarCuentaEnReintento.current = false; cargarDetalle();
    });
  }, [versionSesion, estadoCierre, revalidarSesion, idPartido, confirmarSesion, cargarToken]);

  useEffect(() => {
    if (!estadoCierre || estadoCierre === "enCurso") return;
    const confirmar = estadoCierre === "error" || !obtenerIdSesionActual() || confirmarCuentaEnReintento.current;
    cargarPartido(confirmar);
    return () => { secuencia.current += 1; cancelarActual.current?.(); cancelarActual.current = null; };
  }, [estadoCierre, versionSesion, reintento, cargarPartido]);

  useEffect(() => {
    if (estado === "listo" && !guardado && !incierto) window.requestAnimationFrame(() => primero.current?.focus());
  }, [estado, guardado, incierto]);

  function cambiar(clave: keyof Campos, valor: string) {
    const siguiente = { ...campos, [clave]: valor }; setCampos(siguiente);
    if (intento) setErrores(validar(siguiente));
    if (mensaje) setMensaje("");
  }

  function cuerpoActual(): Partido {
    const cuerpo: Partido = { id: idPartido, equipoLocal: campos.equipoLocal.trim(), equipoVisitante: campos.equipoVisitante.trim(), fecha: campos.fecha };
    const ubicacion = campos.ubicacion.trim(); if (ubicacion) cuerpo.ubicacion = ubicacion;
    if (campos.marcadorLocal !== "" && campos.marcadorVisitante !== "") cuerpo.marcador = { local: Number(campos.marcadorLocal), visitante: Number(campos.marcadorVisitante) };
    return cuerpo;
  }

  function enviar(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault(); if (envioActivo.current || enviando || incierto || csrf !== "listo" || !token || !identidadConfirmada.current) return;
    const siguientesErrores = validar(campos); setIntento(true); setErrores(siguientesErrores);
    if (Object.values(siguientesErrores).some(Boolean)) { setMensaje("Revisa los campos indicados antes de guardar los cambios."); const primeroConError = Object.keys(siguientesErrores).find((clave) => siguientesErrores[clave as keyof Campos]); window.requestAnimationFrame(() => (primeroConError ? document.getElementById(`editar-${primeroConError}`) : resumen.current)?.focus()); return; }
    const payload = cuerpoActual(); const version = versionSesion; const identidad = identidadConfirmada.current; const solicitudId = ++secuencia.current;
    envioActivo.current = true;
    setEnviando(true); setMensaje(""); dirtyActual.current = true;
    cancelarActual.current = solicitar(async (signal): Promise<ResultadoEscritura> => {
      const respuesta = await fetch(`/api/v1/partidos/${encodeURIComponent(idPartido)}`, { method: "PUT", credentials: "same-origin", cache: "no-store", redirect: "error", headers: { "Content-Type": "application/json", "X-CSRF-Token": token }, body: JSON.stringify({ equipoLocal: payload.equipoLocal, equipoVisitante: payload.equipoVisitante, fecha: payload.fecha, ...(payload.ubicacion ? { ubicacion: payload.ubicacion } : {}), ...(payload.marcador ? { marcador: payload.marcador } : {}) }), signal });
      const datos = await jsonResponse(respuesta); const partido = respuesta.status === 200 ? leerPartido(datos, idPartido) : null;
      return { status: respuesta.status, partido, mensaje: mensajeDe(datos) };
    }, (resultado) => {
      envioActivo.current = false; cancelarActual.current = null; if (!montado.current || solicitudId !== secuencia.current || versionCierreActual.current !== version || identidad !== obtenerIdSesionActual() || estadoCierre === "enCurso") return;
      setEnviando(false);
      if (resultado.tipo !== "respuesta" || resultado.valor.status >= 500 || (resultado.valor.status === 200 && !resultado.valor.partido)) {
        setIncierto(true); setMensaje("No se pudo confirmar el cambio. El partido podría haberse actualizado. Consulta su estado antes de volver a guardar."); return;
      }
      if (resultado.valor.status === 401) {
        setIdentidadVisible(null); setToken(null); setCsrf("cargando"); setEstado("oculto"); identidadConfirmada.current = null;
        if (revalidarSesion?.(version!)) { confirmarCuentaEnReintento.current = true; prepararNuevaConsulta("oculto"); setMensaje("La sesión se está comprobando de nuevo."); setReintento((n) => n + 1); }
        else { invalidarIdSesionActual(); setMensaje("La sesión no está disponible. Compruébala antes de continuar."); }
        return;
      }
      if (resultado.valor.status === 400 || resultado.valor.status === 403 || resultado.valor.status === 404) { setMensaje(resultado.valor.mensaje ?? "No se pudo guardar el partido. Revisa la sesión y los datos e inténtalo de nuevo."); return; }
      if (resultado.valor.status !== 200 || !resultado.valor.partido) { setIncierto(true); setMensaje("La respuesta fue ambigua. Consulta el estado actual antes de volver a guardar."); return; }
      setGuardado(true); dirtyActual.current = false; setIncierto(false); setMensaje("Los cambios se guardaron correctamente."); navegar(`/app/partidos/${encodeURIComponent(idPartido)}`, { replace: true, state: { partidoActualizado: true, escrituraConfirmada: true, avisoActualizacion: "Los cambios se guardaron correctamente. El detalle se está actualizando." } });
    });
  }

  function reconciliar() {
    if (!incierto || reconciliando || !identidadConfirmada.current) return;
    const version = versionSesion; const identidad = identidadConfirmada.current; const solicitudId = ++secuencia.current; setReconciliando(true); setMensaje("");
    cancelarActual.current = solicitar(async (signal): Promise<ResultadoDetalle> => {
      const respuesta = await fetch(`/api/v1/partidos/${encodeURIComponent(idPartido)}`, { credentials: "same-origin", cache: "no-store", redirect: "error", signal });
      const partido = respuesta.status === 200 ? leerPartido(await jsonResponse(respuesta), idPartido) : null;
      if (respuesta.status === 200 && !partido) throw new Error("Respuesta no válida");
      return { status: respuesta.status, partido, identidad };
    }, (resultado) => {
      cancelarActual.current = null; if (!montado.current || solicitudId !== secuencia.current || versionCierreActual.current !== version || identidad !== obtenerIdSesionActual() || estadoCierre === "enCurso") return;
      setReconciliando(false);
      if (resultado.tipo !== "respuesta" || resultado.valor.status !== 200 || !resultado.valor.partido) { setMensaje(resultado.tipo === "timeout" ? "La consulta tardó demasiado. El envío sigue pendiente de reconciliación." : "No se pudo consultar el estado. Inténtalo de nuevo."); return; }
      setObservado(resultado.valor.partido); setIncierto(false);
      const recibido = camposDesde(resultado.valor.partido);
      const deseado = { ...campos, equipoLocal: campos.equipoLocal.trim(), equipoVisitante: campos.equipoVisitante.trim(), ubicacion: campos.ubicacion.trim() };
      const coincide = recibido.equipoLocal === deseado.equipoLocal && recibido.equipoVisitante === deseado.equipoVisitante && recibido.fecha === deseado.fecha
        && recibido.ubicacion === deseado.ubicacion && recibido.marcadorLocal === (deseado.marcadorLocal || "") && recibido.marcadorVisitante === (deseado.marcadorVisitante || "");
      if (coincide) { setGuardado(true); dirtyActual.current = false; setMensaje("La consulta observó los cambios enviados. Una petición anterior aún podría finalizar después de esta consulta."); navegar(`/app/partidos/${encodeURIComponent(idPartido)}`, { replace: true, state: { partidoActualizado: true, escrituraConfirmada: false, avisoActualizacion: "La consulta observó los cambios enviados; una petición anterior aún podría finalizar después de esta consulta." } }); }
      else setMensaje("Se consultó el estado actual. No coincide con todos tus cambios. La petición anterior aún podría finalizar más tarde; revisa el formulario antes de decidir si guardar otra vez.");
    });
  }

  function volverAlDetalle() {
    if (incierto) { setMensaje("Consulta el estado del partido antes de salir para no perder la información del envío."); return; }
    if (dirtyActual.current && !bypassLogout.current) { setDestinoPendiente(`/app/partidos/${encodeURIComponent(idPartido)}`); return; }
    navegar(`/app/partidos/${encodeURIComponent(idPartido)}`);
  }

  function abandonarCambios() {
    const destino = destinoPendiente;
    dirtyActual.current = false;
    setDestinoPendiente(null);
    if (destino) navegar(destino);
  }

  const visibles = estado === "listo" && estadoCierre !== "enCurso" && identidadVisible === obtenerIdSesionActual();
  return (
    <section className="panel-pagina partidos-pagina editar-partido-pagina" aria-busy={estado === "cargando" || enviando || reconciliando}>
      <Link className="detalle-partido-volver" to={`/app/partidos/${encodeURIComponent(idPartido)}`} onClick={(evento) => { if (incierto) { evento.preventDefault(); volverAlDetalle(); } }}><ArrowLeft size={18} aria-hidden="true" /><span>Volver al detalle</span></Link>
      <h1>Editar partido</h1>
      {(estado === "cargando" || estado === "oculto") && cierre?.estado !== "enCurso" && <p className="partido-estado" role="status">{estado === "cargando" ? "Cargando los datos del partido…" : "Comprobando tu sesión…"}</p>}
      {estado === "noEncontrado" && <div className="partido-mensaje" role="status"><p>No se encontró este partido.</p></div>}
      {estado === "error" && <div className="partido-mensaje partido-mensaje-error" role="alert" tabIndex={-1} ref={resumen}><p>{mensaje || mensajeCarga}</p><button className="partidos-boton partidos-boton-secundario" type="button" onClick={reintentarCarga}>Volver a consultar</button></div>}
      {visibles && <div className="panel-tarjeta partido-formulario-tarjeta editar-partido-tarjeta" aria-busy={enviando || reconciliando || csrf === "cargando"}>
        {mensaje && <div className={`partido-mensaje ${guardado ? "partido-mensaje-confirmacion" : "partido-mensaje-error"}`} role={guardado ? "status" : "alert"} tabIndex={-1} ref={resumen}><p>{mensaje}</p></div>}
        {guardado && <p className="editar-partido-confirmacion" role="status" aria-live="polite">Modificación confirmada.</p>}
        {csrf === "cargando" && <p className="partido-estado" role="status">Preparando el formulario seguro…</p>}
        {csrf === "error" && <div className="partido-mensaje partido-mensaje-error" role="alert"><p>No se pudo preparar la protección de seguridad.</p><button type="button" className="partidos-boton partidos-boton-secundario" onClick={() => { if (versionSesion !== undefined) cargarToken(versionSesion, secuencia.current); }}>Reintentar</button></div>}
        <form className="partido-formulario" onSubmit={enviar} noValidate>
          <fieldset className="partido-campos" disabled={enviando || incierto || guardado || csrf !== "listo" || cierre?.estado === "enCurso"}>
            <legend className="partido-leyenda-oculta">Datos del partido</legend>
            <div className="partido-campos-dos">
              <div className="partido-campo"><label htmlFor="editar-equipoLocal">Equipo local</label><input ref={primero} id="editar-equipoLocal" value={campos.equipoLocal} onChange={(e) => cambiar("equipoLocal", e.currentTarget.value)} aria-invalid={Boolean(errores.equipoLocal)} aria-describedby={errores.equipoLocal ? "editar-equipoLocal-error" : undefined} required />{errores.equipoLocal && <p className="partido-error-campo" id="editar-equipoLocal-error">{errores.equipoLocal}</p>}</div>
              <div className="partido-campo"><label htmlFor="editar-equipoVisitante">Equipo visitante</label><input id="editar-equipoVisitante" value={campos.equipoVisitante} onChange={(e) => cambiar("equipoVisitante", e.currentTarget.value)} aria-invalid={Boolean(errores.equipoVisitante)} aria-describedby={errores.equipoVisitante ? "editar-equipoVisitante-error" : undefined} required />{errores.equipoVisitante && <p className="partido-error-campo" id="editar-equipoVisitante-error">{errores.equipoVisitante}</p>}</div>
            </div>
            <div className="partido-campo"><label htmlFor="editar-fecha">Fecha del partido</label><input id="editar-fecha" type="date" value={campos.fecha} onChange={(e) => cambiar("fecha", e.currentTarget.value)} aria-invalid={Boolean(errores.fecha)} aria-describedby={errores.fecha ? "editar-fecha-error" : undefined} required />{errores.fecha && <p className="partido-error-campo" id="editar-fecha-error">{errores.fecha}</p>}</div>
            <div className="partido-campo"><label htmlFor="editar-ubicacion">Ubicación <span>(opcional)</span></label><input id="editar-ubicacion" value={campos.ubicacion} onChange={(e) => cambiar("ubicacion", e.currentTarget.value)} aria-invalid={Boolean(errores.ubicacion)} aria-describedby={errores.ubicacion ? "editar-ubicacion-error" : "editar-ubicacion-ayuda"} />{errores.ubicacion ? <p className="partido-error-campo" id="editar-ubicacion-error">{errores.ubicacion}</p> : <p className="partido-ayuda" id="editar-ubicacion-ayuda">Hasta 150 caracteres. Déjalo vacío para eliminarlo.</p>}</div>
            <fieldset className="partido-marcador"><legend>Marcador <span>(opcional)</span></legend><p className="partido-ayuda">Deja ambos resultados vacíos para eliminar el marcador. 0–0 es un resultado explícito.</p><div className="partido-campos-dos">
              <div className="partido-campo"><label htmlFor="editar-marcadorLocal">Resultado local</label><input id="editar-marcadorLocal" type="number" min="0" step="1" inputMode="numeric" value={campos.marcadorLocal} onChange={(e) => cambiar("marcadorLocal", e.currentTarget.value)} aria-invalid={Boolean(errores.marcadorLocal)} aria-describedby={errores.marcadorLocal ? "editar-marcadorLocal-error" : undefined} />{errores.marcadorLocal && <p className="partido-error-campo" id="editar-marcadorLocal-error">{errores.marcadorLocal}</p>}</div>
              <div className="partido-campo"><label htmlFor="editar-marcadorVisitante">Resultado visitante</label><input id="editar-marcadorVisitante" type="number" min="0" step="1" inputMode="numeric" value={campos.marcadorVisitante} onChange={(e) => cambiar("marcadorVisitante", e.currentTarget.value)} aria-invalid={Boolean(errores.marcadorVisitante)} aria-describedby={errores.marcadorVisitante ? "editar-marcadorVisitante-error" : undefined} />{errores.marcadorVisitante && <p className="partido-error-campo" id="editar-marcadorVisitante-error">{errores.marcadorVisitante}</p>}</div>
            </div></fieldset>
          </fieldset>
          {enviando && <p className="partido-estado" role="status">Guardando cambios…</p>}
          {reconciliando && <p className="partido-estado" role="status">Consultando el estado guardado…</p>}
          {incierto && <button className="partidos-boton partidos-boton-secundario editar-reconciliar" type="button" disabled={reconciliando} onClick={reconciliar}>{reconciliando ? "Consultando…" : "Consultar estado actual"}</button>}
          {observado && !incierto && !guardado && <p className="partido-ayuda" role="status">Estado observado: {observado.equipoLocal} {observado.marcador ? `${observado.marcador.local}–${observado.marcador.visitante}` : "(marcador desconocido)"} {observado.equipoVisitante}. La consulta no garantiza que una petición anterior aún en curso no finalice después.</p>}
          {destinoPendiente && <div className="editar-partido-confirmar-salida" role="alertdialog" aria-modal="true" aria-labelledby="editar-salida-titulo" aria-describedby="editar-salida-descripcion"><div className="editar-partido-dialogo"><h2 id="editar-salida-titulo">Cambios sin guardar</h2><p id="editar-salida-descripcion">Si abandonas ahora, perderás los cambios realizados.</p><div className="partido-acciones"><button ref={focoSalida} type="button" className="partidos-boton partidos-boton-secundario" onClick={() => setDestinoPendiente(null)}>Seguir editando</button><button type="button" className="partidos-boton partidos-boton-principal" onClick={abandonarCambios}>Abandonar cambios</button></div></div></div>}
          <div className="partido-acciones"><button type="button" className="partidos-boton partidos-boton-secundario" disabled={enviando || incierto || cierre?.estado === "enCurso"} onClick={volverAlDetalle}>Cancelar</button><button type="submit" className="partidos-boton partidos-boton-principal" disabled={enviando || incierto || guardado || csrf !== "listo" || !cambios}>{enviando ? "Guardando…" : "Guardar cambios"}</button></div>
        </form>
      </div>}
    </section>
  );
}
