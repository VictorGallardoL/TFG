import assert from "node:assert/strict";
import { configuracionJwtDePrueba, firmarJwtDePrueba, hashJwtDePrueba } from "./jwt-fixture.mjs";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { test } from "node:test";
import { validarRegistro } from "../../shared/validacion-registro.mjs";
import { crearApp } from "../src/app.js";
import { normalizarVersionCredenciales } from "../src/autenticacion.js";
import { crearHashContrasena, verificarContrasena } from "../src/contrasena.js";
import {
  crearLimitadorReautenticacion,
  SaturacionScryptError,
  SolicitudReautenticacionCanceladaError,
} from "../src/reautenticacion.js";

const pw = "Prueba-Ficticia-17!";
const defer = () => {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
};
const validacion = (contrasena) => validarRegistro({
  nombre: "Usuario ficticio",
  correo: "usuario@example.test",
  contrasena,
});

test("HU08-U01 ausencia de versión equivale a cero para usuario y sesión histórica", () => {
  assert.equal(normalizarVersionCredenciales({ _id: "u" }), 0);
  assert.equal(normalizarVersionCredenciales({ _id: "s" }), 0);
  assert.equal(normalizarVersionCredenciales(undefined), null);
});

test("HU08-U02 acepta versiones enteras seguras no negativas sin coerción", () => {
  for (const version of [0, 1, 42, Number.MAX_SAFE_INTEGER]) {
    assert.equal(normalizarVersionCredenciales({ versionCredenciales: version }), version);
  }
});

test("HU08-U03 presencia de versión inválida falla cerrada", () => {
  for (const version of [null, "0", "1", -1, 0.5, Number.NaN, Number.POSITIVE_INFINITY, true, {}, []]) {
    assert.equal(normalizarVersionCredenciales({ versionCredenciales: version }), null);
  }
});

test("HU08-U04 máximo seguro no se envuelve ni se reinicia al intentar incrementar", () => {
  const version = normalizarVersionCredenciales({ versionCredenciales: Number.MAX_SAFE_INTEGER });
  assert.equal(version, Number.MAX_SAFE_INTEGER);
  assert.equal(Number.isSafeInteger(version + 1), false);
  assert.equal(normalizarVersionCredenciales({ versionCredenciales: version + 1 }), null);
});

test("HU08-U05 regla HU03 cuenta puntos Unicode, respeta espacios y rechaza sustituto aislado", () => {
  for (const [value, accepted] of [
    ["Aa1!" + "x".repeat(7), false],
    ["Aa1!" + "x".repeat(8), true],
    ["Aa1!" + "x".repeat(124), true],
    ["Aa1!" + "x".repeat(125), false],
    [" Á1!" + "x".repeat(8) + " ", true],
    ["Aa1!" + "😀".repeat(8), true],
    ["Aa1!" + "x".repeat(7) + "\uD800", false],
  ]) {
    assert.equal(Boolean(validacion(value).errores.contrasena), !accepted);
  }
});

test("HU08-U06 exige mayúscula, minúscula y número o símbolo según reglas de registro", () => {
  for (const [value, accepted] of [
    ["lowercase12345", false],
    ["UPPERCASE12345", false],
    ["Aaabcdefghijk", false],
    ["Aaabcdefghij1", true],
    ["Aaabcdefghij!", true],
  ]) {
    assert.equal(Boolean(validacion(value).errores.contrasena), !accepted);
  }
});

test("HU08-U07 contrato de contraseña no convierte tipos a texto", () => {
  for (const value of [undefined, null, 123, {}, [], true]) {
    assert.ok(validacion(value).errores.contrasena);
  }
});

test("HU08-U08 clasificación distingue password incorrecta de error interno", async () => {
  const hash = await crearHashContrasena(pw);
  assert.equal(await verificarContrasena("incorrecta-ficticia", hash), false);
  const limitador = crearLimitadorReautenticacion();
  const usuario = randomUUID();
  for (let intento = 0; intento < 5; intento += 1) {
    const reserva = limitador.reservar(usuario);
    assert.equal(reserva.permitido, true);
    try {
      await assert.rejects(() => reserva.ejecutar(async () => { throw new Error("error interno"); }), /error interno/);
    } finally {
      reserva.finalizar(undefined);
    }
  }
  const siguiente = limitador.reservar(usuario);
  assert.equal(siguiente.permitido, true);
  siguiente.finalizar();
});

test("HU08-U09 limitador comparte cinco fallos por usuario y ventana de quince minutos", (context) => {
  const limitador = crearLimitadorReautenticacion();
  const usuario = randomUUID();
  let ahora = Date.now();
  context.mock.method(Date, "now", () => ahora);

  for (let intento = 0; intento < 5; intento += 1) {
    const reserva = limitador.reservar(usuario);
    assert.equal(reserva.permitido, true);
    reserva.finalizar(false);
  }
  assert.equal(limitador.reservar(usuario).permitido, false);
  const otraCuenta = limitador.reservar(randomUUID());
  assert.equal(otraCuenta.permitido, true);
  otraCuenta.finalizar();
  ahora += 15 * 60 * 1000;
  const recuperada = limitador.reservar(usuario);
  assert.equal(recuperada.permitido, true);
  recuperada.finalizar();
});

test("HU08-U10 reserva scrypt incluye verificación y derivación del nuevo hash y libera ante error", async () => {
  const limitador = crearLimitadorReautenticacion();
  const original = await crearHashContrasena(pw);
  const reserva = limitador.reservar(randomUUID());
  assert.equal(reserva.permitido, true);
  const resultado = await reserva.ejecutar(async () => {
    assert.equal(await verificarContrasena(pw, original), true);
    return crearHashContrasena("Nueva-Prueba-Ficticia-18!");
  });
  assert.equal(await verificarContrasena("Nueva-Prueba-Ficticia-18!", resultado), true);
  reserva.finalizar(true);

  const rota = limitador.reservar(randomUUID());
  await assert.rejects(() => rota.ejecutar(async () => { throw new Error("fallo controlado"); }), /fallo controlado/);
  rota.finalizar(undefined);
  const disponible = limitador.reservar(randomUUID());
  assert.equal(disponible.permitido, true);
  disponible.finalizar();
});

test("HU08-U11 cupo scrypt admite dos activas y seis pendientes y satura la siguiente", async () => {
  const limitador = crearLimitadorReautenticacion();
  const compuerta = defer();
  const iniciadas = [];
  const reservas = [];
  const trabajos = [];
  for (let indice = 0; indice < 8; indice += 1) {
    const reserva = limitador.reservar(randomUUID());
    reservas.push(reserva);
    trabajos.push(reserva.ejecutar(async () => {
      iniciadas.push(indice);
      await compuerta.promise;
    }));
  }
  try {
    await Promise.resolve();
    assert.deepEqual(iniciadas, [0, 1]);
    const saturada = limitador.reservar(randomUUID());
    reservas.push(saturada);
    await assert.rejects(() => saturada.ejecutar(() => assert.fail("operación saturada ejecutada")), SaturacionScryptError);
  } finally {
    compuerta.resolve();
    await Promise.allSettled(trabajos);
    reservas.forEach((reserva) => reserva.finalizar());
  }
  assert.deepEqual(iniciadas, [0, 1, 2, 3, 4, 5, 6, 7]);
});

test("HU08-U12 ruta rechaza nueva igual a actual sin mutar ni consumir intentos", async () => {
  const usuarioId = randomUUID();
  const sesionId = randomUUID();
  const tokenCookie = await firmarJwtDePrueba({ sub: usuarioId });
  const tokenCsrf = randomBytes(32).toString("base64url");
  const stored = {
    nombre: "Usuario ficticio",
    correo: "u12@example.test",
    hashContrasena: await crearHashContrasena(pw),
    versionCredenciales: 0,
  };
  let actualizaciones = 0;
  const usuarios = {
    buscarPerfilParaActualizarPorId: async () => ({ ...stored }),
    buscarIdentidadPorId: async () => ({ _id: usuarioId, rol: "USER", versionCredenciales: stored.versionCredenciales }),
    buscarPerfilPorId: async () => ({ nombre: stored.nombre, correo: stored.correo }),
    actualizarContrasenaCondicionalmente: async (datos) => {
      actualizaciones += 1;
      stored.hashContrasena = datos.hashContrasenaNueva;
      stored.versionCredenciales = datos.versionCredencialesNueva;
      return true;
    },
  };
  const sesiones = {
    buscarSesionVigente: async ({ hashToken }) => hashToken === hashJwtDePrueba(tokenCookie)
      ? { _id: sesionId, idUsuario: usuarioId, versionCredenciales: stored.versionCredenciales }
      : null,
    buscarTokenCsrfVigente: async (id) => id === sesionId ? tokenCsrf : null,
    obtenerOCrearTokenCsrf: async (id) => id === sesionId ? tokenCsrf : null,
    crearSesion: async () => {},
    eliminarSesionPorHashToken: async () => ({ deletedCount: 1 }),
  };
  const server = createServer(crearApp({
    crearUsuario: async () => {},
    autenticacion: {
      configuracion: {
        origen: "http://127.0.0.1:5173",
        nombreCookie: "bmvision_sesion",
        cookieSegura: false,
        desarrolloLocal: true,
        duracionMs: 60_000,
        ...configuracionJwtDePrueba(),
      },
      usuarios,
      sesiones,
    },
  }));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const url = `http://127.0.0.1:${server.address().port}/api/v1/perfil/contrasena`;
  const snapshot = { hashContrasena: stored.hashContrasena, versionCredenciales: stored.versionCredenciales };
  try {
    for (let intento = 0; intento < 5; intento += 1) {
      const response = await fetch(url, {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          Origin: "http://127.0.0.1:5173",
          Cookie: `bmvision_sesion=${tokenCookie}`,
          "X-CSRF-Token": tokenCsrf,
        },
        body: JSON.stringify({ contrasenaActual: pw, nuevaContrasena: pw }),
        signal: AbortSignal.timeout(10_000),
      });
      assert.equal(response.status, 400);
      assert.equal(response.headers.get("cache-control"), "no-store");
      const body = await response.json();
      assert.equal(body.codigo, "NUEVA_CONTRASENA_IGUAL");
      assert.equal(stored.hashContrasena === snapshot.hashContrasena, true);
      assert.equal(stored.versionCredenciales, snapshot.versionCredenciales);
    }

    const response = await fetch(url, {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        Origin: "http://127.0.0.1:5173",
        Cookie: `bmvision_sesion=${tokenCookie}`,
        "X-CSRF-Token": tokenCsrf,
      },
      body: JSON.stringify({ contrasenaActual: pw, nuevaContrasena: "Nueva-Ficticia-18!" }),
      signal: AbortSignal.timeout(10_000),
    });
    assert.equal(response.status, 204, "los rechazos de reutilización no consumen el limitador");
    assert.equal(actualizaciones, 1);
    assert.equal(stored.versionCredenciales, 1);
    assert.equal(await verificarContrasena("Nueva-Ficticia-18!", stored.hashContrasena), true);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

test("HU08-U13 derivaciones usan sal aleatoria y no persisten el valor plano en el hash", async () => {
  const a = await crearHashContrasena(pw);
  const b = await crearHashContrasena(pw);
  assert.equal(a !== b, true);
  assert.equal(a.includes(pw), false);
  assert.equal(b.includes(pw), false);
  assert.equal(await verificarContrasena(pw, a), true);
  assert.equal(await verificarContrasena(pw, b), true);
});

test("HU08-U14 abortar reserva pendiente la retira y no penaliza la cuenta", async () => {
  const limitador = crearLimitadorReautenticacion();
  const compuerta = defer();
  const usuario = randomUUID();
  const activas = [];
  const trabajos = [];
  for (let indice = 0; indice < 2; indice += 1) {
    const reserva = limitador.reservar(randomUUID());
    activas.push(reserva);
    trabajos.push(reserva.ejecutar(() => compuerta.promise));
  }
  try {
    const reservaCancelada = limitador.reservar(usuario);
    const abortador = new AbortController();
    const pendiente = reservaCancelada.ejecutar(() => assert.fail("callback cancelado ejecutado"), abortador.signal);
    abortador.abort();
    await assert.rejects(pendiente, SolicitudReautenticacionCanceladaError);
    reservaCancelada.finalizar(undefined);
    const siguiente = limitador.reservar(usuario);
    assert.equal(siguiente.permitido, true);
    siguiente.finalizar();
  } finally {
    compuerta.resolve();
    await Promise.allSettled(trabajos);
    activas.forEach((reserva) => reserva.finalizar());
  }
});
