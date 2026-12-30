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
assert.ok(uri, "Define BMVISION_HU27_TEST_URI para el replica set HU-29 aislado en localhost:27018.");
assert.equal(new URL(uri).hostname, "localhost");
assert.equal(new URL(uri).port, "27018");
assert.equal(new URL(uri).searchParams.get("replicaSet"), "bmvisionHU21");

const dbName = `bmvision_hu29_${randomUUID().replaceAll("-", "")}`;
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
let repo;
let sessions;
let parties;
let owned = false;

function stats(localShots, visitorShots, localGoals = 0, visitorGoals = 0) {
  return {
    local: { lanzamientos: localShots, golesDetectados: localGoals, pases: 42 },
    visitante: { lanzamientos: visitorShots, golesDetectados: visitorGoals, pases: 39 },
  };
}

function shot(id, equipo = "local", resultado = "no_gol", xMetros = 8, yMetros = 5) {
  return {
    id,
    equipo,
    periodo: "primera_parte",
    resultado,
    estadoPosicion: "conocida",
    posicion: { xMetros, yMetros },
  };
}

async function account() {
  const idUsuario = new ObjectId();
  const token = await firmarJwtDePrueba({ sub: idUsuario.toHexString() });
  const csrf = randomBytes(32).toString("base64url");
  await db.collection("usuarios").insertOne({
    _id: idUsuario,
    nombre: "Cuenta sintética HU-29",
    correo: `${randomUUID()}@example.test`,
    hashContrasena: "hash-ficticio-no-autenticable",
    rol: "USER",
    versionCredenciales: 0,
  });
  await sessionsCollection.insertOne({
    _id: new ObjectId(),
    idUsuario,
    hashToken: hashJwtDePrueba(token),
    tokenCsrf: csrf,
    versionCredenciales: 0,
    fechaCreacion: new Date(),
    fechaExpiracion: new Date(Date.now() + 60_000),
  });
  return { idUsuario, token, csrf, cookie: `bmvision_sesion=${token}` };
}

async function insertParty(owner, extra = {}) {
  const party = {
    _id: new ObjectId(),
    idUsuario: owner.idUsuario,
    equipoLocal: "Equipo sintético local",
    equipoVisitante: "Equipo sintético visitante",
    fecha: "2026-04-04",
    marcador: { local: 27, visitante: 24 },
    ...extra,
  };
  await partiesCollection.insertOne(party);
  return party;
}

async function insertAnalysis(party, ownerId, options = {}) {
  const revision = options.revision ?? 1;
  const schemaVersion = options.schemaVersion ?? 2;
  const estadisticas = options.estadisticas ?? stats(1, 0);
  const lanzamientos = Object.hasOwn(options, "lanzamientos")
    ? options.lanzamientos
    : schemaVersion === 1 ? undefined : [shot("l-1")];
  const analysis = {
    _id: new ObjectId(),
    partidoId: party._id,
    idUsuario: ownerId,
    revision,
    estado: "completo",
    schemaVersion,
    motor: {
      pipeline: "fixture-sintetico-hu29",
      versionPipeline: "1.0.0",
      modelo: "fixture-modelo-sintetico",
      versionModelo: "1.0.0",
      versionOpenCV: "4.x",
    },
    procesadoEn: new Date(`2026-04-04T12:00:${String(revision % 60).padStart(2, "0")}.000Z`),
    estadisticas,
  };
  if (lanzamientos !== undefined) analysis.lanzamientos = lanzamientos;
  await analysesCollection.insertOne(analysis);
  return analysis;
}

async function startServer() {
  const server = createServer(crearApp({
    crearUsuario: repo.crearUsuario,
    autenticacion: { configuracion: config, usuarios: repo, sesiones: sessions },
    partidos: parties,
  }));
  server.listen(0, host);
  await once(server, "listening");
  servers.push(server);
  return `http://${host}:${server.address().port}`;
}

function request(url, id, { auth, cookie = auth?.cookie, query = "", rawBody } = {}) {
  const headers = {
    Origin: origin,
    ...(cookie ? { Cookie: cookie } : {}),
  };
  if (rawBody !== undefined) {
    headers["Content-Type"] = "application/json";
    headers["Content-Length"] = String(Buffer.byteLength(rawBody));
  }
  return new Promise((resolve, reject) => {
    const req = httpRequest(`${url}/api/v1/partidos/${id}/analisis-visualizacion${query}`, { method: "GET", headers }, (res) => {
      const chunks = [];
      res.on("data", (part) => chunks.push(part));
      res.on("end", () => resolve({
        status: res.statusCode,
        headers: new Headers(res.headers),
        text: Buffer.concat(chunks).toString(),
      }));
    });
    req.once("error", reject);
    req.end(rawBody);
  });
}

async function json(response, expectedStatus) {
  assert.equal(response.status, expectedStatus);
  assert.equal(response.headers.get("cache-control"), "no-store");
  return response.text ? JSON.parse(response.text) : null;
}

before(async () => {
  await client.connect();
  const hello = await client.db("admin").command({ hello: 1 });
  assert.equal(hello.setName, "bmvisionHU21");
  assert.equal(hello.isWritablePrimary, true);
  assert.equal(await db.listCollections({}, { nameOnly: true }).toArray().then((items) => items.length), 0);
  owned = true;
  repo = await conectarUsuarios({ uri, nombreBase: dbName });
  sessions = await repo.conectarSesiones();
  parties = await conectarPartidos(db);
});

after(async () => {
  for (const server of servers) {
    server.closeAllConnections();
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
  await repo?.cerrar();
  if (owned) await db.dropDatabase();
  await client.close();
});

test("HU29-B01 REST distingue análisis ausente y rechaza ID, query y cuerpo GET", async () => {
  const url = await startServer();
  const owner = await account();
  const party = await insertParty(owner);
  const absent = await json(await request(url, party._id.toString(), { auth: owner }), 200);
  assert.equal(absent.estado, "sin_resultados");
  assert.equal(absent.estadisticas, null);
  assert.deepEqual(absent.localizaciones, { estado: "sin_resultados", lanzamientos: null });
  assert.equal("marcador" in absent, false);

  await json(await request(url, "no-object-id", { auth: owner }), 400);
  await json(await request(url, party._id.toString(), { auth: owner, query: "?idUsuario=otro" }), 400);
  await json(await request(url, party._id.toString(), { auth: owner, rawBody: "{}" }), 400);
});

test("HU29-B02 mantiene schema 1 compatible, sin inventar localizaciones ni mezclar el marcador", async () => {
  const url = await startServer();
  const owner = await account();
  const party = await insertParty(owner, { marcador: { local: 31, visitante: 29 } });
  await insertAnalysis(party, owner.idUsuario, {
    schemaVersion: 1,
    estadisticas: stats(18, 15, 12, 10),
  });
  const body = await json(await request(url, party._id.toString(), { auth: owner }), 200);
  assert.equal(body.estado, "completo");
  assert.deepEqual(body.estadisticas, stats(18, 15, 12, 10));
  assert.deepEqual(body.localizaciones, {
    estado: "sin_datos",
    lanzamientos: null,
    sistemaCoordenadas: {
      unidad: "m",
      origen: "esquina_gol_A_banda_A",
      ejeX: "gol_A_a_gol_B",
      ejeY: "banda_A_a_banda_opuesta",
      limites: { x: [0, 40], y: [0, 20] },
    },
  });
  assert.equal("marcador" in body, false);
});

test("HU29-B03 schema 2 conserva eventos, coordenadas inclusivas y referencia métrica", async () => {
  const url = await startServer();
  const owner = await account();
  const party = await insertParty(owner);
  const events = [
    shot("limite-a", "local", "gol", 0, 0),
    shot("limite-b", "visitante", "no_gol", 40, 20),
    { id: "sin-posicion", equipo: "local", periodo: "segunda_parte", resultado: "desconocido", estadoPosicion: "desconocida", posicion: null },
  ];
  await insertAnalysis(party, owner.idUsuario, {
    estadisticas: stats(2, 1, 1, 0),
    lanzamientos: events,
  });
  const body = await json(await request(url, party._id.toString(), { auth: owner }), 200);
  assert.equal(body.localizaciones.estado, "completo");
  assert.deepEqual(body.localizaciones.lanzamientos, events);
  assert.deepEqual(body.localizaciones.sistemaCoordenadas, {
    unidad: "m",
    origen: "esquina_gol_A_banda_A",
    ejeX: "gol_A_a_gol_B",
    ejeY: "banda_A_a_banda_opuesta",
    limites: { x: [0, 40], y: [0, 20] },
  });
});

test("HU29-B04 diferencia cero lanzamientos de lanzamientos sin coordenadas", async () => {
  const url = await startServer();
  const owner = await account();
  const emptyParty = await insertParty(owner);
  await insertAnalysis(emptyParty, owner.idUsuario, { estadisticas: stats(0, 0, 0, 0), lanzamientos: [] });
  const empty = await json(await request(url, emptyParty._id.toString(), { auth: owner }), 200);
  assert.equal(empty.localizaciones.estado, "sin_lanzamientos");
  assert.deepEqual(empty.localizaciones.lanzamientos, []);

  const unknownParty = await insertParty(owner);
  const unknown = [
    { id: "unknown-l", equipo: "local", periodo: "primera_parte", resultado: "gol", estadoPosicion: "desconocida", posicion: null },
    { id: "unknown-v", equipo: "visitante", periodo: "segunda_parte", resultado: "no_gol", estadoPosicion: "desconocida", posicion: null },
  ];
  await insertAnalysis(unknownParty, owner.idUsuario, { estadisticas: stats(1, 1, 1, 0), lanzamientos: unknown });
  const noPositions = await json(await request(url, unknownParty._id.toString(), { auth: owner }), 200);
  assert.equal(noPositions.localizaciones.estado, "sin_coordenadas");
  assert.deepEqual(noPositions.localizaciones.lanzamientos, unknown);
});

test("HU29-B05 rechaza eventos y coordenadas inválidas sin publicar datos parciales", async () => {
  const url = await startServer();
  const owner = await account();
  const party = await insertParty(owner);
  const invalidEvents = [
    shot("x-negativa", "local", "gol", -0.01, 4),
    shot("x-excesiva", "local", "gol", 40.01, 4),
    shot("y-negativa", "local", "gol", 4, -0.01),
    shot("y-excesiva", "local", "gol", 4, 20.01),
    shot("x-infinita", "local", "gol", Infinity, 4),
    shot("x-nan", "local", "gol", Number.NaN, 4),
    shot("x-string", "local", "gol", "4", 4),
    { ...shot("position-extra"), posicion: { xMetros: 4, yMetros: 4, zMetros: 2 } },
    { ...shot("known-null"), posicion: null },
    { ...shot("unknown-position"), estadoPosicion: "desconocida" },
    { ...shot("team-invalid"), equipo: "arbitro" },
    { ...shot("period-invalid"), periodo: "descanso" },
    { ...shot("result-invalid"), resultado: "parada" },
    shot("", "local"),
    { ...shot("extra-field"), extra: true },
    shot("duplicate", "local"),
  ];
  for (const [index, launch] of invalidEvents.entries()) {
    const invalidSet = launch.id === "duplicate" ? [launch, shot("duplicate", "visitante")] : [launch];
    const countLocal = invalidSet.filter(({ equipo }) => equipo === "local").length;
    const countVisitor = invalidSet.filter(({ equipo }) => equipo === "visitante").length;
    await insertAnalysis(party, owner.idUsuario, {
      revision: index + 1,
      estadisticas: stats(countLocal, countVisitor),
      lanzamientos: invalidSet,
    });
    const response = await request(url, party._id.toString(), { auth: owner });
    assert.equal(response.status, 500, `El evento inválido ${launch.id} no se rechazó.`);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.deepEqual(JSON.parse(response.text), { mensaje: "No se pudo consultar el analisis del partido. Intentalo de nuevo." });
  }
});

test("HU29-B06 exige coherencia de conteos y valida estructura exacta del documento publicado", async () => {
  const url = await startServer();
  const owner = await account();
  const mismatchParty = await insertParty(owner);
  await insertAnalysis(mismatchParty, owner.idUsuario, { estadisticas: stats(2, 0), lanzamientos: [shot("one-shot")] });
  const mismatch = await request(url, mismatchParty._id.toString(), { auth: owner });
  assert.equal(mismatch.status, 500);
  assert.deepEqual(JSON.parse(mismatch.text), { mensaje: "No se pudo consultar el analisis del partido. Intentalo de nuevo." });

  const malformedParty = await insertParty(owner);
  await insertAnalysis(malformedParty, owner.idUsuario, {
    estadisticas: { ...stats(1, 0), local: { ...stats(1, 0).local, extra: true } },
    lanzamientos: [shot("valid-event")],
  });
  const malformed = await request(url, malformedParty._id.toString(), { auth: owner });
  assert.equal(malformed.status, 500);
  assert.deepEqual(JSON.parse(malformed.text), { mensaje: "No se pudo consultar el analisis del partido. Intentalo de nuevo." });

  const nonArrayParty = await insertParty(owner);
  await insertAnalysis(nonArrayParty, owner.idUsuario, { estadisticas: stats(0, 0), lanzamientos: "no-es-un-arreglo" });
  const nonArray = await request(url, nonArrayParty._id.toString(), { auth: owner });
  assert.equal(nonArray.status, 500);
  assert.deepEqual(JSON.parse(nonArray.text), { mensaje: "No se pudo consultar el analisis del partido. Intentalo de nuevo." });
});

test("HU29-B07 protege por propietario, oculta análisis ajeno e impone sesión", async () => {
  const url = await startServer();
  const owner = await account();
  const other = await account();
  const party = await insertParty(owner);
  await insertAnalysis(party, owner.idUsuario, { lanzamientos: [shot("private-shot")] });
  const own = await json(await request(url, party._id.toString(), { auth: owner }), 200);
  assert.equal(own.localizaciones.lanzamientos[0].id, "private-shot");
  await json(await request(url, party._id.toString(), { auth: other }), 404);
  await json(await request(url, party._id.toString(), { cookie: undefined }), 401);
});

test("HU29-B08 estadísticas y lanzamientos proceden juntos de la revisión más reciente", async () => {
  const url = await startServer();
  const owner = await account();
  const party = await insertParty(owner);
  await insertAnalysis(party, owner.idUsuario, {
    revision: 1,
    estadisticas: stats(1, 0),
    lanzamientos: [shot("revision-1")],
  });
  await insertAnalysis(party, owner.idUsuario, {
    revision: 2,
    estadisticas: stats(2, 1, 1, 0),
    lanzamientos: [
      shot("revision-2-l-gol", "local", "gol"),
      shot("revision-2-l-no-gol", "local", "no_gol", 16, 7),
      shot("revision-2-v-no-gol", "visitante", "no_gol", 22, 4),
    ],
  });
  const body = await json(await request(url, party._id.toString(), { auth: owner }), 200);
  assert.equal(body.revision, 2);
  assert.deepEqual(body.estadisticas, stats(2, 1, 1, 0));
  assert.deepEqual(body.localizaciones.lanzamientos.map(({ id }) => id), [
    "revision-2-l-gol",
    "revision-2-l-no-gol",
    "revision-2-v-no-gol",
  ]);
  assert.deepEqual(body.localizaciones.lanzamientos.reduce((conteos, evento) => {
    conteos[evento.equipo] += 1;
    return conteos;
  }, { local: 0, visitante: 0 }), { local: 2, visitante: 1 });
});
