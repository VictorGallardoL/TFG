import { type ChangeEvent, useEffect, useRef, useState } from "react";

const TAMANO_MAXIMO = 8 * 1024 ** 3;
const TIEMPO_MAXIMO_VALIDACION_MS = 15_000;

type EstadoVideo =
  | { tipo: "vacio" }
  | { tipo: "validando"; archivo: File; url: string; secuencia: number }
  | { tipo: "valido"; archivo: File; url: string; duracion: number }
  | { tipo: "error"; mensaje: string };

function mensajeFormato(archivo: File): string | null {
  const extension = archivo.name.toLowerCase().split(".").pop();
  const mime = archivo.type.toLowerCase();
  const mimeVacioOGenerico = !mime || mime === "application/octet-stream";

  if (extension !== "mp4" && extension !== "webm") {
    return "Formato no admitido. Selecciona un vídeo MP4 o WebM.";
  }
  if (!mimeVacioOGenerico && mime !== (extension === "mp4" ? "video/mp4" : "video/webm")) {
    return "El tipo de archivo no coincide con la extensión MP4 o WebM.";
  }
  return null;
}

function formatoTamano(bytes: number) {
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
}

function formatoDuracion(segundos: number) {
  const total = Math.floor(segundos);
  const horas = Math.floor(total / 3600);
  const minutos = Math.floor((total % 3600) / 60);
  const resto = total % 60;
  return horas > 0
    ? `${horas}:${String(minutos).padStart(2, "0")}:${String(resto).padStart(2, "0")}`
    : `${minutos}:${String(resto).padStart(2, "0")}`;
}

export default function SeccionVideoPartido() {
  const [estado, setEstado] = useState<EstadoVideo>({ tipo: "vacio" });
  const secuencia = useRef(0);
  const urlActual = useRef<string | null>(null);
  const entrada = useRef<HTMLInputElement>(null);
  const video = useRef<HTMLVideoElement>(null);

  const retirarUrlActual = () => {
    if (urlActual.current) URL.revokeObjectURL(urlActual.current);
    urlActual.current = null;
  };

  useEffect(() => () => {
    secuencia.current += 1;
    retirarUrlActual();
  }, []);

  useEffect(() => {
    if (estado.tipo !== "validando") return;
    const elemento = video.current;
    if (!elemento) return;

    let terminado = false;
    let reproduccionIniciada = false;
    let temporizador = 0;
    const sigueVigente = () => secuencia.current === estado.secuencia && urlActual.current === estado.url;
    const limpiar = () => {
      window.clearTimeout(temporizador);
      elemento.removeEventListener("loadedmetadata", alCargarMetadatos);
      elemento.removeEventListener("canplay", alPoderReproducir);
      elemento.removeEventListener("error", alFallar);
    };
    const fallar = (mensaje: string) => {
      if (terminado || !sigueVigente()) return;
      terminado = true;
      limpiar();
      elemento.pause();
      retirarUrlActual();
      setEstado({ tipo: "error", mensaje });
    };
    const alCargarMetadatos = () => {
      if (!Number.isFinite(elemento.duration) || elemento.duration <= 0
        || elemento.videoWidth <= 0 || elemento.videoHeight <= 0) {
        fallar("El archivo no contiene una pista de vídeo reproducible.");
      }
    };
    const alPoderReproducir = () => {
      if (terminado || reproduccionIniciada || !sigueVigente()) return;
      if (elemento.readyState < HTMLMediaElement.HAVE_FUTURE_DATA
        || elemento.videoWidth <= 0 || elemento.videoHeight <= 0
        || !Number.isFinite(elemento.duration) || elemento.duration <= 0) {
        fallar("No se pudo cargar un vídeo reproducible desde este archivo.");
        return;
      }

      reproduccionIniciada = true;
      void elemento.play().then(() => {
        if (terminado || !sigueVigente()) return;
        terminado = true;
        const duracion = elemento.duration;
        elemento.pause();
        limpiar();
        setEstado({ tipo: "valido", archivo: estado.archivo, url: estado.url, duracion });
      }).catch(() => fallar("El navegador no pudo reproducir este archivo de vídeo."));
    };
    const alFallar = () => fallar("El archivo está dañado o usa un códec que este navegador no puede reproducir.");

    elemento.addEventListener("loadedmetadata", alCargarMetadatos);
    elemento.addEventListener("canplay", alPoderReproducir);
    elemento.addEventListener("error", alFallar);
    temporizador = window.setTimeout(() => {
      fallar("La validación tardó demasiado. Comprueba el archivo e inténtalo de nuevo.");
    }, TIEMPO_MAXIMO_VALIDACION_MS);
    elemento.load();

    return () => {
      limpiar();
      elemento.pause();
    };
  }, [estado]);

  const retirar = () => {
    secuencia.current += 1;
    retirarUrlActual();
    if (video.current) {
      video.current.removeAttribute("src");
      video.current.load();
    }
    setEstado({ tipo: "vacio" });
  };

  const seleccionar = (archivo: File | undefined) => {
    secuencia.current += 1;
    retirarUrlActual();
    if (video.current) {
      video.current.removeAttribute("src");
      video.current.load();
    }
    if (!archivo) {
      setEstado({ tipo: "vacio" });
      return;
    }
    if (archivo.size === 0) {
      setEstado({ tipo: "error", mensaje: "El archivo está vacío. Selecciona un vídeo con contenido." });
      return;
    }
    if (archivo.size > TAMANO_MAXIMO) {
      setEstado({ tipo: "error", mensaje: "El vídeo supera el límite de 8 GiB." });
      return;
    }
    const errorFormato = mensajeFormato(archivo);
    if (errorFormato) {
      setEstado({ tipo: "error", mensaje: errorFormato });
      return;
    }

    let url: string;
    try {
      url = URL.createObjectURL(archivo);
    } catch {
      setEstado({ tipo: "error", mensaje: "No se pudo abrir el archivo seleccionado en este navegador." });
      return;
    }
    urlActual.current = url;
    setEstado({ tipo: "validando", archivo, url, secuencia: secuencia.current });
  };

  const alCambiarArchivo = (evento: ChangeEvent<HTMLInputElement>) => {
    const archivo = evento.currentTarget.files?.[0];
    evento.currentTarget.value = "";
    seleccionar(archivo);
  };

  const aceptandoVideo = estado.tipo === "validando" || estado.tipo === "valido";
  const archivoSeleccionado = aceptandoVideo ? estado.archivo : null;

  return (
    <section className="video-partido" aria-labelledby="video-partido-titulo">
      <div className="video-partido-encabezado">
        <div>
          <h3 id="video-partido-titulo">Vídeo del partido</h3>
          <p>Selecciona un archivo local para revisarlo antes de prepararlo para análisis.</p>
        </div>
        <span className="video-partido-local">Solo en este dispositivo</span>
      </div>

      <div className="video-partido-contenido">
        {estado.tipo === "vacio" && (
          <div className="video-partido-vacio">
            <p>Aún no has seleccionado un vídeo.</p>
            <p className="video-partido-ayuda">Formatos MP4 y WebM · Máximo 8 GiB</p>
          </div>
        )}

        {estado.tipo === "validando" && (
          <p className="video-partido-estado" role="status" aria-live="polite">Validando el vídeo y comprobando si se puede reproducir…</p>
        )}

        {estado.tipo === "valido" && (
          <>
            <video ref={video} className="video-partido-reproductor" src={estado.url} controls playsInline preload="metadata" aria-label={`Previsualización del vídeo ${estado.archivo.name}`} />
            <dl className="video-partido-metadatos">
              <div><dt>Archivo</dt><dd>{estado.archivo.name}</dd></div>
              <div><dt>Tamaño</dt><dd>{formatoTamano(estado.archivo.size)}</dd></div>
              <div><dt>Duración</dt><dd>{formatoDuracion(estado.duracion)}</dd></div>
            </dl>
            <p className="video-partido-aviso">El vídeo se conserva temporalmente en esta pantalla. No se ha subido ni guardado.</p>
          </>
        )}

        {estado.tipo === "error" && <p className="video-partido-error" role="alert">{estado.mensaje}</p>}

        {estado.tipo === "validando" && (
          <video ref={video} className="video-partido-sonda" src={estado.url} muted playsInline preload="auto" aria-hidden="true" tabIndex={-1} />
        )}

        <div className="video-partido-acciones">
          <input
            ref={entrada}
            className="video-partido-entrada"
            id="video-partido-archivo"
            type="file"
            accept=".mp4,.webm,video/mp4,video/webm"
            onChange={alCambiarArchivo}
            aria-describedby="video-partido-ayuda"
          />
          <label className="partidos-boton partidos-boton-principal video-partido-seleccionar" htmlFor="video-partido-archivo">
            {estado.tipo === "valido" ? "Sustituir vídeo" : "Seleccionar vídeo"}
          </label>
          {archivoSeleccionado && (
            <button type="button" className="partidos-boton partidos-boton-secundario" onClick={retirar}>
              {estado.tipo === "validando" ? "Cancelar validación" : "Retirar vídeo"}
            </button>
          )}
        </div>
        <span id="video-partido-ayuda" className="video-partido-sr">Admite MP4 y WebM, hasta 8 GiB. La extensión no garantiza que el contenido sea un vídeo compatible.</span>
      </div>
    </section>
  );
}
