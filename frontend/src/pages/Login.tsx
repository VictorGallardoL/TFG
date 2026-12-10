import { ArrowLeft, CircleAlert, Eye, EyeOff, HandFist, LoaderCircle } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link, Navigate, useLocation, useNavigate } from "react-router";
import { esCorreoValido, normalizarCorreo } from "../../../shared/validacion-registro.mjs";
import { contieneIdentidad, plazoAutenticacion, useComprobacionSesion } from "../autenticacion";
import "../App.css";
import "../Registro.css";

type Campo = "correo" | "contrasena";
type Errores = Partial<Record<Campo, string>>;

function errorCorreo(correo: string) {
  if (!correo) {
    return "Introduce tu correo electrónico.";
  }
  if (!esCorreoValido(correo)) {
    return "Introduce un correo electrónico válido.";
  }
}

function errorContrasena(contrasena: string) {
  return contrasena ? undefined : "Introduce tu contraseña.";
}

export default function Login() {
  const navegar = useNavigate();
  const location = useLocation();
  const estadoNavegacion = location.state && typeof location.state === "object"
    ? location.state as { passwordChanged?: unknown; passwordResultUnknown?: unknown; sessionUnavailable?: unknown; sessionClosed?: unknown }
    : {};
  const [mostrarAvisoContrasena, setMostrarAvisoContrasena] = useState(estadoNavegacion.passwordChanged === true);
  const [mostrarResultadoIncierto, setMostrarResultadoIncierto] = useState(estadoNavegacion.passwordResultUnknown === true);
  const [mostrarAvisoSesion, setMostrarAvisoSesion] = useState(estadoNavegacion.sessionUnavailable === true);
  const [mostrarAvisoCierre, setMostrarAvisoCierre] = useState(estadoNavegacion.sessionClosed === true);
  const { estado: estadoSesion, reintentar: reintentarSesion } = useComprobacionSesion();
  const comprobando = estadoSesion === "comprobando";
  const [visible, setVisible] = useState(false);
  const [enviando, setEnviando] = useState(false);
  const [errores, setErrores] = useState<Errores>({});
  const [mensaje, setMensaje] = useState("");
  const envioEnCurso = useRef<AbortController | null>(null);
  const avisoConsumido = useRef(false);

  const mostrarAvisosDeEstaSesion = estadoSesion === "invalida";

  useEffect(() => () => envioEnCurso.current?.abort(), []);

  useEffect(() => {
    const hayAviso = estadoNavegacion.passwordChanged === true
      || estadoNavegacion.passwordResultUnknown === true
      || estadoNavegacion.sessionUnavailable === true
      || estadoNavegacion.sessionClosed === true;
    if (hayAviso && !avisoConsumido.current) {
      avisoConsumido.current = true;
      void navegar(location.pathname, { replace: true, state: null });
    }
  }, [estadoNavegacion.passwordChanged, estadoNavegacion.passwordResultUnknown, estadoNavegacion.sessionUnavailable, estadoNavegacion.sessionClosed, location.pathname, navegar]);

  function limpiarAvisosDeNavegacion() {
    setMostrarAvisoContrasena(false);
    setMostrarResultadoIncierto(false);
    setMostrarAvisoSesion(false);
    setMostrarAvisoCierre(false);
  }

  function editar(campo: Campo, valor: string) {
    setErrores((anteriores) => {
      if (!anteriores[campo]) {
        return anteriores;
      }
      const error = campo === "correo" ? errorCorreo(normalizarCorreo(valor)) : errorContrasena(valor);
      return { ...anteriores, [campo]: error };
    });
    setMensaje("");
  }

  async function iniciarSesion(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault();
    if (comprobando || estadoSesion === "valida" || envioEnCurso.current) {
      return;
    }
    limpiarAvisosDeNavegacion();

    const formulario = evento.currentTarget;
    const datos = new FormData(formulario);
    const correo = normalizarCorreo(datos.get("correo"));
    const contrasena = String(datos.get("contrasena") ?? "");
    const erroresEnvio: Errores = {
      correo: errorCorreo(correo),
      contrasena: errorContrasena(contrasena),
    };

    setErrores(erroresEnvio);
    setMensaje("");
    const primerError = (["correo", "contrasena"] as const).find((campo) => erroresEnvio[campo]);
    if (primerError) {
      const entrada = formulario.elements.namedItem(primerError);
      if (entrada instanceof HTMLInputElement) {
        window.requestAnimationFrame(() => entrada.focus());
      }
      return;
    }

    const controlador = new AbortController();
    const plazo = AbortSignal.timeout(plazoAutenticacion);
    envioEnCurso.current = controlador;
    setEnviando(true);

    try {
      const respuesta = await fetch("/api/v1/auth/login", {
        method: "POST",
        credentials: "same-origin",
        redirect: "error",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ correo, contrasena }),
        signal: AbortSignal.any([controlador.signal, plazo]),
      });

      const autenticado = respuesta.status === 200 && await contieneIdentidad(respuesta);
      if (controlador.signal.aborted) {
        return;
      }

      if (autenticado) {
        const entradaContrasena = formulario.elements.namedItem("contrasena");
        if (entradaContrasena instanceof HTMLInputElement) {
          entradaContrasena.value = "";
        }
        void navegar("/app", { replace: true });
      } else if (respuesta.status === 401) {
        setMensaje("El correo electrónico o la contraseña son incorrectos");
      } else if (respuesta.status === 400) {
        setMensaje("No se pudo validar la solicitud. Revisa los datos e inténtalo de nuevo.");
      } else if (respuesta.status === 429) {
        setMensaje("Demasiados intentos de inicio de sesión. Espera un momento y vuelve a intentarlo.");
      } else {
        setMensaje("El servicio de inicio de sesión no está disponible. Inténtalo de nuevo más tarde.");
      }
    } catch {
      if (!controlador.signal.aborted) {
        setMensaje(plazo.aborted
          ? "El inicio de sesión tardó demasiado. Inténtalo de nuevo."
          : "No se pudo conectar con el servidor. Comprueba tu conexión e inténtalo de nuevo.");
      }
    } finally {
      envioEnCurso.current = null;
      if (!controlador.signal.aborted) {
        setEnviando(false);
      }
    }
  }

  if (estadoSesion === "valida") {
    return <Navigate to="/app" replace />;
  }

  return (
    <div className="pagina registro-pagina">
      <header className="cabecera">
        <div className="contenedor cabecera-interior">
          <Link className="marca" to="/">
            <span className="marca-icono" aria-hidden="true"><HandFist size={23} /></span>
            <span>BMVISION</span>
          </Link>
        </div>
      </header>

      <main className="contenedor registro">
        <div className="registro-tarjeta">
          <Link className="registro-volver" to="/">
            <ArrowLeft size={17} aria-hidden="true" />
            Volver al inicio
          </Link>
          <h1>Iniciar sesión</h1>
          <p className="registro-subtitulo">Accede a tu cuenta de BMVISION</p>
          {mostrarAvisosDeEstaSesion && mostrarAvisoContrasena && (
            <p className="registro-exito" role="status">Tu contraseña se ha cambiado correctamente. Inicia sesión con tu nueva contraseña.</p>
          )}
          {mostrarAvisosDeEstaSesion && mostrarResultadoIncierto && (
            <p className="registro-exito" role="status">No pudimos confirmar el resultado del cambio. Inicia sesión de nuevo.</p>
          )}
          {mostrarAvisosDeEstaSesion && mostrarAvisoSesion && (
            <p className="registro-exito" role="status">Tu sesión ya no está disponible. Inicia sesión de nuevo.</p>
          )}
          {mostrarAvisosDeEstaSesion && mostrarAvisoCierre && (
            <p className="registro-exito" role="status">Tu sesión se ha cerrado. Inicia sesión de nuevo.</p>
          )}
          <div role="status">
            {comprobando && <p>Comprobando si ya tienes una sesión...</p>}
          </div>
          {estadoSesion === "error" && (
            <>
              <p className="registro-error" role="alert">
                <CircleAlert size={20} aria-hidden="true" />
                No se pudo comprobar si ya tienes una sesión. Puedes intentar iniciar sesión o volver a comprobarla.
              </p>
              <button
                className="boton boton-secundario"
                type="button"
                disabled={enviando}
                onClick={reintentarSesion}
              >
                Volver a comprobar la sesión
              </button>
            </>
          )}
          <form method="post" noValidate onSubmit={iniciarSesion} aria-busy={comprobando || enviando}>
            <fieldset disabled={enviando} aria-label="Credenciales de acceso">
              <div className="registro-campo">
                <label htmlFor="login-correo">Correo electrónico</label>
                <div className="registro-control">
                  <input
                    id="login-correo"
                    name="correo"
                    type="email"
                    placeholder="nombre@ejemplo.com"
                    autoComplete="username"
                    autoCapitalize="none"
                    spellCheck={false}
                    aria-invalid={Boolean(errores.correo)}
                    aria-describedby={errores.correo ? "login-correo-error" : undefined}
                    required
                    onChange={(evento) => editar("correo", evento.currentTarget.value)}
                  />
                </div>
                <div className="registro-mensaje-campo" aria-live="polite">
                  {errores.correo && <p id="login-correo-error" className="registro-error-campo">{errores.correo}</p>}
                </div>
              </div>

              <div className="registro-campo">
                <label htmlFor="login-contrasena">Contraseña</label>
                <div className="registro-control">
                  <input
                    id="login-contrasena"
                    name="contrasena"
                    type={visible ? "text" : "password"}
                    placeholder="Introduce tu contraseña"
                    autoComplete="current-password"
                    autoCapitalize="none"
                    spellCheck={false}
                    aria-invalid={Boolean(errores.contrasena)}
                    aria-describedby={errores.contrasena ? "login-contrasena-error" : undefined}
                    required
                    onChange={(evento) => editar("contrasena", evento.currentTarget.value)}
                  />
                  <button
                    className="registro-visibilidad"
                    type="button"
                    aria-controls="login-contrasena"
                    aria-label={visible ? "Ocultar contraseña" : "Mostrar contraseña"}
                    onClick={() => setVisible((anterior) => !anterior)}
                  >
                    {visible ? <EyeOff size={19} aria-hidden="true" /> : <Eye size={19} aria-hidden="true" />}
                  </button>
                </div>
                <div className="registro-mensaje-campo" aria-live="polite">
                  {errores.contrasena && (
                    <p id="login-contrasena-error" className="registro-error-campo">{errores.contrasena}</p>
                  )}
                </div>
              </div>

              <button className="boton boton-principal registro-enviar" type="submit" disabled={comprobando}>
                {enviando && <LoaderCircle className="registro-cargando" size={18} aria-hidden="true" />}
                {enviando ? "Iniciando sesión..." : "Iniciar sesión"}
              </button>
            </fieldset>
          </form>

          <div role="status" className="registro-solo-lector">{enviando && "Iniciando sesión..."}</div>
          <div role="alert">
            {mensaje && (
              <p className="registro-error">
                <CircleAlert size={20} aria-hidden="true" />
                {mensaje}
              </p>
            )}
          </div>
          <p className="registro-sesion">
            ¿Aún no tienes una cuenta? <Link to="/registro">Crear cuenta</Link>
          </p>
        </div>
      </main>
    </div>
  );
}
