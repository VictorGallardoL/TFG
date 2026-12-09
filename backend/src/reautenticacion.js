const intentosMaximos = 5;
const ventanaMs = 15 * 60 * 1000;
const limiteCuentasEnMemoria = 10_000;
const scryptActivasMaximas = 2;
const scryptPendientesMaximas = 6;

const intentosPorCuenta = new Map();
const colaScrypt = [];
let operaciones = 0;
let scryptActivas = 0;

export class SaturacionScryptError extends Error {
  constructor() {
    super("No hay capacidad de reautenticación disponible.");
    this.name = "SaturacionScryptError";
  }
}

export class SolicitudReautenticacionCanceladaError extends Error {
  constructor() {
    super("La solicitud de reautenticación fue cancelada.");
    this.name = "SolicitudReautenticacionCanceladaError";
  }
}

function liberarCapacidadScrypt() {
  scryptActivas -= 1;

  while (scryptActivas < scryptActivasMaximas && colaScrypt.length > 0) {
    const entrada = colaScrypt.shift();
    if (entrada.estado !== "pendiente") continue;

    entrada.estado = "admitida";
    entrada.signal?.removeEventListener("abort", entrada.cancelar);
    scryptActivas += 1;
    entrada.resolver();
  }
}

function esperarCapacidadScrypt(signal) {
  if (signal?.aborted) {
    return Promise.reject(new SolicitudReautenticacionCanceladaError());
  }

  if (scryptActivas < scryptActivasMaximas && colaScrypt.length === 0) {
    scryptActivas += 1;
    return Promise.resolve();
  }

  if (colaScrypt.length >= scryptPendientesMaximas) {
    return Promise.reject(new SaturacionScryptError());
  }

  return new Promise((resolver, rechazar) => {
    const entrada = {
      estado: "pendiente",
      signal,
      resolver,
      rechazar,
      cancelar: undefined,
    };

    entrada.cancelar = () => {
      if (entrada.estado !== "pendiente") return;
      entrada.estado = "cancelada";
      const indice = colaScrypt.indexOf(entrada);
      if (indice !== -1) colaScrypt.splice(indice, 1);
      signal.removeEventListener("abort", entrada.cancelar);
      rechazar(new SolicitudReautenticacionCanceladaError());
    };

    colaScrypt.push(entrada);
    signal?.addEventListener("abort", entrada.cancelar, { once: true });
    if (signal?.aborted) entrada.cancelar();
  });
}

async function ejecutarConCapacidadScrypt(operacion, signal) {
  await esperarCapacidadScrypt(signal);
  try {
    return await operacion();
  } finally {
    liberarCapacidadScrypt();
  }
}

function limpiarCaducados(ahora) {
  for (const [idUsuario, registro] of intentosPorCuenta) {
    if (registro.pendientes === 0 && ahora - registro.inicio >= ventanaMs) {
      intentosPorCuenta.delete(idUsuario);
    }
  }
}

// Los límites de cuenta y scrypt son compartidos por las sesiones de esta instancia.
// Deben sustituirse o coordinarse entre instancias antes de un despliegue distribuido.
export function crearLimitadorReautenticacion() {
  return {
    reservar(idUsuario) {
      const ahora = Date.now();
      operaciones += 1;
      if (operaciones % 128 === 0) limpiarCaducados(ahora);

      const clave = idUsuario.toString();
      let registro = intentosPorCuenta.get(clave);
      if (registro && ahora - registro.inicio >= ventanaMs && registro.pendientes === 0) {
        intentosPorCuenta.delete(clave);
        registro = undefined;
      }

      if (!registro) {
        if (intentosPorCuenta.size >= limiteCuentasEnMemoria) {
          limpiarCaducados(ahora);
          if (intentosPorCuenta.size >= limiteCuentasEnMemoria) {
            return { permitido: false, reintentarEn: 60 };
          }
        }
        registro = { inicio: ahora, fallidos: 0, pendientes: 0 };
        intentosPorCuenta.set(clave, registro);
      }

      if (ahora - registro.inicio >= ventanaMs || registro.fallidos + registro.pendientes >= intentosMaximos) {
        return {
          permitido: false,
          reintentarEn: Math.max(1, Math.ceil((registro.inicio + ventanaMs - ahora) / 1000)),
        };
      }

      registro.pendientes += 1;
      let finalizado = false;
      return {
        permitido: true,
        ejecutar: (operacion, signal) => ejecutarConCapacidadScrypt(operacion, signal),
        finalizar(correcta) {
          if (finalizado) return;
          finalizado = true;
          registro.pendientes -= 1;
          if (correcta === true) {
            registro.inicio = Date.now();
            registro.fallidos = 0;
          } else if (correcta === false) {
            registro.fallidos += 1;
          }

          if (registro.pendientes === 0 && registro.fallidos === 0) {
            intentosPorCuenta.delete(clave);
          }
        },
      };
    },
  };
}
