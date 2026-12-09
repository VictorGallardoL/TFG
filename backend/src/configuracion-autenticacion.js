const nombresLocalesEnUrl = new Set(["127.0.0.1", "localhost", "[::1]"]);
const hostsLocales = new Set(["127.0.0.1", "localhost", "::1"]);

export class ErrorConfiguracionAutenticacion extends Error {}

export function leerConfiguracionAutenticacion(entorno, host) {
  const origen = entorno.AUTH_ORIGEN?.trim();
  if (!origen) {
    throw new ErrorConfiguracionAutenticacion("Configura AUTH_ORIGEN antes de iniciar la API.");
  }

  const url = URL.parse(origen);
  if (!url || url.origin !== origen || (url.protocol !== "https:" && url.protocol !== "http:")) {
    throw new ErrorConfiguracionAutenticacion(
      "AUTH_ORIGEN debe ser un origen HTTP o HTTPS exacto, sin ruta ni barra final.",
    );
  }

  const cookieSegura = url.protocol === "https:";
  const desarrolloLocal = entorno.NODE_ENV !== "production"
    && nombresLocalesEnUrl.has(url.hostname)
    && hostsLocales.has(host);
  const httpLocalPermitido = entorno.NODE_ENV !== "production"
    && entorno.AUTH_PERMITIR_HTTP_LOCAL === "true"
    && nombresLocalesEnUrl.has(url.hostname)
    && hostsLocales.has(host);

  if (!cookieSegura && !httpLocalPermitido) {
    throw new ErrorConfiguracionAutenticacion(
      "AUTH_ORIGEN debe usar HTTPS. HTTP requiere desarrollo local y AUTH_PERMITIR_HTTP_LOCAL=true.",
    );
  }

  const duracion = entorno.AUTH_DURACION_SEGUNDOS ?? "28800";
  const segundos = Number(duracion);
  const duracionMs = segundos * 1000;
  if (!/^\d+$/.test(duracion) || !Number.isSafeInteger(segundos) || segundos <= 0
    || !Number.isFinite(new Date(Date.now() + duracionMs).getTime())) {
    throw new ErrorConfiguracionAutenticacion("AUTH_DURACION_SEGUNDOS debe ser una duración positiva en segundos.");
  }

  return {
    origen,
    cookieSegura,
    desarrolloLocal,
    nombreCookie: cookieSegura ? "__Host-bmvision_sesion" : "bmvision_sesion",
    duracionMs,
  };
}
