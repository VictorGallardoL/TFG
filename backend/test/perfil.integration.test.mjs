import assert from "node:assert/strict";
import { entornoJwtDePrueba } from "./jwt-fixture.mjs";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer, request as solicitarHttp } from "node:http";
import { createConnection, createServer as createTcpServer } from "node:net";
import { after, before, describe, test } from "node:test";
import { MongoClient } from "mongodb";
import { crearApp } from "../src/app.js";
import { leerConfiguracionAutenticacion } from "../src/configuracion-autenticacion.js";
import { conectarUsuarios } from "../src/persistencia/usuarios.js";

const host = "127.0.0.1";
const puertoMongo = 27017;
const origen = `http://${host}:5173`;
const nombreCookie = "bmvision_sesion";
const nombreBase = "bmvision_hu06_test_" + randomUUID().replaceAll("-", "");
const uriMongo = `mongodb://${host}:${puertoMongo}/?serverSelectionTimeoutMS=2000`;
const contrasena = "Hu06-Integracion1!";
const inspector = new MongoClient(uriMongo);
const base = inspector.db(nombreBase);
let repositorio;
let servidor;
let url;
let basePropia = false;

async function escuchar(server) {
  server.listen(0, host);
  await once(server, "listening");
  return server.address().port;
}

async function cerrar(server) {
  if (!server?.listening) return;
  await new Promise((resolver, rechazar) => {
    server.close((error) => error ? rechazar(error) : resolver());
    server.closeAllConnections?.();
  });
}

function crearProxyMongo() {
  let disponible = true;
  const sockets = new Set();
  const proxy = createTcpServer((entrada) => {
    if (!disponible) {
      entrada.destroy();
      return;
    }
    const salida = createConnection({ host, port: puertoMongo });
    let cerrando = false;
    const cerrarPar = () => {
      if (cerrando) return;
      cerrando = true;
      entrada.destroy();
      salida.destroy();
    };
    for (const socket of [entrada, salida]) {
      sockets.add(socket);
      socket.on("error", cerrarPar);
      socket.on("close", () => {
        sockets.delete(socket);
        cerrarPar();
      });
    }
    entrada.pipe(salida);
    salida.pipe(entrada);
  });

  return {
    async escuchar() { return escuchar(proxy); },
    interrumpir() {
      disponible = false;
      for (const socket of sockets) socket.destroy();
    },
    async cerrar() {
      this.interrumpir();
      await cerrar(proxy);
    },
  };
}

function cookieSesion(respuesta) {
  assert.equal(respuesta.status, 200);
  const cabecera = respuesta.headers.get("set-cookie") ?? "";
  const par = cabecera.split(";")[0];
  assert.ok(par.startsWith(`${nombreCookie}=`));
  const token = par.slice(nombreCookie.length + 1);
  assert.match(token, /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
  return { cookie: par, token, hashToken: createHash("sha256").update(token).digest("hex") };
}

async function solicitar(origenApi, ruta, { metodo = "GET", cookie, cuerpo, cabeceras = {} } = {}) {
  const headers = { ...cabeceras };
  if (cookie) headers.Cookie = cookie;
  if (cuerpo !== undefined) headers["Content-Type"] = "application/json";
  return fetch(origenApi + ruta, {
    method: metodo,
    headers,
    body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
    signal: AbortSignal.timeout(7000),
  });
}

function solicitarGetConCuerpo(origenApi, ruta, { cookie, cuerpo, cabeceras = {} } = {}) {
  const destino = new URL(ruta, origenApi);
  const contenido = JSON.stringify(cuerpo);
  return new Promise((resolver, rechazar) => {
    const peticion = solicitarHttp({
      hostname: destino.hostname,
      port: destino.port,
      path: destino.pathname + destino.search,
      method: "GET",
      headers: {
        Cookie: cookie,
        "Content-Type": "application/json",
        "Content-Length": Buffer.byteLength(contenido),
        ...cabeceras,
      },
    }, (respuesta) => {
      let texto = "";
      respuesta.setEncoding("utf8");
      respuesta.on("data", (segmento) => { texto += segmento; });
      respuesta.once("end", () => resolver({
        status: respuesta.statusCode,
        headers: respuesta.headers,
        texto,
      }));
    });
    peticion.setTimeout(3000, () => peticion.destroy(new Error("Timeout de GET con cuerpo en integración.")));
    peticion.once("error", rechazar);
    peticion.end(contenido);
  });
}

async function registrar(origenApi, correo = `hu06-${randomUUID()}@example.test`, baseConsulta = base) {
  const respuesta = await solicitar(origenApi, "/api/v1/auth/registro", {
    metodo: "POST",
    cuerpo: { nombre: "Cuenta ficticia HU-06", correo, contrasena },
  });
  assert.equal(respuesta.status, 201);
  const usuario = await baseConsulta.collection("usuarios").findOne({ correo });
  assert.ok(usuario?._id);
  return usuario;
}

async function iniciarSesion(origenApi, correo) {
  const respuesta = await solicitar(origenApi, "/api/v1/auth/login", {
    metodo: "POST",
    cabeceras: { Origin: origen },
    cuerpo: { correo, contrasena },
  });
  return { respuesta, ...cookieSesion(respuesta) };
}

async function crearCuenta(origenApi, baseConsulta = base) {
  const usuario = await registrar(origenApi, undefined, baseConsulta);
  const sesion = await iniciarSesion(origenApi, usuario.correo);
  return { usuario, ...sesion };
}

function afirmarNoStore(respuesta) {
  assert.equal(respuesta.headers.get("cache-control"), "no-store");
}

async function afirmar401(origenApi, ruta = "/api/v1/perfil", opciones = {}) {
  const respuesta = await solicitar(origenApi, ruta, opciones);
  assert.equal(respuesta.status, 401);
  afirmarNoStore(respuesta);
  const texto = await respuesta.text();
  const cuerpo = JSON.parse(texto);
  assert.deepEqual(Object.keys(cuerpo), ["mensaje"]);
  assert.ok(!texto.includes("Error:"));
  assert.ok(!texto.includes("stack"));
  return respuesta;
}

describe("HU-06 perfil con Express y MongoDB reales", () => {
  before(async () => {
    await inspector.connect();
    assert.deepEqual(await base.listCollections({}, { nameOnly: true }).toArray(), []);
    basePropia = true;
    repositorio = await conectarUsuarios({ uri: uriMongo, nombreBase });
    const sesiones = await repositorio.conectarSesiones();
    const configuracion = leerConfiguracionAutenticacion({ ...entornoJwtDePrueba,
      NODE_ENV: "test",
      AUTH_ORIGEN: origen,
      AUTH_PERMITIR_HTTP_LOCAL: "true",
      AUTH_DURACION_SEGUNDOS: "60",
    }, host);
    const app = crearApp({ crearUsuario: repositorio.crearUsuario, autenticacion: { configuracion, usuarios: repositorio, sesiones } });
    servidor = createServer(app);
    const puerto = await escuchar(servidor);
    url = `http://${host}:${puerto}`;
  }, { timeout: 8000 });

  after(async () => {
    try {
      await cerrar(servidor);
    } finally {
      try {
        await repositorio?.cerrar();
      } finally {
        try {
          if (basePropia) await base.dropDatabase();
        } finally {
          await inspector.close();
        }
      }
    }
  });

  test("HU06-I01 registro, login y lectura devuelve solo los campos actuales desde MongoDB", async () => {
    const cuenta = await crearCuenta(url);
    const secreto = await base.collection("usuarios").findOne({ _id: cuenta.usuario._id });
    assert.ok(secreto.hashContrasena);
    assert.ok(secreto.rol);
    assert.deepEqual(await repositorio.buscarPerfilPorId(cuenta.usuario._id), {
      nombre: "Cuenta ficticia HU-06",
      correo: cuenta.usuario.correo,
    });

    let respuesta = await solicitar(url, "/api/v1/perfil", { cookie: cuenta.cookie });
    assert.equal(respuesta.status, 200);
    afirmarNoStore(respuesta);
    assert.deepEqual(await respuesta.json(), {
      nombre: "Cuenta ficticia HU-06",
      correo: cuenta.usuario.correo,
    });

    const nuevoNombre = "Nombre actualizado desde Mongo";
    const nuevoCorreo = `actualizado-${randomUUID()}@example.test`;
    await base.collection("usuarios").updateOne(
      { _id: cuenta.usuario._id },
      { $set: { nombre: nuevoNombre, correo: nuevoCorreo } },
    );
    respuesta = await solicitar(url, "/api/v1/perfil", { cookie: cuenta.cookie });
    assert.equal(respuesta.status, 200);
    afirmarNoStore(respuesta);
    const texto = await respuesta.text();
    assert.deepEqual(JSON.parse(texto), { nombre: nuevoNombre, correo: nuevoCorreo });
    for (const sensible of [
      cuenta.usuario._id.toHexString(), cuenta.token, cuenta.hashToken,
      secreto.hashContrasena, secreto.rol,
    ]) assert.ok(!texto.includes(sensible));
  });

  test("HU06-I02 query strings, path ids and bodies no permiten consultar otra cuenta", async () => {
    const titular = await crearCuenta(url);
    const ajena = await crearCuenta(url);
    const query = `?id=${ajena.usuario._id.toHexString()}&idUsuario=${ajena.usuario._id.toHexString()}&correo=${encodeURIComponent(ajena.usuario.correo)}`;

    const respuesta = await solicitar(url, `/api/v1/perfil${query}`, { cookie: titular.cookie });
    assert.equal(respuesta.status, 200);
    assert.deepEqual(await respuesta.json(), {
      nombre: "Cuenta ficticia HU-06",
      correo: titular.usuario.correo,
    });
    const cuerpo = await solicitarGetConCuerpo(url, "/api/v1/perfil", {
      cookie: titular.cookie,
      cuerpo: {
        id: ajena.usuario._id.toHexString(),
        idUsuario: ajena.usuario._id.toHexString(),
        correo: ajena.usuario.correo,
      },
    });
    assert.equal(cuerpo.status, 200);
    assert.equal(cuerpo.headers["cache-control"], "no-store");
    assert.deepEqual(JSON.parse(cuerpo.texto), {
      nombre: "Cuenta ficticia HU-06",
      correo: titular.usuario.correo,
    });

    const rutaConId = await solicitar(url, `/api/v1/perfil/${ajena.usuario._id.toHexString()}`, { cookie: titular.cookie });
    assert.equal(rutaConId.status, 404);
    const cuerpoConId = await solicitar(url, "/api/v1/perfil", {
      metodo: "POST",
      cookie: titular.cookie,
      cuerpo: { idUsuario: ajena.usuario._id.toHexString() },
    });
    assert.equal(cuerpoConId.status, 404);

    const propiaAjena = await solicitar(url, "/api/v1/perfil", { cookie: ajena.cookie });
    assert.equal(propiaAjena.status, 200);
    assert.deepEqual(await propiaAjena.json(), {
      nombre: "Cuenta ficticia HU-06",
      correo: ajena.usuario.correo,
    });
  });

  test("HU06-I03 sin cookie, con cookie inválida o sesión vencida responde 401 no-store", async () => {
    await afirmar401(url, "/api/v1/perfil", { cookie: undefined });
    await afirmar401(url, "/api/v1/perfil", { cookie: `${nombreCookie}=malformada` });
    const tokenAjeno = randomBytes(32).toString("base64url");
    await afirmar401(url, "/api/v1/perfil", { cookie: `${nombreCookie}=${tokenAjeno}` });

    const cuenta = await crearCuenta(url);
    const cambio = await base.collection("sesiones").updateOne(
      { hashToken: cuenta.hashToken },
      { $set: { fechaExpiracion: new Date(0) } },
    );
    assert.equal(cambio.matchedCount, 1);
    await afirmar401(url, "/api/v1/perfil", { cookie: cuenta.cookie });
  });

  test("HU06-I04 logout invalida perfil y usuario borrado no puede usar la sesión", async () => {
    const cuentaRevocada = await crearCuenta(url);
    const logout = await solicitar(url, "/api/v1/auth/logout", {
      metodo: "POST",
      cookie: cuentaRevocada.cookie,
      cabeceras: { Origin: origen },
    });
    assert.equal(logout.status, 204);
    afirmarNoStore(logout);
    await afirmar401(url, "/api/v1/perfil", { cookie: cuentaRevocada.cookie });

    const cuentaEliminada = await crearCuenta(url);
    await base.collection("usuarios").deleteOne({ _id: cuentaEliminada.usuario._id });
    await afirmar401(url, "/api/v1/perfil", { cookie: cuentaEliminada.cookie });
  });

  test("HU06-I05 Origin y Sec-Fetch-Site se validan en la ruta privada", async () => {
    const cuenta = await crearCuenta(url);
    for (const cabeceras of [
      { Origin: "https://atacante.example.test" },
      { "Sec-Fetch-Site": "same-site" },
      { "Sec-Fetch-Site": "cross-site" },
    ]) await afirmar401(url, "/api/v1/perfil", { cookie: cuenta.cookie, cabeceras });
  });
});

test("HU06-I06 si MongoDB se desconecta durante autenticación, perfil devuelve 500 genérico no-store", async (t) => {
  const nombreBaseError = "bmvision_hu06_test_error_" + randomUUID().replaceAll("-", "");
  const clienteInspector = new MongoClient(uriMongo);
  const baseError = clienteInspector.db(nombreBaseError);
  const proxy = crearProxyMongo();
  let repositorioError;
  let servidorError;
  let baseErrorPropia = false;

  try {
    await clienteInspector.connect();
    assert.deepEqual(await baseError.listCollections({}, { nameOnly: true }).toArray(), []);
    baseErrorPropia = true;
    const puertoProxy = await proxy.escuchar();
    const uriProxy = `mongodb://${host}:${puertoProxy}/?serverSelectionTimeoutMS=900&heartbeatFrequencyMS=500`;
    repositorioError = await conectarUsuarios({ uri: uriProxy, nombreBase: nombreBaseError });
    const sesiones = await repositorioError.conectarSesiones();
    const configuracion = leerConfiguracionAutenticacion({ ...entornoJwtDePrueba,
      NODE_ENV: "test",
      AUTH_ORIGEN: origen,
      AUTH_PERMITIR_HTTP_LOCAL: "true",
    }, host);
    servidorError = createServer(crearApp({
      crearUsuario: repositorioError.crearUsuario,
      autenticacion: { configuracion, usuarios: repositorioError, sesiones },
    }));
    const puerto = await escuchar(servidorError);
    const urlError = `http://${host}:${puerto}`;
    const cuenta = await crearCuenta(urlError, baseError);

    proxy.interrumpir();
    const respuesta = await solicitar(urlError, "/api/v1/perfil", { cookie: cuenta.cookie });
    assert.equal(respuesta.status, 500);
    afirmarNoStore(respuesta);
    const texto = await respuesta.text();
    assert.deepEqual(Object.keys(JSON.parse(texto)), ["mensaje"]);
    for (const sensible of [cuenta.token, cuenta.hashToken, contrasena, "MongoServerError", "MongoNetworkError"]) {
      assert.ok(!texto.includes(sensible));
    }
  } finally {
    try {
      await cerrar(servidorError);
    } finally {
      try {
        await proxy.cerrar();
      } finally {
        try {
          await repositorioError?.cerrar();
        } finally {
          try {
            if (baseErrorPropia) await baseError.dropDatabase();
          } finally {
            await clienteInspector.close();
          }
        }
      }
    }
  }
}, { timeout: 12000 });
