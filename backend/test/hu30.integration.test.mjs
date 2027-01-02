import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer, request as httpRequest } from "node:http";
import { after, before, test } from "node:test";
import { MongoClient, ObjectId } from "mongodb";
import { crearApp } from "../src/app.js";
import { leerConfiguracionAutenticacion } from "../src/configuracion-autenticacion.js";
import { conectarUsuarios } from "../src/persistencia/usuarios.js";
import { entornoJwtDePrueba, firmarJwtDePrueba, hashJwtDePrueba } from "./jwt-fixture.mjs";

const host = "127.0.0.1";
const origin = "http://127.0.0.1:5173";
const uri = process.env.BMVISION_HU27_TEST_URI;
assert.ok(uri, "Define BMVISION_HU27_TEST_URI para el replica set aislado HU-29.");
const parsedUri = new URL(uri);
assert.ok(["localhost", "127.0.0.1"].includes(parsedUri.hostname), "MongoDB de integración debe usar loopback.");
assert.equal(parsedUri.port, "27018", "MongoDB de integración debe usar el puerto reservado de pruebas.");
assert.equal(parsedUri.searchParams.get("replicaSet"), "bmvisionHU21");
const dbName = `bmvision_hu30_${randomUUID().replaceAll("-", "")}`;
const client = new MongoClient(uri, { connectTimeoutMS: 5000, serverSelectionTimeoutMS: 5000 });
const db = client.db(dbName);
const partiesCollection = db.collection("partidos");
const analysesCollection = db.collection("analisisPartidos");
const sessionsCollection = db.collection("sesiones");
const config = leerConfiguracionAutenticacion({ ...entornoJwtDePrueba, NODE_ENV: "test", AUTH_ORIGEN: origin, AUTH_PERMITIR_HTTP_LOCAL: "true" }, host);
const servers = [];
let repo;
let sessions;
let parties;
let ownsDb = false;

const statistics = (local, visitor, localGoals = 0, visitorGoals = 0, localPasses = 1, visitorPasses = 1) => ({
  local: { lanzamientos: local, golesDetectados: localGoals, pases: localPasses },
  visitante: { lanzamientos: visitor, golesDetectados: visitorGoals, pases: visitorPasses },
});
const shot = (id, equipo, resultado = "no_gol", tiempoVideoMs = null) => ({ id, tipo: "lanzamiento", equipo, periodo: "primera_parte", resultado, estadoPosicion: "desconocida", posicion: null, tiempoVideoMs, tiempoPartidoMs: null });
const pass = (id, equipo, tiempoVideoMs = null) => ({ id, tipo: "pase", equipo, periodo: "segunda_parte", tiempoVideoMs, tiempoPartidoMs: null });

before(async () => {
  await client.connect();
  const hello = await client.db("admin").command({ hello: 1 });
  assert.equal(hello.setName, "bmvisionHU21");
  assert.equal(hello.isWritablePrimary, true);
  assert.equal(await db.listCollections({}, { nameOnly: true }).toArray().then((items) => items.length), 0, "La base aleatoria debe comenzar vacía.");
  ownsDb = true;
  repo = await conectarUsuarios({ uri, nombreBase: dbName });
  sessions = await repo.conectarSesiones();
  // HU-14 integra el adaptador de partidos con el coordinador transaccional
  // del repositorio. La conexión directa a la colección omite esa dependencia.
  parties = await repo.conectarPartidos();
});

after(async () => {
  for (const server of servers) {
    server.closeAllConnections();
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
  await repo?.cerrar();
  if (ownsDb) await db.dropDatabase();
  await client.close();
});

async function account(rol = "USER") {
  const idUsuario = new ObjectId();
  const token = await firmarJwtDePrueba({ sub: idUsuario.toHexString() });
  const csrf = randomBytes(32).toString("base64url");
  await db.collection("usuarios").insertOne({ _id: idUsuario, nombre: "Cuenta HU-30 sintética", correo: `${randomUUID()}@example.test`, hashContrasena: "hash-ficticio-no-autenticable", rol, versionCredenciales: 0 });
  await sessionsCollection.insertOne({ _id: new ObjectId(), idUsuario, hashToken: hashJwtDePrueba(token), tokenCsrf: csrf, versionCredenciales: 0, fechaCreacion: new Date(), fechaExpiracion: new Date(Date.now() + 60_000) });
  return { idUsuario, token, csrf, cookie: `bmvision_sesion=${token}` };
}

async function party(owner, options = {}) {
  const item = { _id: new ObjectId(), idUsuario: owner.idUsuario, equipoLocal: "Equipo sintético local", equipoVisitante: "Equipo sintético visitante", fecha: "2026-04-04", ...options };
  await partiesCollection.insertOne(item);
  return item;
}

async function analysis(owner, item, { schemaVersion = 3, revision = 1, events = [shot("s1", "local", "gol", 1200), pass("p1", "local", 1500)], stats = statistics(1, 0, 1, 0, 1, 0), launches } = {}) {
  const doc = { _id: new ObjectId(), partidoId: item._id, idUsuario: owner.idUsuario, revision, estado: "completo", schemaVersion, motor: { pipeline: "hu30-sintetico", versionPipeline: "1", modelo: "fixture", versionModelo: "1", versionOpenCV: "4.x" }, procesadoEn: new Date(), estadisticas: stats };
  if (schemaVersion === 3) doc.eventos = events;
  if (schemaVersion === 2) doc.lanzamientos = launches ?? [{ id: "legacy-s1", equipo: "local", periodo: "primera_parte", resultado: "gol", estadoPosicion: "desconocida", posicion: null }];
  await analysesCollection.insertOne(doc);
  return doc;
}

async function startServer() {
  const server = createServer(crearApp({ crearUsuario: repo.crearUsuario, autenticacion: { configuracion: config, usuarios: repo, sesiones: sessions }, partidos: parties }));
  server.listen(0, host);
  await once(server, "listening");
  servers.push(server);
  return `http://${host}:${server.address().port}`;
}

function request(url, itemId, { cookie, method = "GET", query = "", rawBody, csrf, resource = "cronologia" } = {}) {
  const headers = { Origin: origin, ...(cookie ? { Cookie: cookie } : {}), ...(csrf ? { "X-CSRF-Token": csrf } : {}) };
  if (rawBody !== undefined) { headers["Content-Type"] = "application/json"; headers["Content-Length"] = String(Buffer.byteLength(rawBody)); }
  return new Promise((resolve, reject) => {
    const req = httpRequest(`${url}/api/v1/partidos/${itemId}${resource === "cronologia" ? "/cronologia" : ""}${query}`, { method, headers }, (response) => {
      const chunks = [];
      response.on("data", (part) => chunks.push(part));
      response.on("end", () => resolve({ status: response.statusCode, headers: new Headers(response.headers), body: Buffer.concat(chunks).toString("utf8") }));
    });
    req.once("error", reject);
    req.end(rawBody);
  });
}

function requestPath(url, path, { cookie, method = "GET", csrf } = {}) {
  return new Promise((resolve, reject) => {
    const req = httpRequest(`${url}${path}`, { method, headers: { Origin: origin, ...(cookie ? { Cookie: cookie } : {}), ...(csrf ? { "X-CSRF-Token": csrf } : {}) } }, (response) => {
      const chunks = [];
      response.on("data", (part) => chunks.push(part));
      response.on("end", () => resolve({ status: response.statusCode, headers: new Headers(response.headers), body: Buffer.concat(chunks).toString("utf8") }));
    });
    req.once("error", reject);
    req.end();
  });
}

async function getJson(response, status) {
  assert.equal(response.status, status);
  assert.equal(response.headers.get("cache-control"), "no-store");
  return response.body ? JSON.parse(response.body) : null;
}

test("HU30-I01 REST adapta schemas 1/2/3 y estados sin resultados, sin eventos y sin tiempos", async () => {
  const url = await startServer();
  const owner = await account();
  const old = await party(owner);
  await analysis(owner, old, { schemaVersion: 1, events: undefined, stats: statistics(0, 0, 0, 0, 0, 0) });
  assert.equal((await getJson(await request(url, old._id, { cookie: owner.cookie }), 200)).cronologia.estado, "sin_eventos_individuales");
  const legacy = await party(owner);
  await analysis(owner, legacy, { schemaVersion: 2, stats: statistics(1, 0, 0, 0, 0, 0) });
  const legacyEvent = (await getJson(await request(url, legacy._id, { cookie: owner.cookie }), 200)).cronologia.eventos[0];
  assert.equal(legacyEvent.tiempoVideoMs, null);
  assert.equal(legacyEvent.tiempoPartidoMs, null);
  const current = await party(owner);
  await analysis(owner, current, { events: [], stats: statistics(0, 0, 0, 0, 0, 0) });
  assert.equal((await getJson(await request(url, current._id, { cookie: owner.cookie }), 200)).cronologia.estado, "sin_eventos");
  const absent = await party(owner);
  assert.equal((await getJson(await request(url, absent._id, { cookie: owner.cookie }), 200)).cronologia.estado, "sin_resultados");
});

test("HU30-I02 exige sesión y oculta de forma uniforme partidos ajenos/inexistentes", async () => {
  const url = await startServer();
  const owner = await account();
  const other = await account("ADMIN");
  const item = await party(owner);
  const anonymous = await getJson(await request(url, item._id), 401);
  assert.ok(anonymous.mensaje);
  assert.equal((await getJson(await request(url, item._id, { cookie: "bmvision_sesion=token-invalido" }), 401)).mensaje.length > 0, true);
  const foreign = await getJson(await request(url, item._id, { cookie: other.cookie }), 404);
  const missing = await getJson(await request(url, new ObjectId(), { cookie: other.cookie }), 404);
  assert.deepEqual(foreign, missing);
});

test("HU30-I03 estadísticas, mapa HU-29 y cronología comparten la revisión publicada más reciente", async () => {
  const url = await startServer();
  const owner = await account();
  const item = await party(owner);
  await analysis(owner, item, { revision: 1, events: [shot("old", "local", "no_gol", 100)], stats: statistics(1, 0, 0, 0, 0, 0) });
  const newestStats = statistics(1, 0, 1, 0, 1, 0);
  await analysis(owner, item, { revision: 2, events: [shot("new", "local", "gol", 200), pass("pass-new", "local", 250)], stats: newestStats });
  const chronology = await getJson(await request(url, item._id, { cookie: owner.cookie }), 200);
  const visualizationResponse = await new Promise((resolve, reject) => httpRequest(`${url}/api/v1/partidos/${item._id}/analisis-visualizacion`, { headers: { Origin: origin, Cookie: owner.cookie } }, (response) => { const chunks = []; response.on("data", (part) => chunks.push(part)); response.on("end", () => resolve({ status: response.statusCode, headers: new Headers(response.headers), body: Buffer.concat(chunks).toString("utf8") })); }).on("error", reject).end());
  const visualization = await getJson(visualizationResponse, 200);
  assert.equal(chronology.revision, visualization.revision);
  assert.deepEqual(chronology.estadisticas, visualization.estadisticas);
  assert.deepEqual(chronology.cronologia.eventos.map((event) => event.id), ["new", "pass-new"]);
  assert.equal(visualization.localizaciones.lanzamientos.length, 1);
});

test("HU30-I04 rechaza query/cuerpo/ID incorrectos y devuelve error genérico", async () => {
  const url = await startServer();
  const owner = await account();
  const item = await party(owner);
  assert.equal((await getJson(await request(url, "invalid", { cookie: owner.cookie }), 400)).mensaje.length > 0, true);
  assert.equal((await getJson(await request(url, item._id, { cookie: owner.cookie, query: "?idUsuario=otro" }), 400)).mensaje.length > 0, true);
  assert.equal((await getJson(await request(url, item._id, { cookie: owner.cookie, rawBody: "{}" }), 400)).mensaje.length > 0, true);
  await analysis(owner, item, { schemaVersion: 3, events: [shot("bad-shot", "local", "gol")], stats: statistics(1, 0, 0, 0, 0, 0) });
  const invalidPublished = await getJson(await request(url, item._id, { cookie: owner.cookie }), 500);
  assert.equal(Object.keys(invalidPublished).length, 1);
  assert.doesNotMatch(JSON.stringify(invalidPublished), /bad-shot|mongo|local|visitante/i);
});

test("HU30-I05 conserva IDs únicos, eventos simultáneos y relojes independientes", async () => {
  const url = await startServer();
  const owner = await account();
  const item = await party(owner);
  const events = [shot("sim-b", "visitante", "no_gol", 5000), shot("sim-a", "local", "gol", 5000), pass("clock-only", "visitante", null)];
  await analysis(owner, item, { events, stats: statistics(1, 1, 1, 0, 0, 1) });
  const result = await getJson(await request(url, item._id, { cookie: owner.cookie }), 200);
  assert.deepEqual(result.cronologia.eventos.map((event) => event.id), ["sim-a", "sim-b", "clock-only"]);
  assert.equal(result.cronologia.eventos[0].tiempoVideoMs, result.cronologia.eventos[1].tiempoVideoMs);
  assert.equal(result.cronologia.eventos[0].tiempoPartidoMs, null);
  assert.equal(new Set(result.cronologia.eventos.map((event) => event.id)).size, 3);
  assert.deepEqual((await getJson(await request(url, item._id, { cookie: owner.cookie }), 200)).cronologia.eventos, result.cronologia.eventos);
});

test("HU30-I06 tras borrar partido propio desaparecen consulta y análisis sin eventos huérfanos", async () => {
  const url = await startServer();
  const owner = await account();
  const item = await party(owner);
  await analysis(owner, item);
  const deletion = await request(url, item._id, { cookie: owner.cookie, csrf: owner.csrf, method: "DELETE", resource: "partido" });
  assert.equal(deletion.status, 204);
  assert.equal((await getJson(await request(url, item._id, { cookie: owner.cookie }), 404)).mensaje.length > 0, true);
  assert.equal(await analysesCollection.countDocuments({ partidoId: item._id, idUsuario: owner.idUsuario }), 0);
});

test("HU30-I07 conflicto HU-21 preserva cuenta/partido y permite consultar su cronología", async () => {
  const url = await startServer();
  const owner = await account("USER");
  const admin = await account("ADMIN");
  const item = await party(owner);
  await analysis(owner, item);
  const conflict = await getJson(await requestPath(url, `/api/v1/usuarios/${owner.idUsuario}`, { cookie: admin.cookie, csrf: admin.csrf, method: "DELETE" }), 409);
  assert.equal(conflict.codigo, "PARTIDOS_ASOCIADOS");
  assert.ok(await db.collection("usuarios").findOne({ _id: owner.idUsuario }));
  const response = await getJson(await request(url, item._id, { cookie: owner.cookie }), 200);
  assert.equal(response.cronologia.eventos.length, 2);
  assert.equal(await analysesCollection.countDocuments({ partidoId: item._id, idUsuario: owner.idUsuario }), 1);
});
