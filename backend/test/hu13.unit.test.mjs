import assert from "node:assert/strict";
import { entornoJwtDePrueba, firmarJwtDePrueba, hashJwtDePrueba } from "./jwt-fixture.mjs";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer, request as httpRequest } from "node:http";
import { test } from "node:test";
import { ObjectId } from "mongodb";
import { crearApp } from "../src/app.js";
import { conectarPartidos } from "../src/persistencia/partidos.js";
import { leerConfiguracionAutenticacion } from "../src/configuracion-autenticacion.js";

const host = "127.0.0.1";
const origin = "http://127.0.0.1:5173";
const config = leerConfiguracionAutenticacion({ ...entornoJwtDePrueba, NODE_ENV: "test", AUTH_ORIGEN: origin, AUTH_PERMITIR_HTTP_LOCAL: "true" }, host);
const validPayload = (extra = {}) => ({ equipoLocal: " Local ", equipoVisitante: "Visitante", fecha: "2026-03-10", ...extra });

async function harness({ update = async (id, owner, data) => ({ _id: new ObjectId(id), ...data }), estado = "valida" } = {}) {
  const owner = new ObjectId();
  const sessionId = new ObjectId();
  const token = await firmarJwtDePrueba({ sub: owner.toHexString() });
  const csrf = randomBytes(32).toString("base64url");
  const tokenHash = hashJwtDePrueba(token);
  const session = { _id: sessionId, idUsuario: owner, versionCredenciales: 0, fechaExpiracion: new Date(Date.now() + 60000) };
  const calls = [];
  const usuarios = { buscarIdentidadPorId: async () => ({ _id: owner, rol: "USER", versionCredenciales: 0 }) };
  const sesiones = {
    buscarSesionVigente: async ({ hashToken }) => estado === "valida" && hashToken === tokenHash ? session : null,
    buscarTokenCsrfVigente: async (id) => id.equals(sessionId) ? csrf : null,
  };
  const partidos = { actualizarPartidoPorIdYUsuario: async (...args) => { calls.push(args); return update(...args); } };
  const server = createServer(crearApp({ crearUsuario: async () => {}, autenticacion: { configuracion: config, usuarios, sesiones }, partidos }));
  server.listen(0, host); await once(server, "listening");
  return { owner, calls, csrf, cookie: `bmvision_sesion=${token}`, url: `http://${host}:${server.address().port}`, close: async () => { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); } };
}

function send(h, id, { payload = validPayload(), raw, cookie = h.cookie, csrf = h.csrf, originHeader = origin, headers = {}, query = "" } = {}) {
  const body = raw === undefined ? JSON.stringify(payload) : raw;
  const url = `${h.url}/api/v1/partidos/${encodeURIComponent(id)}${query}`;
  const requestHeaders = { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body), Origin: originHeader, ...(cookie ? { Cookie: cookie } : {}), ...(csrf ? { "X-CSRF-Token": csrf } : {}), ...headers };
  return new Promise((resolve, reject) => {
    const req = httpRequest(url, { method: "PUT", headers: requestHeaders }, (response) => {
      const chunks = []; response.on("data", (chunk) => chunks.push(chunk));
      response.on("end", () => resolve(new Response(Buffer.concat(chunks).toString(), { status: response.statusCode, headers: response.headers })));
    });
    req.once("error", reject); req.end(body);
  });
}
async function result(response, status) { assert.equal(response.status, status); assert.equal(response.headers.get("cache-control"), "no-store"); return response.json(); }

test("HU13-U01 PUT válido deriva propietario de sesión y devuelve partido público", async (t) => {
  const h = await harness(); t.after(h.close); const id = new ObjectId();
  const data = await result(await send(h, id), 200);
  assert.equal(h.calls.length, 1); assert.equal(h.calls[0][0], id.toString()); assert.equal(h.calls[0][1].toString(), h.owner.toString());
  assert.equal(h.calls[0][2].equipoLocal, "Local"); assert.equal(data.id, id.toString()); assert.equal(data.fecha, "2026-03-10");
  assert.deepEqual(Object.keys(data).sort(), ["id", "equipoLocal", "equipoVisitante", "fecha"].sort());
});

test("HU13-U02 ObjectId inválido rechaza antes de tocar adaptador partidos", async (t) => {
  const h = await harness(); t.after(h.close);
  for (const id of ["a".repeat(23), "a".repeat(25), "z".repeat(24), "12-3456789012345678901234"]) await result(await send(h, id), 400);
  assert.equal(h.calls.length, 0);
});

test("HU13-U03 reutiliza límites, tipos, normalización y validación calendario de HU-11", async (t) => {
  const h = await harness(); t.after(h.close);
  for (const payload of [{}, validPayload({ equipoLocal: "  " }), validPayload({ equipoLocal: "x".repeat(101) }), validPayload({ equipoVisitante: "ñ".repeat(101) }), validPayload({ equipoVisitante: 2 }), validPayload({ fecha: "2026-02-29" }), validPayload({ fecha: "2026-13-01" }), validPayload({ ubicacion: "x".repeat(151) })]) await result(await send(h, new ObjectId(), { payload }), 400);
  await result(await send(h, new ObjectId(), { payload: validPayload({ equipoLocal: "ñ".repeat(100), equipoVisitante: "ñ".repeat(100), ubicacion: "  Pabellón  " }) }), 200);
  assert.equal(h.calls.at(-1)[2].equipoLocal, "ñ".repeat(100)); assert.equal(h.calls.at(-1)[2].equipoVisitante, "ñ".repeat(100)); assert.equal(h.calls.at(-1)[2].ubicacion, "Pabellón");
});

test("HU13-U04 rechaza propiedades internas y adicionales sin operación mutante", async (t) => {
  const h = await harness(); t.after(h.close);
  for (const key of ["_id", "idUsuario", "fechaRegistro", "interno", "otro"]) await result(await send(h, new ObjectId(), { payload: validPayload({ [key]: "prohibido" }) }), 400);
  assert.equal(h.calls.length, 0);
});

test("HU13-U05 JSON malformado, cuerpo vacío y query se rechazan sin mutación", async (t) => {
  const h = await harness(); t.after(h.close); const id = new ObjectId();
  await result(await send(h, id, { raw: "{" }), 400);
  await result(await send(h, id, { raw: "" }), 400);
  await result(await send(h, id, { query: "?idUsuario=privado" }), 400);
  assert.equal(h.calls.length, 0);
});

test("HU13-U06 ubicación omitida, vacía o con espacios queda marcada para eliminación", async (t) => {
  const h = await harness(); t.after(h.close);
  for (const payload of [validPayload(), validPayload({ ubicacion: "" }), validPayload({ ubicacion: "   " })]) {
    await result(await send(h, new ObjectId(), { payload }), 200);
    assert.equal(h.calls.at(-1)[2].ubicacion, undefined);
  }
});

test("HU13-U07 marcador omitido es distinto de resultado explícito 0-0", async (t) => {
  const h = await harness(); t.after(h.close);
  await result(await send(h, new ObjectId()), 200); assert.equal(h.calls.at(-1)[2].marcador, undefined);
  await result(await send(h, new ObjectId(), { payload: validPayload({ marcador: { local: 0, visitante: 0 } }) }), 200);
  assert.deepEqual(h.calls.at(-1)[2].marcador, { local: 0, visitante: 0 });
});

test("HU13-U08 rechaza marcador parcial, tipos, negativos, fracciones e enteros no seguros", async (t) => {
  const h = await harness(); t.after(h.close);
  for (const marcador of [{ local: 1 }, { visitante: 2 }, [], "0-0", { local: -1, visitante: 0 }, { local: 1.5, visitante: 0 }, { local: Number.MAX_SAFE_INTEGER + 1, visitante: 0 }]) await result(await send(h, new ObjectId(), { payload: validPayload({ marcador }) }), 400);
  assert.equal(h.calls.length, 0);
});

test("HU13-U09 adaptador hace una actualización atómica allowlist y obtiene representación posterior", async () => {
  const calls = []; const collection = { createIndex: async () => {}, findOneAndUpdate: async (...args) => { calls.push(args); return { _id: args[0]._id, equipoLocal: "Nuevo", equipoVisitante: "Rival", fecha: "2026-03-10" }; } };
  const adapter = await conectarPartidos({ collection: (name) => { assert.equal(name, "partidos"); return collection; } });
  const id = new ObjectId(); const owner = new ObjectId();
  const doc = await adapter.actualizarPartidoPorIdYUsuario(id.toString(), owner, { equipoLocal: "Nuevo", equipoVisitante: "Rival", fecha: "2026-03-10" });
  assert.equal(calls.length, 1); assert.deepEqual(calls[0][0], { _id: id, idUsuario: owner });
  assert.deepEqual(calls[0][1], { $set: { equipoLocal: "Nuevo", equipoVisitante: "Rival", fecha: "2026-03-10" }, $unset: { ubicacion: "", marcador: "" } });
  assert.equal(calls[0][2].returnDocument, "after"); assert.equal(calls[0][2].includeResultMetadata, false); assert.equal(doc.equipoLocal, "Nuevo");
  assert.deepEqual(calls[0][2].projection, { _id: 1, equipoLocal: 1, equipoVisitante: 1, fecha: 1, ubicacion: 1, "marcador.local": 1, "marcador.visitante": 1 });
});

test("HU13-U10 error del adaptador da 500 genérico sin detalle sensible", async (t) => {
  const h = await harness({ update: async () => { throw new Error("mongodb://secret.internal"); } }); t.after(h.close);
  const data = await result(await send(h, new ObjectId()), 500); assert.doesNotMatch(JSON.stringify(data), /secret|mongodb/i);
});

test("HU13-U11 no-store se conserva en rechazos de sesión, origen, CSRF, ID, parser y 404", async (t) => {
  const h = await harness(); t.after(h.close);
  await result(await send(h, new ObjectId(), { cookie: "" }), 401);
  await result(await send(h, new ObjectId(), { originHeader: "http://attacker.example" }), 403);
  await result(await send(h, new ObjectId(), { csrf: "bad" }), 403);
  await result(await send(h, "bad"), 400);
  await result(await send(h, new ObjectId(), { raw: "{" }), 400);
  const missing = await harness({ update: async () => null }); t.after(missing.close);
  await result(await send(missing, new ObjectId()), 404);
  const failure = await harness({ update: async () => { throw Error("secreto"); } }); t.after(failure.close);
  await result(await send(failure, new ObjectId()), 500);
});

test("HU13-U12 escrituras secuenciales aplican last write wins sin respuesta 409", async (t) => {
  let state; const h = await harness({ update: async (id, owner, data) => { state = { _id: new ObjectId(id), ...data }; return state; } }); t.after(h.close);
  assert.equal((await send(h, new ObjectId(), { payload: validPayload({ equipoLocal: "Primero" }) })).status, 200);
  const secondId = new ObjectId(); const first = await harness({ update: async (id, owner, data) => { state = { _id: new ObjectId(id), ...data }; return state; } }); t.after(first.close);
  await send(first, secondId, { payload: validPayload({ equipoLocal: "Primero" }) });
  const response = await send(first, secondId, { payload: validPayload({ equipoLocal: "Segundo" }) });
  assert.equal(response.status, 200); assert.equal(state.equipoLocal, "Segundo"); assert.notEqual(response.status, 409);
});
