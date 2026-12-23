import assert from "node:assert/strict";
import { entornoJwtDePrueba, firmarJwtDePrueba, hashJwtDePrueba } from "./jwt-fixture.mjs";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer, request as httpRequest } from "node:http";
import { after, before, test } from "node:test";
import { MongoClient, ObjectId } from "mongodb";
import { crearApp } from "../src/app.js";
import { leerConfiguracionAutenticacion } from "../src/configuracion-autenticacion.js";
import { conectarPartidos } from "../src/persistencia/partidos.js";
import { conectarUsuarios } from "../src/persistencia/usuarios.js";

const host = "127.0.0.1"; const origin = "http://127.0.0.1:5173";
const uri = "mongodb://127.0.0.1:27017/?serverSelectionTimeoutMS=2500";
const dbName = `bmvision_hu13_${randomUUID().replaceAll("-", "")}`;
const client = new MongoClient(uri, { monitorCommands: true }); const db = client.db(dbName);
const config = leerConfiguracionAutenticacion({ ...entornoJwtDePrueba, NODE_ENV: "test", AUTH_ORIGEN: origin, AUTH_PERMITIR_HTTP_LOCAL: "true" }, host);
const commands = []; const servers = []; let repo; let sessions; let partidos; let owned = false;
client.on("commandStarted", (event) => commands.push({ databaseName: event.databaseName, commandName: event.commandName, collection: event.command[event.commandName] }));
const partyCommands = () => commands.filter((c) => c.databaseName === dbName && c.collection === "partidos" && !["endSessions", "killCursors"].includes(c.commandName));
const resetPartyCommands = () => { commands.splice(0); };
async function server(adapter = partidos, authConfig = config) { const s = createServer(crearApp({ crearUsuario: repo.crearUsuario, autenticacion: { configuracion: authConfig, usuarios: repo, sesiones: sessions }, partidos: adapter })); s.listen(0, host); await once(s, "listening"); servers.push(s); return `http://${host}:${s.address().port}`; }
async function account({ role = "USER", userVersion = 0, sessionVersion = userVersion, expires = new Date(Date.now() + 60000), session = true } = {}) {
  const idUsuario = new ObjectId(); const token = await firmarJwtDePrueba({ sub: idUsuario.toHexString() }); const csrf = randomBytes(32).toString("base64url");
  await db.collection("usuarios").insertOne({ _id: idUsuario, nombre: "Ficticio", correo: `${randomUUID()}@example.test`, hashContrasena: "hash-no-real", rol: role, versionCredenciales: userVersion });
  if (session) await db.collection("sesiones").insertOne({ _id: new ObjectId(), idUsuario, hashToken: hashJwtDePrueba(token), tokenCsrf: csrf, versionCredenciales: sessionVersion, fechaCreacion: new Date(), fechaExpiracion: expires });
  return { idUsuario, token, csrf, cookie: `bmvision_sesion=${token}` };
}
function fixture(a, extra = {}) { return { _id: new ObjectId(), idUsuario: a.idUsuario, equipoLocal: "Local", equipoVisitante: "Visitante", fecha: "2025-03-08", fechaRegistro: new Date("2025-01-02T03:04:05.000Z"), interno: "no-modificar", ...extra }; }
const payload = (extra = {}) => ({ equipoLocal: "Nuevo local", equipoVisitante: "Nuevo visitante", fecha: "2026-03-10", ...extra });
function put(url, id, { account: a, body = payload(), cookie = a?.cookie, csrf = a?.csrf, originHeader = origin, headers = {}, query = "" } = {}) {
  const bytes = Buffer.from(typeof body === "string" ? body : JSON.stringify(body)); const headersOut = { "Content-Type": "application/json", "Content-Length": String(bytes.length), ...(cookie ? { Cookie: cookie } : {}), ...(csrf ? { "X-CSRF-Token": csrf } : {}), ...(originHeader ? { Origin: originHeader } : {}), ...headers };
  return new Promise((resolve, reject) => { const req = httpRequest(`${url}/api/v1/partidos/${encodeURIComponent(id)}${query}`, { method: "PUT", headers: headersOut }, (res) => { const chunks = []; res.on("data", (part) => chunks.push(part)); res.on("end", () => resolve(new Response(Buffer.concat(chunks).toString(), { status: res.statusCode, headers: res.headers }))); }); req.once("error", reject); req.end(bytes); });
}
async function response(r, status) { assert.equal(r.status, status); assert.equal(r.headers.get("cache-control"), "no-store"); return r.json(); }
async function insert(a, extra) { const p = fixture(a, extra); await db.collection("partidos").insertOne(p); return p; }
async function snapshot(id) { return db.collection("partidos").findOne({ _id: id }); }

before(async () => { await client.connect(); assert.equal(await db.listCollections({}, { nameOnly: true }).toArray().then((items) => items.length), 0, "base temporal debe ser nueva"); owned = true; repo = await conectarUsuarios({ uri, nombreBase: dbName }); sessions = await repo.conectarSesiones(); partidos = await repo.conectarPartidos(); });
after(async () => { for (const s of servers) { s.closeAllConnections(); await new Promise((resolve) => s.close(resolve)); } await repo?.cerrar(); if (owned) await db.dropDatabase(); await client.close(); });

test("HU13-I01 modifica partido propio, conserva campos internos y devuelve representación pública", async () => {
  const url = await server(); const a = await account(); const original = await insert(a, { ubicacion: "Vieja", marcador: { local: 1, visitante: 2 } });
  const out = await response(await put(url, original._id, { account: a, body: payload({ ubicacion: "Pabellón", marcador: { local: 3, visitante: 0 } }) }), 200);
  const stored = await snapshot(original._id); assert.equal(stored._id.toString(), original._id.toString()); assert.equal(stored.idUsuario.toString(), a.idUsuario.toString()); assert.equal(stored.fechaRegistro.getTime(), original.fechaRegistro.getTime()); assert.equal(stored.interno, "no-modificar");
  assert.equal(stored.equipoLocal, "Nuevo local"); assert.equal(stored.ubicacion, "Pabellón"); assert.deepEqual(stored.marcador, { local: 3, visitante: 0 });
  assert.deepEqual(out, { id: original._id.toString(), equipoLocal: "Nuevo local", equipoVisitante: "Nuevo visitante", fecha: "2026-03-10", ubicacion: "Pabellón", marcador: { local: 3, visitante: 0 } });
});

test("HU13-I02 permite eliminar ubicación por omisión y cadena vacía normalizada", async () => {
  const url = await server(); const a = await account(); const p = await insert(a, { ubicacion: "Pabellón" });
  await response(await put(url, p._id, { account: a, body: payload() }), 200); assert.equal(Object.hasOwn(await snapshot(p._id), "ubicacion"), false);
  await db.collection("partidos").updateOne({ _id: p._id }, { $set: { ubicacion: "Cancha" } });
  await response(await put(url, p._id, { account: a, body: payload({ ubicacion: "   " }) }), 200); assert.equal(Object.hasOwn(await snapshot(p._id), "ubicacion"), false);
});

test("HU13-I03 marcador omitido elimina resultado y 0-0 explícito se conserva", async () => {
  const url = await server(); const a = await account(); const p = await insert(a, { marcador: { local: 4, visitante: 1 } });
  await response(await put(url, p._id, { account: a, body: payload() }), 200); assert.equal(Object.hasOwn(await snapshot(p._id), "marcador"), false);
  const out = await response(await put(url, p._id, { account: a, body: payload({ marcador: { local: 0, visitante: 0 } }) }), 200);
  assert.deepEqual((await snapshot(p._id)).marcador, { local: 0, visitante: 0 }); assert.deepEqual(out.marcador, { local: 0, visitante: 0 });
});

test("HU13-I04 entradas inválidas/internas dan 400, conservan documento y no ejecutan comandos mutantes", async () => {
  const url = await server(); const a = await account(); const p = await insert(a, { marcador: { local: 1, visitante: 0 }, ubicacion: "Original" }); const beforeDoc = await snapshot(p._id);
  for (const bad of [payload({ marcador: { local: 1 } }), payload({ marcador: { local: -1, visitante: 0 } }), payload({ idUsuario: new ObjectId().toString() }), payload({ fechaRegistro: "hoy" }), payload({ desconocido: true })]) {
    resetPartyCommands(); await response(await put(url, p._id, { account: a, body: bad }), 400);
    const operations = partyCommands(); assert.deepEqual(await snapshot(p._id), beforeDoc); assert.equal(operations.length, 0);
  }
});

test("HU13-I05 propietario puede modificar solo su propio partido", async () => {
  const url = await server(); const a = await account(); const b = await account(); const own = await insert(a); const foreign = await insert(b); const foreignBefore = await snapshot(foreign._id);
  await response(await put(url, foreign._id, { account: a }), 404); assert.deepEqual(await snapshot(foreign._id), foreignBefore);
  await response(await put(url, own._id, { account: a }), 200); assert.equal((await snapshot(own._id)).equipoLocal, "Nuevo local");
});

test("HU13-I06 administrador también está limitado por propietario", async () => {
  const url = await server(); const admin = await account({ role: "ADMIN" }); const user = await account(); const own = await insert(admin); const foreign = await insert(user); const beforeDoc = await snapshot(foreign._id);
  await response(await put(url, foreign._id, { account: admin }), 404); assert.deepEqual(await snapshot(foreign._id), beforeDoc);
  await response(await put(url, own._id, { account: admin }), 200);
});

test("HU13-I07 inexistente y ajeno son 404 idénticos", async () => {
  const url = await server(); const a = await account(); const b = await account(); const foreign = await insert(b); const missing = new ObjectId();
  const one = await put(url, missing, { account: a }); const two = await put(url, foreign._id, { account: a });
  assert.equal(one.status, 404); assert.equal(two.status, 404); assert.equal(await one.text(), await two.text()); assert.equal(one.headers.get("cache-control"), "no-store");
});

test("HU13-I08 ausencia de sesión devuelve 401 y no consulta ni muta partidos", async () => {
  const url = await server(); const a = await account(); const p = await insert(a); const beforeDoc = await snapshot(p._id); resetPartyCommands();
  await response(await put(url, p._id, { account: a, cookie: "" }), 401); const operations = partyCommands(); assert.deepEqual(await snapshot(p._id), beforeDoc); assert.equal(operations.length, 0);
});

test("HU13-I09 cookie inválida devuelve 401 sin operación sobre partidos", async () => {
  const url = await server(); const a = await account(); const p = await insert(a); const beforeDoc = await snapshot(p._id); resetPartyCommands();
  await response(await put(url, p._id, { account: a, cookie: "bmvision_sesion=token-invalido" }), 401); const operations = partyCommands(); assert.deepEqual(await snapshot(p._id), beforeDoc); assert.equal(operations.length, 0);
});

test("HU13-I10 sesión caducada devuelve 401 sin operación sobre partidos", async () => {
  const url = await server(); const a = await account({ expires: new Date(0) }); const p = await insert(a); const beforeDoc = await snapshot(p._id); resetPartyCommands();
  await response(await put(url, p._id, { account: a }), 401); const operations = partyCommands(); assert.deepEqual(await snapshot(p._id), beforeDoc); assert.equal(operations.length, 0);
});

test("HU13-I11 sesión revocada y versión obsoleta son rechazadas sin operaciones de partido", async () => {
  const url = await server(); const revoked = await account({ session: false }); const stale = await account({ userVersion: 1, sessionVersion: 0 }); const a = await account(); const p = await insert(a); const beforeDoc = await snapshot(p._id); resetPartyCommands();
  await response(await put(url, p._id, { account: revoked }), 401); await response(await put(url, p._id, { account: stale }), 401); const operations = partyCommands(); assert.deepEqual(await snapshot(p._id), beforeDoc); assert.equal(operations.length, 0);
});

test("HU13-I12 origen, transporte y Fetch Metadata inválidos no acceden a partidos", async () => {
  const url = await server(); const a = await account(); const p = await insert(a); const beforeDoc = await snapshot(p._id);
  for (const opts of [{ originHeader: null }, { originHeader: "http://attacker.example" }, { headers: { "Sec-Fetch-Site": "same-site" } }, { headers: { "Sec-Fetch-Site": "cross-site" } }]) {
    resetPartyCommands(); await response(await put(url, p._id, { account: a, ...opts }), 403); const operations = partyCommands(); assert.deepEqual(await snapshot(p._id), beforeDoc); assert.equal(operations.length, 0);
  }
  const secureConfig = leerConfiguracionAutenticacion({ ...entornoJwtDePrueba, NODE_ENV: "test", AUTH_ORIGEN: "https://127.0.0.1:5173" }, host);
  const secureUrl = await server(partidos, secureConfig);
  resetPartyCommands();
  await response(await put(secureUrl, p._id, { account: a, cookie: `__Host-bmvision_sesion=${a.token}`, originHeader: "https://127.0.0.1:5173", headers: { "X-Forwarded-Proto": "http" } }), 403);
  const transportOps = partyCommands(); assert.deepEqual(await snapshot(p._id), beforeDoc); assert.equal(transportOps.length, 0);
});

test("HU13-I13 CSRF ausente e inválido rechazan sin consultar partidos", async () => {
  const url = await server(); const a = await account(); const p = await insert(a); const beforeDoc = await snapshot(p._id);
  for (const csrf of [null, "token-invalido"]) { resetPartyCommands(); await response(await put(url, p._id, { account: a, csrf }), 403); const operations = partyCommands(); assert.deepEqual(await snapshot(p._id), beforeDoc); assert.equal(operations.length, 0); }
});

test("HU13-I14 token CSRF de otra sesión se rechaza y el propio permite actualizar", async () => {
  const url = await server(); const a = await account(); const b = await account(); const p = await insert(a); const beforeDoc = await snapshot(p._id); resetPartyCommands();
  await response(await put(url, p._id, { account: a, csrf: b.csrf }), 403); const operations = partyCommands(); assert.deepEqual(await snapshot(p._id), beforeDoc); assert.equal(operations.length, 0);
  await response(await put(url, p._id, { account: a }), 200); assert.equal((await snapshot(p._id)).equipoLocal, "Nuevo local");
});

test("HU13-I15 respuestas de éxito, validación, ID, sesión, CSRF, 404, parser y 500 son no-store", async () => {
  const url = await server(); const a = await account(); const p = await insert(a); const broken = await server({ actualizarPartidoPorIdYUsuario: async () => { throw Error("mongo secreto"); } });
  const samples = [await put(url, p._id, { account: a }), await put(url, p._id, { account: a, body: payload({ marcador: {} }) }), await put(url, "bad", { account: a }), await put(url, p._id, { account: a, cookie: "" }), await put(url, p._id, { account: a, csrf: "bad" }), await put(url, new ObjectId(), { account: a }), await put(url, p._id, { account: a, body: "{" }), await put(broken, p._id, { account: a })];
  assert.deepEqual(samples.map((r) => r.status), [200, 400, 400, 401, 403, 404, 400, 500]); for (const r of samples) assert.equal(r.headers.get("cache-control"), "no-store");
});

test("HU13-I16 PUT válido genera un findAndModify atómico y no una lectura posterior", async () => {
  const monitoredAdapter = await conectarPartidos(db); const url = await server(monitoredAdapter); const a = await account(); const p = await insert(a); resetPartyCommands();
  await response(await put(url, p._id, { account: a }), 200);
  const operations = partyCommands(); assert.deepEqual(operations.map((c) => c.commandName), ["findAndModify"]); assert.equal(operations[0].collection, "partidos");
});

test("HU13-I17 escrituras secuenciales aplican last write wins sin 409", async () => {
  const url = await server(); const a = await account(); const p = await insert(a);
  const first = await response(await put(url, p._id, { account: a, body: payload({ equipoLocal: "Primero" }) }), 200);
  const second = await response(await put(url, p._id, { account: a, body: payload({ equipoLocal: "Segundo" }) }), 200);
  assert.equal(first.equipoLocal, "Primero"); assert.equal(second.equipoLocal, "Segundo"); assert.equal((await snapshot(p._id)).equipoLocal, "Segundo");
});

test("HU13-I18 fallo interno del adaptador da 500 genérico sin filtrar detalles", async () => {
  const broken = await server({ actualizarPartidoPorIdYUsuario: async () => { throw Error("mongodb://secret.internal"); } }); const a = await account(); const p = await insert(a);
  const r = await put(broken, p._id, { account: a }); const out = await response(r, 500); assert.doesNotMatch(JSON.stringify(out), /secret|mongodb/i);
});

