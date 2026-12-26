import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { MongoClient } from "mongodb";
import { crearApp } from "../src/app.js";
import { leerConfiguracionAutenticacion } from "../src/configuracion-autenticacion.js";
import { crearHashContrasena, verificarContrasena } from "../src/contrasena.js";
import { conectarUsuarios } from "../src/persistencia/usuarios.js";
import { firmarJwtDePrueba, hashJwtDePrueba } from "./jwt-fixture.mjs";

const raiz = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const raizEvidencia = join(raiz, ".agent-evidence");
const ejecucion = randomUUID().replaceAll("-", "");
const salida = process.env.HU19_EVIDENCE_DIR
  ? resolve(process.env.HU19_EVIDENCE_DIR)
  : join(raizEvidencia, "pruebas-hu19", "api-" + ejecucion);
const rutaRelativa = relative(raizEvidencia, salida);
if (rutaRelativa === ".." || rutaRelativa.startsWith(".." + sep) || isAbsolute(rutaRelativa)) {
  throw new Error("HU19_EVIDENCE_DIR debe estar dentro de .agent-evidence del sandbox.");
}

const host = "127.0.0.1";
const origen = `http://${host}:5173`;
const uri = `mongodb://${host}:27017/?serverSelectionTimeoutMS=5000`;
const nombreBase = "bmvision_hu19_test_api_" + ejecucion;
const cliente = new MongoClient(uri, { connectTimeoutMS: 5000, socketTimeoutMS: 10000 });
const base = cliente.db(nombreBase);
const usuarios = base.collection("usuarios");
const documentosSesion = base.collection("sesiones");
const contrasenaFixture = "CuentaFicticiaHU19!2026";
const contrasenaConEspacios = " CuentaFicticiaHU19!2026 ";
const marcadorInterno = "hu19-marcador-interno-ficticio";
const secretos = new Set([contrasenaFixture, contrasenaConEspacios]);
const servidores = [];
const contadores = { postAlta: 0, getUsuarios: 0, crearUsuario: 0 };
const resultados = {};
let repo, sesiones, configuracion, url, urlSegura;
let admin, normal, degradable, detalle;
let authAdmin, authNormal, authDegradable;
let casoActual = null;
let falloCreacion = null;
let montajeCompleto = false;
let fechaInicio;

function datosValidos(correo = "intento.hu19@example.test") {
  return { nombre: "Cuenta ficticia HU-19", correo, contrasena: contrasenaFixture };
}

function contar(nombre) {
  contadores[nombre] += 1;
  if (casoActual) resultados[casoActual].observado[nombre] += 1;
}

async function guardarInforme() {
  await writeFile(join(salida, "api-hu19.json"), JSON.stringify({
    hu: "HU-19", ejecucion, inicio: fechaInicio, actualizado: new Date().toISOString(),
    base: nombreBase, baseConservada: true, montajeCompleto,
    esperado: { casos: 8, postAlta: 24, getUsuarios: 2 }, contadores, resultados,
  }, null, 2) + "\n", "utf8");
}

async function jsonSeguro(respuesta, estado, codigo) {
  assert.equal(respuesta.status, estado, "Estado HTTP distinto del contrato");
  assert.equal(respuesta.headers.get("cache-control"), "no-store");
  assert.ok(respuesta.headers.get("content-type")?.includes("application/json"));
  const cuerpo = await respuesta.json();
  const texto = JSON.stringify(cuerpo);
  assert.ok(!texto.includes(marcadorInterno), "La respuesta filtra un marcador interno");
  for (const secreto of secretos) {
    assert.ok(!texto.includes(secreto), "La respuesta contiene un secreto del fixture");
  }
  for (const campo of ["contrasena", "hashContrasena", "token", "tokenCsrf", "hashToken", "versionCredenciales", "claveFirma"]) {
    assert.ok(!texto.includes('"' + campo + '"'), "La respuesta expone un campo privado");
  }
  if (estado >= 400) {
    assert.deepEqual(Object.keys(cuerpo).sort(), codigo ? ["codigo", "mensaje"] : ["mensaje"]);
    assert.equal(typeof cuerpo.mensaje, "string");
    if (codigo) assert.equal(cuerpo.codigo, codigo);
  } else if (estado === 201) {
    assert.deepEqual(Object.keys(cuerpo), ["mensaje"]);
    assert.equal(typeof cuerpo.mensaje, "string");
  }
  return cuerpo;
}

function llamar(ruta, opciones = {}, destino = url) {
  return fetch(destino + ruta, { signal: AbortSignal.timeout(10000), redirect: "error", ...opciones });
}

function crearPorApi(datos, opciones = {}) {
  const { auth = authAdmin, csrf = auth?.csrf, origin = origen, cabeceras = {},
    consulta = "", cuerpo, destino = url } = opciones;
  return llamar("/api/v1/usuarios" + consulta, {
    method: "POST",
    headers: {
      "Content-Type": "application/json", Origin: origin,
      ...(auth?.cookie ? { Cookie: auth.cookie } : {}),
      ...(csrf !== null && csrf !== undefined ? { "X-CSRF-Token": csrf } : {}),
      ...cabeceras,
    },
    body: cuerpo === undefined ? JSON.stringify(datos) : cuerpo,
  }, destino);
}

async function sembrar(nombre, correo, rol = "USER", extras = {}) {
  const hashContrasena = await crearHashContrasena(contrasenaFixture);
  secretos.add(hashContrasena);
  await repo.crearUsuario({ nombre, correo, hashContrasena });
  const documento = await usuarios.findOne({ correo }, { projection: { _id: 1 } });
  assert.ok(documento);
  if (rol !== "USER" || Object.keys(extras).length) {
    const cambio = await usuarios.updateOne({ _id: documento._id }, { $set: { rol, ...extras } });
    assert.equal(cambio.matchedCount, 1);
  }
  return { id: documento._id, nombre, correo, rol };
}

async function iniciarSesion(cuenta, contrasena = contrasenaFixture, obtenerCsrf = true) {
  const respuesta = await llamar("/api/v1/auth/login", {
    method: "POST", headers: { Origin: origen, "Content-Type": "application/json" },
    body: JSON.stringify({ correo: cuenta.correo, contrasena }),
  });
  assert.equal(respuesta.status, 200, "No se pudo preparar la sesión ficticia");
  const identidad = await respuesta.json();
  assert.deepEqual(identidad, { usuario: { id: cuenta.id.toString(), rol: cuenta.rol } });
  const cookie = respuesta.headers.get("set-cookie")?.split(";", 1)[0];
  assert.ok(cookie?.startsWith("bmvision_sesion="));
  const token = cookie.slice(cookie.indexOf("=") + 1);
  secretos.add(token);
  const auth = { cookie, token, csrf: null };
  if (obtenerCsrf) {
    const respuestaCsrf = await llamar("/api/v1/auth/csrf", { headers: { Cookie: cookie } });
    assert.equal(respuestaCsrf.status, 200);
    assert.equal(respuestaCsrf.headers.get("cache-control"), "no-store");
    const cuerpo = await respuestaCsrf.json();
    assert.deepEqual(Object.keys(cuerpo), ["token"]);
    assert.equal(typeof cuerpo.token, "string");
    auth.csrf = cuerpo.token;
    secretos.add(cuerpo.token);
  }
  return auth;
}

async function iniciarServidor(config) {
  const app = crearApp({
    crearUsuario: repo.crearUsuario,
    autenticacion: {
      configuracion: config, sesiones,
      usuarios: {
        ...repo,
        async crearUsuario(datos) {
          contar("crearUsuario");
          secretos.add(datos.hashContrasena);
          const fallo = falloCreacion;
          if (fallo === "antes") throw new Error(marcadorInterno);
          await repo.crearUsuario(datos);
          if (fallo === "despues") throw new Error(marcadorInterno);
        },
      },
    },
  });
  const servidor = createServer((peticion, respuesta) => {
    const ruta = new URL(peticion.url, "http://127.0.0.1").pathname;
    if (peticion.method === "POST" && ruta === "/api/v1/usuarios") contar("postAlta");
    if (peticion.method === "GET" && /^\/api\/v1\/usuarios(?:\/|$)/.test(ruta)) contar("getUsuarios");
    app(peticion, respuesta);
  });
  servidores.push(servidor);
  servidor.listen(0, host);
  await once(servidor, "listening");
  const direccion = servidor.address();
  assert.equal(direccion.address, host);
  return `http://${host}:${direccion.port}`;
}

async function caso(t, id, esperados, accion) {
  casoActual = id;
  const resultado = resultados[id] = {
    inicio: new Date().toISOString(), esperado: esperados,
    observado: { postAlta: 0, getUsuarios: 0, crearUsuario: 0 }, estado: "en curso",
  };
  try {
    await accion();
    assert.deepEqual(resultado.observado, esperados, "Contadores distintos del alcance aprobado");
    resultado.estado = "aprobado";
  } catch (error) {
    resultado.estado = "intento fallido";
    // El detalle del fallo queda en el log Node; este JSON no conserva cuerpos ni credenciales.
    throw error;
  } finally {
    falloCreacion = null;
    resultado.fin = new Date().toISOString();
    casoActual = null;
    await guardarInforme();
    t.diagnostic(id + " contadores " + JSON.stringify(resultado.observado));
  }
}

async function rechazarSinAlta(datos, opciones, estado, codigo, invocaciones = 0) {
  const antes = await usuarios.countDocuments();
  const llamadasAntes = contadores.crearUsuario;
  await jsonSeguro(await crearPorApi(datos, opciones), estado, codigo);
  assert.equal(await usuarios.countDocuments(), antes, "Un rechazo cambió las cuentas persistidas");
  assert.equal(contadores.crearUsuario - llamadasAntes, invocaciones);
}

before(async () => {
  fechaInicio = new Date().toISOString();
  await mkdir(salida, { recursive: true });
  await guardarInforme();
  await cliente.connect();
  assert.deepEqual(await base.listCollections({}, { nameOnly: true }).toArray(), []);
  const marca = await base.createCollection("evidencia_hu19");
  await marca.insertOne({ ejecucion, hu: "HU-19", tipo: "API", fecha: new Date(), datos: "ficticios" });
  repo = await conectarUsuarios({ uri, nombreBase });
  sesiones = await repo.conectarSesiones();
  const clave = randomBytes(32).toString("base64url");
  secretos.add(clave);
  configuracion = leerConfiguracionAutenticacion({
    NODE_ENV: "test", AUTH_ORIGEN: origen, AUTH_PERMITIR_HTTP_LOCAL: "true",
    AUTH_JWT_SECRET: clave, AUTH_JWT_ISSUER: "hu19-api-" + ejecucion,
    AUTH_JWT_AUDIENCE: "hu19-api-" + ejecucion,
  }, host);
  admin = await sembrar("Administración ficticia", "admin.hu19@example.test", "ADMIN");
  normal = await sembrar("Usuario ficticio", "usuario.hu19@example.test");
  degradable = await sembrar("Administrador degradable ficticio", "degradable.hu19@example.test", "ADMIN");
  detalle = await sembrar("Detalle ficticio", "detalle.hu19@example.test", "USER", {
    datoInterno: marcadorInterno, tokenJwt: marcadorInterno, tokenCsrf: marcadorInterno,
  });
  url = await iniciarServidor(configuracion);
  urlSegura = await iniciarServidor({ ...configuracion, origen: "https://hu19.example.test",
    cookieSegura: true, nombreCookie: "__Host-bmvision_sesion" });
  authAdmin = await iniciarSesion(admin);
  authNormal = await iniciarSesion(normal);
  authDegradable = await iniciarSesion(degradable);
  montajeCompleto = true;
  await guardarInforme();
  console.log("HU-19 API: base exclusiva conservada " + nombreBase);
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
  try { await cliente.close(); } catch (error) { errores.push(error); }
  await guardarInforme();
  if (errores.length) throw new AggregateError(errores, "No se pudieron cerrar todos los recursos API propios");
  if (Object.values(resultados).length === 8 && Object.values(resultados).every((r) => r.estado === "aprobado")) {
    assert.equal(contadores.postAlta, 24);
    assert.equal(contadores.getUsuarios, 2);
  }
});

test("HU19-P01 alta ADMIN USER, normalización, hash y conservación de sesión", async (t) => {
  await caso(t, "P01", { postAlta: 1, getUsuarios: 0, crearUsuario: 1 }, async () => {
    const correo = "nueva.p01@example.test";
    const antes = await usuarios.countDocuments();
    const respuesta = await crearPorApi({ nombre: "  Cuenta  Ficticia P01  ",
      correo: "  NUEVA.P01@EXAMPLE.TEST  ", contrasena: contrasenaConEspacios });
    assert.ok(!respuesta.headers.has("set-cookie"), "El alta no debe emitir una cookie de otra cuenta");
    const cuerpo = await jsonSeguro(respuesta, 201);
    assert.deepEqual(Object.keys(cuerpo), ["mensaje"]);
    assert.equal(typeof cuerpo.mensaje, "string");
    assert.equal(await usuarios.countDocuments(), antes + 1);
    const documento = await usuarios.findOne({ correo });
    assert.ok(documento);
    assert.equal(documento.nombre, "Cuenta  Ficticia P01");
    assert.equal(documento.correo, correo);
    assert.equal(documento.rol, "USER");
    assert.equal(documento.versionCredenciales, 0);
    assert.ok(typeof documento.hashContrasena === "string" && documento.hashContrasena.startsWith("scrypt$1$"));
    assert.ok(!Object.hasOwn(documento, "contrasena"));
    assert.ok(!Object.values(documento).includes(contrasenaConEspacios));
    assert.ok(await verificarContrasena(contrasenaConEspacios, documento.hashContrasena));
    assert.ok(!await verificarContrasena(contrasenaConEspacios.trim(), documento.hashContrasena));
    const cuentaNueva = { id: documento._id, correo, rol: "USER" };
    await iniciarSesion(cuentaNueva, contrasenaConEspacios, false);
    const identidadAdmin = await jsonSeguro(await llamar("/api/v1/auth/sesion", {
      headers: { Cookie: authAdmin.cookie },
    }), 200);
    assert.deepEqual(identidadAdmin, { usuario: { id: admin.id.toString(), rol: "ADMIN" } });
  });
});

test("HU19-P02 sin cookie, JWT correctamente firmada caducada y sesión revocada", async (t) => {
  await caso(t, "P02", { postAlta: 3, getUsuarios: 0, crearUsuario: 0 }, async () => {
    await rechazarSinAlta(datosValidos("sin-cookie.p02@example.test"), { auth: null }, 401);
    const ahora = Math.floor(Date.now() / 1000);
    const token = await firmarJwtDePrueba({ sub: admin.id.toString(), iat: ahora - 120, exp: ahora - 60,
      clave: configuracion.claveFirma, iss: configuracion.emisor, aud: configuracion.audiencia });
    secretos.add(token);
    const hashToken = hashJwtDePrueba(token);
    // Sesión persistida vigente: se aísla expiración del JWT, no ausencia o caducidad de MongoDB.
    await sesiones.crearSesion({ idUsuario: admin.id, hashToken, versionCredenciales: 0,
      fechaCreacion: new Date((ahora - 120) * 1000), fechaExpiracion: new Date((ahora + 3600) * 1000) });
    const documentoSesion = await documentosSesion.findOne({ hashToken });
    assert.ok(documentoSesion?.fechaExpiracion > new Date());
    const csrf = await sesiones.obtenerOCrearTokenCsrf(documentoSesion._id, new Date());
    secretos.add(csrf);
    await rechazarSinAlta(datosValidos("caducada.p02@example.test"), {
      auth: { cookie: "bmvision_sesion=" + token, csrf },
    }, 401);
    const revocada = await iniciarSesion(admin);
    assert.equal((await sesiones.eliminarSesionPorHashToken(hashJwtDePrueba(revocada.token))).deletedCount, 1);
    await rechazarSinAlta(datosValidos("revocada.p02@example.test"), { auth: revocada }, 401);
  });
});

test("HU19-P03 USER y ADMIN degradado se rechazan con el rol vigente", async (t) => {
  await caso(t, "P03", { postAlta: 2, getUsuarios: 0, crearUsuario: 0 }, async () => {
    await rechazarSinAlta(datosValidos("user.p03@example.test"), { auth: authNormal }, 403);
    assert.equal((await usuarios.updateOne({ _id: degradable.id, rol: "ADMIN" }, {
      $set: { rol: "USER" },
    })).modifiedCount, 1);
    await rechazarSinAlta(datosValidos("degradado.p03@example.test"), { auth: authDegradable }, 403);
  });
});

test("HU19-P04 cinco rechazos de CSRF, origen, Fetch Metadata y transporte", async (t) => {
  await caso(t, "P04", { postAlta: 5, getUsuarios: 0, crearUsuario: 0 }, async () => {
    const otraSesion = await iniciarSesion(admin);
    await rechazarSinAlta(datosValidos(), { csrf: null }, 403, "CSRF_INVALIDO");
    await rechazarSinAlta(datosValidos(), { csrf: otraSesion.csrf }, 403, "CSRF_INVALIDO");
    await rechazarSinAlta(datosValidos(), { origin: "http://otro.example.test" }, 403, "ORIGEN_NO_PERMITIDO");
    await rechazarSinAlta(datosValidos(), { cabeceras: { "Sec-Fetch-Site": "cross-site" } }, 403, "ORIGEN_NO_PERMITIDO");
    await rechazarSinAlta(datosValidos(), { destino: urlSegura, origin: "https://hu19.example.test",
      auth: { cookie: "__Host-bmvision_sesion=" + authAdmin.token, csrf: authAdmin.csrf },
      cabeceras: { "X-Forwarded-Proto": "http" },
    }, 403, "ORIGEN_NO_PERMITIDO");
  });
});

test("HU19-P05 ocho rechazos de contrato, validación y parseo sin persistencia", async (t) => {
  await caso(t, "P05", { postAlta: 8, getUsuarios: 0, crearUsuario: 0 }, async () => {
    const datos = datosValidos("invalida.p05@example.test");
    await rechazarSinAlta({ ...datos, rol: "USER" }, {}, 400);
    await rechazarSinAlta({ ...datos, rol: "ADMIN" }, {}, 400);
    await rechazarSinAlta(datos, { consulta: "?extra=1" }, 400);
    await rechazarSinAlta({ ...datos, nombre: "" }, {}, 400);
    await rechazarSinAlta({ ...datos, correo: "correo-invalido" }, {}, 400);
    await rechazarSinAlta({ ...datos, contrasena: "debil" }, {}, 400);
    await rechazarSinAlta(datos, { cuerpo: "{json-invalido" }, 400);
    // Los campos siguen siendo válidos: solo el tamaño del cuerpo debe provocar el rechazo.
    const cuerpoGrande = JSON.stringify(datos) + " ".repeat(17 * 1024);
    assert.deepEqual(JSON.parse(cuerpoGrande), datos);
    assert.ok(Buffer.byteLength(cuerpoGrande, "utf8") > 16 * 1024);
    await rechazarSinAlta(datos, { cuerpo: cuerpoGrande }, 400);
  });
});

test("HU19-P06 duplicidad normalizada y carrera resuelta por índice único", async (t) => {
  await caso(t, "P06", { postAlta: 3, getUsuarios: 0, crearUsuario: 3 }, async () => {
    await rechazarSinAlta(datosValidos("  USUARIO.HU19@EXAMPLE.TEST  "), {}, 409, undefined, 1);
    const antes = await usuarios.countDocuments();
    const respuestas = await Promise.all([
      crearPorApi(datosValidos("  CARRERA.P06@EXAMPLE.TEST  ")),
      crearPorApi({ ...datosValidos("carrera.p06@example.test"), nombre: "Otra cuenta ficticia de carrera" }),
    ]);
    assert.deepEqual(respuestas.map((r) => r.status).sort(), [201, 409]);
    for (const respuesta of respuestas) await jsonSeguro(respuesta, respuesta.status);
    assert.equal(await usuarios.countDocuments({ correo: "carrera.p06@example.test" }), 1);
    assert.equal(await usuarios.countDocuments(), antes + 1);
    const indices = await usuarios.indexes();
    assert.ok(indices.some(({ key, unique }) => unique === true && key.correo === 1 && Object.keys(key).length === 1));
  });
});

test("HU19-P07 error antes y después de insertar sin fuga ni falsa confirmación", async (t) => {
  await caso(t, "P07", { postAlta: 2, getUsuarios: 0, crearUsuario: 2 }, async () => {
    falloCreacion = "antes";
    const antes = await usuarios.countDocuments();
    const errorAntes = await jsonSeguro(await crearPorApi(datosValidos("antes.p07@example.test")), 500);
    assert.ok(errorAntes.mensaje.includes("incierto"));
    assert.equal(await usuarios.countDocuments(), antes);
    falloCreacion = "despues";
    const errorDespues = await jsonSeguro(await crearPorApi(datosValidos("despues.p07@example.test")), 500);
    assert.ok(errorDespues.mensaje.includes("incierto"));
    assert.equal(await usuarios.countDocuments(), antes + 1);
    assert.equal(await usuarios.countDocuments({ correo: "antes.p07@example.test" }), 0);
    assert.equal(await usuarios.countDocuments({ correo: "despues.p07@example.test", rol: "USER" }), 1);
  });
});

test("HU19-P08 listado y detalle mantienen los cuatro campos públicos", async (t) => {
  await caso(t, "P08", { postAlta: 0, getUsuarios: 2, crearUsuario: 0 }, async () => {
    const esperado = { id: detalle.id.toString(), nombre: detalle.nombre, correo: detalle.correo, rol: "USER" };
    const listado = await jsonSeguro(await llamar("/api/v1/usuarios", { headers: { Cookie: authAdmin.cookie } }), 200);
    assert.deepEqual(Object.keys(listado), ["usuarios"]);
    assert.ok(Array.isArray(listado.usuarios));
    for (const usuario of listado.usuarios) {
      assert.deepEqual(Object.keys(usuario).sort(), ["correo", "id", "nombre", "rol"]);
    }
    assert.deepEqual(listado.usuarios.find((usuario) => usuario.id === esperado.id), esperado);
    const individual = await jsonSeguro(await llamar("/api/v1/usuarios/" + esperado.id, {
      headers: { Cookie: authAdmin.cookie },
    }), 200);
    assert.deepEqual(individual, esperado);
  });
});
