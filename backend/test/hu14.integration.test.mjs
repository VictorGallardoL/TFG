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
const origin = "http://127.0.0.1:5173";
const uri = process.env.HU14_MONGODB_URI ?? "mongodb://127.0.0.1:27018/?serverSelectionTimeoutMS=3000";
const dbName = `bmvision_hu14_${randomUUID().replaceAll("-", "")}`;
const client = new MongoClient(uri);
const db = client.db(dbName);
const config = leerConfiguracionAutenticacion({ ...entornoJwtDePrueba,
  NODE_ENV: "test",
  AUTH_ORIGEN: origin,
  AUTH_PERMITIR_HTTP_LOCAL: "true",
}, host);
const deleteCalls = [];
const servers = [];
let repo;
let sesiones;
let partidos;
let owned = false;

function resetDeleteCalls() {
  deleteCalls.length = 0;
}

async function startServer(adapter = partidos) {
  const adapterConSpy = {
    ...adapter,
    eliminarPartidoPorIdYUsuario(idPartido, idUsuario) {
      deleteCalls.push({ idPartido, idUsuario });
      return adapter.eliminarPartidoPorIdYUsuario(idPartido, idUsuario);
    },
  };
  const app = crearApp({
    crearUsuario: repo.crearUsuario,
    autenticacion: { configuracion: config, usuarios: repo, sesiones },
    partidos: adapterConSpy,
  });
  const server = createServer(app);
  server.listen(0, host);
  await once(server, "listening");
  servers.push(server);
  return `http://${host}:${server.address().port}`;
}

async function account({
  role = "USER",
  userVersion = 0,
  sessionVersion = userVersion,
  expires = new Date(Date.now() + 60_000),
  session = true,
} = {}) {
  const idUsuario = new ObjectId();
  const token = await firmarJwtDePrueba({ sub: idUsuario.toHexString() });
  const csrf = randomBytes(32).toString("base64url");
  await db.collection("usuarios").insertOne({
    _id: idUsuario,
    nombre: "Ficticio",
    correo: `${randomUUID()}@example.test`,
    hashContrasena: "hash-no-real",
    rol: role,
    versionCredenciales: userVersion,
  });
  if (session) {
    await db.collection("sesiones").insertOne({
      _id: new ObjectId(),
      idUsuario,
      hashToken: hashJwtDePrueba(token),
      tokenCsrf: csrf,
      versionCredenciales: sessionVersion,
      fechaCreacion: new Date(),
      fechaExpiracion: expires,
    });
  }
  return { idUsuario, token, csrf, cookie: `bmvision_sesion=${token}` };
}

async function insertParty(owner) {
  const partido = {
    _id: new ObjectId(),
    idUsuario: owner.idUsuario,
    equipoLocal: "Club Ficticio Local",
    equipoVisitante: "Club Ficticio Visitante",
    fecha: "2026-03-10",
    fechaRegistro: new Date("2026-02-01T10:00:00.000Z"),
    marcador: { local: 27, visitante: 24 },
  };
  await db.collection("partidos").insertOne(partido);
  return partido;
}

function send(url, method, id = "", options = {}) {
  const query = options.query ?? "";
  const path = id ? `/api/v1/partidos/${encodeURIComponent(id)}${query}` : `/api/v1/partidos${query}`;
  const bodyPresent = Object.hasOwn(options, "body");
  const bytes = bodyPresent
    ? Buffer.from(typeof options.body === "string" ? options.body : JSON.stringify(options.body))
    : Buffer.alloc(0);
  const accountCookie = options.cookie === undefined ? options.account?.cookie : options.cookie;
  const headers = {
    ...(bodyPresent ? { "Content-Type": options.contentType ?? "application/json", "Content-Length": String(bytes.length) } : {}),
    ...(accountCookie ? { Cookie: accountCookie } : {}),
    ...(options.csrf !== null && (options.csrf ?? options.account?.csrf)
      ? { "X-CSRF-Token": options.csrf ?? options.account?.csrf }
      : {}),
    ...(options.originHeader === null ? {} : { Origin: options.originHeader ?? origin }),
    ...options.headers,
  };

  return new Promise((resolve, reject) => {
    const request = httpRequest(`${url}${path}`, { method, headers }, (response) => {
      const chunks = [];
      response.on("data", (part) => chunks.push(part));
      response.on("end", () => resolve({
        status: response.statusCode,
        headers: new Headers(response.headers),
        text: Buffer.concat(chunks).toString(),
      }));
    });
    request.once("error", reject);
    request.end(bytes);
  });
}

async function json(response) {
  return response.text ? JSON.parse(response.text) : null;
}

function assertNoStore(response) {
  assert.equal(response.headers.get("cache-control"), "no-store");
}

async function getParty(id) {
  return db.collection("partidos").findOne({ _id: id });
}

before(async () => {
  await client.connect();
  assert.equal(await db.listCollections({}, { nameOnly: true }).toArray().then((items) => items.length), 0,
    "la base HU-14 aleatoria debe comenzar vacía");
  owned = true;
  repo = await conectarUsuarios({ uri, nombreBase: dbName });
  sesiones = await repo.conectarSesiones();
  partidos = await repo.conectarPartidos();
});

after(async () => {
  for (const server of servers) {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
  await repo?.cerrar();
  if (owned) await db.dropDatabase();
  await client.close();
});

test("HU14-01 elimina un partido propio, confirma 204 y persiste la ausencia", async () => {
  const url = await startServer();
  const owner = await account();
  const partido = await insertParty(owner);
  const analisis = db.collection("analisisPartidos");
  await analisis.insertMany([1, 2].map((revision) => ({
    _id: new ObjectId(),
    partidoId: partido._id,
    idUsuario: owner.idUsuario,
    revision,
    estado: "completo",
    schemaVersion: 1,
    motor: { pipeline: "test-hu14", versionPipeline: "1", modelo: "fixture", versionModelo: "1", versionOpenCV: "4.x" },
    procesadoEn: new Date(`2026-03-10T10:0${revision}:00.000Z`),
    estadisticas: {
      local: { lanzamientos: revision, golesDetectados: 0, pases: 1 },
      visitante: { lanzamientos: 0, golesDetectados: 0, pases: 1 },
    },
  })));
  resetDeleteCalls();

  const result = await send(url, "DELETE", partido._id.toString(), { account: owner });
  assert.equal(result.status, 204);
  assert.equal(result.text, "");
  assertNoStore(result);
  assert.equal(deleteCalls.length, 1, "el endpoint invoca una sola operación de persistencia");
  assert.deepEqual(deleteCalls[0], { idPartido: partido._id.toString(), idUsuario: owner.idUsuario });
  assert.equal(await getParty(partido._id), null);
  assert.equal(await analisis.countDocuments({ partidoId: partido._id }), 0, "HU-14 purga todas las revisiones en la misma operación de borrado");

  const detail = await send(url, "GET", partido._id.toString(), { account: owner });
  assert.equal(detail.status, 404);
  assertNoStore(detail);
  const list = await send(url, "GET", "", { account: owner });
  assert.equal(list.status, 200);
  assert.deepEqual((await json(list)).partidos, []);
});

test("HU14-02 un partido ajeno responde igual para USER, ADMIN e inexistente y permanece intacto", async () => {
  const url = await startServer();
  const owner = await account({ role: "USER" });
  const user = await account({ role: "USER" });
  const admin = await account({ role: "ADMIN" });
  const partido = await insertParty(owner);
  const missingId = new ObjectId();

  const fromUser = await send(url, "DELETE", partido._id.toString(), { account: user });
  const fromAdmin = await send(url, "DELETE", partido._id.toString(), { account: admin });
  const missing = await send(url, "DELETE", missingId.toString(), { account: user });
  for (const response of [fromUser, fromAdmin, missing]) {
    assert.equal(response.status, 404);
    assertNoStore(response);
  }
  assert.equal(fromUser.text, fromAdmin.text);
  assert.equal(fromUser.text, missing.text);
  assert.deepEqual(await getParty(partido._id), partido);
});

test("HU14-03 sesión ausente, revocada, caducada y con versión obsoleta devuelve 401 sin borrar", async () => {
  const url = await startServer();
  const owner = await account();
  const partido = await insertParty(owner);
  const revoked = await account({ session: false });
  const expired = await account({ expires: new Date(0) });
  const staleVersion = await account({ userVersion: 1, sessionVersion: 0 });
  resetDeleteCalls();

  const responses = [
    await send(url, "DELETE", partido._id.toString(), { cookie: null, csrf: null }),
    await send(url, "DELETE", partido._id.toString(), { account: revoked }),
    await send(url, "DELETE", partido._id.toString(), { account: expired }),
    await send(url, "DELETE", partido._id.toString(), { account: staleVersion }),
  ];
  for (const response of responses) {
    assert.equal(response.status, 401);
    assertNoStore(response);
  }
  assert.equal(deleteCalls.length, 0, "la autenticación rechaza antes de invocar el adaptador de partidos");
  assert.deepEqual(await getParty(partido._id), partido);
});

test("HU14-04 origen, Fetch Metadata y CSRF inválidos se rechazan antes del borrado", async () => {
  const url = await startServer();
  const owner = await account();
  const partido = await insertParty(owner);
  const otherSession = await account();
  const securityCases = [
    { originHeader: "http://attacker.example" },
    { originHeader: null },
    { headers: { "Sec-Fetch-Site": "same-site" } },
    { headers: { "Sec-Fetch-Site": "cross-site" } },
    { csrf: null },
    { csrf: "token-invalido" },
    { csrf: otherSession.csrf },
  ];
  resetDeleteCalls();

  for (const options of securityCases) {
    const response = await send(url, "DELETE", partido._id.toString(), { account: owner, ...options });
    assert.equal(response.status, 403);
    assertNoStore(response);
  }
  assert.equal(deleteCalls.length, 0);
  assert.deepEqual(await getParty(partido._id), partido);
});

test("HU14-05 ID, cuerpo y query inválidos dan 400; 404 ajeno e inexistente son idénticos", async () => {
  const url = await startServer();
  const owner = await account();
  const other = await account();
  const partido = await insertParty(owner);
  const invalidCases = [
    await send(url, "DELETE", "no-es-objectid", { account: owner }),
    await send(url, "DELETE", partido._id.toString(), { account: owner, query: "?idUsuario=otro" }),
    await send(url, "DELETE", partido._id.toString(), { account: owner, body: { noAdmitido: true } }),
  ];
  for (const response of invalidCases) {
    assert.equal(response.status, 400);
    assertNoStore(response);
    const body = await json(response);
    assert.equal(typeof body?.mensaje, "string");
    assert.match(body.mensaje, /petición|identificador/i);
  }
  assert.equal(deleteCalls.length, 0, "la validación previa no invoca la persistencia");

  const foreign = await send(url, "DELETE", partido._id.toString(), { account: other });
  const missing = await send(url, "DELETE", new ObjectId().toString(), { account: other });
  assert.equal(foreign.status, 404);
  assert.equal(missing.status, 404);
  assertNoStore(foreign);
  assertNoStore(missing);
  assert.equal(foreign.text, missing.text);
  assert.equal(deleteCalls.length, 2, "solo los IDs sintácticamente válidos alcanzan la operación filtrada");
  assert.deepEqual(await getParty(partido._id), partido);
});

