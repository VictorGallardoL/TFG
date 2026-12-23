import assert from "node:assert/strict";
import { entornoJwtDePrueba, firmarJwtDePrueba, hashJwtDePrueba } from "./jwt-fixture.mjs";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { test, before, after } from "node:test";
import { MongoClient, ObjectId } from "mongodb";
import { crearApp } from "../src/app.js";
import { leerConfiguracionAutenticacion } from "../src/configuracion-autenticacion.js";
import { conectarUsuarios } from "../src/persistencia/usuarios.js";

const host = "127.0.0.1";
const origen = "http://127.0.0.1:5173";
const uri = "mongodb://127.0.0.1:27017/?serverSelectionTimeoutMS=2000";
const nombreBase = `bmvision_hu11_${randomUUID().replaceAll("-", "")}`;
const cliente = new MongoClient(uri);
const base = cliente.db(nombreBase);
const raizBackend = dirname(dirname(fileURLToPath(import.meta.url)));
const rutaServidor = resolve(raizBackend, "src/server.js");
const config = leerConfiguracionAutenticacion({ ...entornoJwtDePrueba,
  NODE_ENV: "test",
  AUTH_ORIGEN: origen,
  AUTH_PERMITIR_HTTP_LOCAL: "true",
}, host);
const servidoresAuxiliares = [];
let procesoBackend;
let salidaBackend = "";
let urlBackend;
let basePropia = false;
let repo;
let sesiones;

function posponer() {
  let resolver;
  const promesa = new Promise((resolvePromise) => { resolver = resolvePromise; });
  return { promesa, resolver };
}

async function puertoLibre() {
  const sonda = createServer();
  sonda.listen(0, host);
  await once(sonda, "listening");
  const port = sonda.address().port;
  await new Promise((resolveClose, reject) => sonda.close((error) => error ? reject(error) : resolveClose()));
  return port;
}

async function arrancarServidorProduccion() {
  const port = await puertoLibre();
  const env = {
    ...entornoJwtDePrueba,
    PATH: process.env.PATH,
    PATHEXT: process.env.PATHEXT,
    SystemRoot: process.env.SystemRoot,
    TEMP: process.env.TEMP,
    TMP: process.env.TMP,
    NODE_ENV: "test",
    AUTH_ORIGEN: origen,
    AUTH_PERMITIR_HTTP_LOCAL: "true",
    MONGODB_URI: uri,
    MONGODB_DB: nombreBase,
    HOST: host,
    PORT: String(port),
  };
  procesoBackend = spawn(process.execPath, [rutaServidor], {
    cwd: raizBackend,
    env,
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  });

  await new Promise((resolveStart, rejectStart) => {
    let iniciado = false;
    const timer = setTimeout(() => {
      if (!iniciado) rejectStart(new Error(`Timeout al iniciar el backend: ${salidaBackend}`));
    }, 10_000);
    const aceptarSalida = (chunk) => {
      salidaBackend += chunk.toString();
      if (!iniciado && salidaBackend.includes("API de BMVISION iniciada.")) {
        iniciado = true;
        clearTimeout(timer);
        resolveStart();
      }
    };
    procesoBackend.stdout.on("data", aceptarSalida);
    procesoBackend.stderr.on("data", aceptarSalida);
    procesoBackend.once("error", (error) => {
      clearTimeout(timer);
      rejectStart(error);
    });
    procesoBackend.once("exit", (code, signal) => {
      if (iniciado) return;
      clearTimeout(timer);
      rejectStart(new Error(`El backend terminó antes de escuchar (code=${code}, signal=${signal}): ${salidaBackend}`));
    });
  });
  return `http://${host}:${port}`;
}

async function detenerProcesoBackend() {
  if (!procesoBackend || procesoBackend.exitCode !== null || procesoBackend.signalCode !== null) return;
  const salida = once(procesoBackend, "exit");
  procesoBackend.kill("SIGTERM");
  const terminó = await Promise.race([
    salida.then(() => true),
    new Promise((resolveTimeout) => setTimeout(() => resolveTimeout(false), 3_000)),
  ]);
  if (!terminó && procesoBackend.exitCode === null) {
    procesoBackend.kill("SIGKILL");
    await salida;
  }
}

async function iniciarAppConPartidos(partidos) {
  const autenticacion = { configuracion: config, usuarios: repo, sesiones };
  const servidor = createServer(crearApp({ crearUsuario: repo.crearUsuario, autenticacion, partidos }));
  servidor.listen(0, host);
  await once(servidor, "listening");
  servidoresAuxiliares.push(servidor);
  return `http://${host}:${servidor.address().port}`;
}

async function crearCuenta({ rol = "USER", versionCredenciales = 0 } = {}) {
  const idUsuario = new ObjectId();
  const correo = `${randomUUID()}@example.test`;
  await base.collection("usuarios").insertOne({
    _id: idUsuario,
    nombre: `Cuenta ${rol}`,
    correo,
    hashContrasena: "hash-ficticio-no-usado-por-el-middleware",
    rol,
    versionCredenciales,
  });

  return crearSesion(idUsuario, versionCredenciales);
}

async function crearSesion(idUsuario, versionCredenciales = 0) {
  const tokenSesion = await firmarJwtDePrueba({ sub: idUsuario.toHexString() });
  const tokenCsrf = randomBytes(32).toString("base64url");
  const hashToken = hashJwtDePrueba(tokenSesion);
  const inserted = await base.collection("sesiones").insertOne({
    idUsuario,
    hashToken,
    tokenCsrf,
    versionCredenciales,
    fechaCreacion: new Date(),
    fechaExpiracion: new Date(Date.now() + 60_000),
  });
  return {
    idUsuario,
    idSesion: inserted.insertedId,
    tokenSesion,
    tokenCsrf,
    cookie: `bmvision_sesion=${tokenSesion}`,
  };
}

function datosPartido(extra = {}) {
  return {
    equipoLocal: " Local ",
    equipoVisitante: " Visitante ",
    fecha: "2024-02-29",
    ...extra,
  };
}

function llamada(baseUrl, cuenta, body, headers = {}, cookie = cuenta?.cookie, { omitirCsrf = false } = {}) {
  const cabeceras = {
    ...(cookie ? { Cookie: cookie } : {}),
    Origin: origen,
    ...(cuenta?.tokenCsrf ? { "X-CSRF-Token": cuenta.tokenCsrf } : {}),
    "Content-Type": "application/json",
    ...headers,
  };
  if (omitirCsrf) delete cabeceras["X-CSRF-Token"];
  return fetch(`${baseUrl}/api/v1/partidos`, {
    method: "POST",
    headers: cabeceras,
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });
}

async function jsonPrivado(response, status, codigo) {
  assert.equal(response.status, status);
  assert.equal(response.headers.get("cache-control"), "no-store");
  const body = await response.json();
  if (codigo) assert.equal(body.codigo, codigo);
  return body;
}

async function contarPartidos() {
  return base.collection("partidos").countDocuments({});
}

before(async () => {
  await cliente.connect();
  assert.equal((await base.listCollections({}, { nameOnly: true }).toArray()).length, 0,
    "la base aleatoria HU-11 ya contenía colecciones; no se reutilizará ni borrará");
  basePropia = true;
  repo = await conectarUsuarios({ uri, nombreBase });
  sesiones = await repo.conectarSesiones();
  urlBackend = await arrancarServidorProduccion();
});

after(async () => {
  for (const servidor of servidoresAuxiliares) {
    servidor.closeAllConnections();
    await new Promise((resolveClose) => servidor.close(resolveClose));
  }
  await detenerProcesoBackend();
  await repo?.cerrar();
  if (basePropia) await base.dropDatabase();
  await cliente.close();
});

test("HU11-I01 arranque de producción, creación HTTP mínima y persistencia Mongo real", async () => {
  assert.match(salidaBackend, /API de BMVISION iniciada\./);
  const cuenta = await crearCuenta();
  const response = await llamada(urlBackend, cuenta, datosPartido());
  const body = await jsonPrivado(response, 201);
  assert.equal(body.equipoLocal, "Local");
  assert.equal(body.equipoVisitante, "Visitante");
  assert.equal(body.fecha, "2024-02-29");
  assert.equal(Object.hasOwn(body, "idUsuario"), false);
  assert.equal(typeof body.id, "string");
  assert.ok(Number.isFinite(Date.parse(body.fechaRegistro)));
  const persistido = await base.collection("partidos").findOne({ _id: new ObjectId(body.id) });
  assert.ok(persistido);
  assert.equal(persistido.idUsuario.toString(), cuenta.idUsuario.toString());
  assert.equal(persistido.equipoLocal, "Local");
  assert.equal(persistido.equipoVisitante, "Visitante");
  assert.equal(persistido.fecha, "2024-02-29");
  assert.ok(persistido.fechaRegistro instanceof Date);
  assert.equal(Object.hasOwn(persistido, "marcador"), false);
});

test("HU11-I02 Mongo guarda opcionales por separado y marcador explícito 0-0", async () => {
  const partidosMongo = await repo.conectarPartidos();
  const url = await iniciarAppConPartidos(partidosMongo);
  const ambas = await crearCuenta();
  const conUbicacion = await llamada(url, ambas, datosPartido({
    ubicacion: "  Pabellón Central  ",
    marcador: { local: 0, visitante: 0 },
  }));
  const bodyAmbas = await jsonPrivado(conUbicacion, 201);
  const partidoAmbas = await base.collection("partidos").findOne({ _id: new ObjectId(bodyAmbas.id) });
  assert.equal(partidoAmbas.ubicacion, "Pabellón Central");
  assert.deepEqual(partidoAmbas.marcador, { local: 0, visitante: 0 });
  assert.equal(partidoAmbas.idUsuario.toString(), ambas.idUsuario.toString());

  const soloUbicacionCuenta = await crearCuenta();
  const soloUbicacionRespuesta = await llamada(url, soloUbicacionCuenta, datosPartido({ ubicacion: "  Pabellón Norte  " }));
  const soloUbicacionBody = await jsonPrivado(soloUbicacionRespuesta, 201);
  const soloUbicacion = await base.collection("partidos").findOne({ _id: new ObjectId(soloUbicacionBody.id) });
  assert.equal(soloUbicacion.ubicacion, "Pabellón Norte");
  assert.equal(Object.hasOwn(soloUbicacion, "marcador"), false);

  const soloMarcadorCuenta = await crearCuenta();
  const soloMarcadorRespuesta = await llamada(url, soloMarcadorCuenta, datosPartido({ marcador: { local: 2, visitante: 1 } }));
  const soloMarcadorBody = await jsonPrivado(soloMarcadorRespuesta, 201);
  const soloMarcador = await base.collection("partidos").findOne({ _id: new ObjectId(soloMarcadorBody.id) });
  assert.equal(Object.hasOwn(soloMarcador, "ubicacion"), false);
  assert.deepEqual(soloMarcador.marcador, { local: 2, visitante: 1 });
});

test("HU11-I03 Mongo mantiene ausentes ubicación y marcador como campos desconocidos", async () => {
  const cuenta = await crearCuenta();
  const body = await jsonPrivado(await llamada(urlBackend, cuenta, datosPartido()), 201);
  const persistido = await base.collection("partidos").findOne({ _id: new ObjectId(body.id) });
  assert.equal(Object.hasOwn(persistido, "ubicacion"), false);
  assert.equal(Object.hasOwn(persistido, "marcador"), false);
});

test("HU11-I04 cada partido queda ligado a la sesión de su usuario, incluido ADMIN", async () => {
  const usuario = await crearCuenta({ rol: "USER" });
  const administrador = await crearCuenta({ rol: "ADMIN" });
  const bodyUsuario = await jsonPrivado(await llamada(urlBackend, usuario, datosPartido()), 201);
  const bodyAdmin = await jsonPrivado(await llamada(urlBackend, administrador, datosPartido()), 201);
  const [partidoUsuario, partidoAdmin] = await Promise.all([
    base.collection("partidos").findOne({ _id: new ObjectId(bodyUsuario.id) }),
    base.collection("partidos").findOne({ _id: new ObjectId(bodyAdmin.id) }),
  ]);
  assert.equal(partidoUsuario.idUsuario.toString(), usuario.idUsuario.toString());
  assert.equal(partidoAdmin.idUsuario.toString(), administrador.idUsuario.toString());
  assert.notEqual(partidoUsuario.idUsuario.toString(), administrador.idUsuario.toString());
});

test("HU11-I05 rechaza propietario enviado por cliente sin crear documento", async () => {
  const cuenta = await crearCuenta();
  const otraCuenta = await crearCuenta();
  const antes = await contarPartidos();
  const response = await llamada(urlBackend, cuenta, datosPartido({ idUsuario: otraCuenta.idUsuario.toString() }));
  const body = await jsonPrivado(response, 400);
  assert.equal(Object.keys(body).sort().join(","), "mensaje");
  assert.equal(await contarPartidos(), antes);
});

test("HU11-I06 sesiones ausentes, expiradas, revocadas o con versión obsoleta responden 401", async () => {
  const antes = await contarPartidos();
  const ausente = await llamada(urlBackend, null, datosPartido(), {}, undefined);
  await jsonPrivado(ausente, 401);

  const expirada = await crearCuenta();
  await base.collection("sesiones").updateOne({ _id: expirada.idSesion }, { $set: { fechaExpiracion: new Date(0) } });
  await jsonPrivado(await llamada(urlBackend, expirada, datosPartido()), 401);

  const revocada = await crearCuenta();
  await base.collection("sesiones").deleteOne({ _id: revocada.idSesion });
  await jsonPrivado(await llamada(urlBackend, revocada, datosPartido()), 401);

  const obsoleta = await crearCuenta();
  await base.collection("usuarios").updateOne({ _id: obsoleta.idUsuario }, { $set: { versionCredenciales: 1 } });
  await jsonPrivado(await llamada(urlBackend, obsoleta, datosPartido()), 401);
  assert.equal(await contarPartidos(), antes);
});

test("HU11-I07 Origin y CSRF aplican estados exactos y no escriben", async () => {
  const cuenta = await crearCuenta();
  const otraCuenta = await crearCuenta();
  const antes = await contarPartidos();

  for (const headers of [
    { Origin: "http://attacker.example" },
    { "Sec-Fetch-Site": "same-site" },
    { "Sec-Fetch-Site": "cross-site" },
  ]) {
    const body = await jsonPrivado(await llamada(urlBackend, cuenta, datosPartido(), headers), 403, "ORIGEN_NO_PERMITIDO");
    assert.equal(typeof body.mensaje, "string");
  }

  const csrfAusente = await llamada(urlBackend, cuenta, datosPartido(), {}, cuenta.cookie, { omitirCsrf: true });
  const bodyAusente = await jsonPrivado(csrfAusente, 403, "CSRF_INVALIDO");
  assert.equal(typeof bodyAusente.mensaje, "string");
  for (const csrf of ["invalido", otraCuenta.tokenCsrf]) {
    const body = await jsonPrivado(await llamada(urlBackend, cuenta, datosPartido(), { "X-CSRF-Token": csrf }), 403, "CSRF_INVALIDO");
    assert.equal(typeof body.mensaje, "string");
  }
  assert.equal(await contarPartidos(), antes);
});

test("HU11-I08 una escritura admitida termina tras logout y la siguiente se rechaza", async (t) => {
  const cuenta = await crearCuenta();
  const partidosMongo = await repo.conectarPartidos();
  const llegada = posponer();
  const liberar = posponer();
  let entradas = 0;
  const partidosConGate = {
    async crearPartido(datos) {
      entradas++;
      llegada.resolver();
      await liberar.promesa;
      return partidosMongo.crearPartido(datos);
    },
  };
  const url = await iniciarAppConPartidos(partidosConGate);
  const antes = await contarPartidos();
  let primera;
  try {
    primera = llamada(url, cuenta, datosPartido({ equipoLocal: "Admitido antes del logout" }));
    await llegada.promesa;
    await base.collection("sesiones").deleteOne({ _id: cuenta.idSesion });
    await jsonPrivado(await llamada(url, cuenta, datosPartido({ equipoLocal: "Después del logout" })), 401);
  } finally {
    liberar.resolver();
  }

  const primeraResponse = await primera;
  const body = await jsonPrivado(primeraResponse, 201);
  assert.equal(entradas, 1);
  assert.equal(await contarPartidos(), antes + 1);
  const persistido = await base.collection("partidos").findOne({ _id: new ObjectId(body.id) });
  assert.equal(persistido.equipoLocal, "Admitido antes del logout");
  assert.equal(persistido.idUsuario.toString(), cuenta.idUsuario.toString());
});
