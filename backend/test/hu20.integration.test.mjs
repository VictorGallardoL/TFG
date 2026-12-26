import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { after, before, test } from "node:test";
import { MongoClient } from "mongodb";
import { crearApp } from "../src/app.js";
import { leerConfiguracionAutenticacion } from "../src/configuracion-autenticacion.js";
import { crearHashContrasena } from "../src/contrasena.js";
import { conectarUsuarios } from "../src/persistencia/usuarios.js";

const host = "127.0.0.1";
const origenLocal = `http://${host}:5173`;
const origenProduccion = "https://hu20.example.test";
const idEjecucion = randomUUID().replaceAll("-", "");
const nombreBase = "bmvision_hu20_test_api_" + idEjecucion;
const uri = `mongodb://${host}:27017/?serverSelectionTimeoutMS=5000`;
const claveFixture = randomBytes(32).toString("base64url");
const contrasenaFixture = "CuentaFicticiaHU20!2026";
const secretos = new Set([claveFixture, contrasenaFixture]);
const cliente = new MongoClient(uri, { connectTimeoutMS: 5000, socketTimeoutMS: 10000 });
const base = cliente.db(nombreBase);
const coleccionUsuarios = base.collection("usuarios");
const servidores = [];

let repo;
let configuracionLocal;
let configuracionProduccion;
let urlLocal;
let urlProduccion;
let admin;
let user;
let degradable;
let authAdminLocal;
let authAdminProduccion;
let authUser;
let authDegradable;
let controlCarrera = null;

function argumentosConfiguracion({ produccion = false } = {}) {
  return leerConfiguracionAutenticacion({
    NODE_ENV: produccion ? "production" : "test",
    AUTH_ORIGEN: produccion ? origenProduccion : origenLocal,
    AUTH_PERMITIR_HTTP_LOCAL: "true",
    AUTH_JWT_SECRET: claveFixture,
    AUTH_JWT_ISSUER: "hu20-api-" + idEjecucion,
    AUTH_JWT_AUDIENCE: "hu20-api-" + idEjecucion,
  }, host);
}

async function sembrar(nombre, correo, rol = "USER") {
  await repo.crearUsuario({ nombre, correo, hashContrasena: await crearHashContrasena(contrasenaFixture) });
  const documento = await coleccionUsuarios.findOne({ correo }, { projection: { _id: 1 } });
  assert.ok(documento);
  if (rol !== "USER") {
    const resultado = await coleccionUsuarios.updateOne({ _id: documento._id }, { $set: { rol } });
    assert.equal(resultado.modifiedCount, 1);
  }
  return { id: documento._id, nombre, correo, rol };
}

function crearAutenticacion(configuracion) {
  const usuarios = {
    ...repo,
    async buscarUsuarioPublicoPorId(idUsuario) {
      const resultado = await repo.buscarUsuarioPublicoPorId(idUsuario);
      if (controlCarrera && String(idUsuario).toLowerCase() === controlCarrera.id.toLowerCase() && !controlCarrera.usado) {
        controlCarrera.usado = true;
        controlCarrera.encontrado();
        await controlCarrera.liberar;
      }
      return resultado;
    },
  };
  return { configuracion, sesiones, usuarios };
}

let sesiones;

async function iniciarServidor(configuracion) {
  const app = crearApp({ autenticacion: crearAutenticacion(configuracion) });
  const servidor = createServer((peticion, respuesta) => app(peticion, respuesta));
  servidores.push(servidor);
  servidor.listen(0, host);
  await once(servidor, "listening");
  const direccion = servidor.address();
  assert.ok(direccion && typeof direccion === "object");
  assert.equal(direccion.address, host);
  return `http://${host}:${direccion.port}`;
}

function cabecerasBase(configuracion, auth, extras = {}) {
  return {
    Origin: configuracion.origen,
    ...(configuracion.cookieSegura ? { "X-Forwarded-Proto": "https" } : {}),
    ...(auth?.cookie ? { Cookie: auth.cookie } : {}),
    ...(auth?.csrf ? { "X-CSRF-Token": auth.csrf } : {}),
    ...extras,
  };
}

async function llamar(baseUrl, ruta, opciones = {}) {
  return fetch(baseUrl + ruta, {
    redirect: "error",
    signal: AbortSignal.timeout(10000),
    ...opciones,
  });
}

async function iniciarSesion(baseUrl, configuracion, cuenta) {
  const respuesta = await llamar(baseUrl, "/api/v1/auth/login", {
    method: "POST",
    headers: cabecerasBase(configuracion, null, { "Content-Type": "application/json" }),
    body: JSON.stringify({ correo: cuenta.correo, contrasena: contrasenaFixture }),
  });
  assert.equal(respuesta.status, 200);
  assert.equal(respuesta.headers.get("cache-control"), "no-store");
  const cuerpo = await respuesta.json();
  assert.deepEqual(cuerpo, { usuario: { id: cuenta.id.toString(), rol: cuenta.rol } });
  const cookie = respuesta.headers.get("set-cookie")?.split(";", 1)[0];
  assert.ok(cookie?.startsWith(configuracion.nombreCookie + "="));
  secretos.add(cookie);

  const respuestaCsrf = await llamar(baseUrl, "/api/v1/auth/csrf", {
    headers: cabecerasBase(configuracion, { cookie }),
  });
  assert.equal(respuestaCsrf.status, 200);
  assert.equal(respuestaCsrf.headers.get("cache-control"), "no-store");
  const datosCsrf = await respuestaCsrf.json();
  assert.deepEqual(Object.keys(datosCsrf), ["token"]);
  assert.equal(typeof datosCsrf.token, "string");
  secretos.add(datosCsrf.token);
  return { cookie, csrf: datosCsrf.token };
}

async function modificar({
  baseUrl = urlLocal,
  configuracion = configuracionLocal,
  auth = authAdminLocal,
  idUsuario,
  datos,
  query = "",
  origin = configuracion.origen,
  csrf = auth?.csrf,
  cabeceras = {},
  cuerpo,
}) {
  const headers = {
    ...cabecerasBase(configuracion, auth, { Origin: origin, ...cabeceras }),
    "Content-Type": "application/json",
  };
  if (csrf === null) delete headers["X-CSRF-Token"];
  else if (csrf !== undefined) headers["X-CSRF-Token"] = csrf;
  return llamar(baseUrl, `/api/v1/usuarios/${idUsuario}${query}`, {
    method: "PUT",
    headers,
    body: cuerpo ?? JSON.stringify(datos),
  });
}

async function jsonSeguro(respuesta, estado) {
  assert.equal(respuesta.status, estado, "Estado HTTP distinto del contrato");
  assert.equal(respuesta.headers.get("cache-control"), "no-store");
  assert.ok(respuesta.headers.get("content-type")?.includes("application/json"));
  const cuerpo = await respuesta.json();
  const texto = JSON.stringify(cuerpo);
  for (const secreto of secretos) assert.ok(!texto.includes(secreto), "Respuesta con secreto del fixture");
  for (const campo of ["hashContrasena", "contrasena", "token", "tokenCsrf", "hashToken", "versionCredenciales", "claveFirma", "correoPendiente"]) {
    assert.ok(!texto.includes('"' + campo + '"'), `Respuesta expone ${campo}`);
  }
  return cuerpo;
}

async function documentoUsuario(id) {
  return coleccionUsuarios.findOne({ _id: id });
}

before(async () => {
  await cliente.connect();
  assert.deepEqual(await base.listCollections({}, { nameOnly: true }).toArray(), []);
  repo = await conectarUsuarios({ uri, nombreBase });
  sesiones = await repo.conectarSesiones();
  configuracionLocal = argumentosConfiguracion();
  configuracionProduccion = argumentosConfiguracion({ produccion: true });
  admin = await sembrar("Administración ficticia HU-20", "admin.hu20@example.test", "ADMIN");
  user = await sembrar("Usuario ficticio HU-20", "user.hu20@example.test", "USER");
  degradable = await sembrar("Admin degradable HU-20", "degradable.hu20@example.test", "ADMIN");
  await sembrar("Correo ocupado HU-20", "ocupado.hu20@example.test", "USER");
  urlLocal = await iniciarServidor(configuracionLocal);
  urlProduccion = await iniciarServidor(configuracionProduccion);
  authAdminLocal = await iniciarSesion(urlLocal, configuracionLocal, admin);
  authAdminProduccion = await iniciarSesion(urlProduccion, configuracionProduccion, admin);
  authUser = await iniciarSesion(urlLocal, configuracionLocal, user);
  authDegradable = await iniciarSesion(urlLocal, configuracionLocal, degradable);
});

after(async () => {
  const errores = [];
  for (const servidor of servidores.reverse()) {
    try {
      if (servidor.listening) {
        await new Promise((resolver, rechazar) => {
          servidor.close((error) => error ? rechazar(error) : resolver());
          servidor.closeAllConnections();
        });
      }
    } catch (error) { errores.push(error); }
  }
  try { await repo?.cerrar(); } catch (error) { errores.push(error); }
  try { await cliente.db(nombreBase).dropDatabase(); } catch (error) { errores.push(error); }
  try { await cliente.close(); } catch (error) { errores.push(error); }
  if (errores.length) throw new AggregateError(errores, "No se pudieron cerrar los recursos aislados de HU-20");
});

test("HU20-API-01/03 nombre en producción con correo activo y cambio directo local", async () => {
  const objetivo = await sembrar("Objetivo inicial HU-20", "objetivo.hu20@example.test");
  const respuestaProduccion = await modificar({
    baseUrl: urlProduccion, configuracion: configuracionProduccion, auth: authAdminProduccion,
    idUsuario: objetivo.id, datos: { nombre: "Nombre actualizado en producción", correo: objetivo.correo },
  });
  const publico = await jsonSeguro(respuestaProduccion, 200);
  assert.deepEqual(publico, {
    id: objetivo.id.toString(), nombre: "Nombre actualizado en producción", correo: objetivo.correo, rol: "USER",
  });
  const documentoProduccion = await documentoUsuario(objetivo.id);
  assert.equal(documentoProduccion.nombre, "Nombre actualizado en producción");
  assert.equal(documentoProduccion.correo, objetivo.correo);
  assert.equal(documentoProduccion.rol, "USER");

  const correoLocal = "  NUEVO.HU20@EXAMPLE.TEST  ";
  const respuestaLocal = await modificar({
    idUsuario: objetivo.id,
    datos: { nombre: "Nombre local", correo: correoLocal },
  });
  await jsonSeguro(respuestaLocal, 200);
  const documentoLocal = await documentoUsuario(objetivo.id);
  assert.equal(documentoLocal.nombre, "Nombre local");
  assert.equal(documentoLocal.correo, "nuevo.hu20@example.test");
});

test("HU20-API-02 cambio de correo en producción devuelve 503 antes de toda escritura", async () => {
  const objetivo = await sembrar("Objetivo protegido HU-20", "protegido.hu20@example.test");
  const antes = await documentoUsuario(objetivo.id);
  const respuesta = await modificar({
    baseUrl: urlProduccion, configuracion: configuracionProduccion, auth: authAdminProduccion,
    idUsuario: objetivo.id,
    datos: { nombre: "Nombre no debe guardarse", correo: "pendiente.hu20@example.test" },
  });
  const cuerpo = await jsonSeguro(respuesta, 503);
  assert.equal(cuerpo.codigo, "VERIFICACION_CORREO_NO_DISPONIBLE");
  const despues = await documentoUsuario(objetivo.id);
  assert.equal(despues.nombre, antes.nombre);
  assert.equal(despues.correo, antes.correo);
  assert.equal(Object.hasOwn(despues, "correoPendiente"), false);
  assert.equal(Object.hasOwn(despues, "tokenVerificacion"), false);
});

test("HU20-API-04 USER y ADMIN degradado se rechazan con rol vigente", async () => {
  const objetivo = await sembrar("Sin cambio HU-20", "sin-cambio.hu20@example.test");
  const datos = { nombre: "No debe cambiar", correo: objetivo.correo };
  await jsonSeguro(await modificar({ idUsuario: objetivo.id, auth: authUser, datos }), 403);
  assert.equal((await documentoUsuario(objetivo.id)).nombre, objetivo.nombre);

  assert.equal((await coleccionUsuarios.updateOne({ _id: degradable.id }, { $set: { rol: "USER" } })).modifiedCount, 1);
  await jsonSeguro(await modificar({ idUsuario: objetivo.id, auth: authDegradable, datos }), 403);
  assert.equal((await documentoUsuario(objetivo.id)).nombre, objetivo.nombre);
});

test("HU20-API-05 rechaza ID, campos, valores, query y objetivo propio", async () => {
  const objetivo = await sembrar("Validación HU-20", "validacion.hu20@example.test");
  const casos = [
    { idUsuario: "xyz", datos: { nombre: "Otro", correo: objetivo.correo }, estado: 400 },
    { idUsuario: objetivo.id, datos: { nombre: "", correo: objetivo.correo }, estado: 400 },
    { idUsuario: objetivo.id, datos: { nombre: "x".repeat(101), correo: objetivo.correo }, estado: 400 },
    { idUsuario: objetivo.id, datos: { nombre: "Otro", correo: "no-correo" }, estado: 400 },
    { idUsuario: objetivo.id, datos: { nombre: "Otro", correo: objetivo.correo, rol: "ADMIN" }, estado: 400 },
    { idUsuario: objetivo.id, datos: { nombre: "Otro", correo: objetivo.correo, contrasena: contrasenaFixture }, estado: 400 },
    { idUsuario: objetivo.id, datos: { nombre: "Otro", correo: objetivo.correo, id: admin.id.toString() }, estado: 400 },
    { idUsuario: objetivo.id, datos: { nombre: "Otro", correo: objetivo.correo, hashContrasena: "hash-ficticio" }, estado: 400 },
    { idUsuario: objetivo.id, datos: { nombre: "Otro", correo: objetivo.correo }, query: "?extra=1", estado: 400 },
    { idUsuario: objetivo.id, cuerpo: "{json-invalido", estado: 400 },
    { idUsuario: admin.id, datos: { nombre: "Otro", correo: admin.correo }, estado: 403 },
  ];
  for (const caso of casos) {
    const antes = await documentoUsuario(objetivo.id);
    const respuesta = await modificar({ idUsuario: caso.idUsuario, datos: caso.datos, query: caso.query, cuerpo: caso.cuerpo });
    await jsonSeguro(respuesta, caso.estado);
    const despues = await documentoUsuario(objetivo.id);
    assert.equal(despues.nombre, antes.nombre);
    assert.equal(despues.correo, antes.correo);
  }
});

test("HU20-API-06 correo duplicado no aplica nombre parcialmente", async () => {
  const objetivo = await sembrar("Duplicado destino HU-20", "duplicado-destino.hu20@example.test");
  const respuesta = await modificar({
    idUsuario: objetivo.id,
    datos: { nombre: "Nombre no debe persistir", correo: "ocupado.hu20@example.test" },
  });
  await jsonSeguro(respuesta, 409);
  const despues = await documentoUsuario(objetivo.id);
  assert.equal(despues.nombre, objetivo.nombre);
  assert.equal(despues.correo, objetivo.correo);
});

test("HU20-API-07 escritura condicional rechaza cambios concurrentes", async () => {
  const objetivo = await sembrar("Antes de carrera HU-20", "carrera.hu20@example.test");
  let notificarEncontrado;
  let liberar;
  const encontrado = new Promise((resolver) => { notificarEncontrado = resolver; });
  const retenida = new Promise((resolver) => { liberar = resolver; });
  controlCarrera = { id: objetivo.id.toString(), encontrado: notificarEncontrado, liberar: retenida, usado: false };
  try {
    const peticion = modificar({
      idUsuario: objetivo.id,
      datos: { nombre: "Cambio desde petición", correo: objetivo.correo },
    });
    await encontrado;
    const concurrente = await coleccionUsuarios.updateOne({ _id: objetivo.id }, { $set: { nombre: "Cambio externo" } });
    assert.equal(concurrente.modifiedCount, 1);
    liberar();
    await jsonSeguro(await peticion, 409);
    const despues = await documentoUsuario(objetivo.id);
    assert.equal(despues.nombre, "Cambio externo");
    assert.equal(despues.correo, objetivo.correo);
  } finally {
    liberar();
    controlCarrera = null;
  }
});

test("HU20-API-08 CSRF, Origin y Fetch Metadata se rechazan sin mutación", async () => {
  const objetivo = await sembrar("Protección HU-20", "proteccion.hu20@example.test");
  const datos = { nombre: "No autorizado", correo: objetivo.correo };
  const casos = [
    { csrf: null },
    { csrf: "token-csrf-ficticio-ajeno" },
    { origin: "http://origen-ajeno.example.test" },
    { cabeceras: { "Sec-Fetch-Site": "cross-site" } },
  ];
  for (const opciones of casos) {
    const respuesta = await modificar({ idUsuario: objetivo.id, datos, ...opciones });
    await jsonSeguro(respuesta, 403);
    assert.equal((await documentoUsuario(objetivo.id)).nombre, objetivo.nombre);
  }
});

test("HU20-API-09 errores HTTP conservan no-store y representación pública sin secretos", async () => {
  const objetivo = await sembrar("Representación HU-20", "representacion.hu20@example.test");
  const respuestas = [
    await modificar({ idUsuario: objetivo.id, datos: { nombre: "Nuevo nombre", correo: objetivo.correo } }),
    await modificar({ idUsuario: objetivo.id, datos: { nombre: "", correo: objetivo.correo } }),
    await modificar({ idUsuario: objetivo.id, auth: null, datos: { nombre: "Sin sesión", correo: objetivo.correo } }),
    await modificar({ idUsuario: "ffffffffffffffffffffffff", datos: { nombre: "Ausente", correo: "ausente.hu20@example.test" } }),
  ];
  const exito = await jsonSeguro(respuestas[0], 200);
  assert.deepEqual(Object.keys(exito).sort(), ["correo", "id", "nombre", "rol"]);
  await jsonSeguro(respuestas[1], 400);
  await jsonSeguro(respuestas[2], 401);
  await jsonSeguro(respuestas[3], 404);
});
