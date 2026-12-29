import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer, request as httpRequest } from "node:http";
import { after, before, test } from "node:test";
import { MongoClient, ObjectId } from "mongodb";
import { crearApp } from "../src/app.js";
import { leerConfiguracionAutenticacion } from "../src/configuracion-autenticacion.js";
import { conectarPartidos } from "../src/persistencia/partidos.js";
import { conectarUsuarios } from "../src/persistencia/usuarios.js";
import { entornoJwtDePrueba, firmarJwtDePrueba, hashJwtDePrueba } from "./jwt-fixture.mjs";

const host = "127.0.0.1";
const origin = "http://127.0.0.1:5173";
const uri = process.env.BMVISION_HU27_TEST_URI;
assert.ok(uri, "Define BMVISION_HU27_TEST_URI con el replica set aislado en localhost:27018.");
assert.equal(new URL(uri).searchParams.get("replicaSet"), "bmvisionHU21");
assert.equal(new URL(uri).hostname, "localhost");
assert.equal(new URL(uri).port, "27018");

const dbName = `bmvision_hu27_${randomUUID().replaceAll("-", "")}`;
const client = new MongoClient(uri, { connectTimeoutMS: 5000, serverSelectionTimeoutMS: 5000 });
const db = client.db(dbName);
const partiesCollection = db.collection("partidos");
const analysesCollection = db.collection("analisisPartidos");
const sessionsCollection = db.collection("sesiones");
const servers = [];
const config = leerConfiguracionAutenticacion({
  ...entornoJwtDePrueba,
  NODE_ENV: "test",
  AUTH_ORIGEN: origin,
  AUTH_PERMITIR_HTTP_LOCAL: "true",
}, host);
const transactionOptions = {
  readPreference: "primary",
  readConcern: { level: "snapshot" },
  writeConcern: { w: "majority" },
};
let repo;
let sessions;
let parties;
let owned = false;

function stats(seed = 0) {
  return {
    local: { lanzamientos: 18 + seed, golesDetectados: 12 + seed, pases: 143 + seed },
    visitante: { lanzamientos: 15 + seed, golesDetectados: 10 + seed, pases: 129 + seed },
  };
}

async function account({ role = "USER", session = true, expires = new Date(Date.now() + 60_000) } = {}) {
  const idUsuario = new ObjectId();
  const token = await firmarJwtDePrueba({ sub: idUsuario.toHexString() });
  const csrf = randomBytes(32).toString("base64url");
  await db.collection("usuarios").insertOne({
    _id: idUsuario,
    nombre: `Cuenta sintética ${role}`,
    correo: `${randomUUID()}@example.test`,
    hashContrasena: "hash-no-real-sintetico",
    rol: role,
    versionCredenciales: 0,
  });
  if (session) {
    await sessionsCollection.insertOne({
      _id: new ObjectId(),
      idUsuario,
      hashToken: hashJwtDePrueba(token),
      tokenCsrf: csrf,
      versionCredenciales: 0,
      fechaCreacion: new Date(),
      fechaExpiracion: expires,
    });
  }
  return { idUsuario, token, csrf, cookie: `bmvision_sesion=${token}` };
}

async function insertParty(owner, extra = {}) {
  const party = {
    _id: new ObjectId(),
    idUsuario: owner.idUsuario,
    equipoLocal: "Equipo Sintético Local",
    equipoVisitante: "Equipo Sintético Visitante",
    fecha: "2026-04-04",
    marcador: { local: 27, visitante: 24 },
    ...extra,
  };
  await partiesCollection.insertOne(party);
  return party;
}

async function insertAnalysis(party, ownerId, { revision = 1, estado = "completo", estadisticas = stats(), ...extra } = {}) {
  const analysis = {
    _id: new ObjectId(),
    partidoId: party._id,
    idUsuario: ownerId,
    revision,
    estado,
    schemaVersion: 1,
    motor: {
      pipeline: "fixture-sintetico-hu27",
      versionPipeline: "1.0.0",
      modelo: "fixture-yolo-sintetico",
      versionModelo: "1.0.0",
      versionOpenCV: "4.x",
    },
    procesadoEn: new Date("2026-04-04T12:00:00.000Z"),
    estadisticas,
    ...extra,
  };
  await analysesCollection.insertOne(analysis);
  return analysis;
}

async function startServer(adapter = parties) {
  const app = crearApp({
    crearUsuario: repo.crearUsuario,
    autenticacion: { configuracion: config, usuarios: repo, sesiones: sessions },
    partidos: adapter,
  });
  const server = createServer(app);
  server.listen(0, host);
  await once(server, "listening");
  servers.push(server);
  return `http://${host}:${server.address().port}`;
}

function send(url, method, id, { account: auth, cookie, csrf, query = "", rawBody } = {}) {
  const headers = {
    Origin: origin,
    ...((auth?.cookie ?? cookie) ? { Cookie: auth?.cookie ?? cookie } : {}),
    ...((auth?.csrf ?? csrf) ? { "X-CSRF-Token": auth?.csrf ?? csrf } : {}),
  };
  if (rawBody !== undefined) {
    headers["Content-Type"] = "application/json";
    headers["Content-Length"] = String(Buffer.byteLength(rawBody));
  }
  const suffix = id ? `/${id.split("/").map((segment) => encodeURIComponent(segment)).join("/")}` : "";
  return new Promise((resolve, reject) => {
    const request = httpRequest(`${url}/api/v1/partidos${suffix}${query}`, { method, headers }, (response) => {
      const chunks = [];
      response.on("data", (part) => chunks.push(part));
      response.on("end", () => resolve({
        status: response.statusCode,
        headers: new Headers(response.headers),
        text: Buffer.concat(chunks).toString(),
      }));
    });
    request.once("error", reject);
    request.end(rawBody);
  });
}

async function json(response, status) {
  assert.equal(response.status, status);
  assert.equal(response.headers.get("cache-control"), "no-store");
  return response.text ? JSON.parse(response.text) : null;
}

async function getStatistics(url, partyId, auth, options = {}) {
  const response = await send(url, "GET", `${partyId}/estadisticas`, { account: auth, ...options });
  return { response, body: await json(response, options.status ?? 200) };
}

before(async () => {
  await client.connect();
  const hello = await client.db("admin").command({ hello: 1 });
  assert.equal(hello.setName, "bmvisionHU21", "MongoDB de integración debe ser el replica set aislado autorizado.");
  assert.equal(hello.isWritablePrimary, true, "MongoDB aislado debe ser PRIMARY.");
  assert.equal(await db.listCollections({}, { nameOnly: true }).toArray().then((items) => items.length), 0);
  owned = true;
  repo = await conectarUsuarios({ uri, nombreBase: dbName });
  sessions = await repo.conectarSesiones();
  parties = await repo.conectarPartidos();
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

test("HU27-I01 consulta la revisión completa más reciente por partido y propietario", async () => {
  const url = await startServer();
  const owner = await account();
  const other = await account();
  const party = await insertParty(owner);
  await insertAnalysis(party, owner.idUsuario, { revision: 1, estadisticas: stats(0) });
  await insertAnalysis(party, owner.idUsuario, { revision: 2, estadisticas: stats(20) });
  await insertAnalysis(party, owner.idUsuario, { revision: 3, estado: "procesando", estadisticas: stats(30) });
  await insertAnalysis(party, other.idUsuario, { revision: 99, estadisticas: stats(40) });

  const { body } = await getStatistics(url, party._id, owner);
  assert.deepEqual(body, {
    partidoId: party._id.toString(),
    equipoLocal: party.equipoLocal,
    equipoVisitante: party.equipoVisitante,
    estado: "completo",
    revision: 2,
    estadisticas: stats(20),
  });
  assert.deepEqual(Object.keys(body), ["partidoId", "equipoLocal", "equipoVisitante", "estado", "revision", "estadisticas"]);
});

test("HU27-I02 partido sin análisis responde sin_resultados/null y mantiene el marcador manual aparte", async () => {
  const url = await startServer();
  const owner = await account();
  const party = await insertParty(owner, { marcador: { local: 3, visitante: 2 } });
  const { body } = await getStatistics(url, party._id, owner);
  assert.deepEqual(body, {
    partidoId: party._id.toString(),
    equipoLocal: party.equipoLocal,
    equipoVisitante: party.equipoVisitante,
    estado: "sin_resultados",
    estadisticas: null,
  });
  const detail = await json(await send(url, "GET", party._id.toString(), { account: owner }), 200);
  assert.deepEqual(detail.marcador, { local: 3, visitante: 2 });
  assert.equal(Object.hasOwn(body, "marcador"), false);
  assert.equal(await analysesCollection.countDocuments({ partidoId: party._id }), 0);
});

test("HU27-I03 valores cero publicados permanecen completos y distintos de ausencia", async () => {
  const url = await startServer();
  const owner = await account();
  const party = await insertParty(owner);
  const zeroes = {
    local: { lanzamientos: 0, golesDetectados: 0, pases: 0 },
    visitante: { lanzamientos: 0, golesDetectados: 0, pases: 0 },
  };
  await insertAnalysis(party, owner.idUsuario, { estadisticas: zeroes });
  const { body } = await getStatistics(url, party._id, owner);
  assert.equal(body.estado, "completo");
  assert.equal(body.revision, 1);
  assert.deepEqual(body.estadisticas, zeroes);
  assert.notEqual(body.estadisticas, null);
});

test("HU27-I04 aísla estadísticas por propietario y autentica antes de consultar", async () => {
  const url = await startServer();
  const owner = await account();
  const other = await account();
  const admin = await account({ role: "ADMIN" });
  const revoked = await account();
  const expired = await account({ expires: new Date(0) });
  const party = await insertParty(owner);
  await insertAnalysis(party, owner.idUsuario);

  const own = await send(url, "GET", `${party._id}/estadisticas`, { account: owner });
  const ownBody = await json(own, 200);
  assert.equal(ownBody.estado, "completo");
  const foreign = await send(url, "GET", `${party._id}/estadisticas`, { account: other });
  const adminForeign = await send(url, "GET", `${party._id}/estadisticas`, { account: admin });
  const missing = await send(url, "GET", `${new ObjectId()}/estadisticas`, { account: other });
  const foreignBody = await json(foreign, 404);
  const adminBody = await json(adminForeign, 404);
  const missingBody = await json(missing, 404);
  assert.deepEqual(foreignBody, adminBody);
  assert.deepEqual(foreignBody, missingBody);

  const noSession = await send(url, "GET", `${party._id}/estadisticas`);
  await json(noSession, 401);
  await sessionsCollection.deleteMany({ idUsuario: revoked.idUsuario });
  await json(await send(url, "GET", `${party._id}/estadisticas`, { account: revoked }), 401);
  await json(await send(url, "GET", `${party._id}/estadisticas`, { account: expired }), 401);
});

test("HU27-I05 documentos publicados con conteos o estructura inválidos responden 500 genérico", async () => {
  const url = await startServer();
  const owner = await account();
  const invalidDocuments = [
    { revision: 0, estadisticas: stats() },
    { revision: Number.MAX_SAFE_INTEGER + 1, estadisticas: stats() },
    { revision: 1, estadisticas: { ...stats(), local: { ...stats().local, lanzamientos: -1 } } },
    { revision: 1, estadisticas: { ...stats(), visitante: { ...stats().visitante, pases: 1.25 } } },
    { revision: 1, estadisticas: { ...stats(), local: { ...stats().local, golesDetectados: Number.MAX_SAFE_INTEGER + 1 } } },
    { revision: 1, estadisticas: { ...stats(), visitante: { ...stats().visitante, lanzamientos: "15" } } },
    { revision: 1, estadisticas: { ...stats(), local: { lanzamientos: 18, golesDetectados: 12 } } },
    { revision: 1, estadisticas: { ...stats(), local: { ...stats().local, inesperada: 9 } } },
    { revision: 1, estadisticas: { ...stats(), adicional: true } },
  ];
  for (const [index, invalid] of invalidDocuments.entries()) {
    const party = await insertParty(owner, { equipoLocal: `Fixture inválido ${index}` });
    await insertAnalysis(party, owner.idUsuario, invalid);
    const response = await send(url, "GET", `${party._id}/estadisticas`, { account: owner });
    const body = await json(response, 500);
    assert.deepEqual(Object.keys(body), ["mensaje"]);
    assert.doesNotMatch(JSON.stringify(body), /unexpected|interna|mongo|local|visitante|pases/i);
  }
});

test("HU27-I06 borrar partido propio purga todas las revisiones en una sola transacción", async () => {
  const url = await startServer();
  const owner = await account();
  const party = await insertParty(owner);
  await insertAnalysis(party, owner.idUsuario, { revision: 1 });
  await insertAnalysis(party, owner.idUsuario, { revision: 2, estadisticas: stats(5) });
  await insertAnalysis(party, new ObjectId(), { revision: 9, estadisticas: stats(9) });
  assert.equal(await analysesCollection.countDocuments({ partidoId: party._id }), 3);

  const response = await send(url, "DELETE", party._id.toString(), { account: owner });
  assert.equal(response.status, 204);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.text, "");
  assert.equal(await partiesCollection.findOne({ _id: party._id }), null);
  assert.equal(await analysesCollection.countDocuments({ partidoId: party._id }), 0);
});

test("HU27-I07 borrar partido ajeno o inexistente conserva partido y análisis asociados", async () => {
  const url = await startServer();
  const owner = await account();
  const other = await account();
  const party = await insertParty(owner);
  await insertAnalysis(party, owner.idUsuario);
  const foreignDelete = await send(url, "DELETE", party._id.toString(), { account: other });
  assert.equal((await json(foreignDelete, 404)).mensaje.length > 0, true);
  assert.ok(await partiesCollection.findOne({ _id: party._id }));
  assert.equal(await analysesCollection.countDocuments({ partidoId: party._id }), 1);

  const orphanId = new ObjectId();
  await analysesCollection.insertOne({
    _id: new ObjectId(), partidoId: orphanId, idUsuario: owner.idUsuario, revision: 1,
    estado: "completo", schemaVersion: 1,
    motor: { pipeline: "synthetic", versionPipeline: "1", modelo: "synthetic", versionModelo: "1", versionOpenCV: "4.x" },
    procesadoEn: new Date(), estadisticas: stats(),
  });
  await json(await send(url, "DELETE", orphanId.toString(), { account: other }), 404);
  assert.equal(await analysesCollection.countDocuments({ partidoId: orphanId }), 1);
});

test("HU27-I08 error transaccional revierte ambos borrados y adapter sin coordinador no hace fallback", async () => {
  const owner = await account();
  const party = await insertParty(owner);
  await insertAnalysis(party, owner.idUsuario);
  const failingAdapter = await conectarPartidos(db, {
    ejecutarTransaccion: async (operation) => {
      const session = client.startSession();
      try {
        return await session.withTransaction(async () => {
          await operation(session);
          throw new Error("fallo sintético antes de commit");
        }, transactionOptions);
      } finally {
        await session.endSession();
      }
    },
  });
  const failingUrl = await startServer(failingAdapter);
  const failedDelete = await send(failingUrl, "DELETE", party._id.toString(), { account: owner });
  const failureBody = await json(failedDelete, 500);
  assert.doesNotMatch(JSON.stringify(failureBody), /fallo sintético|commit/i);
  assert.ok(await partiesCollection.findOne({ _id: party._id }));
  assert.equal(await analysesCollection.countDocuments({ partidoId: party._id }), 1);

  const anotherParty = await insertParty(owner, { equipoLocal: "Sin coordinador" });
  await insertAnalysis(anotherParty, owner.idUsuario);
  const noCoordinator = await conectarPartidos(db);
  const noCoordinatorUrl = await startServer(noCoordinator);
  const rejectedDelete = await send(noCoordinatorUrl, "DELETE", anotherParty._id.toString(), { account: owner });
  assert.equal((await json(rejectedDelete, 500)).mensaje.length > 0, true);
  assert.ok(await partiesCollection.findOne({ _id: anotherParty._id }));
  assert.equal(await analysesCollection.countDocuments({ partidoId: anotherParty._id }), 1);
});
