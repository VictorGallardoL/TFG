import {
  ArrowLeft,
  Check,
  CircleAlert,
  CircleCheck,
  Eye,
  EyeOff,
  HandFist,
  LoaderCircle,
} from "lucide-react";
import { useRef, useState, type FormEvent } from "react";
import { Link } from "react-router";
import { validarRegistro } from "../../../shared/validacion-registro.mjs";
import "../App.css";
import "../Registro.css";

type Campo = "nombre" | "correo" | "contrasena" | "confirmacion";
type CamposRegistro = Record<Campo, string>;

type EstadoRegistro =
  | { tipo: "inicial" | "enviando" }
  | { tipo: "error" | "exito"; mensaje: string }
  | { tipo: "duplicado"; correo: string };

const camposVacios: CamposRegistro = {
  nombre: "",
  correo: "",
  contrasena: "",
  confirmacion: "",
};

const requisitosContrasena = [
  ["minimo", "Al menos 12 caracteres"],
  ["mayuscula", "Una letra mayúscula"],
  ["minuscula", "Una letra minúscula"],
  ["numeroOEspecial", "Un número o un carácter especial"],
] as const;

const plazoRegistro = 15_000;
const mensajePlazo = "El registro tardó demasiado. Inténtalo de nuevo.";
const mensajeCorreo = "No pudimos registrar ese correo. Revisa la dirección o prueba con otra.";

function leerCampos(formulario: HTMLFormElement): CamposRegistro {
  const datos = new FormData(formulario);
  return {
    nombre: String(datos.get("nombre") ?? ""),
    correo: String(datos.get("correo") ?? ""),
    contrasena: String(datos.get("contrasena") ?? ""),
    confirmacion: String(datos.get("confirmacion") ?? ""),
  };
}

function validarConfirmacion({ contrasena, confirmacion }: CamposRegistro) {
  if (!confirmacion) {
    return "Confirma tu contraseña.";
  }
  if (confirmacion !== contrasena) {
    return "Las contraseñas no coinciden.";
  }
}

type CampoRegistroProps = {
  nombre: Campo;
  etiqueta: string;
  placeholder: string;
  autoComplete: string;
  error?: string;
  valido: boolean;
  descripcion?: string;
  alSalir: (nombre: Campo, formulario: HTMLFormElement | null) => void;
};

function CampoRegistro({
  nombre,
  etiqueta,
  placeholder,
  autoComplete,
  error,
  valido,
  descripcion,
  alSalir,
}: CampoRegistroProps) {
  const [mostrar, setMostrar] = useState(false);
  const esSecreto = nombre === "contrasena" || nombre === "confirmacion";
  const id = `registro-${nombre}`;
  const mensajeId = `${id}-mensaje`;
  const descripciones = [descripcion, (error || valido) && mensajeId].filter(Boolean).join(" ");
  const tipo = nombre === "correo" ? "email" : esSecreto && !mostrar ? "password" : "text";
  const accion = mostrar ? "Ocultar" : "Mostrar";
  const secreto = nombre === "confirmacion" ? "confirmación de contraseña" : "contraseña";

  return (
    <div className="registro-campo">
      <label htmlFor={id}>{etiqueta}</label>
      <div className="registro-control">
        <input
          id={id}
          name={nombre}
          type={tipo}
          placeholder={placeholder}
          autoComplete={autoComplete}
          autoCapitalize={nombre === "nombre" ? "words" : "none"}
          spellCheck={nombre === "nombre"}
          aria-invalid={Boolean(error)}
          aria-describedby={descripciones || undefined}
          data-valido={valido || undefined}
          required
          onBlur={(evento) => alSalir(nombre, evento.currentTarget.form)}
        />
        {esSecreto && (
          <button
            className="registro-visibilidad"
            type="button"
            aria-controls={id}
            aria-label={`${accion} ${secreto}`}
            onClick={() => setMostrar(!mostrar)}
          >
            {mostrar
              ? <EyeOff size={19} aria-hidden="true" />
              : <Eye size={19} aria-hidden="true" />}
          </button>
        )}
      </div>
      <div className="registro-mensaje-campo" aria-live="polite">
        {error && (
          <p id={mensajeId} className="registro-error-campo">
            <CircleAlert size={16} aria-hidden="true" />
            {error}
          </p>
        )}
        {valido && (
          <p id={mensajeId} className="registro-valido">
            <Check size={16} aria-hidden="true" />
            {nombre === "confirmacion" ? "Las contraseñas coinciden." : "Válido."}
          </p>
        )}
      </div>
    </div>
  );
}

export default function Registro() {
  const [campos, setCampos] = useState(camposVacios);
  const [revisados, setRevisados] = useState<Partial<Record<Campo, boolean>>>({});
  const [intentoEnvio, setIntentoEnvio] = useState(false);
  const [estado, setEstado] = useState<EstadoRegistro>({ tipo: "inicial" });
  const envioEnCurso = useRef(false);
  const enviando = estado.tipo === "enviando";
  const validacion = validarRegistro(campos);
  const correoDuplicado = estado.tipo === "duplicado" && estado.correo === validacion.correo;
  const errores = {
    ...validacion.errores,
    confirmacion: validarConfirmacion(campos),
    ...(correoDuplicado && {
      correo: mensajeCorreo,
    }),
  };

  function estadoCampo(nombre: Campo) {
    const superaLimite = nombre === "contrasena" && validacion.excedeMaximo;
    const mostrarValidacion = intentoEnvio || revisados[nombre] || superaLimite;
    return {
      error: mostrarValidacion ? errores[nombre] : undefined,
      valido: Boolean(mostrarValidacion && !errores[nombre]),
    };
  }

  function actualizarCampos(formulario: HTMLFormElement) {
    const actualizados = leerCampos(formulario);
    setCampos(actualizados);
    if (estado.tipo === "duplicado" && estado.correo !== validarRegistro(actualizados).correo) {
      setEstado({ tipo: "inicial" });
    }
  }

  function revisarCampo(nombre: Campo, formulario: HTMLFormElement | null) {
    if (formulario && !envioEnCurso.current) {
      actualizarCampos(formulario);
      setRevisados((previos) => ({ ...previos, [nombre]: true }));
    }
  }

  function editar(evento: FormEvent<HTMLFormElement>) {
    actualizarCampos(evento.currentTarget);
    if (estado.tipo === "error") {
      setEstado({ tipo: "inicial" });
    }
    if (evento.target instanceof HTMLInputElement && evento.target.name === "confirmacion") {
      setRevisados((previos) => ({ ...previos, confirmacion: true }));
    }
  }

  async function registrar(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault();
    if (envioEnCurso.current || estado.tipo === "exito") {
      return;
    }

    const formulario = evento.currentTarget;
    const actuales = leerCampos(formulario);
    const { nombre, correo, contrasena, errores } = validarRegistro(actuales);
    const erroresEnvio = { ...errores, confirmacion: validarConfirmacion(actuales) };
    const sigueDuplicado = estado.tipo === "duplicado" && estado.correo === correo;
    if (sigueDuplicado) {
      erroresEnvio.correo = mensajeCorreo;
    }
    const primerError = (Object.keys(camposVacios) as Campo[]).find((campo) => erroresEnvio[campo]);
    setCampos(actuales);
    setIntentoEnvio(true);

    if (primerError) {
      if (!sigueDuplicado) {
        setEstado({ tipo: "inicial" });
      }
      const entrada = formulario.elements.namedItem(primerError);
      if (entrada instanceof HTMLInputElement) {
        window.requestAnimationFrame(() => entrada.focus());
      }
      return;
    }

    envioEnCurso.current = true;
    setEstado({ tipo: "enviando" });
    const controlador = new AbortController();
    const plazo = window.setTimeout(() => controlador.abort(), plazoRegistro);

    try {
      const respuesta = await fetch("/api/v1/auth/registro", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ nombre, correo, contrasena }),
        signal: controlador.signal,
      });

      if (respuesta.status === 409) {
        setEstado({ tipo: "duplicado", correo });
        return;
      }

      if (respuesta.status >= 500) {
        setEstado({
          tipo: "error",
          mensaje: respuesta.status === 504
            ? mensajePlazo
            : "El servicio de registro no está disponible. Inténtalo más tarde.",
        });
        return;
      }

      if (respuesta.status === 400) {
        setEstado({
          tipo: "error",
          mensaje: "El servidor no pudo validar los datos. Revísalos e inténtalo de nuevo.",
        });
        return;
      }

      if (respuesta.status === 201) {
        formulario.reset();
        setCampos(camposVacios);
        setEstado({
          tipo: "exito",
          mensaje: "Tu cuenta se ha creado correctamente.",
        });
      } else {
        setEstado({
          tipo: "error",
          mensaje: "No se pudo crear la cuenta. Inténtalo de nuevo.",
        });
      }
    } catch {
      setEstado({
        tipo: "error",
        mensaje: controlador.signal.aborted
          ? mensajePlazo
          : "No se pudo conectar con el servidor. Comprueba tu conexión e inténtalo de nuevo.",
      });
    } finally {
      window.clearTimeout(plazo);
      envioEnCurso.current = false;
    }
  }

  return (
    <div className="pagina registro-pagina">
      <header className="cabecera">
        <div className="contenedor cabecera-interior">
          <Link className="marca" to="/">
            <span className="marca-icono" aria-hidden="true">
              <HandFist size={23} />
            </span>
            <span>BMVISION</span>
          </Link>
        </div>
      </header>

      <main className="contenedor registro">
        <div className="registro-tarjeta">
          {estado.tipo !== "exito" && (
            <Link className="registro-volver" to="/">
              <ArrowLeft size={17} aria-hidden="true" />
              Volver al inicio
            </Link>
          )}
          <h1>Crear cuenta</h1>

          {estado.tipo !== "exito" && (
            <>
              <p className="registro-subtitulo">Regístrate para tener tu propia cuenta en BMVISION.</p>
              <form method="post" noValidate onChange={editar} onSubmit={registrar} aria-busy={enviando}>
                <fieldset disabled={enviando} aria-label="Datos de la cuenta">
                  <CampoRegistro
                    nombre="nombre"
                    etiqueta="Nombre"
                    placeholder="Tu nombre"
                    autoComplete="name"
                    alSalir={revisarCampo}
                    {...estadoCampo("nombre")}
                  />
                  <CampoRegistro
                    nombre="correo"
                    etiqueta="Correo electrónico"
                    placeholder="nombre@ejemplo.com"
                    autoComplete="email"
                    alSalir={revisarCampo}
                    {...estadoCampo("correo")}
                  />
                  <CampoRegistro
                    nombre="contrasena"
                    etiqueta="Contraseña"
                    placeholder="Crea una contraseña"
                    autoComplete="new-password"
                    alSalir={revisarCampo}
                    descripcion="registro-requisitos"
                    {...estadoCampo("contrasena")}
                  />
                  <ul id="registro-requisitos" className="registro-requisitos">
                    {requisitosContrasena.map(([requisito, etiqueta]) => {
                      const cumplido = validacion.requisitosContrasena[requisito];
                      return (
                        <li key={requisito} data-cumplido={cumplido}>
                          {cumplido ? <Check size={16} aria-hidden="true" /> : <span aria-hidden="true">○</span>}
                          <span>{etiqueta}</span>
                          <span className="registro-solo-lector">{cumplido ? " Cumplido." : " Pendiente."}</span>
                        </li>
                      );
                    })}
                  </ul>
                  <CampoRegistro
                    nombre="confirmacion"
                    etiqueta="Confirma la contraseña"
                    placeholder="Repite tu contraseña"
                    autoComplete="new-password"
                    alSalir={revisarCampo}
                    {...estadoCampo("confirmacion")}
                  />
                  <button className="boton boton-principal registro-enviar" disabled={enviando} type="submit">
                    {enviando && <LoaderCircle className="registro-cargando" size={18} aria-hidden="true" />}
                    {enviando ? "Creando cuenta…" : "Crear cuenta"}
                  </button>
                </fieldset>
              </form>

              <div role="alert">
                {estado.tipo === "error" && (
                  <p className="registro-error">
                    <CircleAlert size={20} aria-hidden="true" />
                    {estado.mensaje}
                  </p>
                )}
              </div>
              <p className="registro-sesion">
                ¿Ya tienes una cuenta? <Link to="/login">Iniciar sesión</Link>
              </p>
            </>
          )}

          <div role="status">
            {enviando && <span className="registro-solo-lector">Creando cuenta…</span>}
            {estado.tipo === "exito" && (
              <p className="registro-exito">
                <CircleCheck size={20} aria-hidden="true" />
                {estado.mensaje}
              </p>
            )}
          </div>
          {estado.tipo === "exito" && (
            <Link className="boton boton-principal registro-enviar" to="/">Volver al inicio</Link>
          )}
        </div>
      </main>
    </div>
  );
}
