import assert from "node:assert/strict";
import { jwtVerify } from "jose";
import { entornoJwtDePrueba } from "./jwt-fixture.mjs";
import { createHash, scryptSync } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { test } from "node:test";
import { esCorreoValido, normalizarCorreo } from "../../shared/validacion-registro.mjs";
import { crearApp } from "../src/app.js";
import {
  ErrorConfiguracionAutenticacion,
  leerConfiguracionAutenticacion,
} from "../src/configuracion-autenticacion.js";
import { verificarContrasena } from "../src/contrasena.js";
import { conectarSesiones } from "../src/persistencia/sesiones.js";

const origenLocal = "http://127.0.0.1:5173";
const origenSeguro = "https://cuentas.example.test";
const entornoLocal = {
  ...entornoJwtDePrueba,
  NODE_ENV: "test",
  AUTH_ORIGEN: origenLocal,
  AUTH_PERMITIR_HTTP_LOCAL: "true",
};
const entornoSeguro = { ...entornoJwtDePrueba, NODE_ENV: "production", AUTH_ORIGEN: origenSeguro };

// Vector con sal de prueba fija, calculado sin recurrir al generador de altas.
const contrasena = " breve ";
const sal = Buffer.from("0123456789abcdef", "hex");
const salHistorica = Buffer.concat([sal, sal]);
const derivada = scryptSync(contrasena, salHistorica, 64, {
  N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024,
});
const hashHistorico = [
  "scrypt", "1", "32768", "8", "3", salHistorica.toString("base64url"), derivada.toString("base64url"),
].join("$");

test("A-U01 normaliza el correo sin convertir tipos ajenos y valida límites de formato", () => {
  assert.equal(normalizarCorreo(" \t CUENTA+PRUEBA@EXAMPLE.TEST \u00a0"), "cuenta+prueba@example.test");
  for (const dato of [undefined, null, 123, ["cuenta@example.test"], {}]) {
    assert.equal(normalizarCorreo(dato), "");
  }
  assert.equal(esCorreoValido("cuenta+prueba@sub.example.test"), true);
  assert.equal(esCorreoValido("cuenta..prueba@example.test"), false);
  assert.equal(esCorreoValido("cuenta@-example.test"), false);
  assert.equal(esCorreoValido("cuenta@localhost"), false);
  assert.equal(esCorreoValido(""), false);
  const correoMaximo = "a".repeat(64) + "@" + ["b".repeat(63), "c".repeat(63), "d".repeat(61)].join(".");
  assert.equal(correoMaximo.length, 254);
  assert.equal(esCorreoValido(correoMaximo), true);
  assert.equal(esCorreoValido(correoMaximo + "d"), false);
});

test("A-U02 verifica scrypt v1 histórico sin cambiar espacios ni imponer composición", async () => {
  assert.equal(await verificarContrasena(contrasena, hashHistorico), true);
  for (const candidata of [contrasena.trim(), " breve", "breve ", " otra "]) {
    assert.equal(await verificarContrasena(candidata, hashHistorico), false);
  }
});

test("A-U03 rechaza credenciales ausentes y hashes malformados como no coincidentes", async () => {
  const [algoritmo, version, n, r, p, salCodificada, claveCodificada] = hashHistorico.split("$");
  const casos = [
    null,
    {},
    "otra$1$32768$8$3$" + salCodificada + "$" + claveCodificada,
    [algoritmo, "2", n, r, p, salCodificada, claveCodificada].join("$"),
    [algoritmo, version, "16384", r, p, salCodificada, claveCodificada].join("$"),
    [algoritmo, version, n, r, p, salCodificada.slice(1), claveCodificada].join("$"),
    [algoritmo, version, n, r, p, salCodificada, claveCodificada.slice(1)].join("$"),
    hashHistorico + "$extra",
  ];
  for (const hash of casos) {
    assert.equal(await verificarContrasena(contrasena, hash), false);
  }
});

test("A-U04 exige origen y admite solo un origen HTTP o HTTPS canónico", () => {
  for (const AUTH_ORIGEN of [undefined, "", "   ", "no-es-una-url", "ftp://example.test",
    origenSeguro + "/", origenSeguro + "?a=1", origenSeguro + "/ruta", "https://cuenta@example.test"]) {
    assert.throws(
      () => leerConfiguracionAutenticacion({ ...entornoJwtDePrueba, AUTH_ORIGEN }, "127.0.0.1"),
      ErrorConfiguracionAutenticacion,
    );
  }
  assert.equal(
    leerConfiguracionAutenticacion({ ...entornoJwtDePrueba, AUTH_ORIGEN: " " + origenSeguro + " " }, "127.0.0.1").origen,
    origenSeguro,
  );
});

test("A-U05 HTTP solo se habilita expresamente en loopback fuera de producción", () => {
  const casosRechazados = [
    [{ NODE_ENV: "test", AUTH_ORIGEN: origenLocal }, "127.0.0.1"],
    [{ ...entornoLocal, AUTH_PERMITIR_HTTP_LOCAL: "false" }, "127.0.0.1"],
    [{ ...entornoLocal, NODE_ENV: "production" }, "127.0.0.1"],
    [{ ...entornoLocal, AUTH_ORIGEN: "http://cuentas.example.test" }, "127.0.0.1"],
    [entornoLocal, "0.0.0.0"],
  ];
  for (const [entorno, host] of casosRechazados) {
    assert.throws(() => leerConfiguracionAutenticacion(entorno, host), /HTTPS/);
  }
  for (const [origen, host] of [
    [origenLocal, "127.0.0.1"],
    ["http://localhost:5173", "localhost"],
    ["http://[::1]:5173", "::1"],
  ]) {
    const config = leerConfiguracionAutenticacion({ ...entornoJwtDePrueba, ...entornoLocal, AUTH_ORIGEN: origen }, host);
    assert.equal(config.cookieSegura, false);
    assert.equal(config.nombreCookie, "bmvision_sesion");
  }
});

test("A-U06 HTTPS activa el nombre protegido y Secure incluso con la opción local presente", () => {
  const config = leerConfiguracionAutenticacion({ ...entornoJwtDePrueba,
    ...entornoSeguro, AUTH_PERMITIR_HTTP_LOCAL: "true",
  }, "127.0.0.1");
  assert.equal(config.origen, origenSeguro);
  assert.equal(config.cookieSegura, true);
  assert.equal(config.nombreCookie, "__Host-bmvision_sesion");
});

test("A-U07 usa ocho horas por defecto y valida la duración configurable en segundos", () => {
  const config = (duracion) => leerConfiguracionAutenticacion({ ...entornoJwtDePrueba,
    ...entornoSeguro, AUTH_DURACION_SEGUNDOS: duracion,
  }, "127.0.0.1");
  assert.equal(config(undefined).duracionMs, 8 * 60 * 60 * 1000);
  assert.equal(config("1").duracionMs, 1000);
  assert.equal(config("90").duracionMs, 90_000);
  for (const invalida of ["", "0", "-1", "1.5", "1e3", " 15 ", "9007199254740991", "9007199254740993"]) {
    assert.throws(() => config(invalida), /AUTH_DURACION_SEGUNDOS/);
  }
});

test("A-U08 la consulta de sesión exige expiración estrictamente posterior al instante de consulta", async () => {
  const ahora = new Date("2026-01-15T10:00:00Z");
  const hashToken = createHash("sha256").update("referencia-sintetica").digest("hex");
  const collection = {
    createIndexes: async () => {},
    findOne(filtro, opciones) {
      assert.deepEqual(filtro, { hashToken, fechaExpiracion: { $gt: ahora } });
      assert.deepEqual(opciones.projection, { _id: 1, idUsuario: 1, versionCredenciales: 1 });
      return null;
    },
  };
  const sesiones = await conectarSesiones({
    collection(nombre) {
      assert.equal(nombre, "sesiones");
      return collection;
    },
  });
  assert.equal(await sesiones.buscarSesionVigente({ hashToken, ahora }), null);
});

async function abrirAppAislada(t) {
  const guardadas = [];
  const id = "usuario-ficticio";
  const correo = "cuenta@example.test";
  const servidor = createServer(crearApp({
    crearUsuario: () => assert.fail("El login no debe crear usuarios"),
    autenticacion: {
      configuracion: leerConfiguracionAutenticacion(entornoLocal, "127.0.0.1"),
      usuarios: {
        buscarUsuarioPorCorreo: async (direccion) => direccion === correo
          ? { _id: id, rol: "USER", hashContrasena: hashHistorico, versionCredenciales: 0 }
          : null,
        buscarPerfilParaActualizarPorId: async (identificador) => identificador === id
          ? { _id: id, rol: "USER", hashContrasena: hashHistorico, versionCredenciales: 0 }
          : null,
      },
      sesiones: { crearSesion: async (sesion) => guardadas.push(sesion) },
    },
  }));
  servidor.listen(0, "127.0.0.1");
  await once(servidor, "listening");
  t.after(() => new Promise((resolver, rechazar) => {
    servidor.close((error) => error ? rechazar(error) : resolver());
  }));
  const url = "http://127.0.0.1:" + servidor.address().port + "/api/v1/auth/login";
  return {
    correo,
    guardadas,
    async login(datos, cabeceras = { Origin: origenLocal }) {
      return fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...cabeceras },
        body: JSON.stringify(datos),
        signal: AbortSignal.timeout(5000),
      });
    },
  };
}

test("A-U09 el controlador rechaza campos obligatorios ausentes, inválidos o de tipos incorrectos", async (t) => {
  const app = await abrirAppAislada(t);
  const casos = [
    {},
    { correo: app.correo },
    { contrasena },
    { correo: " ", contrasena },
    { correo: "sin-dominio", contrasena },
    { correo: [app.correo], contrasena },
    { correo: app.correo, contrasena: "" },
    { correo: app.correo, contrasena: 123 },
    { correo: app.correo, contrasena: "aislada\uD800" },
  ];
  for (const datos of casos) {
    const respuesta = await app.login(datos);
    assert.equal(respuesta.status, 400);
    assert.equal(respuesta.headers.get("cache-control"), "no-store");
    assert.deepEqual(Object.keys(await respuesta.json()), ["mensaje"]);
  }
  assert.equal(app.guardadas.length, 0);
});

test("A-U10 el controlador exige Origin autorizado incluso con credenciales correctas", async (t) => {
  const app = await abrirAppAislada(t);
  for (const cabeceras of [{}, { Origin: "null" }, { Origin: "https://otro.example.test" },
    { Origin: origenLocal, "Sec-Fetch-Site": "cross-site" },
    { Origin: origenLocal, "Sec-Fetch-Site": "same-site" }]) {
    const respuesta = await app.login({ correo: app.correo, contrasena }, cabeceras);
    assert.equal(respuesta.status, 400);
    assert.equal(respuesta.headers.get("set-cookie"), null);
    assert.deepEqual(Object.keys(await respuesta.json()), ["mensaje"]);
  }
  assert.equal(app.guardadas.length, 0);
});

test("A-U11 el controlador emite un JWT mínimo y entrega únicamente su SHA-256 al repositorio", async (t) => {
  const app = await abrirAppAislada(t);
  const inicio = Date.now();
  const respuesta = await app.login({ correo: "  " + app.correo.toUpperCase() + "  ", contrasena });
  assert.equal(respuesta.status, 200);
  assert.deepEqual(await respuesta.json(), { usuario: { id: "usuario-ficticio", rol: "USER" } });
  const cookie = respuesta.headers.get("set-cookie") ?? "";
  const coincidencia = /^bmvision_sesion=([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+);/.exec(cookie);
  assert.ok(coincidencia, "Una única cookie debe contener el JWT de sesión");
  const token = coincidencia[1];
  const { payload, protectedHeader } = await jwtVerify(token, Buffer.from(entornoJwtDePrueba.AUTH_JWT_SECRET, "base64url"), {
    algorithms: ["HS256"], issuer: entornoJwtDePrueba.AUTH_JWT_ISSUER, audience: entornoJwtDePrueba.AUTH_JWT_AUDIENCE,
  });
  assert.equal(protectedHeader.alg, "HS256");
  assert.deepEqual(Object.keys(payload).sort(), ["aud", "exp", "iat", "iss", "jti", "sub"]);
  assert.equal(payload.sub, "usuario-ficticio");
  assert.match(payload.jti, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(app.guardadas.length, 1);
  const [sesion] = app.guardadas;
  assert.deepEqual(Object.keys(sesion).sort(), ["fechaCreacion", "fechaExpiracion", "hashToken", "idUsuario", "versionCredenciales"]);
  assert.equal(sesion.idUsuario, "usuario-ficticio");
  assert.equal(sesion.versionCredenciales, 0);
  assert.equal(sesion.hashToken, createHash("sha256").update(token).digest("hex"));
  assert.ok(sesion.fechaCreacion.getTime() >= inicio);
  assert.equal(sesion.fechaExpiracion - sesion.fechaCreacion, 28_800_000);
});

test("JWT-U01 exige una clave canónica de al menos 256 bits y emisor y audiencia", () => {
  for (const AUTH_JWT_SECRET of [undefined, "", "no-es-base64url!", Buffer.alloc(31, 0x42).toString("base64url")]) {
    assert.throws(() => leerConfiguracionAutenticacion({ ...entornoLocal, AUTH_JWT_SECRET }, "127.0.0.1"),
      /AUTH_JWT_SECRET/);
  }
  for (const cambios of [
    { AUTH_JWT_ISSUER: "" },
    { AUTH_JWT_AUDIENCE: "" },
    { AUTH_JWT_ISSUER: "   " },
    { AUTH_JWT_AUDIENCE: "   " },
  ]) {
    assert.throws(() => leerConfiguracionAutenticacion({ ...entornoLocal, ...cambios }, "127.0.0.1"),
      /AUTH_JWT_ISSUER y AUTH_JWT_AUDIENCE/);
  }
  const config = leerConfiguracionAutenticacion(entornoLocal, "127.0.0.1");
  assert.equal(config.claveFirma.length, 32);
  assert.equal(config.emisor, entornoJwtDePrueba.AUTH_JWT_ISSUER);
  assert.equal(config.audiencia, entornoJwtDePrueba.AUTH_JWT_AUDIENCE);
});
