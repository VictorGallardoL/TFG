import assert from "node:assert/strict";
import { entornoJwtDePrueba, firmarJwtDePrueba, hashJwtDePrueba } from "./jwt-fixture.mjs";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer, request as httpRequest } from "node:http";
import { after, before, test } from "node:test";
import { MongoClient, ObjectId } from "mongodb";
import { crearApp } from "../src/app.js";
import { leerConfiguracionAutenticacion } from "../src/configuracion-autenticacion.js";
import { conectarUsuarios } from "../src/persistencia/usuarios.js";

const host = "127.0.0.1";
const origen = "http://127.0.0.1:5173";
const uri = "mongodb://127.0.0.1:27017/?serverSelectionTimeoutMS=2500";
const dbName = `bmvision_hu12_${randomUUID().replaceAll("-", "")}`;
const client = new MongoClient(uri, { monitorCommands: true });
const db = client.db(dbName);
const config = leerConfiguracionAutenticacion({ ...entornoJwtDePrueba, NODE_ENV: "test", AUTH_ORIGEN: origen, AUTH_PERMITIR_HTTP_LOCAL: "true" }, host);
const mongoCommands = [];
const servers = [];
let repo;
let sessions;
let partidos;
let dbOwned = false;

client.on("commandStarted", (event) => mongoCommands.push({ databaseName: event.databaseName, commandName: event.commandName, collection: event.command[event.commandName] }));

async function startServer(partidosAdapter = partidos) {
  const server = createServer(crearApp({ crearUsuario: repo.crearUsuario, autenticacion: { configuracion: config, usuarios: repo, sesiones: sessions }, partidos: partidosAdapter }));
  server.listen(0, host);
  await once(server, "listening");
  servers.push(server);
  return `http://${host}:${server.address().port}`;
}

async function createAccount({ role = "USER", userVersion = 0, sessionVersion = userVersion, expiresAt = new Date(Date.now() + 60_000), insertSession = true } = {}) {
  const idUsuario = new ObjectId();
  const token = await firmarJwtDePrueba({ sub: idUsuario.toHexString() });
  const hashToken = hashJwtDePrueba(token);
  await db.collection("usuarios").insertOne({ _id: idUsuario, nombre: `Cuenta ${role}`, correo: `${randomUUID()}@example.test`, hashContrasena: "hash-ficticio", rol: role, versionCredenciales: userVersion });
  if (insertSession) await db.collection("sesiones").insertOne({ _id: new ObjectId(), idUsuario, hashToken, versionCredenciales: sessionVersion, fechaCreacion: new Date(), fechaExpiracion: expiresAt });
  return { idUsuario, token, cookie: `bmvision_sesion=${token}` };
}

function partido(idUsuario, extra = {}) {
  return { _id: new ObjectId(), idUsuario, equipoLocal: "Local", equipoVisitante: "Visitante", fecha: "2025-03-08", fechaRegistro: new Date(), interno: "no-exponer", ...extra };
}

function get(url, { id, account, query = "", cookie = account?.cookie, origin = origen, headers = {}, body } = {}) {
  const path = `/api/v1/partidos${id === undefined ? "" : `/${encodeURIComponent(id)}`}${query}`;
  const requestHeaders = { ...(cookie ? { Cookie: cookie } : {}), ...(origin ? { Origin: origin } : {}), ...headers };
  if (body === undefined) return fetch(`${url}${path}`, { method: "GET", headers: requestHeaders, signal: AbortSignal.timeout(10_000) });
  const bytes = Buffer.from(body);
  requestHeaders["Content-Type"] ??= "application/json";
  requestHeaders["Content-Length"] = String(bytes.length);
  return new Promise((resolve, reject) => {
    const request = httpRequest(`${url}${path}`, { method: "GET", headers: requestHeaders }, (response) => {
      const chunks = [];
      response.on("data", (chunk) => chunks.push(chunk));
      response.on("end", () => resolve(new Response(Buffer.concat(chunks).toString(), { status: response.statusCode, headers: response.headers })));
    });
    request.setTimeout(10_000, () => request.destroy(new Error("request timeout")));
    request.once("error", reject);
    request.end(bytes);
  });
}

async function body(response, status) {
  assert.equal(response.status, status);
  assert.equal(response.headers.get("cache-control"), "no-store");
  return response.json();
}

async function addOwnedPartido(account, fields = {}) {
  const doc = partido(account.idUsuario, fields);
  await db.collection("partidos").insertOne(doc);
  return doc;
}

function countPartidosReads() {
  return mongoCommands.filter((entry) => entry.databaseName === dbName && entry.collection === "partidos" && entry.commandName === "find").length;
}

before(async () => {
  await client.connect();
  assert.equal((await db.listCollections({}, { nameOnly: true }).toArray()).length, 0, "la base aleatoria ya contiene colecciones; no se reutiliza ni elimina");
  dbOwned = true;
  repo = await conectarUsuarios({ uri, nombreBase: dbName });
  sessions = await repo.conectarSesiones();
  partidos = await repo.conectarPartidos();
});

after(async () => {
  for (const server of servers) { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); }
  await repo?.cerrar();
  if (dbOwned) await db.dropDatabase();
  await client.close();
});

test("HU12-I01 un usuario obtiene su partido propio con objeto directo y allowlist", async () => {
  const url = await startServer();
  const account = await createAccount();
  const stored = await addOwnedPartido(account, { ubicacion: "Pabellón", marcador: { local: 2, visitante: 1 } });
  const response = await get(url, { id: stored._id.toString(), account });
  const result = await body(response, 200);
  assert.deepEqual(Object.keys(result).sort(), ["id", "equipoLocal", "equipoVisitante", "fecha", "ubicacion", "marcador"].sort());
  assert.deepEqual(result, { id: stored._id.toString(), equipoLocal: "Local", equipoVisitante: "Visitante", fecha: "2025-03-08", ubicacion: "Pabellón", marcador: { local: 2, visitante: 1 } });
  for (const key of ["idUsuario", "fechaRegistro", "interno", "_id"]) assert.equal(Object.hasOwn(result, key), false);
});

test("HU12-I02 usuarios y administradores solo consultan partidos de su propietario", async () => {
  const url = await startServer();
  const accounts = [await createAccount({ role: "USER" }), await createAccount({ role: "USER" }), await createAccount({ role: "ADMIN" })];
  const docs = await Promise.all(accounts.map((account, i) => addOwnedPartido(account, { equipoLocal: `Equipo ${i}` })));
  for (let i = 0; i < accounts.length; i += 1) {
    const own = await body(await get(url, { id: docs[i]._id.toString(), account: accounts[i] }), 200);
    assert.equal(own.equipoLocal, `Equipo ${i}`);
    const foreign = await body(await get(url, { id: docs[(i + 1) % docs.length]._id.toString(), account: accounts[i] }), 404);
    assert.deepEqual(Object.keys(foreign), ["mensaje"]);
  }
});

test("HU12-I03 partido inexistente y ajeno dan el mismo 404 y no-store", async () => {
  const url = await startServer();
  const owner = await createAccount();
  const other = await createAccount();
  const foreign = await addOwnedPartido(owner);
  const missingId = new ObjectId().toString();
  const absentResponse = await get(url, { id: missingId, account: other });
  const foreignResponse = await get(url, { id: foreign._id.toString(), account: other });
  assert.equal(absentResponse.status, 404);
  assert.equal(foreignResponse.status, 404);
  assert.equal(absentResponse.headers.get("cache-control"), "no-store");
  assert.equal(foreignResponse.headers.get("cache-control"), "no-store");
  const absentText = await absentResponse.text();
  const foreignText = await foreignResponse.text();
  assert.equal(foreignText, absentText);
});

test("HU12-I04 entradas inválidas y opciones no admitidas no consultan la colección partidos", async () => {
  const url = await startServer();
  const account = await createAccount();
  const start = countPartidosReads();
  for (const id of [" ", "a".repeat(23), "a".repeat(25), "z".repeat(24)]) await body(await get(url, { id, account }), 400);
  await body(await get(url, { id: new ObjectId().toString(), account, query: "?idUsuario=privado" }), 400);
  const payload = JSON.stringify({ idUsuario: new ObjectId().toString() });
  await body(await get(url, { id: new ObjectId().toString(), account, body: payload }), 400);
  assert.equal(countPartidosReads() - start, 0, "autenticación consulta sesiones/usuarios; estos rechazos no consultan partidos");
});

test("HU12-I05 cookie ausente, inválida, revocada, caducada y versión obsoleta son 401", async () => {
  const url = await startServer();
  const noCookie = await createAccount();
  const invalid = await createAccount();
  const revoked = await createAccount({ insertSession: false });
  const expired = await createAccount({ expiresAt: new Date(0) });
  const stale = await createAccount({ userVersion: 1, sessionVersion: 0 });
  const start = countPartidosReads();
  for (const options of [
    { cookie: "" },
    { cookie: "bmvision_sesion=token-invalido" },
    { account: revoked },
    { account: expired },
    { account: stale },
  ]) {
    const response = await get(url, { id: new ObjectId().toString(), account: noCookie, ...options });
    const json = await body(response, 401);
    assert.equal(typeof json.mensaje, "string");
  }
  assert.equal(countPartidosReads() - start, 0);
});

test("HU12-I06 GET sin CSRF funciona y los controles de Origin/transporte siguen activos", async () => {
  const url = await startServer();
  const account = await createAccount();
  const stored = await addOwnedPartido(account);
  await body(await get(url, { id: stored._id.toString(), account, headers: { "Sec-Fetch-Site": "same-origin" } }), 200);
  for (const options of [
    { origin: "http://attacker.example" },
    { headers: { "Sec-Fetch-Site": "cross-site" } },
    { headers: { "Sec-Fetch-Site": "same-site" } },
  ]) await body(await get(url, { id: stored._id.toString(), account, ...options }), 401);
});

test("HU12-I07 Mongo proyecta campos públicos y conserva opcionales y 0-0 explícito", async () => {
  const url = await startServer();
  const account = await createAccount();
  const withScore = await addOwnedPartido(account, { ubicacion: "Pabellón", marcador: { local: 0, visitante: 0 } });
  const unknown = await addOwnedPartido(account);
  const first = await body(await get(url, { id: withScore._id.toString(), account }), 200);
  const second = await body(await get(url, { id: unknown._id.toString(), account }), 200);
  assert.deepEqual(first.marcador, { local: 0, visitante: 0 });
  assert.equal(first.ubicacion, "Pabellón");
  assert.equal(Object.hasOwn(second, "marcador"), false);
  assert.equal(Object.hasOwn(second, "ubicacion"), false);
  for (const result of [first, second]) for (const key of ["idUsuario", "fechaRegistro", "interno", "_id"]) assert.equal(Object.hasOwn(result, key), false);
});

test("HU12-I08 un fallo real del adaptador da 500 genérico no-store", async () => {
  const url = await startServer({ buscarPartidoPorIdYUsuario: async () => { throw new Error("detalle de servidor Mongo confidencial"); } });
  const account = await createAccount();
  const response = await get(url, { id: new ObjectId().toString(), account });
  const result = await body(response, 500);
  assert.deepEqual(Object.keys(result), ["mensaje"]);
  assert.doesNotMatch(JSON.stringify(result), /confidencial|Mongo/);
});

test("HU12-I09 todas las respuestas del endpoint incluyen Cache-Control no-store", async () => {
  const url = await startServer();
  const account = await createAccount();
  const stored = await addOwnedPartido(account);
  const other = await createAccount();
  const responses = [
    await get(url, { id: stored._id.toString(), account }),
    await get(url, { id: "malformado", account }),
    await get(url, { id: stored._id.toString(), cookie: "" }),
    await get(url, { id: new ObjectId().toString(), account }),
    await get(url, { id: stored._id.toString(), account: other, headers: { "Sec-Fetch-Site": "cross-site" } }),
    await get(await startServer({ buscarPartidoPorIdYUsuario: async () => { throw new Error("interno"); } }), { id: stored._id.toString(), account }),
  ];
  assert.deepEqual(responses.map((response) => response.status), [200, 400, 401, 404, 401, 500]);
  for (const response of responses) {
    assert.equal(response.headers.get("cache-control"), "no-store", `status ${response.status}`);
    await response.body?.cancel();
  }
});
