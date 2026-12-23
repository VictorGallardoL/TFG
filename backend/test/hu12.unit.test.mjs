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
const origen = "http://127.0.0.1:5173";
const configuracion = leerConfiguracionAutenticacion({ ...entornoJwtDePrueba, NODE_ENV: "test", AUTH_ORIGEN: origen, AUTH_PERMITIR_HTTP_LOCAL: "true" }, host);

async function harness({ estadoSesion = "valida", buscarPartidoPorIdYUsuario = async () => null, listarPartidos = async () => [] } = {}) {
  const idUsuario = new ObjectId();
  const idSesion = new ObjectId();
  const token = await firmarJwtDePrueba({ sub: idUsuario.toHexString() });
  const hashToken = hashJwtDePrueba(token);
  const sesion = { _id: idSesion, idUsuario, hashToken, versionCredenciales: 0, fechaExpiracion: new Date(Date.now() + 60_000) };
  const llamadas = [];
  const usuarios = { buscarIdentidadPorId: async (id) => id.equals(idUsuario) && estadoSesion !== "invalida"
    ? { _id: idUsuario, rol: "USER", versionCredenciales: estadoSesion === "version-distinta" ? 1 : 0 } : null };
  const sesiones = { buscarSesionVigente: async ({ hashToken: recibido, ahora }) => recibido === hashToken
    && sesion.fechaExpiracion > ahora && estadoSesion !== "revocada" ? sesion : null };
  const partidos = {
    listarPartidos: async (...args) => { llamadas.push(["listar", ...args]); return listarPartidos(...args); },
    buscarPartidoPorIdYUsuario: async (...args) => { llamadas.push(["detalle", ...args]); return buscarPartidoPorIdYUsuario(...args); },
  };
  const server = createServer(crearApp({ crearUsuario: async () => {}, autenticacion: { configuracion, usuarios, sesiones }, partidos }));
  server.listen(0, host);
  await once(server, "listening");
  return {
    url: `http://${host}:${server.address().port}`, idUsuario, llamadas,
    cookie: `bmvision_sesion=${token}`,
    async close() { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); },
  };
}

function request(h, id, { query = "", cookie = h.cookie, originHeader = origen, rawBody, headers = {} } = {}) {
  const url = `${h.url}/api/v1/partidos${id === undefined ? "" : `/${encodeURIComponent(id)}`}${query}`;
  const requestHeaders = { ...(cookie ? { Cookie: cookie } : {}), ...(originHeader ? { Origin: originHeader } : {}), ...headers };
  if (rawBody !== undefined) {
    requestHeaders["Content-Type"] ??= "application/json";
    requestHeaders["Content-Length"] = Buffer.byteLength(rawBody);
    return new Promise((resolve, reject) => {
      const request = httpRequest(url, { method: "GET", headers: requestHeaders }, (response) => {
        const chunks = [];
        response.on("data", (chunk) => chunks.push(chunk));
        response.on("end", () => resolve(new Response(Buffer.concat(chunks).toString(), { status: response.statusCode, headers: response.headers })));
      });
      request.setTimeout(10_000, () => request.destroy(new Error("request timeout")));
      request.once("error", reject);
      request.end(rawBody);
    });
  }
  return fetch(url, { headers: requestHeaders, signal: AbortSignal.timeout(10_000) });
}

async function json(response, status) {
  assert.equal(response.status, status);
  assert.equal(response.headers.get("cache-control"), "no-store");
  return response.json();
}

const registro = (extra = {}) => ({ _id: new ObjectId(), equipoLocal: "Local", equipoVisitante: "Visitante", fecha: "2025-03-08", ...extra });

test("HU12-U01 valida estrictamente el ObjectId y distingue listado de segmento vacío", async (t) => {
  const consultados = [];
  const h = await harness({ listarPartidos: async () => [], buscarPartidoPorIdYUsuario: async (id, propietario) => { consultados.push([id, propietario]); return null; } });
  t.after(() => h.close());

  assert.deepEqual(await json(await request(h), 200), { partidos: [] }, "GET /api/v1/partidos es el listado válido, no un id vacío");
  assert.equal((await json(await request(h, " "), 400)).mensaje.length > 0, true);
  for (const id of ["a".repeat(23), "a".repeat(25), "g".repeat(24)]) await json(await request(h, id), 400);
  assert.equal(consultados.length, 0, "IDs inválidos no deben llegar a persistencia");
  const uppercase = "ABCDEFABCDEFABCDEFABCDEF";
  await json(await request(h, uppercase), 404);
  assert.equal(consultados.length, 1);
  assert.equal(consultados[0][0], uppercase, "el identificador validado se entrega sin pérdida a persistencia");
  assert.equal(consultados[0][1].toString(), h.idUsuario.toString());
});

test("HU12-U02 consulta una vez por _id y propietario con proyección pública explícita", async () => {
  const llamadas = [];
  const cursor = { async toArray() { return []; } };
  const collection = {
    async createIndex() { return "índice existente"; },
    findOne(filter, options) { llamadas.push({ filter, options }); return Promise.resolve(null); },
    find() { return cursor; },
  };
  const adapter = await conectarPartidos({ collection(nombre) { assert.equal(nombre, "partidos"); return collection; } });
  const id = new ObjectId();
  const owner = new ObjectId();
  await adapter.buscarPartidoPorIdYUsuario(id.toString(), owner);
  assert.equal(llamadas.length, 1);
  assert.deepEqual(llamadas[0].filter, { _id: id, idUsuario: owner });
  assert.deepEqual(llamadas[0].options.projection, {
    _id: 1, equipoLocal: 1, equipoVisitante: 1, fecha: 1, ubicacion: 1,
    "marcador.local": 1, "marcador.visitante": 1,
  });
  assert.equal(Object.hasOwn(llamadas[0].filter, "idUsuario"), true);
});

test("HU12-U03 serializa solo la allowlist y conserva la diferencia entre marcador omitido y 0-0", async (t) => {
  const idCon = new ObjectId();
  const idSin = new ObjectId();
  const docs = new Map([
    [idCon.toString(), registro({ _id: idCon, ubicacion: "Pabellón", marcador: { local: 0, visitante: 0 }, idUsuario: new ObjectId(), fechaRegistro: new Date(), interno: "secreto" })],
    [idSin.toString(), registro({ _id: idSin })],
  ]);
  const h = await harness({ buscarPartidoPorIdYUsuario: async (id) => docs.get(id.toString()) ?? null });
  t.after(() => h.close());
  const con = await json(await request(h, idCon), 200);
  assert.deepEqual(Object.keys(con).sort(), ["id", "equipoLocal", "equipoVisitante", "fecha", "ubicacion", "marcador"].sort());
  assert.deepEqual(con.marcador, { local: 0, visitante: 0 });
  assert.equal(con.id, idCon.toString());
  const sin = await json(await request(h, idSin), 200);
  assert.equal(Object.hasOwn(sin, "marcador"), false);
  assert.equal(Object.hasOwn(sin, "ubicacion"), false);
  for (const key of ["idUsuario", "fechaRegistro", "interno", "_id"]) assert.equal(Object.hasOwn(con, key), false);
});

test("HU12-U04 rechaza query/body GET con payload real y no consulta persistencia", async (t) => {
  const h = await harness();
  t.after(() => h.close());
  for (const query of ["?pagina=1", `?idUsuario=${new ObjectId()}`]) await json(await request(h, new ObjectId().toString(), { query }), 400);
  const payload = JSON.stringify({ idUsuario: new ObjectId().toString() });
  await json(await request(h, new ObjectId().toString(), { rawBody: payload }), 400);
  assert.equal(h.llamadas.filter(([tipo]) => tipo === "detalle").length, 0);
  assert.doesNotMatch(JSON.stringify(await json(await request(h, new ObjectId().toString(), { query: `?idUsuario=${new ObjectId()}` }), 400)), /idUsuario/);
});

test("HU12-U05 devuelve error interno genérico y no-store sin divulgar excepción", async (t) => {
  const h = await harness({ buscarPartidoPorIdYUsuario: async () => { throw new Error("URI Mongo secreta"); } });
  t.after(() => h.close());
  const body = await json(await request(h, new ObjectId()), 500);
  assert.deepEqual(Object.keys(body), ["mensaje"]);
  assert.doesNotMatch(JSON.stringify(body), /URI Mongo secreta/);
});

test("HU12-U06 permite GET autenticado sin CSRF y conserva rechazo de origen/transporte", async (t) => {
  const h = await harness({ buscarPartidoPorIdYUsuario: async () => null });
  t.after(() => h.close());
  await json(await request(h, new ObjectId(), { headers: { "Sec-Fetch-Site": "same-origin" } }), 404);
  await json(await request(h, new ObjectId(), { originHeader: "http://attacker.example" }), 401);
  await json(await request(h, new ObjectId(), { headers: { "Sec-Fetch-Site": "cross-site" } }), 401);
  await json(await request(h, new ObjectId(), { headers: { "Sec-Fetch-Site": "same-site" } }), 401);
  assert.equal(h.llamadas.filter(([tipo]) => tipo === "detalle").length, 1);
});
