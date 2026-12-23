import assert from "node:assert/strict";
import { entornoJwtDePrueba, firmarJwtDePrueba, hashJwtDePrueba } from "./jwt-fixture.mjs";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { test } from "node:test";
import { ObjectId } from "mongodb";
import { crearApp } from "../src/app.js";
import { leerConfiguracionAutenticacion } from "../src/configuracion-autenticacion.js";

const host = "127.0.0.1";
const origen = `http://${host}:5173`;
const nombreCookie = "bmvision_sesion";
const idUsuario = new ObjectId();
const token = await firmarJwtDePrueba({ sub: idUsuario.toHexString() });
const cookie = `${nombreCookie}=${token}`;
const hashToken = hashJwtDePrueba(token);
const datosSensibles = [token, hashToken, idUsuario.toHexString(), "hash-ficticio-no-debe-salir"];

function afirmarErrorSinFiltraciones(texto) {
  for (const dato of datosSensibles) assert.ok(!texto.includes(dato));
  assert.ok(!texto.includes("Error:"));
  assert.ok(!texto.includes("at "));
}

async function abrirApp(t, {
  origenAutenticacion = origen,
  buscarSesionVigente = async ({ hashToken: recibido }) => recibido === hashToken ? { idUsuario } : null,
  buscarIdentidadPorId = async (id) => id.equals(idUsuario) ? { _id: idUsuario, rol: "USER" } : null,
  buscarPerfilPorId = async (id) => id.equals(idUsuario) ? { nombre: "Cuenta ficticia HU-06", correo: "hu06@example.test" } : null,
} = {}) {
  const usuarios = { buscarIdentidadPorId, buscarPerfilPorId };
  const sesiones = { buscarSesionVigente };
  const configuracion = leerConfiguracionAutenticacion({ ...entornoJwtDePrueba,
    NODE_ENV: "test",
    AUTH_ORIGEN: origenAutenticacion,
    AUTH_PERMITIR_HTTP_LOCAL: "true",
    AUTH_DURACION_SEGUNDOS: "60",
  }, host);
  const servidor = createServer(crearApp({ crearUsuario: async () => {}, autenticacion: { configuracion, usuarios, sesiones } }));
  servidor.listen(0, host);
  await once(servidor, "listening");
  t.after(() => new Promise((resolver, rechazar) => {
    servidor.close((error) => error ? rechazar(error) : resolver());
    servidor.closeAllConnections();
  }));

  async function consultar({ cabeceras = {}, query = "" } = {}) {
    return fetch(`http://${host}:${servidor.address().port}/api/v1/perfil${query}`, {
      headers: { Cookie: cookie, ...cabeceras },
      signal: AbortSignal.timeout(3000),
    });
  }

  return { consultar, usuarios, sesiones };
}

async function afirmar401(respuesta) {
  assert.equal(respuesta.status, 401);
  assert.equal(respuesta.headers.get("cache-control"), "no-store");
  const texto = await respuesta.text();
  const cuerpo = JSON.parse(texto);
  assert.deepEqual(Object.keys(cuerpo), ["mensaje"]);
  afirmarErrorSinFiltraciones(texto);
}

test("HU06-U01 token válido consulta solo el perfil enlazado a la sesión", async (t) => {
  let argumentosSesion;
  let idConsultado;
  const app = await abrirApp(t, {
    buscarSesionVigente: async (argumentos) => {
      argumentosSesion = argumentos;
      return { idUsuario };
    },
    buscarPerfilPorId: async (id) => {
      idConsultado = id;
      return { nombre: "Nombre vigente", correo: "vigente@example.test" };
    },
  });

  const respuesta = await app.consultar();
  assert.equal(respuesta.status, 200);
  assert.equal(respuesta.headers.get("cache-control"), "no-store");
  assert.deepEqual(await respuesta.json(), { nombre: "Nombre vigente", correo: "vigente@example.test" });
  assert.equal(idConsultado, idUsuario);
  assert.equal(argumentosSesion.hashToken, hashToken);
  assert.ok(argumentosSesion.ahora instanceof Date);
});

test("HU06-U02 cookie ausente, malformada o con token no reconocido devuelve 401", async (t) => {
  const app = await abrirApp(t);
  for (const cookiePrueba of [undefined, "bmvision_sesion=mal", `bmvision_sesion=${randomBytes(32).toString("base64url")}`]) {
    const cabeceras = cookiePrueba ? { Cookie: cookiePrueba } : { Cookie: "" };
    await afirmar401(await app.consultar({ cabeceras }));
  }
});

test("HU06-U03 una sesión inexistente o caducada y una cuenta asociada ausente no consultan el perfil", async (t) => {
  let consultasPerfil = 0;
  const app = await abrirApp(t, {
    buscarSesionVigente: async () => null,
    buscarPerfilPorId: async () => { consultasPerfil += 1; return null; },
  });
  await afirmar401(await app.consultar());
  assert.equal(consultasPerfil, 0);

  const appCuentaAusente = await abrirApp(t, {
    buscarIdentidadPorId: async () => null,
    buscarPerfilPorId: async () => { consultasPerfil += 1; return null; },
  });
  await afirmar401(await appCuentaAusente.consultar());
  assert.equal(consultasPerfil, 0);
});

test("HU06-U04 no confía en un identificador de otra cuenta enviado en la query", async (t) => {
  let idConsultado;
  const app = await abrirApp(t, {
    buscarPerfilPorId: async (id) => {
      idConsultado = id;
      return { nombre: "Titular", correo: "titular@example.test" };
    },
  });
  const idAjeno = new ObjectId().toHexString();
  const respuesta = await app.consultar({ query: `?idUsuario=${idAjeno}&id=${idAjeno}` });
  assert.equal(respuesta.status, 200);
  assert.deepEqual(await respuesta.json(), { nombre: "Titular", correo: "titular@example.test" });
  assert.equal(idConsultado, idUsuario);
});

test("HU06-U05 rechaza Origin y Sec-Fetch-Site no autorizados sin datos privados", async (t) => {
  const app = await abrirApp(t);
  for (const cabeceras of [
    { Origin: "https://otro.example.test" },
    { "Sec-Fetch-Site": "cross-site" },
    { "Sec-Fetch-Site": "same-site" },
  ]) await afirmar401(await app.consultar({ cabeceras }));
});

test("HU06-U05b una configuración HTTPS rechaza HTTP aunque la cookie sea segura", async (t) => {
  let consultasSesion = 0;
  const app = await abrirApp(t, {
    origenAutenticacion: `https://${host}:5173`,
    buscarSesionVigente: async () => { consultasSesion += 1; return { idUsuario }; },
  });
  const respuesta = await app.consultar({
    cabeceras: { Cookie: `__Host-bmvision_sesion=${token}` },
  });
  await afirmar401(respuesta);
  assert.equal(consultasSesion, 0);
});

test("HU06-U06 los errores de persistencia devuelven 500 genérico y no filtran detalles", async (t) => {
  const marcadorInterno = "marcador-error-persistencia-secreto";
  const app = await abrirApp(t, {
    buscarPerfilPorId: async () => { throw new Error(marcadorInterno); },
  });
  const respuesta = await app.consultar();
  assert.equal(respuesta.status, 500);
  assert.equal(respuesta.headers.get("cache-control"), "no-store");
  const texto = await respuesta.text();
  assert.deepEqual(Object.keys(JSON.parse(texto)), ["mensaje"]);
  assert.ok(!texto.includes(marcadorInterno));
  afirmarErrorSinFiltraciones(texto);
});

test("HU06-U07 errores durante la consulta de sesión conservan el 500 genérico de perfil", async (t) => {
  const app = await abrirApp(t, {
    buscarSesionVigente: async () => { throw new Error("error interno sensible"); },
  });
  const respuesta = await app.consultar();
  assert.equal(respuesta.status, 500);
  assert.equal(respuesta.headers.get("cache-control"), "no-store");
  const texto = await respuesta.text();
  assert.deepEqual(Object.keys(JSON.parse(texto)), ["mensaje"]);
  assert.ok(!texto.includes("error interno sensible"));
});
