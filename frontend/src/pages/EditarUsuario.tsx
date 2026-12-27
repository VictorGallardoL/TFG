import { useContext, useEffect, useRef, useState, type FormEvent } from "react";
import { ArrowLeft } from "lucide-react";
import { Link, Navigate, useNavigate, useParams } from "react-router";
import { esCorreoValido, normalizarCorreo } from "../../../shared/validacion-registro.mjs";
import { CierreSesionContexto, obtenerIdSesionActual, plazoAutenticacion } from "../autenticacion";
import { esUsuarioPublico } from "../usuarios";
import "../GestionUsuarios.css";
import "../EditarUsuario.css";

type Campos = { nombre: string; correo: string };
type ErrorCampo = Partial<Record<keyof Campos, string>>;
type Estado = "cargando" | "listo" | "error" | "noEncontrado" | "incierto";

function objeto(dato: unknown): dato is Record<string, unknown> {
  return Boolean(dato && typeof dato === "object" && !Array.isArray(dato));
}

function validar(campos: Campos): ErrorCampo {
  const errores: ErrorCampo = {};
  const nombre = campos.nombre.trim();
  const correo = normalizarCorreo(campos.correo);
  if (!nombre) errores.nombre = "Introduce un nombre.";
  else if ([...nombre].length > 100) errores.nombre = "El nombre admite hasta 100 caracteres.";
  if (!correo) errores.correo = "Introduce un correo electrónico.";
  else if (!esCorreoValido(correo)) errores.correo = "Introduce un correo electrónico válido.";
  return errores;
}

export default function EditarUsuario() {
  const sesion = useContext(CierreSesionContexto);
  const { idUsuario = "" } = useParams();
  const navegar = useNavigate();
  const claveActual = sesion ? `${sesion.identidad.id}/${sesion.version}/${idUsuario.toLowerCase()}` : "";
  const claveActualRef = useRef(claveActual);
  claveActualRef.current = claveActual;
  const [estado, setEstado] = useState<Estado>("cargando");
  const [campos, setCampos] = useState<Campos>({ nombre: "", correo: "" });
  const [cargadoPara, setCargadoPara] = useState<string | null>(null);
  const [errores, setErrores] = useState<ErrorCampo>({});
  const [mensaje, setMensaje] = useState("");
  const [token, setToken] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);
  const activo = useRef(false);
  const solicitud = useRef<AbortController | null>(null);
  const envioActivo = useRef(false);
  const resumen = useRef<HTMLParagraphElement>(null);

  useEffect(() => {
    if (!sesion || sesion.estado === "enCurso") return;
    const sesionActual = sesion;
    const controlador = new AbortController();
    const signal = AbortSignal.any([controlador.signal, AbortSignal.timeout(plazoAutenticacion)]);
    const idSesion = sesionActual.identidad.id;
    const version = sesionActual.version;
    const claveSolicitud = `${idSesion}/${version}/${idUsuario.toLowerCase()}`;
    activo.current = true;
    setEstado("cargando");
    setCampos({ nombre: "", correo: "" });
    setToken(null);
    setCargadoPara(null);
    solicitud.current = controlador;
    const retirar = sesionActual.registrarPreparadorCierreSesion(() => {
      activo.current = false;
      controlador.abort();
      setCampos({ nombre: "", correo: "" });
      setToken(null);
      setCargadoPara(null);
      setEstado("cargando");
    });

    async function cargar() {
      try {
        const [respuestaUsuario, respuestaCsrf] = await Promise.all([
          fetch(`/api/v1/usuarios/${encodeURIComponent(idUsuario)}`, {
            credentials: "same-origin", cache: "no-store", redirect: "error", signal,
          }),
          fetch("/api/v1/auth/csrf", {
            credentials: "same-origin", cache: "no-store", redirect: "error", signal,
          }),
        ]);
        signal.throwIfAborted();
        if (!activo.current || obtenerIdSesionActual() !== idSesion || claveActualRef.current !== claveSolicitud) return;
        if (respuestaUsuario.status === 404) { setEstado("noEncontrado"); return; }
        if (respuestaUsuario.status === 400) { setEstado("error"); setMensaje("El identificador del usuario no es válido."); return; }
        if (respuestaUsuario.status === 401 || respuestaUsuario.status === 403 || respuestaCsrf.status === 401 || respuestaCsrf.status === 403) {
          sesionActual.revalidarSesion(version);
          setEstado("error");
          setMensaje("No se pudo autorizar la edición. Comprueba tu sesión y vuelve a intentarlo.");
          return;
        }
        if (respuestaUsuario.status !== 200 || respuestaCsrf.status !== 200) throw new Error("Carga no disponible");
        const [datoUsuario, datoCsrf]: [unknown, unknown] = await Promise.all([respuestaUsuario.json(), respuestaCsrf.json()]);
        signal.throwIfAborted();
        if (!activo.current || obtenerIdSesionActual() !== idSesion || claveActualRef.current !== claveSolicitud) return;
        if (!esUsuarioPublico(datoUsuario) || datoUsuario.id.toLowerCase() !== idUsuario.toLowerCase()
          || !objeto(datoCsrf) || typeof datoCsrf.token !== "string" || !datoCsrf.token) throw new Error("Respuesta no válida");
        const valores = { nombre: datoUsuario.nombre, correo: datoUsuario.correo };
        setCampos(valores);
        setToken(datoCsrf.token);
        setCargadoPara(`${idSesion}/${version}/${idUsuario.toLowerCase()}`);
        setEstado("listo");
      } catch {
        if (activo.current && !controlador.signal.aborted) {
          setEstado("error");
          setMensaje("No se pudieron cargar los datos del usuario. Inténtalo de nuevo.");
        }
      }
    }
    void cargar();
    return () => {
      activo.current = false;
      controlador.abort();
      if (solicitud.current === controlador) solicitud.current = null;
      retirar();
    };
  }, [idUsuario, sesion?.estado, sesion?.identidad.id, sesion?.version, sesion?.registrarPreparadorCierreSesion, sesion?.revalidarSesion]);

  useEffect(() => {
    if (mensaje) resumen.current?.focus();
  }, [mensaje]);

  if (sesion?.identidad.rol !== "ADMIN") return <Navigate to="/app" replace />;
  const datosVigentes = cargadoPara === claveActual;

  function cambiar(campo: keyof Campos, valor: string) {
    setCampos((actuales) => ({ ...actuales, [campo]: valor }));
    setErrores((actuales) => ({ ...actuales, [campo]: undefined }));
    setMensaje("");
  }

  async function guardar(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault();
    if (envioActivo.current || estado !== "listo" || !token || !sesion) return;
    const fallos = validar(campos);
    setErrores(fallos);
    const primero = (Object.keys(fallos) as (keyof Campos)[]).find((campo) => fallos[campo]);
    if (primero) {
      (evento.currentTarget.elements.namedItem(primero) as HTMLInputElement | null)?.focus();
      return;
    }

    const controlador = new AbortController();
    solicitud.current = controlador;
    envioActivo.current = true;
    setEnviando(true);
    setMensaje("");
    const signal = AbortSignal.any([controlador.signal, AbortSignal.timeout(plazoAutenticacion)]);
    const idSesion = sesion.identidad.id;
    const version = sesion.version;
    const claveSolicitud = `${idSesion}/${version}/${idUsuario.toLowerCase()}`;
    try {
      const respuesta = await fetch(`/api/v1/usuarios/${encodeURIComponent(idUsuario)}`, {
        method: "PUT", credentials: "same-origin", cache: "no-store", redirect: "error",
        headers: { "Content-Type": "application/json", "X-CSRF-Token": token },
        body: JSON.stringify({ nombre: campos.nombre, correo: campos.correo }), signal,
      });
      signal.throwIfAborted();
      if (!activo.current || obtenerIdSesionActual() !== idSesion || claveActualRef.current !== claveSolicitud) return;
      if (respuesta.status === 200) {
        const dato: unknown = await respuesta.json();
        signal.throwIfAborted();
        if (!activo.current || obtenerIdSesionActual() !== idSesion || claveActualRef.current !== claveSolicitud) return;
        if (!esUsuarioPublico(dato) || dato.id.toLowerCase() !== idUsuario.toLowerCase()) throw new Error("Respuesta no válida");
        navegar(`/app/usuarios/${encodeURIComponent(idUsuario)}`, { replace: true });
        return;
      }
      if (respuesta.status === 400 || respuesta.status === 409 || respuesta.status === 503) {
        const dato: unknown = await respuesta.json().catch(() => null);
        const detalle = objeto(dato) && typeof dato.mensaje === "string" ? dato.mensaje : "No se pudo guardar la modificación.";
        setMensaje(detalle);
        return;
      }
      if (respuesta.status === 401 || respuesta.status === 403) {
        sesion.revalidarSesion(version);
        setMensaje("No se pudo autorizar la modificación. Comprueba tu sesión antes de continuar.");
        return;
      }
      setEstado("incierto");
      setMensaje("No se pudo confirmar la modificación. No vuelvas a enviarla todavía; consulta el usuario para comprobar el estado actual.");
    } catch {
      if (activo.current && !controlador.signal.aborted) {
        setEstado("incierto");
        setMensaje("No se pudo confirmar la modificación. No vuelvas a enviarla todavía; consulta el usuario para comprobar el estado actual.");
      }
    } finally {
      envioActivo.current = false;
      if (solicitud.current === controlador) solicitud.current = null;
      if (activo.current) setEnviando(false);
    }
  }

  return (
    <section className="panel-pagina editar-usuario" aria-labelledby="editar-usuario-titulo">
      <Link className="gestion-usuarios-enlace editar-usuario-volver" to={`/app/usuarios/${encodeURIComponent(idUsuario)}`}>
        <ArrowLeft size={18} aria-hidden="true" /> Volver al detalle de usuario
      </Link>
      <h1 id="editar-usuario-titulo">Modificar usuario</h1>
      {(estado === "cargando" || (estado === "listo" && !datosVigentes)) && <p className="panel-tarjeta" role="status">Cargando usuario…</p>}
      {estado === "noEncontrado" && <p className="panel-tarjeta" role="status">No se encontró el usuario solicitado.</p>}
      {(estado === "error" || estado === "incierto") && (
        <div className="panel-tarjeta editar-usuario-error">
          <p role="alert" tabIndex={-1} ref={resumen}>{mensaje}</p>
          {estado === "incierto" ? (
            <Link className="boton boton-secundario" to={`/app/usuarios/${encodeURIComponent(idUsuario)}`}>Consultar usuario</Link>
          ) : (
            <Link className="boton boton-secundario" to={`/app/usuarios/${encodeURIComponent(idUsuario)}`}>Volver al detalle</Link>
          )}
        </div>
      )}
      {estado === "listo" && datosVigentes && (
        <div className="panel-tarjeta">
          <p className="editar-usuario-ayuda">Puedes modificar el nombre y el correo. El rol y la contraseña no se modifican aquí.</p>
          <form onSubmit={guardar} noValidate aria-busy={enviando}>
            <fieldset disabled={enviando || !token}>
              <legend>Datos del usuario</legend>
              <div className="editar-usuario-campo">
                <label htmlFor="editar-usuario-nombre">Nombre</label>
                <input id="editar-usuario-nombre" name="nombre" type="text" autoComplete="off" required
                  value={campos.nombre} aria-invalid={Boolean(errores.nombre)}
                  aria-describedby={errores.nombre ? "editar-usuario-nombre-error" : undefined}
                  onChange={(evento) => cambiar("nombre", evento.currentTarget.value)} />
                {errores.nombre && <p id="editar-usuario-nombre-error" className="editar-usuario-error-campo">{errores.nombre}</p>}
              </div>
              <div className="editar-usuario-campo">
                <label htmlFor="editar-usuario-correo">Correo electrónico</label>
                <input id="editar-usuario-correo" name="correo" type="email" autoComplete="email" required
                  value={campos.correo} aria-invalid={Boolean(errores.correo)}
                  aria-describedby={errores.correo ? "editar-usuario-correo-error" : undefined}
                  onChange={(evento) => cambiar("correo", evento.currentTarget.value)} />
                {errores.correo && <p id="editar-usuario-correo-error" className="editar-usuario-error-campo">{errores.correo}</p>}
              </div>
              {mensaje && <p className="editar-usuario-error-resumen" role="alert" tabIndex={-1} ref={resumen}>{mensaje}</p>}
              <div className="editar-usuario-acciones">
                <button className="boton boton-principal" type="submit" disabled={enviando || !token}>
                  {enviando ? "Guardando cambios…" : "Guardar cambios"}
                </button>
                <Link className="boton boton-secundario" to={`/app/usuarios/${encodeURIComponent(idUsuario)}`}>Cancelar</Link>
              </div>
            </fieldset>
          </form>
        </div>
      )}
    </section>
  );
}
