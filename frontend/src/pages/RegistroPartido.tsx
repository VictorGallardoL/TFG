import { useContext, useEffect, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router";
import { CierreSesionContexto, plazoAutenticacion } from "../autenticacion";
import "../RegistroPartido.css";

type CamposPartido = {
  equipoLocal: string;
  equipoVisitante: string;
  fecha: string;
  ubicacion: string;
  marcadorLocal: string;
  marcadorVisitante: string;
};

type CamposError = Partial<Record<keyof CamposPartido, string>>;
type EstadoCsrf = "cargando" | "listo" | "error";

const camposVacios: CamposPartido = {
  equipoLocal: "",
  equipoVisitante: "",
  fecha: "",
  ubicacion: "",
  marcadorLocal: "",
  marcadorVisitante: "",
};

function longitudTexto(texto: string) {
  return [...texto].length;
}

function fechaCalendarioValida(fecha: string) {
  const partes = /^(\d{4})-(\d{2})-(\d{2})$/.exec(fecha);
  if (!partes) return false;

  const anio = Number(partes[1]);
  const mes = Number(partes[2]);
  const dia = Number(partes[3]);
  if (anio < 1 || mes < 1 || mes > 12) return false;

  const bisiesto = anio % 4 === 0 && (anio % 100 !== 0 || anio % 400 === 0);
  const diasPorMes = [31, bisiesto ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return dia >= 1 && dia <= diasPorMes[mes - 1];
}

function validarCampos(campos: CamposPartido): CamposError {
  const errores: CamposError = {};
  const equipoLocal = campos.equipoLocal.trim();
  const equipoVisitante = campos.equipoVisitante.trim();
  const ubicacion = campos.ubicacion.trim();

  if (!equipoLocal) errores.equipoLocal = "Introduce el equipo local.";
  else if (longitudTexto(equipoLocal) > 100) errores.equipoLocal = "El equipo local admite hasta 100 caracteres.";

  if (!equipoVisitante) errores.equipoVisitante = "Introduce el equipo visitante.";
  else if (longitudTexto(equipoVisitante) > 100) errores.equipoVisitante = "El equipo visitante admite hasta 100 caracteres.";

  if (!fechaCalendarioValida(campos.fecha)) errores.fecha = "Introduce una fecha de partido válida.";

  if (longitudTexto(ubicacion) > 150) errores.ubicacion = "La ubicación admite hasta 150 caracteres.";

  const marcadorLocalVacio = campos.marcadorLocal === "";
  const marcadorVisitanteVacio = campos.marcadorVisitante === "";
  if (marcadorLocalVacio !== marcadorVisitanteVacio) {
    errores.marcadorLocal = marcadorLocalVacio ? "Introduce el resultado local o deja ambos resultados vacíos." : undefined;
    errores.marcadorVisitante = marcadorVisitanteVacio ? "Introduce el resultado visitante o deja ambos resultados vacíos." : undefined;
  }

  for (const [clave, valor] of [
    ["marcadorLocal", campos.marcadorLocal],
    ["marcadorVisitante", campos.marcadorVisitante],
  ] as const) {
    if (valor === "") continue;
    const resultado = Number(valor);
    if (!/^\d+$/.test(valor) || !Number.isSafeInteger(resultado) || resultado < 0) {
      errores[clave] = "Introduce un número entero seguro igual o mayor que cero.";
    }
  }

  return errores;
}

function tieneErrores(errores: CamposError) {
  return Object.values(errores).some(Boolean);
}

function leerToken(datos: unknown): string | null {
  if (!datos || typeof datos !== "object" || !("token" in datos)) return null;
  return typeof datos.token === "string" && datos.token.length > 0 ? datos.token : null;
}

function leerMensajeError(datos: unknown) {
  if (!datos || typeof datos !== "object" || !("mensaje" in datos)) return null;
  return typeof datos.mensaje === "string" ? datos.mensaje : null;
}

function respuestaPartidoValida(datos: unknown) {
  if (!datos || typeof datos !== "object" || Array.isArray(datos)) return false;
  const partido = datos as Record<string, unknown>;
  const claves = Object.keys(partido).sort();
  const esperadas = ["equipoLocal", "equipoVisitante", "fecha", "fechaRegistro", "id"];
  if (partido.ubicacion !== undefined) esperadas.push("ubicacion");
  if (partido.marcador !== undefined) esperadas.push("marcador");
  if (claves.join("|") !== esperadas.sort().join("|")) return false;
  if (typeof partido.id !== "string" || !/^[a-f0-9]{24}$/i.test(partido.id)
    || typeof partido.equipoLocal !== "string" || !partido.equipoLocal.trim()
    || partido.equipoLocal !== partido.equipoLocal.trim() || longitudTexto(partido.equipoLocal) > 100
    || typeof partido.equipoVisitante !== "string" || !partido.equipoVisitante.trim()
    || partido.equipoVisitante !== partido.equipoVisitante.trim() || longitudTexto(partido.equipoVisitante) > 100
    || typeof partido.fecha !== "string" || !fechaCalendarioValida(partido.fecha)
    || typeof partido.fechaRegistro !== "string"
    || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(partido.fechaRegistro)
    || !Number.isFinite(Date.parse(partido.fechaRegistro))) return false;

  if (partido.ubicacion !== undefined
    && (typeof partido.ubicacion !== "string" || partido.ubicacion !== partido.ubicacion.trim()
      || longitudTexto(partido.ubicacion) > 150)) return false;
  if (partido.marcador !== undefined) {
    if (!partido.marcador || typeof partido.marcador !== "object" || Array.isArray(partido.marcador)) return false;
    const marcador = partido.marcador as Record<string, unknown>;
    if (Object.keys(marcador).sort().join("|") !== "local|visitante"
      || !Number.isSafeInteger(marcador.local) || (marcador.local as number) < 0
      || !Number.isSafeInteger(marcador.visitante) || (marcador.visitante as number) < 0) return false;
  }
  return true;
}
export default function RegistroPartido() {
  const navegar = useNavigate();
  const cierreSesion = useContext(CierreSesionContexto);
  const [campos, setCampos] = useState(camposVacios);
  const [errores, setErrores] = useState<CamposError>({});
  const [tokenCsrf, setTokenCsrf] = useState<string | null>(null);
  const [estadoCsrf, setEstadoCsrf] = useState<EstadoCsrf>("cargando");
  const [cargandoCsrf, setCargandoCsrf] = useState(true);
  const [enviando, setEnviando] = useState(false);
  const [registroConfirmado, setRegistroConfirmado] = useState(false);
  const [resultadoIncierto, setResultadoIncierto] = useState(false);
  const [errorGeneral, setErrorGeneral] = useState("");
  const [intentoEnvio, setIntentoEnvio] = useState(false);
  const [reintentoCsrf, setReintentoCsrf] = useState(0);
  const montado = useRef(false);
  const peticionCsrf = useRef<AbortController | null>(null);
  const peticionPostActiva = useRef(false);
  const peticionPost = useRef<AbortController | null>(null);
  const secuenciaPost = useRef(0);
  const versionCierreActual = useRef(cierreSesion?.version);
  const resumenErrores = useRef<HTMLDivElement | null>(null);
  const primerCampo = useRef<HTMLInputElement | null>(null);

  useLayoutEffect(() => {
    const versionAnterior = versionCierreActual.current;
    versionCierreActual.current = cierreSesion?.version;
    if (versionAnterior === cierreSesion?.version) return;

    secuenciaPost.current += 1;
    peticionPost.current?.abort();
    peticionPost.current = null;
    peticionPostActiva.current = false;
    setCampos(camposVacios);
    setErrores({});
    setIntentoEnvio(false);
    setTokenCsrf(null);
    setEstadoCsrf("cargando");
    setEnviando(false);
    setRegistroConfirmado(false);
    setResultadoIncierto(false);
    setErrorGeneral("");
  }, [cierreSesion?.version]);

  useEffect(() => {
    montado.current = true;
    return () => {
      montado.current = false;
      peticionCsrf.current?.abort();
      peticionPost.current?.abort();
    };
  }, []);

  useEffect(() => {
    const controlador = new AbortController();
    const versionSesion = cierreSesion?.version;
    peticionCsrf.current = controlador;
    let cancelado = false;
    let tiempoAgotado = false;
    const operacionVigente = () => montado.current
      && !cancelado
      && !tiempoAgotado
      && versionCierreActual.current === versionSesion
      && peticionCsrf.current === controlador;
    const temporizador = window.setTimeout(() => {
      if (!operacionVigente()) return;
      tiempoAgotado = true;
      controlador.abort();
      setErrorGeneral("La preparación de seguridad tardó demasiado. Puedes volver a intentarlo.");
      setEstadoCsrf("error");
      setCargandoCsrf(false);
    }, plazoAutenticacion);
    async function cargarToken() {
      try {
        const respuesta = await fetch("/api/v1/auth/csrf", {
          credentials: "same-origin",
          cache: "no-store",
          redirect: "error",
          signal: controlador.signal,
        });
        if (!operacionVigente()) return;

        if (respuesta.status === 401) {
          const revalidacionIniciada = cierreSesion?.revalidarSesion(cierreSesion.version) ?? false;
          if (!revalidacionIniciada) setErrorGeneral("Tu sesión no está disponible. Inicia sesión de nuevo.");
          setEstadoCsrf("error");
          return;
        }

        if (!respuesta.ok) {
          setErrorGeneral("No se pudo preparar la protección de seguridad. Inténtalo de nuevo.");
          setEstadoCsrf("error");
          return;
        }

        const datos: unknown = await respuesta.json();
        if (!operacionVigente()) return;
        const token = leerToken(datos);
        if (!token) {
          setErrorGeneral("No se pudo preparar la protección de seguridad. Inténtalo de nuevo.");
          setEstadoCsrf("error");
          return;
        }

        setTokenCsrf(token);
        setErrorGeneral("");
        setEstadoCsrf("listo");
      } catch {
        if (!operacionVigente()) return;
        setErrorGeneral("No se pudo preparar la protección de seguridad. Comprueba tu conexión e inténtalo de nuevo.");
        setEstadoCsrf("error");
      } finally {
        window.clearTimeout(temporizador);
        if (operacionVigente()) setCargandoCsrf(false);
      }
    }

    void cargarToken();
    return () => {
      cancelado = true;
      window.clearTimeout(temporizador);
      controlador.abort();
      if (peticionCsrf.current === controlador) peticionCsrf.current = null;
    };
  }, [cierreSesion, reintentoCsrf]);

  function cambiarCampo(campo: keyof CamposPartido, valor: string) {
    const siguientes = { ...campos, [campo]: valor };
    setCampos(siguientes);
    if (intentoEnvio) setErrores(validarCampos(siguientes));
    if (errorGeneral) setErrorGeneral("");
  }

  async function enviarFormulario(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault();
    if (peticionPostActiva.current || enviando || resultadoIncierto || registroConfirmado) return;

    const erroresValidacion = validarCampos(campos);
    setIntentoEnvio(true);
    setErrores(erroresValidacion);
    if (tieneErrores(erroresValidacion)) {
      setErrorGeneral("Revisa los campos indicados antes de registrar el partido.");
      const ordenCampos: Array<[keyof CamposPartido, string]> = [
        ["equipoLocal", "partido-equipo-local"],
        ["equipoVisitante", "partido-equipo-visitante"],
        ["fecha", "partido-fecha"],
        ["ubicacion", "partido-ubicacion"],
        ["marcadorLocal", "partido-marcador-local"],
        ["marcadorVisitante", "partido-marcador-visitante"],
      ];
      const primerError = ordenCampos.find(([campo]) => erroresValidacion[campo]);
      window.requestAnimationFrame(() => {
        if (primerError) document.getElementById(primerError[1])?.focus();
        else resumenErrores.current?.focus();
      });
      return;
    }
    if (!tokenCsrf) {
      setErrorGeneral("La protección de seguridad no está disponible. Vuelve a prepararla antes de enviar el formulario.");
      setEstadoCsrf("error");
      return;
    }

    const marcadorLocalVacio = campos.marcadorLocal === "";
    const marcadorVisitanteVacio = campos.marcadorVisitante === "";
    const cuerpo: {
      equipoLocal: string;
      equipoVisitante: string;
      fecha: string;
      ubicacion?: string;
      marcador?: { local: number; visitante: number };
    } = {
      equipoLocal: campos.equipoLocal.trim(),
      equipoVisitante: campos.equipoVisitante.trim(),
      fecha: campos.fecha,
    };
    const ubicacion = campos.ubicacion.trim();
    if (ubicacion) cuerpo.ubicacion = ubicacion;
    if (!marcadorLocalVacio && !marcadorVisitanteVacio) {
      cuerpo.marcador = {
        local: Number(campos.marcadorLocal),
        visitante: Number(campos.marcadorVisitante),
      };
    }

    peticionPostActiva.current = true;
    setEnviando(true);
    setErrorGeneral("");
    const controlador = new AbortController();
    peticionPost.current = controlador;
    const versionDeLaSolicitud = cierreSesion?.version;
    const idSolicitud = ++secuenciaPost.current;
    let temporizador = 0;
    const vencimiento = new Promise<{ tipo: "incierto" }>((resolver) => {
      temporizador = window.setTimeout(() => {
        controlador.abort();
        resolver({ tipo: "incierto" });
      }, plazoAutenticacion);
    });

    try {
      const resultadoSolicitud = (async () => {
        const respuesta = await fetch("/api/v1/partidos", {
          method: "POST",
          credentials: "same-origin",
          cache: "no-store",
          redirect: "error",
          headers: {
            "Content-Type": "application/json",
            "X-CSRF-Token": tokenCsrf,
          },
          body: JSON.stringify(cuerpo),
          signal: controlador.signal,
        });

        if (respuesta.status === 201) {
          const datos = await respuesta.json().catch(() => null);
          return respuestaPartidoValida(datos)
            ? { tipo: "exito" as const }
            : { tipo: "incierto" as const };
        }

        if (respuesta.status === 400 || respuesta.status === 401 || respuesta.status === 403) {
          const mensaje = leerMensajeError(await respuesta.json().catch(() => null));
          return { tipo: "error-http" as const, estado: respuesta.status, mensaje };
        }

        return { tipo: "incierto" as const };
      })().catch(() => ({ tipo: "incierto" as const }));

      const resultado = await Promise.race([resultadoSolicitud, vencimiento]);
      window.clearTimeout(temporizador);
      if (!montado.current || versionCierreActual.current !== versionDeLaSolicitud) return;

      if (resultado.tipo === "exito") {
        setRegistroConfirmado(true);
        setEnviando(false);
        return;
      }

      if (resultado.tipo === "error-http") {
        const { estado, mensaje } = resultado;
        if (estado === 401) {
          cierreSesion?.revalidarSesion(versionDeLaSolicitud!);
          setTokenCsrf(null);
          setEstadoCsrf("error");
          setErrorGeneral("La sesi\u00f3n no est\u00e1 disponible. Vuelve a iniciar sesi\u00f3n antes de registrar el partido.");
        } else if (estado === 403) {
          setErrorGeneral(mensaje || "No se pudo validar la protecci\u00f3n de seguridad. Vuelve a intentarlo.");
        } else {
          setErrorGeneral(mensaje || "Revisa los datos del partido e int\u00e9ntalo de nuevo.");
        }
        setEnviando(false);
        peticionPostActiva.current = false;
        return;
      }

      setResultadoIncierto(true);
      setEnviando(false);
      setErrorGeneral("No se pudo confirmar el registro. El partido podr\u00eda haberse guardado; no vuelvas a enviar el formulario sin comprobarlo.");
    } catch {
      window.clearTimeout(temporizador);
      if (!montado.current || versionCierreActual.current !== versionDeLaSolicitud) return;
      setEnviando(false);
      setResultadoIncierto(true);
      setErrorGeneral("Se perdi\u00f3 la comunicaci\u00f3n con el servidor y no se pudo confirmar el registro. El partido podr\u00eda haberse guardado; no vuelvas a enviar el formulario sin comprobarlo.");
    } finally {
      if (secuenciaPost.current === idSolicitud) peticionPost.current = null;
    }
  }

  function registrarOtro() {
    peticionPostActiva.current = false;
    setCampos(camposVacios);
    setErrores({});
    setIntentoEnvio(false);
    setRegistroConfirmado(false);
    setErrorGeneral("");
    setResultadoIncierto(false);
    window.requestAnimationFrame(() => primerCampo.current?.focus());
  }

  const formularioBloqueado = enviando || resultadoIncierto || registroConfirmado || cierreSesion?.estado === "enCurso";

  if (registroConfirmado) {
    return (
      <section className="panel-pagina partidos-pagina">
        <h1>Registrar partido</h1>
        <div className="panel-tarjeta partido-confirmacion" role="status" aria-live="polite">
          <div className="partido-confirmacion-icono" aria-hidden="true">✓</div>
          <h2>Partido registrado</h2>
          <p>El partido se ha guardado correctamente en tu cuenta.</p>
          <div className="partido-acciones">
            <button className="partidos-boton partidos-boton-principal" type="button" onClick={registrarOtro}>
              Registrar otro partido
            </button>
            <Link className="partidos-boton partidos-boton-secundario" to="/app/partidos">
              Volver a Mis partidos
            </Link>
          </div>
        </div>
      </section>
    );
  }

  return (
    <section className="panel-pagina partidos-pagina">
      <h1>Registrar partido</h1>
      <p>Completa los datos del partido. El marcador es opcional.</p>

      <div className="panel-tarjeta partido-formulario-tarjeta" aria-busy={enviando || cargandoCsrf}>
        {errorGeneral && (
          <div className={`partido-mensaje ${resultadoIncierto ? "partido-mensaje-incierto" : "partido-mensaje-error"}`} role="alert" tabIndex={-1} ref={resumenErrores}>
            <p>{errorGeneral}</p>
            {resultadoIncierto && <Link to="/app/partidos">Volver a Mis partidos</Link>}
          </div>
        )}

        {estadoCsrf === "cargando" && (
          <p className="partido-estado" role="status">Preparando el formulario seguro…</p>
        )}
        {estadoCsrf === "error" && !resultadoIncierto && (
          <button className="partidos-boton partidos-boton-secundario" type="button" disabled={cargandoCsrf} onClick={() => {
            setTokenCsrf(null);
            setCargandoCsrf(true);
            setEstadoCsrf("cargando");
            setErrorGeneral("");
            setReintentoCsrf((intento) => intento + 1);
          }}>
            {cargandoCsrf ? "Preparando…" : "Reintentar protección de seguridad"}
          </button>
        )}

        <form className="partido-formulario" onSubmit={(evento) => void enviarFormulario(evento)} noValidate>
          <fieldset className="partido-campos" disabled={formularioBloqueado || estadoCsrf !== "listo"}>
            <legend className="partido-leyenda-oculta">Datos del partido</legend>
            <div className="partido-campos-dos">
              <div className="partido-campo">
                <label htmlFor="partido-equipo-local">Equipo local</label>
                <input ref={primerCampo} id="partido-equipo-local" name="equipoLocal" autoComplete="off" value={campos.equipoLocal} onChange={(evento) => cambiarCampo("equipoLocal", evento.currentTarget.value)} aria-invalid={Boolean(errores.equipoLocal)} aria-describedby={errores.equipoLocal ? "partido-equipo-local-error" : undefined} required />
                {errores.equipoLocal && <p className="partido-error-campo" id="partido-equipo-local-error">{errores.equipoLocal}</p>}
              </div>
              <div className="partido-campo">
                <label htmlFor="partido-equipo-visitante">Equipo visitante</label>
                <input id="partido-equipo-visitante" name="equipoVisitante" autoComplete="off" value={campos.equipoVisitante} onChange={(evento) => cambiarCampo("equipoVisitante", evento.currentTarget.value)} aria-invalid={Boolean(errores.equipoVisitante)} aria-describedby={errores.equipoVisitante ? "partido-equipo-visitante-error" : undefined} required />
                {errores.equipoVisitante && <p className="partido-error-campo" id="partido-equipo-visitante-error">{errores.equipoVisitante}</p>}
              </div>
            </div>

            <div className="partido-campo">
              <label htmlFor="partido-fecha">Fecha del partido</label>
              <input id="partido-fecha" name="fecha" type="date" value={campos.fecha} onChange={(evento) => cambiarCampo("fecha", evento.currentTarget.value)} aria-invalid={Boolean(errores.fecha)} aria-describedby={errores.fecha ? "partido-fecha-error" : undefined} required />
              {errores.fecha && <p className="partido-error-campo" id="partido-fecha-error">{errores.fecha}</p>}
            </div>

            <div className="partido-campo">
              <label htmlFor="partido-ubicacion">Ubicación <span>(opcional)</span></label>
              <input id="partido-ubicacion" name="ubicacion" autoComplete="off" value={campos.ubicacion} onChange={(evento) => cambiarCampo("ubicacion", evento.currentTarget.value)} aria-invalid={Boolean(errores.ubicacion)} aria-describedby={errores.ubicacion ? "partido-ubicacion-error" : "partido-ubicacion-ayuda"} />
              {errores.ubicacion
                ? <p className="partido-error-campo" id="partido-ubicacion-error">{errores.ubicacion}</p>
                : <p className="partido-ayuda" id="partido-ubicacion-ayuda">Hasta 150 caracteres.</p>}
            </div>

            <fieldset className="partido-marcador">
              <legend>Marcador <span>(opcional)</span></legend>
              <p className="partido-ayuda">Puedes dejar ambos resultados vacíos si aún no conoces el marcador.</p>
              <div className="partido-campos-dos">
                <div className="partido-campo">
                  <label htmlFor="partido-marcador-local">Resultado local</label>
                  <input id="partido-marcador-local" name="marcadorLocal" type="number" min="0" step="1" inputMode="numeric" value={campos.marcadorLocal} onChange={(evento) => cambiarCampo("marcadorLocal", evento.currentTarget.value)} aria-invalid={Boolean(errores.marcadorLocal)} aria-describedby={errores.marcadorLocal ? "partido-marcador-local-error" : undefined} />
                  {errores.marcadorLocal && <p className="partido-error-campo" id="partido-marcador-local-error">{errores.marcadorLocal}</p>}
                </div>
                <div className="partido-campo">
                  <label htmlFor="partido-marcador-visitante">Resultado visitante</label>
                  <input id="partido-marcador-visitante" name="marcadorVisitante" type="number" min="0" step="1" inputMode="numeric" value={campos.marcadorVisitante} onChange={(evento) => cambiarCampo("marcadorVisitante", evento.currentTarget.value)} aria-invalid={Boolean(errores.marcadorVisitante)} aria-describedby={errores.marcadorVisitante ? "partido-marcador-visitante-error" : undefined} />
                  {errores.marcadorVisitante && <p className="partido-error-campo" id="partido-marcador-visitante-error">{errores.marcadorVisitante}</p>}
                </div>
              </div>
            </fieldset>
          </fieldset>

          {enviando && <p className="partido-estado" role="status">Registrando partido…</p>}

          <div className="partido-acciones">
            <button className="partidos-boton partidos-boton-secundario" type="button" disabled={enviando} onClick={() => navegar("/app/partidos")}>
              Cancelar
            </button>
            <button className="partidos-boton partidos-boton-principal" type="submit" disabled={formularioBloqueado || estadoCsrf !== "listo"}>
              {enviando ? "Registrando…" : "Registrar partido"}
            </button>
          </div>
        </form>
      </div>
    </section>
  );
}
