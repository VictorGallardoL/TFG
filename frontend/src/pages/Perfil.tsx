import { CircleAlert, CircleCheck, Eye, EyeOff, LoaderCircle, Pencil, ShieldCheck, UserRound } from "lucide-react";
import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { esCorreoValido, normalizarCorreo, validarRegistro } from "../../../shared/validacion-registro.mjs";
import { CierreSesionContexto, guardarIdSesionActual, invalidarIdSesionActual, leerIdentidadSesion, observarResultadoCierreSesion, obtenerIdSesionActual, plazoAutenticacion } from "../autenticacion";
import { useNavigate } from "react-router";
import "../Perfil.css";

type PerfilUsuario = {
  nombre: string;
  correo: string;
};

type ResultadoPerfil =
  | { tipo: "cargando" }
  | { tipo: "cargado"; perfil: PerfilUsuario }
  | { tipo: "error" };

type EstadoPerfil = {
  intento: number;
  versionCierre: number;
  resultado: ResultadoPerfil;
};

type BorradorPerfil = PerfilUsuario & { contrasenaActual: string };
type BorradorTrasCierre = { idCuenta: string | null; correoCuenta: string | null; borrador: PerfilUsuario | null; modoEdicion: boolean; versionCierre: number };
type FocoErrorEdicionPendiente = { campo: "correo" | "contrasenaActual"; versionCierre: number; idCuenta: string | null };
type ErroresFormulario = Partial<Record<"nombre" | "correo" | "contrasenaActual", string>>;
type CamposTocados = Partial<Record<keyof ErroresFormulario, boolean>>;
type DetalleErrorApi = { codigo?: string; mensaje?: string };
type CamposContrasena = { contrasenaActual: string; nuevaContrasena: string; confirmacion: string };
type EstadoSeguridad = "cerrado" | "cargandoCsrf" | "listo" | "guardando" | "incierto" | "comprobando" | "errorComprobacion" | "cerrandoSesion";

function leerPerfil(datos: unknown): PerfilUsuario | null {
  if (!datos || typeof datos !== "object" || !("nombre" in datos) || !("correo" in datos)) {
    return null;
  }

  const { nombre, correo } = datos;
  if (typeof nombre !== "string" || typeof correo !== "string") {
    return null;
  }

  return { nombre, correo };
}

function leerDetalleError(datos: unknown): DetalleErrorApi {
  if (!datos || typeof datos !== "object") {
    return {};
  }

  const codigo = "codigo" in datos && typeof datos.codigo === "string" ? datos.codigo : undefined;
  const mensaje = "mensaje" in datos && typeof datos.mensaje === "string" ? datos.mensaje : undefined;
  return { codigo, mensaje };
}

function validarBorrador(borrador: BorradorPerfil, cambiaCorreo: boolean) {
  const nombre = borrador.nombre.trim();
  const correo = normalizarCorreo(borrador.correo);
  const errores: ErroresFormulario = {};

  if (!nombre) {
    errores.nombre = "Introduce tu nombre.";
  } else if ([...nombre].length > 100) {
    errores.nombre = "El nombre admite hasta 100 caracteres.";
  }

  if (!correo) {
    errores.correo = "Introduce tu correo electrónico.";
  } else if (!esCorreoValido(correo)) {
    errores.correo = "Introduce un correo electrónico válido.";
  }

  if (cambiaCorreo && !borrador.contrasenaActual) {
    errores.contrasenaActual = "Introduce tu contraseña actual para cambiar el correo.";
  }

  return { nombre, correo, errores };
}

function mensajeError(codigo: string | undefined, estado: number) {
  switch (codigo) {
    case "CONTRASENA_REQUERIDA":
      return "Introduce tu contraseña actual para cambiar el correo.";
    case "REAUTENTICACION_RECHAZADA":
      return "La contraseña actual no es correcta.";
    case "CSRF_INVALIDO":
      return "La protección de seguridad ha caducado. Actualízala e inténtalo de nuevo.";
    case "CAMBIO_CORREO_NO_DISPONIBLE":
      return "El cambio de correo no está disponible en este entorno.";
    case "CORREO_DUPLICADO":
      return "No se pudo guardar ese correo. Revisa la dirección o utiliza otra.";
    case "PERFIL_CONFLICTO":
      return "El perfil cambió en otra solicitud. Consulta los datos actuales antes de volver a guardar.";
    case "REAUTENTICACION_LIMITADA":
      return "Se alcanzó el límite temporal de intentos. Espera antes de volver a intentarlo.";
    case "CAPACIDAD_REAUTENTICACION_AGOTADA":
      return "No se pudo procesar la comprobación ahora. Espera un momento e inténtalo de nuevo.";
    case "ORIGEN_NO_PERMITIDO":
      return "No se pudo validar el origen de la solicitud.";
    default:
      if (estado === 400) return "Revisa los datos introducidos e inténtalo de nuevo.";
      if (estado === 403) return "No se pudo autorizar la modificación.";
      if (estado === 409) return "El perfil cambió. Consulta los datos actuales antes de volver a guardar.";
      if (estado === 429) return "No se pudo procesar la solicitud ahora. Espera un momento e inténtalo de nuevo.";
      return "No se pudo guardar tu perfil. Comprueba tu conexión e inténtalo de nuevo.";
  }
}

function mensajeCampo(codigo: string | undefined, clave: keyof ErroresFormulario) {
  if (clave === "contrasenaActual" && codigo === "REAUTENTICACION_RECHAZADA") {
    return "La contraseña actual no es correcta.";
  }
  if (clave === "contrasenaActual" && codigo === "REAUTENTICACION_LIMITADA") {
    return "Se alcanzó el límite de intentos de contraseña. Espera antes de volver a intentarlo.";
  }
  if (clave === "contrasenaActual" && codigo === "CONTRASENA_REQUERIDA") {
    return "Introduce tu contraseña actual para cambiar el correo.";
  }
  if (clave === "correo" && codigo === "CORREO_DUPLICADO") return "Ese correo ya está asociado a una cuenta.";
  return undefined;
}

export default function Perfil() {
  const navegar = useNavigate();
  const cierreSesion = useContext(CierreSesionContexto);
  const estadoCierre = cierreSesion?.estado;
  const versionCierre = cierreSesion?.version ?? 0;
  const revalidarSesion = cierreSesion?.revalidarSesion;
  const permitirRevalidacion = cierreSesion?.permitirRevalidacion;
  const registrarPreparadorCierreSesion = cierreSesion?.registrarPreparadorCierreSesion;
  const [intento, setIntento] = useState(0);
  const controladorActual = useRef<AbortController | null>(null);
  const controladorEdicion = useRef<AbortController | null>(null);
  const controladorDesmontaje = useRef<AbortController | null>(null);
  const secuenciaOperacion = useRef(0);
  const reconciliandoEscritura = useRef(false);
  const focoErrorEdicionPendiente = useRef<FocoErrorEdicionPendiente | null>(null);
  const intencionFocoInicial = useRef({ pendiente: false });
  const componenteActivo = useRef({ valor: false });
  const versionCierreActual = useRef(versionCierre);
  const estadoCierreActual = useRef(estadoCierre);
  const estadoSeguridadActual = useRef<EstadoSeguridad>("cerrado");
  const contrasenaInput = useRef<HTMLInputElement | null>(null);
  const nombreInput = useRef<HTMLInputElement | null>(null);
  const correoInput = useRef<HTMLInputElement | null>(null);
  const actualSeguridadInput = useRef<HTMLInputElement | null>(null);
  const nuevaSeguridadInput = useRef<HTMLInputElement | null>(null);
  const confirmacionSeguridadInput = useRef<HTMLInputElement | null>(null);
  const nodosContrasenaSeguridad = useRef(new Set<HTMLInputElement>());
  const botonAbrirSeguridad = useRef<HTMLButtonElement | null>(null);
  const bloqueoSeguridad = useRef<number | null>(null);
  const controladorSeguridad = useRef<AbortController | null>(null);
  const intentoSeguridad = useRef(0);
  const borradorTrasCierre = useRef<BorradorTrasCierre | null>(null);
  const controladorReconciliacionCierre = useRef<AbortController | null>(null);
  const temporizadorReconciliacionCierre = useRef<number | null>(null);
  const intentoReconciliacionCierre = useRef(0);
  const identidadPerfilConfirmada = useRef(true);
  const reconciliarCierreActual = useRef<() => Promise<void>>(async () => {});
  const limpiarEdicionActual = useRef<() => void>(() => {});
  const [estado, setEstado] = useState<EstadoPerfil>({
    intento: 0,
    versionCierre: 0,
    resultado: { tipo: "cargando" },
  });
  const [modoEdicion, setModoEdicion] = useState(false);
  const [borrador, setBorrador] = useState<BorradorPerfil>({ nombre: "", correo: "", contrasenaActual: "" });
  const [errores, setErrores] = useState<ErroresFormulario>({});
  const [camposTocados, setCamposTocados] = useState<CamposTocados>({});
  const [errorGeneral, setErrorGeneral] = useState("");
  const [estadoEscritura, setEstadoEscritura] = useState<"inactivo" | "cargandoCsrf" | "guardando" | "incierto" | "conflicto">("inactivo");
  const [mensajeExito, setMensajeExito] = useState("");
  const [mensajeReconciliacion, setMensajeReconciliacion] = useState("");
  const [tokenCsrf, setTokenCsrf] = useState<string | null>(null);
  const [mostrarContrasena, setMostrarContrasena] = useState(false);
  const [mostrarActualSeguridad, setMostrarActualSeguridad] = useState(false);
  const [mostrarNuevaSeguridad, setMostrarNuevaSeguridad] = useState(false);
  const [mostrarConfirmacionSeguridad, setMostrarConfirmacionSeguridad] = useState(false);
  const [formularioSeguridadAbierto, setFormularioSeguridadAbierto] = useState(false);
  const [estadoSeguridad, setEstadoSeguridad] = useState<EstadoSeguridad>("cerrado");
  const [camposContrasena, setCamposContrasena] = useState<CamposContrasena>({ contrasenaActual: "", nuevaContrasena: "", confirmacion: "" });
  const [erroresContrasena, setErroresContrasena] = useState<Partial<Record<keyof CamposContrasena, string>>>({});
  const [errorSeguridad, setErrorSeguridad] = useState("");
  const [mensajeSeguridad, setMensajeSeguridad] = useState("");
  const [sesionActivaVerificada, setSesionActivaVerificada] = useState(false);
  const [ocultarDatosPorCierre, setOcultarDatosPorCierre] = useState(false);
  const [estadoReconciliacionCierre, setEstadoReconciliacionCierre] = useState<"ninguno" | "esperando" | "comprobando" | "error">("ninguno");
  const [errorReconciliacionCierre, setErrorReconciliacionCierre] = useState("");
  const [avisoCierreNoConfirmado, setAvisoCierreNoConfirmado] = useState("");

  const perfilActualParaCierre = estado.resultado.tipo === "cargado" ? estado.resultado.perfil : null;
  const datosEdicionActuales = useRef({ perfil: perfilActualParaCierre, nombreBorrador: borrador.nombre, correoBorrador: borrador.correo, modoEdicion });

  useLayoutEffect(() => {
    versionCierreActual.current = versionCierre;
    estadoCierreActual.current = estadoCierre;
    estadoSeguridadActual.current = estadoSeguridad;
  }, [estadoCierre, estadoSeguridad, versionCierre]);

  useLayoutEffect(() => {
    const solicitud = focoErrorEdicionPendiente.current;
    if (!solicitud) return;
    if (!componenteActivo.current.valor
      || !identidadPerfilConfirmada.current
      || versionCierreActual.current !== solicitud.versionCierre
      || estadoCierreActual.current === "enCurso"
      || obtenerIdSesionActual() !== solicitud.idCuenta
      || !modoEdicion) {
      focoErrorEdicionPendiente.current = null;
      return;
    }

    const entrada = solicitud.campo === "correo" ? correoInput.current : contrasenaInput.current;
    if (!entrada?.isConnected
      || entrada.matches(":disabled")
      || entrada.getClientRects().length === 0
      || estadoEscritura === "guardando"
      || estadoEscritura === "cargandoCsrf") return;

    entrada.focus();
    focoErrorEdicionPendiente.current = null;
  }, [errores, estadoEscritura, modoEdicion, versionCierre, estadoCierre]);

  useLayoutEffect(() => {
    if (!registrarPreparadorCierreSesion) return;
    return registrarPreparadorCierreSesion(() => {
      const datos = datosEdicionActuales.current;
      const idCuenta = obtenerIdSesionActual();
      borradorTrasCierre.current = {
        idCuenta,
        correoCuenta: datos.perfil ? normalizarCorreo(datos.perfil.correo) : null,
        borrador: datos.modoEdicion ? { nombre: datos.nombreBorrador, correo: datos.correoBorrador } : null,
        modoEdicion: datos.modoEdicion,
        versionCierre: versionCierreActual.current + 1,
      };
      controladorReconciliacionCierre.current?.abort();
      if (temporizadorReconciliacionCierre.current !== null) {
        window.clearTimeout(temporizadorReconciliacionCierre.current);
        temporizadorReconciliacionCierre.current = null;
      }
      identidadPerfilConfirmada.current = false;
      setOcultarDatosPorCierre(true);
      setEstadoReconciliacionCierre("esperando");
      setErrorReconciliacionCierre("");
      setAvisoCierreNoConfirmado("");
      const mantenerIncertidumbre = estadoSeguridadActual.current === "incierto"
        || estadoSeguridadActual.current === "guardando"
        || estadoSeguridadActual.current === "comprobando"
        || estadoSeguridadActual.current === "errorComprobacion"
        || estadoSeguridadActual.current === "cerrandoSesion";
      secuenciaOperacion.current += 1;
      controladorEdicion.current?.abort();
      controladorEdicion.current = null;
      intencionFocoInicial.current.pendiente = false;
      if (contrasenaInput.current) contrasenaInput.current.value = "";
      intentoSeguridad.current += 1;
      controladorSeguridad.current?.abort();
      controladorSeguridad.current = null;
      bloqueoSeguridad.current = null;
      setModoEdicion(false);
      setBorrador({ nombre: "", correo: "", contrasenaActual: "" });
      setErrores({});
      setCamposTocados({});
      setErrorGeneral("");
      setMensajeExito("");
      setEstadoEscritura("inactivo");
      setMostrarContrasena(false);
      setCamposContrasena({ contrasenaActual: "", nuevaContrasena: "", confirmacion: "" });
      setMostrarActualSeguridad(false);
      setMostrarNuevaSeguridad(false);
      setMostrarConfirmacionSeguridad(false);
      setFormularioSeguridadAbierto(false);
      setErroresContrasena({});
      setTokenCsrf(null);
      setSesionActivaVerificada(false);
      setMensajeSeguridad("");
      if (mantenerIncertidumbre) {
        setEstadoSeguridad("incierto");
        setErrorSeguridad("El cierre de sesión está en curso. El resultado del cambio de contraseña sigue sin confirmarse.");
      } else {
        setEstadoSeguridad("cerrado");
        setErrorSeguridad("");
      }
    });
  }, [registrarPreparadorCierreSesion]);

  useEffect(() => observarResultadoCierreSesion((status, version) => {
    const snapshot = borradorTrasCierre.current;
    if (!snapshot || snapshot.versionCierre !== version) return;
    if (status === 204) {
      borradorTrasCierre.current = null;
      setAvisoCierreNoConfirmado("");
      setEstadoReconciliacionCierre("ninguno");
      return;
    }
    if (status === 401) {
      borradorTrasCierre.current = null;
      setOcultarDatosPorCierre(true);
      setEstadoReconciliacionCierre("ninguno");
      setAvisoCierreNoConfirmado("");
      limpiarEdicionActual.current();
      navegar("/login", { replace: true, state: { sessionUnavailable: true } });
      return;
    }
    void reconciliarCierreActual.current();
  }), [navegar]);

  function operacionVigente(id: number, version: number, controlador: AbortController) {
    return componenteActivo.current.valor
      && secuenciaOperacion.current === id
      && controladorEdicion.current === controlador
      && !controlador.signal.aborted
      && versionCierreActual.current === version
      && estadoCierreActual.current !== "enCurso";
  }

  function iniciarOperacion() {
    controladorEdicion.current?.abort();
    const controlador = new AbortController();
    const id = ++secuenciaOperacion.current;
    const version = versionCierreActual.current;
    controladorEdicion.current = controlador;
    return { controlador, id, version };
  }

  function invalidarOperacion() {
    secuenciaOperacion.current += 1;
    controladorEdicion.current?.abort();
    controladorEdicion.current = null;
  }

  function limpiarEdicion() {
    invalidarOperacion();
    focoErrorEdicionPendiente.current = null;
    intencionFocoInicial.current.pendiente = false;
    if (contrasenaInput.current) contrasenaInput.current.value = "";
    setModoEdicion(false);
    setBorrador({ nombre: "", correo: "", contrasenaActual: "" });
    setTokenCsrf(null);
    setErrores({});
    setCamposTocados({});
    setErrorGeneral("");
    setMensajeExito("");
    setEstadoEscritura("inactivo");
    setMostrarContrasena(false);
  }

  async function reconciliarSesionTrasLogout() {
    const snapshot = borradorTrasCierre.current;
    if (!snapshot || (controladorReconciliacionCierre.current && !controladorReconciliacionCierre.current.signal.aborted)) return;
    controladorReconciliacionCierre.current?.abort();
    const controlador = new AbortController();
    controladorReconciliacionCierre.current = controlador;
    const intento = ++intentoReconciliacionCierre.current;
    const vigente = () => componenteActivo.current.valor
      && intentoReconciliacionCierre.current === intento
      && controladorReconciliacionCierre.current === controlador
      && !controlador.signal.aborted
      && borradorTrasCierre.current === snapshot;
    setOcultarDatosPorCierre(true);
    setEstadoReconciliacionCierre("comprobando");
    setErrorReconciliacionCierre("");
    const temporizador = window.setTimeout(() => {
      if (!vigente()) return;
      if (temporizadorReconciliacionCierre.current === temporizador) {
        temporizadorReconciliacionCierre.current = null;
      }
      setEstadoReconciliacionCierre("error");
      setErrorReconciliacionCierre("La comprobación de sesión tardó demasiado. Los datos del perfil siguen ocultos.");
      controlador.abort();
      if (controladorReconciliacionCierre.current === controlador) {
        controladorReconciliacionCierre.current = null;
      }
    }, plazoAutenticacion);
    temporizadorReconciliacionCierre.current = temporizador;
    const limpiarYMostrarLogin = () => {
      borradorTrasCierre.current = null;
      invalidarIdSesionActual();
      setOcultarDatosPorCierre(true);
      setEstadoReconciliacionCierre("ninguno");
      setErrorReconciliacionCierre("");
      setAvisoCierreNoConfirmado("");
      limpiarEdicion();
      navegar("/login", { replace: true, state: { sessionUnavailable: true } });
    };
    try {
      const sesion = await fetch("/api/v1/auth/sesion", {
        credentials: "same-origin",
        cache: "no-store",
        redirect: "error",
        signal: controlador.signal,
      });
      if (!vigente()) return;
      if (sesion.status === 401) {
        limpiarYMostrarLogin();
        return;
      }
      if (sesion.status !== 200) {
        if (vigente()) {
          setEstadoReconciliacionCierre("error");
          setErrorReconciliacionCierre("No se pudo confirmar la sesión. Los datos del perfil siguen ocultos.");
        }
        return;
      }
      const identidad = await leerIdentidadSesion(sesion, false);
      if (!vigente()) return;
      if (!identidad) {
        setEstadoReconciliacionCierre("error");
        setErrorReconciliacionCierre("No se pudo confirmar la identidad de la sesión. Los datos del perfil siguen ocultos.");
        return;
      }
      guardarIdSesionActual(identidad.id);
      if (!snapshot.idCuenta || identidad.id !== snapshot.idCuenta) {
        limpiarYMostrarLogin();
        return;
      }
      const respuestaPerfil = await fetch("/api/v1/perfil", {
        credentials: "same-origin",
        cache: "no-store",
        redirect: "error",
        signal: controlador.signal,
      });
      if (!vigente()) return;
      if (respuestaPerfil.status === 401) {
        limpiarYMostrarLogin();
        return;
      }
      if (respuestaPerfil.status !== 200) {
        setEstadoReconciliacionCierre("error");
        setErrorReconciliacionCierre("No se pudo confirmar la cuenta. Los datos del perfil siguen ocultos.");
        return;
      }
      const perfil = leerPerfil(await respuestaPerfil.json());
      if (!vigente()) return;
      if (!perfil || (snapshot.correoCuenta && normalizarCorreo(perfil.correo) !== snapshot.correoCuenta)) {
        limpiarYMostrarLogin();
        return;
      }
      setEstado({ intento: estado.intento, versionCierre: versionCierreActual.current, resultado: { tipo: "cargado", perfil } });
      setBorrador({
        nombre: snapshot.borrador?.nombre ?? perfil.nombre,
        correo: snapshot.borrador?.correo ?? perfil.correo,
        contrasenaActual: "",
      });
      setModoEdicion(snapshot.modoEdicion && snapshot.borrador !== null);
      setErrores({});
      setCamposTocados({});
      setErrorGeneral("");
      setTokenCsrf(null);
      setOcultarDatosPorCierre(false);
      identidadPerfilConfirmada.current = true;
      setEstadoReconciliacionCierre("ninguno");
      setErrorReconciliacionCierre("");
      setAvisoCierreNoConfirmado("Tu sesión sigue activa; no se pudo confirmar el cierre de sesión.");
      borradorTrasCierre.current = null;
      if (snapshot.modoEdicion && snapshot.borrador) void cargarTokenCsrf();
    } catch {
      if (vigente()) {
        setEstadoReconciliacionCierre("error");
        setErrorReconciliacionCierre("No se pudo confirmar la sesión. Los datos del perfil siguen ocultos.");
      }
    } finally {
      if (temporizadorReconciliacionCierre.current === temporizador) {
        window.clearTimeout(temporizador);
        temporizadorReconciliacionCierre.current = null;
      }
      if (controladorReconciliacionCierre.current === controlador) controladorReconciliacionCierre.current = null;
    }
  }

  useLayoutEffect(() => {
    datosEdicionActuales.current = { perfil: perfilActualParaCierre, nombreBorrador: borrador.nombre, correoBorrador: borrador.correo, modoEdicion };
    limpiarEdicionActual.current = limpiarEdicion;
    reconciliarCierreActual.current = reconciliarSesionTrasLogout;
  });

  function limpiarCamposSeguridad() {
    if (actualSeguridadInput.current) actualSeguridadInput.current.value = "";
    if (nuevaSeguridadInput.current) nuevaSeguridadInput.current.value = "";
    if (confirmacionSeguridadInput.current) confirmacionSeguridadInput.current.value = "";
    setCamposContrasena({ contrasenaActual: "", nuevaContrasena: "", confirmacion: "" });
    setMostrarActualSeguridad(false);
    setMostrarNuevaSeguridad(false);
    setMostrarConfirmacionSeguridad(false);
  }

  const enlazarContrasenaActual = useCallback((entrada: HTMLInputElement | null) => {
    if (entrada) {
      actualSeguridadInput.current = entrada;
      nodosContrasenaSeguridad.current.add(entrada);
    } else {
      const anterior = actualSeguridadInput.current;
      if (anterior) {
        anterior.value = "";
        nodosContrasenaSeguridad.current.delete(anterior);
      }
      actualSeguridadInput.current = null;
    }
  }, []);

  const enlazarContrasenaNueva = useCallback((entrada: HTMLInputElement | null) => {
    if (entrada) {
      nuevaSeguridadInput.current = entrada;
      nodosContrasenaSeguridad.current.add(entrada);
    } else {
      const anterior = nuevaSeguridadInput.current;
      if (anterior) {
        anterior.value = "";
        nodosContrasenaSeguridad.current.delete(anterior);
      }
      nuevaSeguridadInput.current = null;
    }
  }, []);

  const enlazarConfirmacionContrasena = useCallback((entrada: HTMLInputElement | null) => {
    if (entrada) {
      confirmacionSeguridadInput.current = entrada;
      nodosContrasenaSeguridad.current.add(entrada);
    } else {
      const anterior = confirmacionSeguridadInput.current;
      if (anterior) {
        anterior.value = "";
        nodosContrasenaSeguridad.current.delete(anterior);
      }
      confirmacionSeguridadInput.current = null;
    }
  }, []);

  function invalidarSeguridad() {
    intentoSeguridad.current += 1;
    controladorSeguridad.current?.abort();
    controladorSeguridad.current = null;
    bloqueoSeguridad.current = null;
  }

  function cerrarSeguridad() {
    invalidarSeguridad();
    const intentoDeCierre = intentoSeguridad.current;
    limpiarCamposSeguridad();
    setFormularioSeguridadAbierto(false);
    setEstadoSeguridad("cerrado");
    setErroresContrasena({});
    setErrorSeguridad("");
    setMensajeSeguridad("");
    setSesionActivaVerificada(false);
    window.requestAnimationFrame(() => {
      if (intentoSeguridad.current === intentoDeCierre && estadoSeguridadActual.current === "cerrado") {
        botonAbrirSeguridad.current?.focus();
      }
    });
  }

  function vistaSeguridadVigente(id: number, version: number) {
    return componenteActivo.current.valor
      && identidadPerfilConfirmada.current
      && intentoSeguridad.current === id
      && versionCierreActual.current === version
      && estadoCierreActual.current !== "enCurso";
  }

  function seguridadVigente(id: number, version: number, controlador: AbortController) {
    return componenteActivo.current.valor
      && identidadPerfilConfirmada.current
      && intentoSeguridad.current === id
      && controladorSeguridad.current === controlador
      && !controlador.signal.aborted
      && versionCierreActual.current === version
      && estadoCierreActual.current !== "enCurso";
  }

  function liberarSeguridad(id: number, controlador: AbortController) {
    if (bloqueoSeguridad.current === id) bloqueoSeguridad.current = null;
    if (controladorSeguridad.current === controlador) controladorSeguridad.current = null;
  }

  function esPropietariaSeguridad(id: number, controlador: AbortController) {
    return intentoSeguridad.current === id && controladorSeguridad.current === controlador;
  }

  function iniciarPeticionSeguridad() {
    controladorSeguridad.current?.abort();
    const controlador = new AbortController();
    const id = ++intentoSeguridad.current;
    const version = versionCierreActual.current;
    controladorSeguridad.current = controlador;
    return { controlador, id, version };
  }

  function programarVencimientoSeguridad(
    id: number,
    version: number,
    controlador: AbortController,
    alVencer: () => void,
  ) {
    return window.setTimeout(() => {
      if (!seguridadVigente(id, version, controlador)) return;
      invalidarSeguridad();
      alVencer();
    }, plazoAutenticacion);
  }

  async function abrirCambioContrasena() {
    if (!identidadPerfilConfirmada.current || bloqueoSeguridad.current !== null || estadoCierre === "enCurso") return;
    setFormularioSeguridadAbierto(true);
    setEstadoSeguridad("cargandoCsrf");
    setErrorSeguridad("");
    setMensajeSeguridad("");

    if (tokenCsrf) {
      setEstadoSeguridad("listo");
      const id = intentoSeguridad.current;
      const version = versionCierreActual.current;
      window.requestAnimationFrame(() => {
        if (vistaSeguridadVigente(id, version) && estadoSeguridadActual.current === "listo") actualSeguridadInput.current?.focus();
      });
      return;
    }

    const { controlador, id, version } = iniciarPeticionSeguridad();
    const temporizador = programarVencimientoSeguridad(id, version, controlador, () => {
      setEstadoSeguridad("cerrado");
      setFormularioSeguridadAbierto(false);
      setErrorSeguridad("La preparación de seguridad tardó demasiado. Comprueba tu conexión e inténtalo de nuevo.");
    });
    try {
      const respuesta = await fetch("/api/v1/auth/csrf", {
        credentials: "same-origin",
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.any([
          controlador.signal,
          ...(controladorDesmontaje.current ? [controladorDesmontaje.current.signal] : []),
        ]),
      });
      if (!seguridadVigente(id, version, controlador)) return;
      if (respuesta.status === 401) {
        const revalidacionIniciada = revalidarSesion?.(version) ?? false;
        cerrarSeguridad();
        if (!revalidacionIniciada) setErrorSeguridad("Tu sesión ya no está disponible. Inicia sesión de nuevo.");
        return;
      }
      if (respuesta.status !== 200) {
        setEstadoSeguridad("cerrado");
        setFormularioSeguridadAbierto(false);
        setErrorSeguridad("No se pudo preparar la protección de seguridad. Inténtalo de nuevo.");
        return;
      }
      const datos: unknown = await respuesta.json();
      if (!seguridadVigente(id, version, controlador)) return;
      const token = datos && typeof datos === "object" && "token" in datos && typeof datos.token === "string"
        ? datos.token
        : "";
      if (!token) {
        setEstadoSeguridad("cerrado");
        setFormularioSeguridadAbierto(false);
        setErrorSeguridad("No se pudo preparar la protección de seguridad. Inténtalo de nuevo.");
        return;
      }
      setTokenCsrf(token);
      setEstadoSeguridad("listo");
      window.requestAnimationFrame(() => {
        if (vistaSeguridadVigente(id, version) && estadoSeguridadActual.current === "listo") actualSeguridadInput.current?.focus();
      });
    } catch {
      if (seguridadVigente(id, version, controlador)) {
        setEstadoSeguridad("cerrado");
        setFormularioSeguridadAbierto(false);
        setErrorSeguridad("No se pudo preparar la protección de seguridad. Comprueba tu conexión e inténtalo de nuevo.");
      }
    } finally {
      window.clearTimeout(temporizador);
      liberarSeguridad(id, controlador);
    }
  }

  function cambiarCampoContrasena(campo: keyof CamposContrasena, valor: string) {
    setCamposContrasena((anteriores) => ({ ...anteriores, [campo]: valor }));
    setErroresContrasena((anteriores) => ({ ...anteriores, [campo]: undefined }));
    setErrorSeguridad("");
  }

  function validarCambioContrasena(campos: CamposContrasena) {
    const validacion = validarRegistro({
      nombre: "Usuario",
      correo: "persona@example.com",
      contrasena: campos.nuevaContrasena,
    });
    const errores: Partial<Record<keyof CamposContrasena, string>> = {};
    if (!campos.contrasenaActual) errores.contrasenaActual = "Introduce tu contraseña actual.";
    if (validacion.errores.contrasena) errores.nuevaContrasena = validacion.errores.contrasena;
    if (!campos.confirmacion) errores.confirmacion = "Confirma tu nueva contraseña.";
    else if (campos.confirmacion !== campos.nuevaContrasena) errores.confirmacion = "Las contraseñas no coinciden.";
    if (campos.contrasenaActual && campos.nuevaContrasena && campos.contrasenaActual === campos.nuevaContrasena) {
      errores.nuevaContrasena = "La nueva contraseña debe ser distinta de la actual.";
    }
    return { errores, requisitos: validacion.requisitosContrasena };
  }

  async function comprobarSesionTrasResultadoIncierto() {
    if (bloqueoSeguridad.current !== null || estadoCierre === "enCurso") return;
    setEstadoSeguridad("comprobando");
    setErrorSeguridad("");
    setMensajeSeguridad("");
    const { controlador, id, version } = iniciarPeticionSeguridad();
    bloqueoSeguridad.current = id;
    const temporizador = programarVencimientoSeguridad(id, version, controlador, () => {
      setEstadoSeguridad("errorComprobacion");
      setSesionActivaVerificada(false);
      setErrorSeguridad("La consulta de sesión tardó demasiado. Puedes volver a consultar; el cambio de contraseña no se repetirá.");
    });
    try {
      const respuesta = await fetch("/api/v1/auth/sesion", {
        credentials: "same-origin",
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.any([
          controlador.signal,
          ...(controladorDesmontaje.current ? [controladorDesmontaje.current.signal] : []),
        ]),
      });
      if (!seguridadVigente(id, version, controlador)) return;
      if (respuesta.status === 401) {
        setSesionActivaVerificada(false);
        cerrarSeguridad();
        navegar("/login", { replace: true, state: { passwordResultUnknown: true } });
      } else {
        if (respuesta.status !== 200) {
          setEstadoSeguridad("errorComprobacion");
          setSesionActivaVerificada(false);
          setErrorSeguridad("No se pudo comprobar la sesión. Puedes volver a consultar; el cambio de contraseña no se repetirá.");
          return;
        }
        const identidad = await leerIdentidadSesion(respuesta, false);
        if (!seguridadVigente(id, version, controlador)) return;
        const identidadValida = Boolean(identidad);
        if (identidad) guardarIdSesionActual(identidad.id);
        if (identidadValida) {
          setEstadoSeguridad("incierto");
          setSesionActivaVerificada(true);
          setMensajeSeguridad("La sesión sigue activa, pero eso no confirma si la contraseña se actualizó. Cierra sesión y prueba la contraseña que quieras verificar al iniciar sesión de nuevo.");
        } else {
          setEstadoSeguridad("errorComprobacion");
          setSesionActivaVerificada(false);
          setErrorSeguridad("No se pudo comprobar la sesión. Puedes volver a consultar; el cambio de contraseña no se repetirá.");
        }
      }
    } catch {
      if (seguridadVigente(id, version, controlador)) {
        setEstadoSeguridad("errorComprobacion");
        setSesionActivaVerificada(false);
        setErrorSeguridad("No se pudo comprobar la sesión. Puedes volver a consultar; el cambio de contraseña no se repetirá.");
      }
    } finally {
      window.clearTimeout(temporizador);
      liberarSeguridad(id, controlador);
    }
  }

  async function enviarCambioContrasena(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault();
    if (!identidadPerfilConfirmada.current || bloqueoSeguridad.current !== null || estadoSeguridad !== "listo" || !tokenCsrf) return;
    const validacion = validarCambioContrasena(camposContrasena);
    setErroresContrasena(validacion.errores);
    const primero = (Object.keys(validacion.errores) as (keyof CamposContrasena)[])
      .find((campo) => Boolean(validacion.errores[campo]));
    if (primero) {
      const entradas = {
        contrasenaActual: actualSeguridadInput.current,
        nuevaContrasena: nuevaSeguridadInput.current,
        confirmacion: confirmacionSeguridadInput.current,
      };
      window.requestAnimationFrame(() => entradas[primero]?.focus());
      return;
    }

    const cuerpo = { contrasenaActual: camposContrasena.contrasenaActual, nuevaContrasena: camposContrasena.nuevaContrasena };
    limpiarCamposSeguridad();
    setErroresContrasena({});
    setErrorSeguridad("");
    setEstadoSeguridad("guardando");
    const { controlador, id, version } = iniciarPeticionSeguridad();
    bloqueoSeguridad.current = id;
    let reconciliar = false;
    const temporizador = programarVencimientoSeguridad(id, version, controlador, () => {
      limpiarCamposSeguridad();
      setEstadoSeguridad("incierto");
      setSesionActivaVerificada(false);
      setErrorSeguridad("No se pudo confirmar el resultado. No repitas el cambio; comprueba el estado de tu sesión.");
      void comprobarSesionTrasResultadoIncierto();
    });
    try {
      const respuesta = await fetch("/api/v1/perfil/contrasena", {
        method: "PUT",
        credentials: "same-origin",
        cache: "no-store",
        redirect: "error",
        headers: { "Content-Type": "application/json", "X-CSRF-Token": tokenCsrf },
        body: JSON.stringify(cuerpo),
        signal: AbortSignal.any([
          controlador.signal,
          ...(controladorDesmontaje.current ? [controladorDesmontaje.current.signal] : []),
        ]),
      });
      if (!seguridadVigente(id, version, controlador)) return;
      if (respuesta.status === 204) {
        cerrarSeguridad();
        setTokenCsrf(null);
        navegar("/login", { replace: true, state: { passwordChanged: true } });
        return;
      }
      if (respuesta.status === 401) {
        cerrarSeguridad();
        navegar("/login", { replace: true, state: { sessionUnavailable: true } });
        return;
      }
      if (respuesta.status >= 500) {
        limpiarCamposSeguridad();
        setEstadoSeguridad("incierto");
        setSesionActivaVerificada(false);
        setErrorSeguridad("El servidor no pudo confirmar el resultado. No repitas el cambio; comprueba el estado de tu sesión.");
        reconciliar = true;
        return;
      }
      if (respuesta.status === 409) {
        limpiarCamposSeguridad();
        setEstadoSeguridad("incierto");
        setSesionActivaVerificada(false);
        setMensajeSeguridad("No se pudo confirmar el resultado del cambio. Comprueba el estado de la sesión antes de continuar.");
        setErrorSeguridad("");
        reconciliar = true;
        return;
      }
      if (![400, 403, 429].includes(respuesta.status)) {
        limpiarCamposSeguridad();
        setEstadoSeguridad("incierto");
        setSesionActivaVerificada(false);
        setErrorSeguridad("El servidor devolvió una respuesta inesperada. No repitas el cambio; comprueba el estado de tu sesión.");
        reconciliar = true;
        return;
      }
      const detalle = leerDetalleError(await respuesta.json().catch(() => null));
      if (!seguridadVigente(id, version, controlador)) return;
      const mensaje = detalle.codigo === "REAUTENTICACION_RECHAZADA"
        ? "La contraseña actual no es correcta."
        : detalle.codigo === "REAUTENTICACION_LIMITADA" || detalle.codigo === "CAPACIDAD_REAUTENTICACION_AGOTADA"
          ? "No se pudo comprobar la contraseña ahora. Espera un momento antes de volver a intentarlo."
          : detalle.codigo === "CSRF_INVALIDO"
            ? "La protección de seguridad ha caducado. Cierra el formulario y vuelve a abrirlo para actualizarla."
          : detalle.codigo === "NUEVA_CONTRASENA_IGUAL"
              ? "La nueva contraseña debe ser distinta de la actual."
            : detalle.codigo === "DATOS_INVALIDOS" || detalle.codigo === "CUERPO_INVALIDO"
              ? "Revisa los datos introducidos e inténtalo de nuevo."
              : "No se pudo cambiar la contraseña. Revisa los datos e inténtalo de nuevo.";
      setErrorSeguridad(mensaje);
      setEstadoSeguridad("listo");
      if (detalle.codigo === "REAUTENTICACION_RECHAZADA") {
        setErroresContrasena({ contrasenaActual: mensaje });
        window.requestAnimationFrame(() => {
          if (vistaSeguridadVigente(id, version) && estadoSeguridadActual.current === "listo") actualSeguridadInput.current?.focus();
        });
      }
      if (detalle.codigo === "CSRF_INVALIDO") setTokenCsrf(null);
    } catch {
      if (seguridadVigente(id, version, controlador)) {
        limpiarCamposSeguridad();
        setEstadoSeguridad("incierto");
        setSesionActivaVerificada(false);
        setErrorSeguridad("No se pudo confirmar el resultado. No repitas el cambio; comprueba el estado de tu sesión.");
        reconciliar = true;
      }
    } finally {
      window.clearTimeout(temporizador);
      if (esPropietariaSeguridad(id, controlador)) {
        liberarSeguridad(id, controlador);
        if (reconciliar && componenteActivo.current.valor && versionCierreActual.current === version && estadoCierreActual.current !== "enCurso") {
          void comprobarSesionTrasResultadoIncierto();
        }
      }
    }
  }

  async function cerrarSesionYContinuar() {
    if (bloqueoSeguridad.current !== null || estadoCierre === "enCurso" || !sesionActivaVerificada) return;
    setEstadoSeguridad("cerrandoSesion");
    setErrorSeguridad("");
    setMensajeSeguridad("");
    const { controlador, id, version } = iniciarPeticionSeguridad();
    bloqueoSeguridad.current = id;
    const temporizador = programarVencimientoSeguridad(id, version, controlador, () => {
      setEstadoSeguridad("incierto");
      setErrorSeguridad("No se pudo confirmar el cierre de sesión. Puedes volver a intentarlo o revisar el estado de la sesión.");
    });
    try {
      const respuesta = await fetch("/api/v1/auth/logout", {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.any([
          controlador.signal,
          ...(controladorDesmontaje.current ? [controladorDesmontaje.current.signal] : []),
        ]),
      });
      if (!seguridadVigente(id, version, controlador)) return;
      if (respuesta.status === 204) {
        cerrarSeguridad();
        navegar("/login", { replace: true, state: { passwordResultUnknown: true } });
      } else {
        setEstadoSeguridad("incierto");
        setErrorSeguridad("No se pudo confirmar el cierre de sesión. Puedes volver a intentarlo o revisar el estado de la sesión.");
      }
    } catch {
      if (seguridadVigente(id, version, controlador)) {
        setEstadoSeguridad("incierto");
        setErrorSeguridad("No se pudo confirmar el cierre de sesión. Puedes volver a intentarlo o revisar el estado de la sesión.");
      }
    } finally {
      window.clearTimeout(temporizador);
      liberarSeguridad(id, controlador);
    }
  }

  function marcarResultadoEscrituraIncierto(mensaje: string) {
    reconciliandoEscritura.current = true;
    setMensajeReconciliacion("La consulta mostrará el estado observado, pero la escritura anterior podría seguir procesándose.");
    setEstadoEscritura("incierto");
    setErrorGeneral(mensaje);
  }

  useEffect(() => {
    const controladorDeCiclo = new AbortController();
    const estadoDeCiclo = componenteActivo.current;
    const intencionFoco = intencionFocoInicial.current;
    const nodosContrasena = nodosContrasenaSeguridad.current;
    estadoDeCiclo.valor = true;
    controladorDesmontaje.current = controladorDeCiclo;
    return () => {
      estadoDeCiclo.valor = false;
      focoErrorEdicionPendiente.current = null;
      intencionFoco.pendiente = false;
      invalidarSeguridad();
      controladorReconciliacionCierre.current?.abort();
      if (temporizadorReconciliacionCierre.current !== null) {
        window.clearTimeout(temporizadorReconciliacionCierre.current);
        temporizadorReconciliacionCierre.current = null;
      }
      borradorTrasCierre.current = null;
      for (const entrada of nodosContrasena) entrada.value = "";
      controladorDeCiclo.abort();
    };
  }, []);

  useEffect(() => {
    const entrada = contrasenaInput.current;
    return () => {
      if (entrada) entrada.value = "";
    };
  }, [modoEdicion, borrador.correo]);

  useEffect(() => {
    const controlador = new AbortController();
    controladorActual.current = controlador;
    let montajeActivo = true;
    let temporizador: number | undefined;
    const versionDePeticion = versionCierre;

    function peticionVigente() {
      return montajeActivo
        && controladorActual.current === controlador
        && !controlador.signal.aborted;
    }

    if (estadoCierre === "enCurso") {
      controlador.abort();
      return () => {
        montajeActivo = false;
      };
    }

    async function consultarPerfil() {
      try {
        const respuesta = await fetch("/api/v1/perfil", {
          credentials: "same-origin",
          cache: "no-store",
          redirect: "error",
          signal: controladorDesmontaje.current
            ? AbortSignal.any([controlador.signal, controladorDesmontaje.current.signal])
            : controlador.signal,
        });

        if (respuesta.status === 401) {
          if (peticionVigente()) {
            const revalidacionIniciada = revalidarSesion?.(versionDePeticion) ?? false;
            if (revalidacionIniciada) limpiarEdicion();
            setEstado({
              intento,
              versionCierre: versionDePeticion,
              resultado: revalidacionIniciada ? { tipo: "cargando" } : { tipo: "error" },
            });
          }
          return;
        }

        if (respuesta.status !== 200) {
          if (peticionVigente()) {
            setEstado({ intento, versionCierre: versionDePeticion, resultado: { tipo: "error" } });
          }
          return;
        }

        const perfil = leerPerfil(await respuesta.json());
        if (peticionVigente()) {
          setEstado({
            intento,
            versionCierre: versionDePeticion,
            resultado: perfil ? { tipo: "cargado", perfil } : { tipo: "error" },
          });
          if (perfil && reconciliandoEscritura.current) {
            setBorrador({ ...perfil, contrasenaActual: "" });
            setMensajeReconciliacion("Se muestra el estado observado ahora; la escritura anterior podría seguir procesándose.");
            reconciliandoEscritura.current = false;
          }
        }
      } catch {
        if (peticionVigente()) {
          setEstado({ intento, versionCierre: versionDePeticion, resultado: { tipo: "error" } });
        }
      } finally {
        if (temporizador !== undefined) {
          window.clearTimeout(temporizador);
          temporizador = undefined;
        }
      }
    }

    temporizador = window.setTimeout(() => {
      if (peticionVigente()) {
        setEstado({ intento, versionCierre: versionDePeticion, resultado: { tipo: "error" } });
        controlador.abort();
      }
    }, plazoAutenticacion);

    void consultarPerfil();
    return () => {
      montajeActivo = false;
      if (temporizador !== undefined) {
        window.clearTimeout(temporizador);
        temporizador = undefined;
      }
      controlador.abort();
    };
  }, [estadoCierre, intento, revalidarSesion, versionCierre]);

  useEffect(() => {
    if (!modoEdicion || !intencionFocoInicial.current.pendiente) return;

    function observarFocoElegido(evento: FocusEvent) {
      if (!evento.isTrusted || !intencionFocoInicial.current.pendiente) return;
      if (evento.target !== nombreInput.current) {
        intencionFocoInicial.current.pendiente = false;
      }
    }

    document.addEventListener("focusin", observarFocoElegido, true);
    return () => document.removeEventListener("focusin", observarFocoElegido, true);
  }, [modoEdicion, tokenCsrf, estadoEscritura]);

  useEffect(() => {
    if (!modoEdicion
      || !intencionFocoInicial.current.pendiente
      || estadoCierre === "enCurso"
      || estadoEscritura === "cargandoCsrf"
      || !tokenCsrf) return;

    const nombre = nombreInput.current;
    if (!nombre
      || !nombre.isConnected
      || nombre.matches(":disabled")
      || nombre.getClientRects().length === 0) return;

    const elementoActivo = document.activeElement;
    const focoLibre = elementoActivo === document.body || elementoActivo === document.documentElement;
    intencionFocoInicial.current.pendiente = false;
    if (focoLibre) nombre.focus();
  }, [modoEdicion, estadoCierre, estadoEscritura, tokenCsrf]);

  const estadoVisible = estadoCierre === "enCurso"
    || estado.intento !== intento
    || estado.versionCierre !== versionCierre
    ? { tipo: "cargando" as const }
    : estado.resultado;

  function reintentarPerfil() {
    limpiarEdicion();
    controladorActual.current?.abort();
    controladorActual.current = null;
    permitirRevalidacion?.();
    setMensajeExito("");
    setIntento((anterior) => anterior + 1);
  }

  async function cargarTokenCsrf() {
    if (!identidadPerfilConfirmada.current) return;
    setErrorGeneral("");
    setEstadoEscritura("cargandoCsrf");
    const { controlador, id, version } = iniciarOperacion();
    const temporizador = window.setTimeout(() => {
      if (!operacionVigente(id, version, controlador)) return;
      invalidarOperacion();
      setErrorGeneral("La solicitud de seguridad tardó demasiado. Comprueba tu conexión e inténtalo de nuevo.");
      setEstadoEscritura("inactivo");
    }, plazoAutenticacion);

    try {
      const respuesta = await fetch("/api/v1/auth/csrf", {
        credentials: "same-origin",
        cache: "no-store",
        redirect: "error",
        signal: controladorDesmontaje.current
          ? AbortSignal.any([controlador.signal, controladorDesmontaje.current.signal])
          : controlador.signal,
      });
      if (!operacionVigente(id, version, controlador)) return;
      if (respuesta.status === 401) {
        const revalidacionIniciada = revalidarSesion?.(version) ?? false;
        if (revalidacionIniciada) limpiarEdicion();
        else {
          setErrorGeneral("Tu sesión no está disponible. Inténtalo de nuevo.");
          setEstadoEscritura("inactivo");
        }
        return;
      }
      if (respuesta.status !== 200) {
        const detalle = leerDetalleError(await respuesta.json().catch(() => null));
        if (operacionVigente(id, version, controlador)) {
          setErrorGeneral(mensajeError(detalle.codigo, respuesta.status));
          setEstadoEscritura("inactivo");
        }
        return;
      }
      const datos: unknown = await respuesta.json();
      const token = datos && typeof datos === "object" && "token" in datos && typeof datos.token === "string"
        ? datos.token
        : "";
      if (!token || !operacionVigente(id, version, controlador)) {
        if (operacionVigente(id, version, controlador)) {
          setErrorGeneral("No se pudo preparar la protección de seguridad. Inténtalo de nuevo.");
          setEstadoEscritura("inactivo");
        }
        return;
      }
      setTokenCsrf(token);
      setEstadoEscritura("inactivo");
    } catch {
      if (operacionVigente(id, version, controlador)) {
        setErrorGeneral("No se pudo preparar la protección de seguridad. Comprueba tu conexión e inténtalo de nuevo.");
        setEstadoEscritura("inactivo");
      }
    } finally {
      window.clearTimeout(temporizador);
      if (controladorEdicion.current === controlador) controladorEdicion.current = null;
    }
  }

  function comenzarEdicion(perfil: PerfilUsuario) {
    if (!identidadPerfilConfirmada.current) return;
    focoErrorEdicionPendiente.current = null;
    intencionFocoInicial.current.pendiente = true;
    setMensajeExito("");
    setErrorGeneral("");
    setErrores({});
    setCamposTocados({});
    setMostrarContrasena(false);
    setBorrador({ ...perfil, contrasenaActual: "" });
    setModoEdicion(true);

    if (tokenCsrf) {
      setEstadoEscritura("inactivo");
    } else {
      void cargarTokenCsrf();
    }
  }

  function cancelarEdicion() {
    limpiarEdicion();
  }

  function cambiarBorrador(campo: "nombre" | "correo" | "contrasenaActual", valor: string) {
    focoErrorEdicionPendiente.current = null;
    setBorrador((anterior) => ({ ...anterior, [campo]: valor }));
    setCamposTocados((anteriores) => ({ ...anteriores, [campo]: true }));
    setErrores((anteriores) => ({ ...anteriores, [campo]: undefined }));
    setErrorGeneral("");
    if (campo === "correo" && normalizarCorreo(valor) === normalizarCorreo((estadoVisible.tipo === "cargado" ? estadoVisible.perfil.correo : ""))) {
      if (contrasenaInput.current) contrasenaInput.current.value = "";
      setBorrador((anterior) => ({ ...anterior, contrasenaActual: "" }));
      setErrores((anteriores) => ({ ...anteriores, contrasenaActual: undefined }));
      setCamposTocados((anteriores) => ({ ...anteriores, contrasenaActual: false }));
      setMostrarContrasena(false);
    }
  }

  function marcarCampoTocado(campo: keyof ErroresFormulario) {
    setCamposTocados((anteriores) => ({ ...anteriores, [campo]: true }));
  }

  async function enviarFormulario(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault();
    if (!identidadPerfilConfirmada.current) return;
    if (estadoVisible.tipo !== "cargado"
      || estadoEscritura === "guardando"
      || estadoEscritura === "cargandoCsrf"
      || estadoEscritura === "incierto"
      || estadoEscritura === "conflicto") return;

    focoErrorEdicionPendiente.current = null;

    const perfilOriginal = estadoVisible.perfil;
    const validacion = validarBorrador(borrador, normalizarCorreo(borrador.correo) !== normalizarCorreo(perfilOriginal.correo));
    setCamposTocados({ nombre: true, correo: true, contrasenaActual: true });
    if (Object.keys(validacion.errores).length > 0) {
      setErrorGeneral("");
      if (validacion.errores.nombre) nombreInput.current?.focus();
      else if (validacion.errores.correo) correoInput.current?.focus();
      else contrasenaInput.current?.focus();
      return;
    }

    if (!tokenCsrf) {
      setErrorGeneral("La protección de seguridad no está disponible. Cancela y vuelve a editar para reintentarlo.");
      return;
    }

    const cambiaCorreo = validacion.correo !== normalizarCorreo(perfilOriginal.correo);
    const cuerpo: { nombre: string; correo: string; contrasenaActual?: string } = {
      nombre: validacion.nombre,
      correo: validacion.correo,
    };
    if (cambiaCorreo) cuerpo.contrasenaActual = borrador.contrasenaActual;
    if (contrasenaInput.current) contrasenaInput.current.value = "";
    setBorrador((anterior) => ({ ...anterior, contrasenaActual: "" }));
    setErrores({});
    setErrorGeneral("");
    setMensajeExito("");
    setEstadoEscritura("guardando");

    const { controlador, id, version } = iniciarOperacion();
    const temporizador = window.setTimeout(() => {
      if (!operacionVigente(id, version, controlador)) return;
      invalidarOperacion();
      marcarResultadoEscrituraIncierto("No se pudo confirmar el resultado. El servidor podría haber guardado los cambios. Consulta de nuevo tu perfil antes de volver a editar.");
    }, plazoAutenticacion);

    try {
      const respuesta = await fetch("/api/v1/perfil", {
        method: "PUT",
        credentials: "same-origin",
        cache: "no-store",
        redirect: "error",
        headers: {
          "Content-Type": "application/json",
          "X-CSRF-Token": tokenCsrf,
        },
        body: JSON.stringify(cuerpo),
        signal: controladorDesmontaje.current
          ? AbortSignal.any([controlador.signal, controladorDesmontaje.current.signal])
          : controlador.signal,
      });
      if (!operacionVigente(id, version, controlador)) return;

      if (respuesta.status === 200) {
        const perfil = leerPerfil(await respuesta.json());
        if (perfil && operacionVigente(id, version, controlador)) {
          setEstado({ intento, versionCierre: version, resultado: { tipo: "cargado", perfil } });
          limpiarEdicion();
          setMensajeExito("Los cambios de tu perfil se han guardado correctamente");
        } else if (operacionVigente(id, version, controlador)) {
          marcarResultadoEscrituraIncierto("No se pudo confirmar el resultado. Consulta de nuevo tu perfil para comprobarlo.");
        }
        return;
      }

      if (respuesta.status === 401) {
        const revalidacionIniciada = revalidarSesion?.(version) ?? false;
        if (revalidacionIniciada) limpiarEdicion();
        else {
          setErrorGeneral("Tu sesión no está disponible. Consulta de nuevo tu perfil.");
          setEstadoEscritura("inactivo");
        }
        return;
      }

      if (respuesta.status >= 500) {
        marcarResultadoEscrituraIncierto("El servidor no pudo confirmar la modificación. Consulta el perfil para ver el estado observado antes de editar de nuevo.");
        return;
      }

      const detalle = leerDetalleError(await respuesta.json().catch(() => null));
      if (!operacionVigente(id, version, controlador)) return;

      if (detalle.codigo === "CSRF_INVALIDO") {
        setTokenCsrf(null);
      }
      if (detalle.codigo === "PERFIL_CONFLICTO") {
        setEstadoEscritura("conflicto");
        setErrorGeneral(mensajeError(detalle.codigo, respuesta.status));
        return;
      }
      const errorPassword = cambiaCorreo
        ? mensajeCampo(detalle.codigo, "contrasenaActual")
        : undefined;
      const errorCorreo = mensajeCampo(detalle.codigo, "correo");
      if (errorPassword) {
        focoErrorEdicionPendiente.current = { campo: "contrasenaActual", versionCierre: version, idCuenta: obtenerIdSesionActual() };
        setErrores({ contrasenaActual: errorPassword });
        setCamposTocados((anteriores) => ({ ...anteriores, contrasenaActual: true }));
      } else if (errorCorreo) {
        focoErrorEdicionPendiente.current = { campo: "correo", versionCierre: version, idCuenta: obtenerIdSesionActual() };
        setErrores({ correo: errorCorreo });
        setCamposTocados((anteriores) => ({ ...anteriores, correo: true }));
      } else {
        setErrorGeneral(mensajeError(detalle.codigo, respuesta.status));
      }
      setEstadoEscritura("inactivo");
    } catch {
      if (operacionVigente(id, version, controlador)) {
        marcarResultadoEscrituraIncierto("No se pudo confirmar el resultado. El servidor podría haber guardado los cambios. Comprueba tu conexión y consulta de nuevo tu perfil.");
      }
    } finally {
      window.clearTimeout(temporizador);
      if (controladorEdicion.current === controlador) controladorEdicion.current = null;
    }
  }

  const cargandoEdicion = estadoEscritura === "cargandoCsrf";
  const guardando = estadoEscritura === "guardando";
  const resultadoIncierto = estadoEscritura === "incierto";
  const requiereReconciliacion = estadoEscritura === "conflicto";
  const escrituraBloqueada = resultadoIncierto || requiereReconciliacion;
  const correoCambia = estadoVisible.tipo === "cargado"
    && normalizarCorreo(borrador.correo) !== normalizarCorreo(estadoVisible.perfil.correo);
  const validacionActual = estadoVisible.tipo === "cargado"
    ? validarBorrador(borrador, correoCambia)
    : { errores: {} as ErroresFormulario };
  const erroresVisibles: ErroresFormulario = {
    nombre: errores.nombre ?? (camposTocados.nombre ? validacionActual.errores.nombre : undefined),
    correo: errores.correo ?? (camposTocados.correo ? validacionActual.errores.correo : undefined),
    contrasenaActual: errores.contrasenaActual
      ?? (camposTocados.contrasenaActual ? validacionActual.errores.contrasenaActual : undefined),
  };
  const hayCambios = estadoVisible.tipo === "cargado"
    && (borrador.nombre.trim() !== estadoVisible.perfil.nombre
      || normalizarCorreo(borrador.correo) !== normalizarCorreo(estadoVisible.perfil.correo));
  const hayErroresValidacion = Object.values(validacionActual.errores).some(Boolean);
  const validacionSeguridad = validarCambioContrasena(camposContrasena);
  const cambiandoContrasena = estadoSeguridad === "guardando";
  const comprobandoSeguridad = estadoSeguridad === "comprobando";
  const resultadoSeguridadIncierto = estadoSeguridad === "incierto"
    || estadoSeguridad === "comprobando"
    || estadoSeguridad === "errorComprobacion"
    || estadoSeguridad === "cerrandoSesion";
  const ocultarDatosPerfil = resultadoSeguridadIncierto || ocultarDatosPorCierre;
  const erroresSeguridadVisibles = erroresContrasena;

  return (
    <section className="panel-pagina perfil-pagina" aria-labelledby="perfil-titulo" aria-busy={estadoVisible.tipo === "cargando" || guardando || cargandoEdicion || cambiandoContrasena || comprobandoSeguridad}>
      <h1 id="perfil-titulo">Mi perfil</h1>
      <p>Consulta y gestiona la información asociada a tu cuenta</p>

      <div className="panel-tarjeta perfil-tarjeta">
        <div className="perfil-identidad">
          <span className="perfil-avatar" aria-hidden="true">
            <UserRound size={25} />
          </span>
          <div className="perfil-identidad-texto">
            <h2>Datos de la cuenta</h2>
            <p>{modoEdicion ? "Modifica tu información personal" : "Información personal"}</p>
          </div>
          {estadoVisible.tipo === "cargado" && !modoEdicion && !ocultarDatosPerfil && (
            <button
              className="perfil-boton perfil-boton-secundario perfil-editar"
              type="button"
              onClick={() => comenzarEdicion(estadoVisible.perfil)}
            >
              <Pencil size={17} aria-hidden="true" />
              Editar datos
            </button>
          )}
        </div>

        {ocultarDatosPerfil && (
          <p className="perfil-estado" role="status">
            Se han ocultado los datos del perfil hasta confirmar el estado de la sesión.
          </p>
        )}
        {ocultarDatosPorCierre && estadoReconciliacionCierre === "comprobando" && (
          <p className="perfil-estado" role="status">Comprobando la sesión para proteger los datos del perfil…</p>
        )}
        {ocultarDatosPorCierre && estadoReconciliacionCierre === "error" && (
          <div className="perfil-recuperacion-cierre">
            <p className="perfil-error-general" role="alert">{errorReconciliacionCierre}</p>
            <button className="perfil-boton perfil-boton-secundario" type="button" onClick={() => void reconciliarCierreActual.current()}>
              Reintentar comprobación de sesión
            </button>
          </div>
        )}
        {avisoCierreNoConfirmado && !ocultarDatosPerfil && (
          <p className="perfil-aviso-seguridad perfil-aviso-cierre" role="status">{avisoCierreNoConfirmado}</p>
        )}

        {!ocultarDatosPerfil && estadoVisible.tipo === "cargando" && (
          <p className="perfil-estado" role="status">
            <LoaderCircle className="perfil-cargando" size={19} aria-hidden="true" />
            Cargando los datos de tu perfil…
          </p>
        )}

        {!ocultarDatosPerfil && estadoVisible.tipo === "error" && (
          <div className="perfil-error" role="alert">
            <p>
              <CircleAlert size={19} aria-hidden="true" />
              No se pudo cargar tu perfil. Comprueba tu conexión e inténtalo de nuevo.
            </p>
            <button className="perfil-reintentar" type="button" onClick={reintentarPerfil}>
              Reintentar
            </button>
          </div>
        )}

        {mensajeReconciliacion && <p className="perfil-estado perfil-reconciliacion" role="status">{mensajeReconciliacion}</p>}

        {!ocultarDatosPerfil && estadoVisible.tipo === "cargado" && !modoEdicion && (
          <>
            <dl className="perfil-datos">
              <div className="perfil-dato">
                <dt>Nombre</dt>
                <dd>{estadoVisible.perfil.nombre}</dd>
              </div>
              <div className="perfil-dato">
                <dt>Correo electrónico</dt>
                <dd>{estadoVisible.perfil.correo}</dd>
              </div>
            </dl>
          </>
        )}

        {!ocultarDatosPerfil && estadoVisible.tipo === "cargado" && modoEdicion && (
          <form className="perfil-formulario" onSubmit={(evento) => void enviarFormulario(evento)} noValidate>
            <fieldset disabled={guardando || cargandoEdicion || escrituraBloqueada} aria-busy={guardando || cargandoEdicion || escrituraBloqueada}>
              <div className="perfil-campo">
                <label htmlFor="perfil-nombre">Nombre</label>
                <input
                  ref={nombreInput}
                  id="perfil-nombre"
                  name="nombre"
                  type="text"
                  autoComplete="name"
                  maxLength={200}
                  value={borrador.nombre}
                  aria-invalid={Boolean(erroresVisibles.nombre)}
                  aria-describedby={erroresVisibles.nombre ? "perfil-nombre-error" : undefined}
                  onChange={(evento) => cambiarBorrador("nombre", evento.currentTarget.value)}
                  onBlur={() => marcarCampoTocado("nombre")}
                />
                {erroresVisibles.nombre && <p className="perfil-error-campo" id="perfil-nombre-error">{erroresVisibles.nombre}</p>}
              </div>

              <div className="perfil-campo">
                <label htmlFor="perfil-correo">Correo electrónico</label>
                <input
                  ref={correoInput}
                  id="perfil-correo"
                  name="correo"
                  type="email"
                  autoComplete="email"
                  maxLength={254}
                  value={borrador.correo}
                  aria-invalid={Boolean(erroresVisibles.correo)}
                  aria-describedby={erroresVisibles.correo ? "perfil-correo-error" : undefined}
                  onChange={(evento) => cambiarBorrador("correo", evento.currentTarget.value)}
                  onBlur={() => marcarCampoTocado("correo")}
                />
                {erroresVisibles.correo && <p className="perfil-error-campo" id="perfil-correo-error">{erroresVisibles.correo}</p>}
              </div>

              {correoCambia && (
                <div className="perfil-campo">
                  <label htmlFor="perfil-contrasena-actual">Contraseña actual</label>
                  <div className="perfil-password-control">
                    <input
                      ref={contrasenaInput}
                      id="perfil-contrasena-actual"
                      name="contrasenaActual"
                      type={mostrarContrasena ? "text" : "password"}
                      autoComplete="current-password"
                      placeholder="Introduce tu contraseña actual"
                      value={borrador.contrasenaActual}
                      aria-invalid={Boolean(erroresVisibles.contrasenaActual)}
                      aria-describedby={erroresVisibles.contrasenaActual ? "perfil-contrasena-error" : "perfil-contrasena-ayuda"}
                      onChange={(evento) => cambiarBorrador("contrasenaActual", evento.currentTarget.value)}
                      onBlur={() => marcarCampoTocado("contrasenaActual")}
                    />
                    <button
                      className="perfil-password-toggle"
                      type="button"
                      aria-label={mostrarContrasena ? "Ocultar contraseña actual" : "Mostrar contraseña actual"}
                      aria-pressed={mostrarContrasena}
                      onClick={() => setMostrarContrasena((visible) => !visible)}
                    >
                      {mostrarContrasena
                        ? <EyeOff size={19} aria-hidden="true" />
                        : <Eye size={19} aria-hidden="true" />}
                    </button>
                  </div>
                  {erroresVisibles.contrasenaActual
                    ? <p className="perfil-error-campo" id="perfil-contrasena-error">{erroresVisibles.contrasenaActual}</p>
                    : <p className="perfil-ayuda" id="perfil-contrasena-ayuda"><ShieldCheck size={16} aria-hidden="true" />Confirma tu identidad para cambiar el correo electrónico</p>}
                </div>
              )}
            </fieldset>

            {cargandoEdicion && (
              <p className="perfil-estado" role="status">
                <LoaderCircle className="perfil-cargando" size={19} aria-hidden="true" />
                Preparando la edición segura…
              </p>
            )}
            {!tokenCsrf && !cargandoEdicion && !guardando && !escrituraBloqueada && (
              <button className="perfil-boton perfil-boton-secundario" type="button" onClick={() => void cargarTokenCsrf()}>
                Reintentar protección de seguridad
              </button>
            )}
            {guardando && (
              <p className="perfil-estado" role="status">
                <LoaderCircle className="perfil-cargando" size={19} aria-hidden="true" />
                Guardando cambios...
              </p>
            )}
            {errorGeneral && <p className="perfil-error-general" role="alert"><CircleAlert size={18} aria-hidden="true" />{errorGeneral}</p>}
            {resultadoIncierto && (
              <button className="perfil-boton perfil-boton-secundario" type="button" onClick={reintentarPerfil}>
                Consultar el perfil de nuevo
              </button>
            )}
            {requiereReconciliacion && (
              <button className="perfil-boton perfil-boton-secundario" type="button" onClick={reintentarPerfil}>
                Consultar los datos actuales
              </button>
            )}

            {!resultadoIncierto && !requiereReconciliacion && (
              <div className="perfil-acciones">
                <button className="perfil-boton perfil-boton-secundario" type="button" onClick={cancelarEdicion} disabled={guardando || cargandoEdicion}>
                  Cancelar
                </button>
                <button className="perfil-boton perfil-boton-principal" type="submit" disabled={guardando || cargandoEdicion || !tokenCsrf || !hayCambios || hayErroresValidacion}>
                  {guardando ? "Guardando cambios..." : "Guardar cambios"}
                </button>
              </div>
            )}
          </form>
        )}

        {mensajeExito && <p className="perfil-exito" role="status"><CircleCheck size={19} aria-hidden="true" />{mensajeExito}</p>}
      </div>

      <section className="panel-tarjeta perfil-tarjeta perfil-seguridad" aria-labelledby="perfil-seguridad-titulo" aria-busy={cambiandoContrasena || comprobandoSeguridad || estadoSeguridad === "cargandoCsrf"}>
        <div className="perfil-identidad">
          <span className="perfil-avatar" aria-hidden="true"><ShieldCheck size={25} /></span>
          <div className="perfil-identidad-texto">
            <h2 id="perfil-seguridad-titulo">Seguridad</h2>
            <p>Actualiza la contraseña que utilizas para acceder</p>
          </div>
        </div>

        <p className="perfil-aviso-seguridad">Al cambiar tu contraseña, se cerrará la sesión en todos tus dispositivos.</p>

        {!ocultarDatosPerfil && !formularioSeguridadAbierto && !resultadoSeguridadIncierto && (
          <button ref={botonAbrirSeguridad} className="perfil-boton perfil-boton-principal perfil-abrir-seguridad" type="button" onClick={() => void abrirCambioContrasena()}>
            Cambiar contraseña
          </button>
        )}

        {estadoSeguridad === "cargandoCsrf" && (
          <div className="perfil-seguridad-carga">
            <p className="perfil-estado" role="status"><LoaderCircle className="perfil-cargando" size={19} aria-hidden="true" />Preparando el formulario seguro…</p>
            <button className="perfil-boton perfil-boton-secundario" type="button" onClick={cerrarSeguridad}>Cancelar</button>
          </div>
        )}

        {formularioSeguridadAbierto && (estadoSeguridad === "listo" || cambiandoContrasena) && (
          <form className="perfil-formulario" onSubmit={(evento) => void enviarCambioContrasena(evento)} noValidate>
            <fieldset disabled={cambiandoContrasena} aria-busy={cambiandoContrasena}>
              <div className="perfil-campo">
                <label htmlFor="seguridad-contrasena-actual">Contraseña actual</label>
                <div className="perfil-password-control">
                  <input
                    ref={enlazarContrasenaActual}
                    id="seguridad-contrasena-actual"
                    name="contrasenaActual"
                    type={mostrarActualSeguridad ? "text" : "password"}
                    autoComplete="current-password"
                    autoCapitalize="none"
                    spellCheck={false}
                    value={camposContrasena.contrasenaActual}
                    aria-invalid={Boolean(erroresSeguridadVisibles.contrasenaActual)}
                    aria-describedby={erroresSeguridadVisibles.contrasenaActual ? "seguridad-actual-error" : undefined}
                    required
                    onChange={(evento) => cambiarCampoContrasena("contrasenaActual", evento.currentTarget.value)}
                  />
                  <button className="perfil-password-toggle" type="button" aria-controls="seguridad-contrasena-actual" aria-label={mostrarActualSeguridad ? "Ocultar contraseña actual" : "Mostrar contraseña actual"} aria-pressed={mostrarActualSeguridad} onClick={() => setMostrarActualSeguridad((visible) => !visible)}>
                    {mostrarActualSeguridad ? <EyeOff size={19} aria-hidden="true" /> : <Eye size={19} aria-hidden="true" />}
                  </button>
                </div>
                {erroresSeguridadVisibles.contrasenaActual && <p className="perfil-error-campo" id="seguridad-actual-error">{erroresSeguridadVisibles.contrasenaActual}</p>}
              </div>

              <div className="perfil-campo">
                <label htmlFor="seguridad-contrasena-nueva">Nueva contraseña</label>
                <div className="perfil-password-control">
                  <input
                    ref={enlazarContrasenaNueva}
                    id="seguridad-contrasena-nueva"
                    name="nuevaContrasena"
                    type={mostrarNuevaSeguridad ? "text" : "password"}
                    autoComplete="new-password"
                    autoCapitalize="none"
                    spellCheck={false}
                    maxLength={256}
                    value={camposContrasena.nuevaContrasena}
                    aria-invalid={Boolean(erroresSeguridadVisibles.nuevaContrasena)}
                    aria-describedby={erroresSeguridadVisibles.nuevaContrasena
                      ? "seguridad-requisitos seguridad-nueva-error"
                      : "seguridad-requisitos"}
                    required
                    onChange={(evento) => cambiarCampoContrasena("nuevaContrasena", evento.currentTarget.value)}
                  />
                  <button className="perfil-password-toggle" type="button" aria-controls="seguridad-contrasena-nueva" aria-label={mostrarNuevaSeguridad ? "Ocultar nueva contraseña" : "Mostrar nueva contraseña"} aria-pressed={mostrarNuevaSeguridad} onClick={() => setMostrarNuevaSeguridad((visible) => !visible)}>
                    {mostrarNuevaSeguridad ? <EyeOff size={19} aria-hidden="true" /> : <Eye size={19} aria-hidden="true" />}
                  </button>
                </div>
                <ul className="perfil-requisitos" id="seguridad-requisitos" aria-label="Requisitos de la contraseña" aria-live="polite" aria-relevant="text">
                  {([
                    ["minimo", "Al menos 12 caracteres"],
                    ["mayuscula", "Una letra mayúscula"],
                    ["minuscula", "Una letra minúscula"],
                    ["numeroOEspecial", "Un número o un carácter especial"],
                  ] as const).map(([requisito, etiqueta]) => (
                    <li key={requisito} data-cumplido={validacionSeguridad.requisitos[requisito] || undefined}>
                      {validacionSeguridad.requisitos[requisito] ? <CircleCheck size={15} aria-hidden="true" /> : <span aria-hidden="true" className="perfil-requisito-punto" />}
                      <span>{etiqueta}</span>
                      <span className="perfil-solo-lector">{validacionSeguridad.requisitos[requisito] ? "Cumplido" : "Pendiente"}</span>
                    </li>
                  ))}
                </ul>
                <div className="perfil-mensaje-campo" aria-live="polite">
                  {erroresSeguridadVisibles.nuevaContrasena && <p className="perfil-error-campo" id="seguridad-nueva-error">{erroresSeguridadVisibles.nuevaContrasena}</p>}
                </div>
              </div>

              <div className="perfil-campo">
                <label htmlFor="seguridad-confirmacion">Confirma la nueva contraseña</label>
                <div className="perfil-password-control">
                  <input
                    ref={enlazarConfirmacionContrasena}
                    id="seguridad-confirmacion"
                    name="confirmacion"
                    type={mostrarConfirmacionSeguridad ? "text" : "password"}
                    autoComplete="new-password"
                    autoCapitalize="none"
                    spellCheck={false}
                    maxLength={256}
                    value={camposContrasena.confirmacion}
                    aria-invalid={Boolean(erroresSeguridadVisibles.confirmacion)}
                    aria-describedby={erroresSeguridadVisibles.confirmacion ? "seguridad-confirmacion-error" : undefined}
                    required
                    onChange={(evento) => cambiarCampoContrasena("confirmacion", evento.currentTarget.value)}
                  />
                  <button className="perfil-password-toggle" type="button" aria-controls="seguridad-confirmacion" aria-label={mostrarConfirmacionSeguridad ? "Ocultar confirmación de contraseña" : "Mostrar confirmación de contraseña"} aria-pressed={mostrarConfirmacionSeguridad} onClick={() => setMostrarConfirmacionSeguridad((visible) => !visible)}>
                    {mostrarConfirmacionSeguridad ? <EyeOff size={19} aria-hidden="true" /> : <Eye size={19} aria-hidden="true" />}
                  </button>
                </div>
                {erroresSeguridadVisibles.confirmacion && <p className="perfil-error-campo" id="seguridad-confirmacion-error">{erroresSeguridadVisibles.confirmacion}</p>}
              </div>
            </fieldset>

            {cambiandoContrasena && <p className="perfil-estado" role="status"><LoaderCircle className="perfil-cargando" size={19} aria-hidden="true" />Cambiando contraseña…</p>}
            {errorSeguridad && <p className="perfil-error-general" role="alert"><CircleAlert size={18} aria-hidden="true" />{errorSeguridad}</p>}
            <div className="perfil-acciones">
              <button className="perfil-boton perfil-boton-secundario" type="button" onClick={cerrarSeguridad} disabled={cambiandoContrasena}>Cancelar</button>
              <button className="perfil-boton perfil-boton-principal" type="submit" disabled={cambiandoContrasena || !tokenCsrf}>Guardar contraseña</button>
            </div>
          </form>
        )}

        {resultadoSeguridadIncierto && (
          <div className="perfil-seguridad-incierta">
            <p className="perfil-error-general" role="alert"><CircleAlert size={18} aria-hidden="true" />{errorSeguridad || "El resultado del cambio no está confirmado."}</p>
            {mensajeSeguridad && <p className="perfil-aviso-seguridad" role="status">{mensajeSeguridad}</p>}
            {comprobandoSeguridad && <p className="perfil-estado" role="status"><LoaderCircle className="perfil-cargando" size={19} aria-hidden="true" />Comprobando el estado de la sesión…</p>}
            {estadoSeguridad === "cerrandoSesion" && <p className="perfil-estado" role="status"><LoaderCircle className="perfil-cargando" size={19} aria-hidden="true" />Cerrando sesión…</p>}
            {estadoSeguridad !== "comprobando" && estadoSeguridad !== "cerrandoSesion" && <button className="perfil-boton perfil-boton-secundario" type="button" onClick={() => void comprobarSesionTrasResultadoIncierto()}>Revisar el estado de la sesión</button>}
            {sesionActivaVerificada && estadoSeguridad === "incierto" && <button className="perfil-boton perfil-boton-secundario" type="button" onClick={() => void cerrarSesionYContinuar()}>Cerrar sesión e ir al inicio de sesión</button>}
          </div>
        )}
        {errorSeguridad && !resultadoSeguridadIncierto && estadoSeguridad !== "listo" && <p className="perfil-error-general" role="alert"><CircleAlert size={18} aria-hidden="true" />{errorSeguridad}</p>}
      </section>
    </section>
  );
}
