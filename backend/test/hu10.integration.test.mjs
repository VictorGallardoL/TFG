import assert from "node:assert/strict";
import { entornoJwtDePrueba, firmarJwtDePrueba, hashJwtDePrueba } from "./jwt-fixture.mjs";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer, request as httpRequest } from "node:http";
import { spawn } from "node:child_process";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { test, before, after } from "node:test";
import { MongoClient, ObjectId } from "mongodb";
import { crearApp } from "../src/app.js";
import { leerConfiguracionAutenticacion } from "../src/configuracion-autenticacion.js";
import { conectarUsuarios } from "../src/persistencia/usuarios.js";

const host = "127.0.0.1";
const origen = "http://127.0.0.1:5173";
const uri = "mongodb://127.0.0.1:27017/?serverSelectionTimeoutMS=2000";
const nombreBase = `bmvision_hu10_${randomUUID().replaceAll("-", "")}`;
const cliente = new MongoClient(uri);
const base = cliente.db(nombreBase);
const raizBackend = dirname(dirname(fileURLToPath(import.meta.url)));
const rutaServidor = resolve(raizBackend, "src/server.js");
const config = leerConfiguracionAutenticacion({ ...entornoJwtDePrueba, NODE_ENV: "test", AUTH_ORIGEN: origen, AUTH_PERMITIR_HTTP_LOCAL: "true" }, host);
const servidores = [];
let repo;
let sesiones;
let basePropia = false;
let proceso;
let salida = "";
let urlProduccion;

async function puertoLibre() {
  const probe = createServer();
  probe.listen(0, host);
  await once(probe, "listening");
  const port = probe.address().port;
  await new Promise((resolveClose, reject) => probe.close((error) => error ? reject(error) : resolveClose()));
  return port;
}

async function arrancarProduccion() {
  const port = await puertoLibre();
  proceso = spawn(process.execPath, [rutaServidor], {
    cwd: raizBackend,
    env: {
      ...entornoJwtDePrueba,
      PATH: process.env.PATH, PATHEXT: process.env.PATHEXT, SystemRoot: process.env.SystemRoot,
      TEMP: process.env.TEMP, TMP: process.env.TMP,
      NODE_ENV: "test", AUTH_ORIGEN: origen, AUTH_PERMITIR_HTTP_LOCAL: "true",
      MONGODB_URI: uri, MONGODB_DB: nombreBase, HOST: host, PORT: String(port),
    },
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  await new Promise((resolveStart, reject) => {
    const timer = setTimeout(() => reject(new Error(`arranque timeout: ${salida}`)), 10_000);
    const consume = (chunk) => {
      salida += chunk.toString();
      if (salida.includes("API de BMVISION iniciada.")) { clearTimeout(timer); resolveStart(); }
    };
    proceso.stdout.on("data", consume);
    proceso.stderr.on("data", consume);
    proceso.once("error", (error) => { clearTimeout(timer); reject(error); });
    proceso.once("exit", (code, signal) => {
      if (!salida.includes("API de BMVISION iniciada.")) { clearTimeout(timer); reject(new Error(`servidor salió code=${code} signal=${signal}: ${salida}`)); }
    });
  });
  return `http://${host}:${port}`;
}

async function cerrarProduccion() {
  if (!proceso || proceso.exitCode !== null || proceso.signalCode !== null) return;
  const fin = once(proceso, "exit");
  proceso.kill("SIGTERM");
  const cerro = await Promise.race([fin.then(() => true), new Promise((resolve) => setTimeout(() => resolve(false), 3_000))]);
  if (!cerro && proceso.exitCode === null) { proceso.kill("SIGKILL"); await fin; }
}

async function iniciarApp(partidos) {
  const adapter = partidos ?? await repo.conectarPartidos();
  const app = crearApp({ crearUsuario: repo.crearUsuario, autenticacion: { configuracion: config, usuarios: repo, sesiones }, partidos: adapter });
  const server = createServer(app);
  server.listen(0, host);
  await once(server, "listening");
  servidores.push(server);
  return `http://${host}:${server.address().port}`;
}

async function crearCuenta(rol = "USER", versionCredenciales = 0) {
  const idUsuario = new ObjectId();
  const tokenSesion = await firmarJwtDePrueba({ sub: idUsuario.toHexString() });
  const tokenCsrf = randomBytes(32).toString("base64url");
  const hashToken = hashJwtDePrueba(tokenSesion);
  await base.collection("usuarios").insertOne({ _id: idUsuario, nombre: `Cuenta ${rol}`, correo: `${randomUUID()}@example.test`, hashContrasena: "hash-no-utilizado", rol, versionCredenciales });
  const sesion = await base.collection("sesiones").insertOne({
    idUsuario, hashToken, tokenCsrf, versionCredenciales,
    fechaCreacion: new Date(), fechaExpiracion: new Date(Date.now() + 60_000),
  });
  return { idUsuario, idSesion: sesion.insertedId, tokenSesion, tokenCsrf, cookie: `bmvision_sesion=${tokenSesion}` };
}

function datos(extra = {}) { return { equipoLocal: "Local", equipoVisitante: "Visitante", fecha: "2025-03-08", ...extra }; }
function documento(idUsuario, fecha, extra = {}, id = new ObjectId()) {
  return { _id: id, idUsuario, equipoLocal: "Local", equipoVisitante: "Visitante", fecha, fechaRegistro: new Date(), interno: "no-publicar", ...extra };
}
function get(url, { cuenta, query = "", rawBody, headers = {}, cookie = cuenta?.cookie } = {}) {
  const urlCompleta = new URL(`${url}/api/v1/partidos${query}`);
  const requestHeaders = { ...(cookie ? { Cookie: cookie } : {}), Origin: origen, ...headers };
  if (rawBody !== undefined) { requestHeaders["Content-Type"] = "application/json"; requestHeaders["Content-Length"] = Buffer.byteLength(rawBody); }
  if (rawBody === undefined) return fetch(urlCompleta, { headers: requestHeaders, signal: AbortSignal.timeout(10_000) });
  return new Promise((resolve, reject) => {
    const request = httpRequest(urlCompleta, { method: "GET", headers: requestHeaders }, (response) => {
      const chunks = [];
      response.on("data", (chunk) => chunks.push(chunk));
      response.on("end", () => resolve(new Response(Buffer.concat(chunks).toString(), { status: response.statusCode, headers: response.headers })));
    });
    request.setTimeout(10_000, () => request.destroy(new Error("request timeout")));
    request.once("error", reject);
    request.end(rawBody);
  });
}
async function post(url, cuenta, body, headers = {}, { omitirCsrf = false } = {}) {
  const cabeceras = { Cookie: cuenta.cookie, Origin: origen, "Content-Type": "application/json", ...headers };
  if (cuenta.tokenCsrf && !omitirCsrf) cabeceras["X-CSRF-Token"] = cuenta.tokenCsrf;
  return fetch(`${url}/api/v1/partidos`, { method: "POST", headers: cabeceras, body: JSON.stringify(body), signal: AbortSignal.timeout(10_000) });
}
async function json(response, status, codigo) {
  assert.equal(response.status, status);
  assert.equal(response.headers.get("cache-control"), "no-store");
  const body = await response.json();
  if (codigo) assert.equal(body.codigo, codigo);
  return body;
}
async function totalPartidos() { return base.collection("partidos").countDocuments({}); }

before(async () => {
  await cliente.connect();
  assert.equal((await base.listCollections({}, { nameOnly: true }).toArray()).length, 0, "base aleatoria HU10 no vacía; no reutilizar ni borrar");
  basePropia = true;
  repo = await conectarUsuarios({ uri, nombreBase });
  sesiones = await repo.conectarSesiones();
  urlProduccion = await arrancarProduccion();
});
after(async () => {
  for (const server of servidores) { server.closeAllConnections(); await new Promise((resolveClose) => server.close(resolveClose)); }
  await cerrarProduccion();
  await repo?.cerrar();
  if (basePropia) await base.dropDatabase();
  await cliente.close();
});

test("HU10-I01 el servidor de producción crea el índice antes de aceptar solicitudes", async () => {
  assert.match(salida, /API de BMVISION iniciada\./);
  const indexes = await base.collection("partidos").listIndexes().toArray();
  assert.ok(indexes.some((index) => JSON.stringify(index.key) === JSON.stringify({ idUsuario: 1, fecha: -1, _id: -1 })));
  const cuenta = await crearCuenta();
  await json(await get(urlProduccion, { cuenta }), 200);
});

test("HU10-I02 el listado aísla dos USER y un ADMIN a sus partidos propios", async () => {
  const url = await iniciarApp(await repo.conectarPartidos());
  const cuentas = [await crearCuenta("USER"), await crearCuenta("USER"), await crearCuenta("ADMIN")];
  const ids = [];
  for (const [i, cuenta] of cuentas.entries()) {
    const r = await post(url, cuenta, datos({ equipoLocal: `Equipo ${i}` }));
    ids.push((await json(r, 201)).id);
  }
  for (const [i, cuenta] of cuentas.entries()) {
    const body = await json(await get(url, { cuenta }), 200);
    assert.deepEqual(body.partidos.map((p) => p.id), [ids[i]]);
    assert.equal(body.partidos[0].equipoLocal, `Equipo ${i}`);
  }
});

test("HU10-I03 ordena por fecha descendente y desempata por ObjectId descendente", async () => {
  const adapter = await repo.conectarPartidos();
  const url = await iniciarApp(adapter);
  const cuenta = await crearCuenta();
  const idUsuario = cuenta.idUsuario;
  const older = documento(idUsuario, "2024-01-01", {}, ObjectId.createFromTime(1));
  const tieLow = documento(idUsuario, "2025-01-01", {}, ObjectId.createFromTime(20));
  const tieHigh = documento(idUsuario, "2025-01-01", {}, ObjectId.createFromTime(21));
  const newest = documento(idUsuario, "2026-01-01", {}, ObjectId.createFromTime(2));
  await base.collection("partidos").insertMany([older, tieLow, tieHigh, newest]);
  const body = await json(await get(url, { cuenta }), 200);
  assert.deepEqual(body.partidos.map((p) => p.id), [newest, tieHigh, tieLow, older].map((p) => p._id.toString()));
});

test("HU10-I04 response has exact public keys, optional fields and distinct absent/0-0 scores", async () => {
  const url = await iniciarApp(await repo.conectarPartidos());
  const cuenta = await crearCuenta();
  const conMarcador = documento(cuenta.idUsuario, "2025-03-08", { ubicacion: "Pabellón", marcador: { local: 0, visitante: 0 } });
  const sinMarcador = documento(cuenta.idUsuario, "2025-03-07");
  await base.collection("partidos").insertMany([conMarcador, sinMarcador]);
  const body = await json(await get(url, { cuenta }), 200);
  assert.deepEqual(Object.keys(body), ["partidos"]);
  assert.deepEqual(body.partidos[0].marcador, { local: 0, visitante: 0 });
  assert.equal(Object.hasOwn(body.partidos[1], "marcador"), false);
  assert.equal(Object.hasOwn(body.partidos[1], "ubicacion"), false);
  for (const partido of body.partidos) {
    assert.deepEqual(Object.keys(partido).sort(), ["equipoLocal", "equipoVisitante", "fecha", "id", ...(partido.id === conMarcador._id.toString() ? ["ubicacion", "marcador"] : [])].sort());
    assert.equal(Object.hasOwn(partido, "fechaRegistro"), false);
    assert.equal(Object.hasOwn(partido, "idUsuario"), false);
    assert.equal(Object.hasOwn(partido, "interno"), false);
  }
});

test("HU10-I05 cuenta sin partidos recibe 200 y array vacío", async () => {
  const url = await iniciarApp(await repo.conectarPartidos());
  const cuenta = await crearCuenta();
  assert.deepEqual(await json(await get(url, { cuenta }), 200), { partidos: [] });
});

test("HU10-I06 parámetros y propietario por query o body GET se rechazan sin revelar valores", async () => {
  const url = await iniciarApp(await repo.conectarPartidos());
  const cuenta = await crearCuenta();
  const before = await totalPartidos();
  for (const query of ["?limit=1", `?idUsuario=${cuenta.idUsuario}`, `?propietarioId=${cuenta.idUsuario}`]) {
    const body = await json(await get(url, { cuenta, query }), 400);
    assert.doesNotMatch(JSON.stringify(body), new RegExp(cuenta.idUsuario.toString()));
  }
  const body = await json(await get(url, { cuenta, rawBody: JSON.stringify({ idUsuario: cuenta.idUsuario.toString() }) }), 400);
  assert.doesNotMatch(JSON.stringify(body), new RegExp(cuenta.idUsuario.toString()));
  assert.equal(await totalPartidos(), before);
});

test("HU10-I07 ausentes, inválidas, revocadas, caducadas y obsoletas devuelven 401", async () => {
  const url = await iniciarApp(await repo.conectarPartidos());
  const antes = await totalPartidos();
  await json(await get(url, { cookie: undefined }), 401);
  const invalida = await crearCuenta();
  await json(await get(url, { cuenta: invalida, cookie: "bmvision_sesion=incorrecta" }), 401);
  const revocada = await crearCuenta();
  await base.collection("sesiones").deleteOne({ _id: revocada.idSesion });
  await json(await get(url, { cuenta: revocada }), 401);
  const caducada = await crearCuenta();
  await base.collection("sesiones").updateOne({ _id: caducada.idSesion }, { $set: { fechaExpiracion: new Date(0) } });
  await json(await get(url, { cuenta: caducada }), 401);
  const obsoleta = await crearCuenta();
  await base.collection("usuarios").updateOne({ _id: obsoleta.idUsuario }, { $set: { versionCredenciales: 1 } });
  await json(await get(url, { cuenta: obsoleta }), 401);
  assert.equal(await totalPartidos(), antes);
});

test("HU10-I08 no-store se aplica a éxito, vacío, errores de validación, sesión y origen", async () => {
  const adapter = await repo.conectarPartidos();
  const url = await iniciarApp(adapter);
  const cuenta = await crearCuenta();
  const otro = await crearCuenta();
  await base.collection("partidos").insertOne(documento(cuenta.idUsuario, "2025-03-08"));
  await json(await get(url, { cuenta }), 200);
  await json(await get(url, { cuenta: otro }), 200);
  await json(await get(url, { cuenta, query: "?noPermitido=1" }), 400);
  await json(await get(url, { cookie: undefined }), 401);
  await json(await get(url, { cuenta, headers: { Origin: "http://attacker.example" } }), 401);
});

test("HU10-I09 GET sin CSRF no muta documentos ni conteo de Mongo", async () => {
  const url = await iniciarApp(await repo.conectarPartidos());
  const cuenta = await crearCuenta();
  await base.collection("partidos").insertOne(documento(cuenta.idUsuario, "2025-03-08"));
  const before = await base.collection("partidos").find({}).sort({ _id: 1 }).toArray();
  const response = await fetch(`${url}/api/v1/partidos`, { headers: { Cookie: cuenta.cookie, Origin: origen } });
  await json(response, 200);
  const after = await base.collection("partidos").find({}).sort({ _id: 1 }).toArray();
  assert.deepEqual(after, before);
});

test("HU10-I10 POST HU-11 permanece y el GET real lista el partido solo a su propietario", async () => {
  const url = await iniciarApp(await repo.conectarPartidos());
  const cuenta = await crearCuenta();
  const otra = await crearCuenta();
  const postBody = await json(await post(url, cuenta, datos({ marcador: { local: 0, visitante: 0 }, ubicacion: "Pista central" })), 201);
  const persistido = await base.collection("partidos").findOne({ _id: new ObjectId(postBody.id) });
  assert.equal(persistido.idUsuario.toString(), cuenta.idUsuario.toString());
  assert.deepEqual(persistido.marcador, { local: 0, visitante: 0 });
  const listBody = await json(await get(url, { cuenta }), 200);
  assert.equal(listBody.partidos.length, 1);
  assert.deepEqual(listBody.partidos[0].marcador, { local: 0, visitante: 0 });
  assert.equal(listBody.partidos[0].ubicacion, "Pista central");
  assert.equal(Object.hasOwn(listBody.partidos[0], "fechaRegistro"), false);
  assert.deepEqual((await json(await get(url, { cuenta: otra }), 200)).partidos, []);
});
