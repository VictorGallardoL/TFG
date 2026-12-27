import { useContext, useEffect, useRef, useState, type ContextType, type FormEvent } from "react";
import { ArrowLeft } from "lucide-react";
import { Link, Navigate } from "react-router";
import { validarRegistro } from "../../../shared/validacion-registro.mjs";
import { CierreSesionContexto, obtenerIdSesionActual, plazoAutenticacion } from "../autenticacion";
import "../CrearUsuario.css";

type SesionPrivada = NonNullable<ContextType<typeof CierreSesionContexto>>;
type Campo = "nombre" | "correo" | "contrasena" | "confirmacion";
type Campos = Record<Campo, string>;
type Estado = "inicial" | "enviando" | "exito" | "incierto";
const vacios: Campos = { nombre: "", correo: "", contrasena: "", confirmacion: "" };

function FormularioUsuario({ sesion }: { sesion: SesionPrivada }) {
  const { identidad: { id }, version, estado: cierre, registrarPreparadorCierreSesion,
    revalidarSesion, permitirRevalidacion } = sesion;
  const [campos, setCampos] = useState(vacios);
  const [errores, setErrores] = useState<Partial<Record<Campo, string>>>({});
  const [estado, setEstado] = useState<Estado>("inicial");
  const [mensaje, setMensaje] = useState("");
  const [token, setToken] = useState<string | null>(null);
  const [seguridad, setSeguridad] = useState<"cargando" | "lista" | "error">("cargando");
  const [intento, setIntento] = useState(0);
  const activo = useRef(false);
  const envio = useRef<AbortController | null>(null);
  const resumen = useRef<HTMLParagraphElement>(null);

  useEffect(() => {
    const controlador = new AbortController();
    activo.current = true;
    const retirar = registrarPreparadorCierreSesion(() => {
      activo.current = false;
      controlador.abort();
      envio.current?.abort();
      setCampos(vacios);
      setErrores({});
      setToken(null);
      setMensaje("");
      setEstado("inicial");
    });
    if (cierre === "enCurso") return () => { activo.current = false; retirar(); };

    const signal = AbortSignal.any([controlador.signal, AbortSignal.timeout(plazoAutenticacion)]);
    async function preparar() {
      setSeguridad("cargando");
      setToken(null);
      try {
        const respuesta = await fetch("/api/v1/auth/csrf", {
          credentials: "same-origin", cache: "no-store", redirect: "error", signal,
        });
        signal.throwIfAborted();
        if (respuesta.status === 401 || respuesta.status === 403) {
          revalidarSesion(version);
          throw new Error("Sesión no disponible");
        }
        if (respuesta.status !== 200) throw new Error("Protección no disponible");
        const datos: unknown = await respuesta.json();
        signal.throwIfAborted();
        if (obtenerIdSesionActual() !== id) return;
        if (!datos || typeof datos !== "object" || !("token" in datos)
          || typeof datos.token !== "string" || !datos.token) throw new Error("Token no válido");
        setToken(datos.token);
        setSeguridad("lista");
      } catch {
        if (!controlador.signal.aborted) setSeguridad("error");
      }
    }
    void preparar();
    return () => {
      activo.current = false;
      controlador.abort();
      envio.current?.abort();
      retirar();
    };
  }, [cierre, id, intento, registrarPreparadorCierreSesion, revalidarSesion, version]);

  useEffect(() => {
    if (mensaje) resumen.current?.focus();
  }, [mensaje]);

  async function crear(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault();
    if (envio.current || estado !== "inicial" || !token || !activo.current) return;
    const validacion = validarRegistro(campos);
    const fallos: Partial<Record<Campo, string>> = { ...validacion.errores };
    if (!campos.confirmacion) fallos.confirmacion = "Confirma la contraseña.";
    else if (campos.confirmacion !== campos.contrasena) fallos.confirmacion = "Las contraseñas no coinciden.";
    setErrores(fallos);
    setMensaje("");
    const primerError = (Object.keys(vacios) as Campo[]).find((campo) => fallos[campo]);
    if (primerError) {
      (evento.currentTarget.elements.namedItem(primerError) as HTMLInputElement)?.focus();
      return;
    }

    const controlador = new AbortController();
    envio.current = controlador;
    const signal = AbortSignal.any([controlador.signal, AbortSignal.timeout(plazoAutenticacion)]);
    setEstado("enviando");
    const vigente = () => activo.current && !controlador.signal.aborted && obtenerIdSesionActual() === id;
    const incierto = () => {
      setCampos((anteriores) => ({ ...anteriores, contrasena: "", confirmacion: "" }));
      setEstado("incierto");
      setMensaje("No se pudo confirmar la creación. La cuenta podría haberse guardado. Consulta el listado antes de volver a crearla.");
    };
    try {
      const respuesta = await fetch("/api/v1/usuarios", {
        method: "POST", credentials: "same-origin", cache: "no-store", redirect: "error",
        headers: { "Content-Type": "application/json", "X-CSRF-Token": token },
        body: JSON.stringify({ nombre: validacion.nombre, correo: validacion.correo, contrasena: validacion.contrasena }),
        signal,
      });
      signal.throwIfAborted();
      if (!vigente()) return;
      if (respuesta.status === 201) {
        const datos: unknown = await respuesta.json();
        signal.throwIfAborted();
        if (!vigente()) return;
        if (!datos || typeof datos !== "object" || Object.keys(datos).length !== 1
          || !("mensaje" in datos) || typeof datos.mensaje !== "string") {
          incierto();
          return;
        }
        setCampos(vacios);
        setEstado("exito");
        return;
      }
      if ([400, 401, 403, 409].includes(respuesta.status)) {
        setEstado("inicial");
        if (respuesta.status === 409) {
          setErrores({ correo: "No se pudo registrar con este correo. Revisa la dirección o utiliza otra." });
          setMensaje("Revisa el correo electrónico antes de volver a enviar.");
        } else if (respuesta.status === 401 || respuesta.status === 403) {
          setToken(null);
          setSeguridad("error");
          revalidarSesion(version);
          setMensaje("No se pudo autorizar la creación. Comprueba tu sesión y vuelve a preparar el formulario.");
        } else setMensaje("El servidor no pudo validar los datos. Revisa los campos indicados.");
      } else incierto();
    } catch {
      if (vigente()) incierto();
    } finally {
      if (envio.current === controlador) envio.current = null;
    }
  }

  if (cierre === "enCurso") return null;
  const bloqueado = estado !== "inicial" || seguridad !== "lista";
  return (
    <section className="panel-pagina crear-usuario" aria-labelledby="crear-usuario-titulo">
      <Link to="/app/usuarios" className="crear-usuario-volver">
        <ArrowLeft size={18} aria-hidden="true" />
        Volver al listado de usuarios
      </Link>
      <h1 id="crear-usuario-titulo">Crear usuario</h1>
      {estado === "exito" ? (
        <div className="panel-tarjeta" role="status">
          <h2>Usuario creado</h2>
          <p>La cuenta se ha creado correctamente con el rol USER.</p>
          <Link className="boton boton-principal" to="/app/usuarios">Volver al listado de usuarios</Link>
        </div>
      ) : (
        <div className="panel-tarjeta">
          <p>Completa los datos de la nueva cuenta. Se asignará el rol USER.</p>
          {mensaje && <p className="crear-usuario-error" role="alert" tabIndex={-1} ref={resumen}>{mensaje}</p>}
          {seguridad === "cargando" && <p role="status">Preparando el formulario seguro…</p>}
          {seguridad === "error" && estado !== "incierto" && (
            <div className="crear-usuario-seguridad">
              <p role="alert">No se pudo preparar la protección de seguridad.</p>
              <button type="button" className="boton boton-secundario" onClick={() => {
                permitirRevalidacion();
                setIntento((anterior) => anterior + 1);
              }}>Volver a preparar</button>
            </div>
          )}
          <form noValidate onSubmit={crear} aria-busy={estado === "enviando"}>
            <fieldset disabled={bloqueado}>
              <legend className="crear-usuario-leyenda">Datos del nuevo usuario</legend>
              {([
                ["nombre", "Nombre", "text", "off"],
                ["correo", "Correo electrónico", "email", "off"],
                ["contrasena", "Contraseña", "password", "new-password"],
                ["confirmacion", "Confirma la contraseña", "password", "new-password"],
              ] as const).map(([campo, etiqueta, tipo, autoComplete]) => (
                <div className="crear-usuario-campo" key={campo}>
                  <label htmlFor={`crear-usuario-${campo}`}>{etiqueta}</label>
                  <input id={`crear-usuario-${campo}`} name={campo} type={tipo} autoComplete={autoComplete}
                    autoCapitalize={campo === "nombre" ? "words" : "none"} spellCheck={campo === "nombre"}
                    required value={campos[campo]} aria-invalid={Boolean(errores[campo])}
                    aria-describedby={[errores[campo] ? `crear-usuario-${campo}-error` : "",
                      campo === "contrasena" ? "crear-usuario-requisitos" : ""].filter(Boolean).join(" ") || undefined}
                    onChange={(evento) => {
                      setCampos((anteriores) => ({ ...anteriores, [campo]: evento.target.value }));
                      setErrores((anteriores) => ({ ...anteriores, [campo]: undefined }));
                      setMensaje("");
                    }} />
                  {campo === "contrasena" && <p id="crear-usuario-requisitos" className="crear-usuario-ayuda">
                    Entre 12 y 128 caracteres, con mayúscula, minúscula y un número o carácter especial. Los espacios se conservan.
                  </p>}
                  {errores[campo] && <p id={`crear-usuario-${campo}-error`} className="crear-usuario-error-campo">{errores[campo]}</p>}
                </div>
              ))}
            </fieldset>
            <div className="crear-usuario-acciones">
              <button className="boton boton-principal" type="submit" disabled={bloqueado}>
                {estado === "enviando" ? "Creando usuario…" : "Crear usuario"}
              </button>
              <Link className="boton boton-secundario crear-usuario-cancelar" to="/app/usuarios">
                {estado === "incierto" ? "Consultar listado de usuarios" : "Cancelar"}
              </Link>
            </div>
          </form>
        </div>
      )}
    </section>
  );
}

export default function CrearUsuario() {
  const sesion = useContext(CierreSesionContexto);
  if (sesion?.identidad.rol !== "ADMIN") return <Navigate to="/app" replace />;
  return <FormularioUsuario key={`${sesion.identidad.id}/${sesion.version}`} sesion={sesion} />;
}
