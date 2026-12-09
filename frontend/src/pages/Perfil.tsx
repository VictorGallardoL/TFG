import { CircleAlert, CircleCheck, Eye, EyeOff, LoaderCircle, Pencil, ShieldCheck, UserRound } from "lucide-react";
import { useContext, useEffect, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { esCorreoValido, normalizarCorreo } from "../../../shared/validacion-registro.mjs";
import { CierreSesionContexto, plazoAutenticacion } from "../autenticacion";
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
type ErroresFormulario = Partial<Record<"nombre" | "correo" | "contrasenaActual", string>>;
type CamposTocados = Partial<Record<keyof ErroresFormulario, boolean>>;
type DetalleErrorApi = { codigo?: string; mensaje?: string };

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
  const cierreSesion = useContext(CierreSesionContexto);
  const estadoCierre = cierreSesion?.estado;
  const versionCierre = cierreSesion?.version ?? 0;
  const revalidarSesion = cierreSesion?.revalidarSesion;
  const permitirRevalidacion = cierreSesion?.permitirRevalidacion;
  const [intento, setIntento] = useState(0);
  const controladorActual = useRef<AbortController | null>(null);
  const controladorEdicion = useRef<AbortController | null>(null);
  const controladorDesmontaje = useRef<AbortController | null>(null);
  const secuenciaOperacion = useRef(0);
  const reconciliandoEscritura = useRef(false);
  const intencionFocoInicial = useRef({ pendiente: false });
  const componenteActivo = useRef({ valor: false });
  const versionCierreActual = useRef(versionCierre);
  const estadoCierreActual = useRef(estadoCierre);
  const contrasenaInput = useRef<HTMLInputElement | null>(null);
  const nombreInput = useRef<HTMLInputElement | null>(null);
  const correoInput = useRef<HTMLInputElement | null>(null);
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

  useLayoutEffect(() => {
    versionCierreActual.current = versionCierre;
    estadoCierreActual.current = estadoCierre;
  }, [estadoCierre, versionCierre]);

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
    estadoDeCiclo.valor = true;
    controladorDesmontaje.current = controladorDeCiclo;
    return () => {
      estadoDeCiclo.valor = false;
      intencionFoco.pendiente = false;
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
    if (estadoCierre === "enCurso") {
      // Al iniciar el cierre hay que vaciar inmediatamente borrador, contraseña y CSRF antes de cualquier nuevo render privado.
      // oxlint-disable-next-line react/set-state-in-effect
      limpiarEdicion();
    }
  }, [estadoCierre]);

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
    if (estadoVisible.tipo !== "cargado"
      || estadoEscritura === "guardando"
      || estadoEscritura === "cargandoCsrf"
      || estadoEscritura === "incierto"
      || estadoEscritura === "conflicto") return;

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
        setErrores({ contrasenaActual: errorPassword });
        setCamposTocados((anteriores) => ({ ...anteriores, contrasenaActual: true }));
        window.requestAnimationFrame(() => contrasenaInput.current?.focus());
      } else if (errorCorreo) {
        setErrores({ correo: errorCorreo });
        setCamposTocados((anteriores) => ({ ...anteriores, correo: true }));
        window.requestAnimationFrame(() => correoInput.current?.focus());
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

  return (
    <section className="panel-pagina perfil-pagina" aria-labelledby="perfil-titulo" aria-busy={estadoVisible.tipo === "cargando" || guardando || cargandoEdicion}>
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
          {estadoVisible.tipo === "cargado" && !modoEdicion && (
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

        {estadoVisible.tipo === "cargando" && (
          <p className="perfil-estado" role="status">
            <LoaderCircle className="perfil-cargando" size={19} aria-hidden="true" />
            Cargando los datos de tu perfil…
          </p>
        )}

        {estadoVisible.tipo === "error" && (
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

        {estadoVisible.tipo === "cargado" && !modoEdicion && (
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

        {estadoVisible.tipo === "cargado" && modoEdicion && (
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
    </section>
  );
}
