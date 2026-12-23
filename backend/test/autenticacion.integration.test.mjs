import assert from "node:assert/strict";
import { entornoJwtDePrueba, firmarJwtDePrueba, hashJwtDePrueba } from "./jwt-fixture.mjs";
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { createServer as crearServidorTcp } from "node:net";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { inspect } from "node:util";
import { MongoClient, ObjectId } from "mongodb";
import { crearApp } from "../src/app.js";
import { leerConfiguracionAutenticacion } from "../src/configuracion-autenticacion.js";
import { conectarUsuarios } from "../src/persistencia/usuarios.js";

const host = "127.0.0.1";
const mongoLocal = "mongodb://" + host + ":27017/?serverSelectionTimeoutMS=2000";
const nombreBase = "bmvision_hu04_test_backend_" + randomUUID().replaceAll("-", "");
const origenLocal = "http://" + host + ":5173";
const origenSeguro = "https://cuentas.example.test";
const rutaAuth = "/api/v1/auth/";
const contrasena = " Frase Ficticia1 🤾 ";

function afirmarSinDatosSensibles(contendido, marcadores) {
  for (const marcador of marcadores) {
    assert.ok(!contendido.includes(marcador), "Respuesta o log incluye un dato sensible de fixture");
  }
}

async function escuchar(servidor) {
  servidor.listen(0, host);
  await once(servidor, "listening");
  return servidor.address().port;
}

async function cerrar(servidor) {
  if (!servidor?.listening) return;
  await new Promise((resolver, rechazar) => {
    servidor.close((error) => error ? rechazar(error) : resolver());
  });
}

async function reservarPuerto() {
  const reserva = crearServidorTcp();
  try {
    return await escuchar(reserva);
  } finally {
    await cerrar(reserva);
  }
}

async function solicitar(url, ruta, { datos, cuerpo, cabeceras = {} } = {}) {
  const enviarCuerpo = datos !== undefined || cuerpo !== undefined;
  const respuesta = await fetch(url + rutaAuth + ruta, {
    method: enviarCuerpo ? "POST" : "GET",
    headers: enviarCuerpo ? { "Content-Type": "application/json", ...cabeceras } : cabeceras,
    body: enviarCuerpo ? (cuerpo ?? JSON.stringify(datos)) : undefined,
    signal: AbortSignal.timeout(8000),
  });
  assert.match(respuesta.headers.get("content-type") ?? "", /^application\/json\b/);
  if (ruta !== "registro") assert.equal(respuesta.headers.get("cache-control"), "no-store");
  return {
    codigo: respuesta.status,
    datos: await respuesta.json(),
    cookies: respuesta.headers.getSetCookie(),
  };
}

function afirmarError(respuesta, codigo, mensaje) {
  assert.equal(respuesta.codigo, codigo);
  assert.deepEqual(Object.keys(respuesta.datos), ["mensaje"]);
  assert.equal(typeof respuesta.datos.mensaje, "string");
  assert.ok(respuesta.datos.mensaje.length > 0);
  if (mensaje) assert.equal(respuesta.datos.mensaje, mensaje);
  assert.deepEqual(respuesta.cookies, []);
}

function leerCookie(respuesta, nombre = "bmvision_sesion") {
  assert.equal(respuesta.codigo, 200);
  assert.equal(respuesta.cookies.length, 1);
  const [par, ...atributos] = respuesta.cookies[0].split("; ");
  assert.ok(par.startsWith(nombre + "="), "La cookie usa el nombre esperado");
  const token = par.slice(nombre.length + 1);
  assert.match(token, /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
  return { par, token, atributos };
}

function iniciarProceso(puerto, entornoAuth, conexion = mongoLocal) {
  const env = {
    ...process.env,
    ...entornoJwtDePrueba,
    NODE_ENV: "test",
    HOST: host,
    PORT: String(puerto),
    MONGODB_DB: nombreBase,
    MONGODB_URI: conexion,
  };
  for (const variable of ["AUTH_ORIGEN", "AUTH_PERMITIR_HTTP_LOCAL", "AUTH_DURACION_SEGUNDOS"]) {
    delete env[variable];
  }
  const hijo = spawn(process.execPath, [fileURLToPath(new URL("../src/server.js", import.meta.url))], {
    env: { ...env, ...entornoAuth },
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 9000,
    windowsHide: true,
  });
  const terminado = once(hijo, "close");
  let salida = "";
  const listo = new Promise((resolver) => {
    hijo.stdout.setEncoding("utf8").on("data", (datos) => {
      salida += datos;
      if (salida.includes("API de BMVISION iniciada.")) resolver(true);
    });
  });
  hijo.stderr.setEncoding("utf8").on("data", (datos) => { salida += datos; });
  return { hijo, terminado, listo, leerSalida: () => salida };
}

describe("HU-04 con Express y MongoDB reales en loopback", () => {
  const inspector = new MongoClient(mongoLocal);
  const base = inspector.db(nombreBase);
  const usuarios = base.collection("usuarios");
  const sesiones = base.collection("sesiones");
  let basePropia = false;
  let repositorio;
  let repositorioSesiones;
  let servidor;
  let servidorSeguro;
  let url;
  let urlSegura;

  function app(configuracion, usuariosApp = repositorio, sesionesApp = repositorioSesiones) {
    return crearApp({
      crearUsuario: usuariosApp.crearUsuario,
      autenticacion: { configuracion, usuarios: usuariosApp, sesiones: sesionesApp },
    });
  }

  const configLocal = leerConfiguracionAutenticacion({ ...entornoJwtDePrueba,
    NODE_ENV: "test",
    AUTH_ORIGEN: origenLocal,
    AUTH_PERMITIR_HTTP_LOCAL: "true",
    AUTH_DURACION_SEGUNDOS: "120",
  }, host);

  before(async () => {
    await base.command({ ping: 1 });
    assert.deepEqual(await base.listCollections({}, { nameOnly: true }).toArray(), []);
    basePropia = true;
    repositorio = await conectarUsuarios({ uri: mongoLocal, nombreBase });
    repositorioSesiones = await repositorio.conectarSesiones();
    servidor = createServer(app(configLocal));
    url = "http://" + host + ":" + await escuchar(servidor);
    const configSegura = leerConfiguracionAutenticacion({ ...entornoJwtDePrueba,
      NODE_ENV: "production", AUTH_ORIGEN: origenSeguro,
    }, host);
    servidorSeguro = createServer(app(configSegura));
    urlSegura = "http://" + host + ":" + await escuchar(servidorSeguro);
  });

  after(async () => {
    try {
      await Promise.all([cerrar(servidor), cerrar(servidorSeguro)]);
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

  async function registrar(correo, origen = url) {
    const respuesta = await solicitar(origen, "registro", {
      datos: { nombre: "Cuenta sintética HU-04", correo, contrasena },
    });
    assert.equal(respuesta.codigo, 201);
    assert.deepEqual(Object.keys(respuesta.datos), ["mensaje"]);
    assert.deepEqual(respuesta.cookies, []);
    const usuario = await usuarios.findOne({ correo: correo.trim().toLowerCase() });
    assert.ok(usuario?._id instanceof ObjectId);
    return usuario;
  }

  function autenticar(correo, cambios = {}) {
    return solicitar(url, "login", {
      datos: { correo, contrasena, ...cambios },
      cabeceras: { Origin: origenLocal, "Sec-Fetch-Site": "same-origin" },
    });
  }

  function consultar(cookie, cabeceras = {}) {
    return solicitar(url, "sesion", {
      cabeceras: cookie ? { Cookie: cookie, ...cabeceras } : cabeceras,
    });
  }

  test("A-I01 registra por HU-03 y autentica por HU-04 con correo normalizado y espacios intactos", async () => {
    const usuario = await registrar(" \tCUENTA-I01@EXAMPLE.TEST ");
    const login = await autenticar(" \tCUENTA-I01@EXAMPLE.TEST\u00a0");
    const cookie = leerCookie(login);
    const identidad = { usuario: { id: usuario._id.toHexString(), rol: "USER" } };
    assert.deepEqual(login.datos, identidad);
    assert.ok(cookie.atributos.includes("HttpOnly"));
    assert.ok(cookie.atributos.includes("SameSite=Lax"));
    assert.ok(cookie.atributos.includes("Path=/"));
    assert.ok(!cookie.atributos.some((atributo) => /^(?:Secure|Domain|Expires|Max-Age)(?:=|$)/i.test(atributo)));
    const consulta = await consultar(cookie.par);
    assert.equal(consulta.codigo, 200);
    assert.deepEqual(consulta.datos, identidad);
    assert.deepEqual(consulta.cookies, [], "Consultar no debe renovar la sesión");
    afirmarSinDatosSensibles(JSON.stringify([login.datos, consulta.datos]), [
      contrasena, usuario.hashContrasena, cookie.token,
    ]);
  });

  test("A-I02 contraseña errónea y correo ausente comparten un 401 genérico y no crean sesión", async () => {
    const correo = "cuenta-i02@example.test";
    await registrar(correo);
    const previo = await sesiones.countDocuments();
    const incorrecta = await autenticar(correo, { contrasena: contrasena.trim() });
    const desconocido = await autenticar("ausente-i02@example.test");
    afirmarError(incorrecta, 401, "El correo electrónico o la contraseña no son correctos.");
    afirmarError(desconocido, 401);
    assert.deepEqual(incorrecta.datos, desconocido.datos);
    assert.equal(await sesiones.countDocuments(), previo);
  });

  test("A-I03 persistencia guarda solo el digest de cada token nuevo y aplica índices único y TTL", async () => {
    const correo = "cuenta-i03@example.test";
    const usuario = await registrar(correo);
    const primera = leerCookie(await autenticar(correo));
    const segunda = leerCookie(await autenticar(correo));
    assert.notEqual(primera.token, segunda.token);
    const persistidas = await sesiones.find({ idUsuario: usuario._id }).toArray();
    assert.equal(persistidas.length, 2);
    const digests = [primera, segunda].map(({ token }) => createHash("sha256").update(token).digest("hex"));
    assert.deepEqual(persistidas.map(({ hashToken }) => hashToken).sort(), digests.sort());
    for (const documento of persistidas) {
      assert.deepEqual(Object.keys(documento).sort(), [
        "_id", "fechaCreacion", "fechaExpiracion", "hashToken", "idUsuario", "versionCredenciales",
      ]);
      assert.equal(documento.versionCredenciales, 0);
      assert.ok(documento._id instanceof ObjectId);
      assert.ok(documento.fechaCreacion instanceof Date);
      assert.ok(documento.fechaExpiracion instanceof Date);
      assert.equal(documento.fechaExpiracion - documento.fechaCreacion, 120_000);
      afirmarSinDatosSensibles(JSON.stringify(documento), [primera.token, segunda.token, contrasena]);
    }

    const indices = await sesiones.indexes();
    assert.ok(indices.some(({ key, unique }) => key.hashToken === 1 && unique === true));
    assert.ok(indices.some(({ key, expireAfterSeconds }) =>
      key.fechaExpiracion === 1 && expireAfterSeconds === 0));
    const { _id: objetoOriginal, ...duplicado } = persistidas[0];
    assert.ok(objetoOriginal instanceof ObjectId);
    await assert.rejects(() => sesiones.insertOne(duplicado), { code: 11000 });
  });

  test("A-I04 ignora identidad y rol suministrados en login y obtiene el rol vigente en cada consulta", async () => {
    const correo = "cuenta-i04@example.test";
    const usuario = await registrar(correo);
    const login = await autenticar(correo, { rol: "ADMIN", id: new ObjectId().toHexString() });
    const cookie = leerCookie(login);
    assert.deepEqual(login.datos, { usuario: { id: usuario._id.toHexString(), rol: "USER" } });
    assert.deepEqual((await consultar(cookie.par)).datos, login.datos);
    assert.equal(await usuarios.updateOne({ _id: usuario._id }, { $set: { rol: "ADMIN" } })
      .then(({ modifiedCount }) => modifiedCount), 1);
    const nueva = await consultar(cookie.par);
    assert.equal(nueva.codigo, 200);
    assert.deepEqual(nueva.datos, { usuario: { id: usuario._id.toHexString(), rol: "ADMIN" } });
  });

  test("A-I05 una sesión expira en el límite exacto y el GET rechaza una sesión ya vencida", async () => {
    const correo = "cuenta-i05@example.test";
    const usuario = await registrar(correo);
    const cookie = leerCookie(await autenticar(correo));
    const documento = await sesiones.findOne({ idUsuario: usuario._id });
    assert.ok(documento);
    assert.equal((await consultar(cookie.par)).codigo, 200);
    const justoAntes = new Date(documento.fechaExpiracion.getTime() - 1);
    const { hashToken } = documento;
    assert.deepEqual(
      await repositorioSesiones.buscarSesionVigente({ hashToken, ahora: justoAntes }),
      { _id: documento._id, idUsuario: usuario._id, versionCredenciales: 0 },
    );
    assert.equal(await repositorioSesiones.buscarSesionVigente({ hashToken, ahora: documento.fechaExpiracion }), null);
    const vencida = new Date(Date.now() - 1000);
    const actualizacion = await sesiones.updateOne({ _id: documento._id }, { $set: { fechaExpiracion: vencida } });
    assert.equal(actualizacion.modifiedCount, 1);
    afirmarError(await consultar(cookie.par), 401, "La sesión no es válida o ha caducado.");
  });

  test("A-I06 rechaza cookies ausentes, inválidas, duplicadas y tokens sin registro correspondiente", async () => {
    const correo = "cuenta-i06@example.test";
    await registrar(correo);
    const cookie = leerCookie(await autenticar(correo));
    const otroToken = (cookie.token[0] === "A" ? "B" : "A") + cookie.token.slice(1);
    for (const entrada of [undefined, "otro=valor", "bmvision_sesion=corta",
      "bmvision_sesion=" + "A".repeat(43),
      "bmvision_sesion=" + otroToken, cookie.par + "; " + cookie.par]) {
      afirmarError(await consultar(entrada), 401, "La sesión no es válida o ha caducado.");
    }
    assert.equal((await consultar(cookie.par)).codigo, 200, "La cookie original conserva acceso");
  });

  test("A-I06b rechaza JWT manipulados, con firma o claims inválidos y discrepancia de sesión", async () => {
    const correo = "cuenta-i06b@example.test";
    const usuario = await registrar(correo);
    const original = leerCookie(await autenticar(correo));
    const documento = await sesiones.findOne({ idUsuario: usuario._id, hashToken: hashJwtDePrueba(original.token) });
    assert.ok(documento);

    const alterado = (original.token[0] === "A" ? "B" : "A") + original.token.slice(1);
    const codificar = (valor) => Buffer.from(JSON.stringify(valor)).toString("base64url");
    const algNone = `${codificar({ alg: "none", typ: "JWT" })}.${codificar({
      iss: entornoJwtDePrueba.AUTH_JWT_ISSUER,
      aud: entornoJwtDePrueba.AUTH_JWT_AUDIENCE,
      sub: usuario._id.toHexString(),
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + 60,
      jti: Buffer.alloc(32, 0x44).toString("base64url"),
    })}.A`;
    const claimsInvalidos = await Promise.all([
      firmarJwtDePrueba({ sub: usuario._id.toHexString(), clave: Buffer.alloc(32, 0x43) }),
      algNone,
      firmarJwtDePrueba({ sub: usuario._id.toHexString(), header: { alg: "HS384", typ: "JWT" } }),
      firmarJwtDePrueba({ sub: usuario._id.toHexString(), header: { alg: "HS256", typ: "JWT", kid: "clave-no-permitida" } }),
      firmarJwtDePrueba({ sub: usuario._id.toHexString(), iss: "otro-emisor" }),
      firmarJwtDePrueba({ sub: usuario._id.toHexString(), aud: "otra-audiencia" }),
      firmarJwtDePrueba({ sub: usuario._id.toHexString(), claims: { iss: undefined } }),
      firmarJwtDePrueba({ sub: usuario._id.toHexString(), claims: { aud: undefined } }),
      firmarJwtDePrueba({ sub: usuario._id.toHexString(), exp: Math.floor(Date.now() / 1000) - 5 }),
      firmarJwtDePrueba({ sub: usuario._id.toHexString(), claims: { exp: undefined } }),
      firmarJwtDePrueba({ sub: usuario._id.toHexString(), iat: Math.floor(Date.now() / 1000) + 60 }),
      firmarJwtDePrueba({ sub: usuario._id.toHexString(), claims: { sub: undefined } }),
      firmarJwtDePrueba({ sub: usuario._id.toHexString(), claims: { iat: undefined } }),
      firmarJwtDePrueba({ sub: usuario._id.toHexString(), claims: { jti: undefined } }),
      firmarJwtDePrueba({ sub: usuario._id.toHexString(), jti: "corto" }),
      firmarJwtDePrueba({ sub: usuario._id.toHexString(), claims: { extra: "no-permitido" } }),
    ]);
    for (const token of [alterado, ...claimsInvalidos]) {
      afirmarError(await consultar("bmvision_sesion=" + token), 401, "La sesión no es válida o ha caducado.");
    }

    const sujetoDistinto = await firmarJwtDePrueba({ sub: new ObjectId().toHexString() });
    assert.equal(await sesiones.updateOne({ _id: documento._id }, {
      $set: { hashToken: hashJwtDePrueba(sujetoDistinto) },
    }).then(({ modifiedCount }) => modifiedCount), 1);
    afirmarError(await consultar("bmvision_sesion=" + sujetoDistinto), 401, "La sesión no es válida o ha caducado.");
    assert.equal((await consultar(original.par)).codigo, 401, "El token anterior ya no encuentra su sesión persistida");
  });

  test("A-I07 un usuario eliminado pierde acceso aunque la sesión siga vigente en MongoDB", async () => {
    const correo = "cuenta-i07@example.test";
    const usuario = await registrar(correo);
    const cookie = leerCookie(await autenticar(correo));
    assert.equal((await consultar(cookie.par)).codigo, 200);
    assert.equal((await usuarios.deleteOne({ _id: usuario._id })).deletedCount, 1);
    assert.equal(await sesiones.countDocuments({ idUsuario: usuario._id }), 1);
    afirmarError(await consultar(cookie.par), 401);
  });

  test("A-I08 controla JSON inválido, tamaño, origen y metadatos de sitio antes de crear sesión", async () => {
    const correo = "cuenta-i08@example.test";
    await registrar(correo);
    const antes = await sesiones.countDocuments();
    for (const cuerpo of ["{", JSON.stringify({ correo, contrasena: "a".repeat(17_000) })]) {
      afirmarError(await solicitar(url, "login", { cuerpo, cabeceras: { Origin: origenLocal } }), 400);
    }
    for (const cabeceras of [{}, { Origin: "https://otro.example.test" },
      { Origin: origenLocal, "Sec-Fetch-Site": "cross-site" }]) {
      afirmarError(await solicitar(url, "login", { datos: { correo, contrasena }, cabeceras }), 400);
    }
    assert.equal(await sesiones.countDocuments(), antes);

    const cookie = leerCookie(await autenticar(correo));
    afirmarError(await consultar(cookie.par, { Origin: "https://otro.example.test" }), 401);
    afirmarError(await consultar(cookie.par, { "Sec-Fetch-Site": "same-site" }), 401);
    assert.equal((await consultar(cookie.par, { Origin: origenLocal })).codigo, 200);
  });

  test("A-I09 entorno HTTPS exige transporte público seguro y marca la cookie Secure con prefijo de host", async () => {
    const correo = "cuenta-i09@example.test";
    const usuario = await registrar(correo);
    const datos = { correo, contrasena };
    afirmarError(await solicitar(urlSegura, "login", { datos, cabeceras: { Origin: origenSeguro } }), 400);
    // El servidor de prueba escucha en loopback y recibe la señal de un proxy confiable simulado.
    const cabeceras = { Origin: origenSeguro, "X-Forwarded-Proto": "https", "Sec-Fetch-Site": "same-origin" };
    const respuesta = await solicitar(urlSegura, "login", { datos, cabeceras });
    const cookie = leerCookie(respuesta, "__Host-bmvision_sesion");
    assert.ok(cookie.atributos.includes("Secure"));
    assert.ok(cookie.atributos.includes("HttpOnly"));
    assert.ok(cookie.atributos.includes("SameSite=Lax"));
    assert.ok(cookie.atributos.includes("Path=/"));
    assert.ok(!cookie.atributos.some((atributo) => atributo.startsWith("Domain=")));
    afirmarError(await solicitar(urlSegura, "sesion", { cabeceras: { Cookie: cookie.par } }), 401);
    const consulta = await solicitar(urlSegura, "sesion", { cabeceras: { ...cabeceras, Cookie: cookie.par } });
    assert.equal(consulta.codigo, 200);
    assert.deepEqual(consulta.datos, { usuario: { id: usuario._id.toHexString(), rol: "USER" } });
  });

  test("A-I10 una conexión MongoDB real cerrada produce 500 genérico en login y sesión sin datos en logs", async (t) => {
    const correo = "cuenta-i10@example.test";
    const usuario = await registrar(correo);
    const cookie = leerCookie(await autenticar(correo));
    const repositorioCerrado = await conectarUsuarios({ uri: mongoLocal, nombreBase });
    const sesionesCerradas = await repositorioCerrado.conectarSesiones();
    await repositorioCerrado.cerrar();
    const aislado = createServer(app(configLocal, repositorioCerrado, sesionesCerradas));
    t.after(() => cerrar(aislado));
    const origen = "http://" + host + ":" + await escuchar(aislado);
    const salidas = [];
    for (const metodo of ["log", "info", "warn", "error", "debug", "trace"]) {
      t.mock.method(console, metodo, (...parametros) => salidas.push(inspect(parametros, { depth: null })));
    }
    const login = await solicitar(origen, "login", {
      datos: { correo, contrasena }, cabeceras: { Origin: origenLocal },
    });
    const consulta = await solicitar(origen, "sesion", { cabeceras: { Cookie: cookie.par } });
    const mensaje = "No se pudo completar la solicitud. Inténtalo de nuevo.";
    afirmarError(login, 500, mensaje);
    afirmarError(consulta, 500, mensaje);
    afirmarSinDatosSensibles(JSON.stringify([login, consulta, salidas]), [
      correo, contrasena, usuario.hashContrasena, cookie.token, "MongoNotConnectedError", "mongodb://",
    ]);
  });

  test("A-I11 el punto de entrada normal con configuración válida habilita registro, login y sesión", async () => {
    const puerto = await reservarPuerto();
    const origen = "http://" + host + ":" + puerto;
    const { hijo, terminado, listo, leerSalida } = iniciarProceso(puerto, {
      AUTH_ORIGEN: origen, AUTH_PERMITIR_HTTP_LOCAL: "true", AUTH_DURACION_SEGUNDOS: "120",
    });
    const correo = "cuenta-i11@example.test";
    let usuario;
    let cookie;
    try {
      assert.equal(await Promise.race([listo, terminado.then(() => false)]), true, leerSalida());
      usuario = await registrar(correo, origen);
      const datos = { correo, contrasena };
      const respuesta = await solicitar(origen, "login", { datos, cabeceras: { Origin: origen } });
      cookie = leerCookie(respuesta);
      const consulta = await solicitar(origen, "sesion", { cabeceras: { Cookie: cookie.par } });
      assert.equal(consulta.codigo, 200);
      assert.deepEqual(consulta.datos, { usuario: { id: usuario._id.toHexString(), rol: "USER" } });
    } finally {
      if (hijo.exitCode === null && hijo.signalCode === null) hijo.kill();
      await terminado;
    }
    afirmarSinDatosSensibles(leerSalida(), [correo, contrasena, usuario.hashContrasena, cookie.token, "mongodb://"]);
  });
});

for (const [id, entorno, esperado] of [
  ["A-I12", {}, /Configura AUTH_ORIGEN antes de iniciar la API/],
  ["A-I13", { AUTH_ORIGEN: "https://cuenta.example.test/MARCADOR_ORIGEN_INVALIDO" },
    /AUTH_ORIGEN debe ser un origen HTTP o HTTPS exacto/],
  ["A-I14", { NODE_ENV: "production", AUTH_ORIGEN: origenLocal, AUTH_PERMITIR_HTTP_LOCAL: "true" },
    /AUTH_ORIGEN debe usar HTTPS/],
  ["A-I15", { AUTH_ORIGEN: origenSeguro, AUTH_DURACION_SEGUNDOS: "-42" },
    /AUTH_DURACION_SEGUNDOS debe ser una duración positiva/],
  ["JWT-I01", { AUTH_ORIGEN: origenLocal, AUTH_PERMITIR_HTTP_LOCAL: "true", AUTH_JWT_SECRET: "" },
    /Configura AUTH_JWT_SECRET/],
]) {
  test(id + " el punto de entrada rechaza configuración antes de conectar a MongoDB", async (t) => {
    let conexiones = 0;
    const tcp = crearServidorTcp((socket) => {
      conexiones += 1;
      socket.destroy();
    });
    t.after(() => cerrar(tcp));
    const puertoMongo = await escuchar(tcp);
    const puertoApi = await reservarPuerto();
    const { terminado, leerSalida } = iniciarProceso(
      puertoApi, entorno, "mongodb://" + host + ":" + puertoMongo + "/?serverSelectionTimeoutMS=500",
    );
    assert.deepEqual(await terminado, [1, null]);
    assert.equal(conexiones, 0, "Una configuración inválida debe fallar antes de tocar MongoDB");
    assert.match(leerSalida(), esperado);
    afirmarSinDatosSensibles(leerSalida(), [
      "MARCADOR_ORIGEN_INVALIDO", "API de BMVISION iniciada", "MongoServerSelectionError", "mongodb://", "at file:",
    ]);
  });
}
