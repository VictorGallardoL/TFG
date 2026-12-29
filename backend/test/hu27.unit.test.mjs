import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer, request as httpRequest } from "node:http";
import { test } from "node:test";
import { ObjectId } from "mongodb";
import { crearApp } from "../src/app.js";
import { conectarPartidos } from "../src/persistencia/partidos.js";
import { leerConfiguracionAutenticacion } from "../src/configuracion-autenticacion.js";
import { entornoJwtDePrueba, firmarJwtDePrueba, hashJwtDePrueba } from "./jwt-fixture.mjs";

const host = "127.0.0.1";
const origin = "http://127.0.0.1:5173";
const config = leerConfiguracionAutenticacion({
  ...entornoJwtDePrueba,
  NODE_ENV: "test",
  AUTH_ORIGEN: origin,
  AUTH_PERMITIR_HTTP_LOCAL: "true",
}, host);

async function harness({ partido = null, analisis = null, falloAnalisis = false } = {}) {
  const idUsuario = new ObjectId();
  const idSesion = new ObjectId();
  const token = await firmarJwtDePrueba({ sub: idUsuario.toHexString() });
  const csrf = randomBytes(32).toString("base64url");
  const llamadas = { partido: 0, analisis: 0 };
  const usuarios = {
    buscarIdentidadPorId: async (id) => id.equals(idUsuario)
      ? { _id: idUsuario, rol: "USER", versionCredenciales: 0 }
      : null,
  };
  const sesiones = {
    buscarSesionVigente: async ({ hashToken }) => hashToken === hashJwtDePrueba(token)
      ? { _id: idSesion, idUsuario, versionCredenciales: 0, fechaExpiracion: new Date(Date.now() + 60_000) }
      : null,
    buscarTokenCsrfVigente: async (id) => id.equals(idSesion) ? csrf : null,
  };
  const partidos = {
    async buscarPartidoPorIdYUsuario(id, owner) {
      llamadas.partido += 1;
      assert.equal(owner.toString(), idUsuario.toString());
      return partido && partido._id.toString() === id ? partido : null;
    },
    async buscarAnalisisPublicadoMasReciente(id, owner) {
      llamadas.analisis += 1;
      assert.equal(owner.toString(), idUsuario.toString());
      if (falloAnalisis) throw new Error("almacenamiento no disponible: secreto sintético");
      return analisis;
    },
  };
  const server = createServer(crearApp({
    crearUsuario: async () => {},
    autenticacion: { configuracion: config, usuarios, sesiones },
    partidos,
  }));
  server.listen(0, host);
  await once(server, "listening");
  return {
    url: `http://${host}:${server.address().port}`,
    idUsuario,
    csrf,
    llamadas,
    cookie: `bmvision_sesion=${token}`,
    async close() {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

async function request(h, id, { query = "", rawBody, cookie = h.cookie, originHeader = origin } = {}) {
  const url = `${h.url}/api/v1/partidos/${encodeURIComponent(id)}/estadisticas${query}`;
  const headers = { ...(cookie ? { Cookie: cookie } : {}), ...(originHeader ? { Origin: originHeader } : {}) };
  if (rawBody !== undefined) {
    headers["Content-Type"] = "application/json";
    headers["Content-Length"] = String(Buffer.byteLength(rawBody));
  }
  return new Promise((resolve, reject) => {
    const req = httpRequest(url, { method: "GET", headers }, (response) => {
      const chunks = [];
      response.on("data", (chunk) => chunks.push(chunk));
      response.on("end", () => resolve(new Response(Buffer.concat(chunks).toString(), {
        status: response.statusCode,
        headers: response.headers,
      })));
    });
    req.once("error", reject);
    req.end(rawBody);
  });
}

async function json(response, status) {
  assert.equal(response.status, status);
  assert.equal(response.headers.get("cache-control"), "no-store");
  return response.json();
}

function makeParty(id = new ObjectId(), extra = {}) {
  return {
    _id: id,
    equipoLocal: "Club Sintético Local",
    equipoVisitante: "Club Sintético Visitante",
    fecha: "2026-04-04",
    marcador: { local: 27, visitante: 24 },
    ...extra,
  };
}

function validStats() {
  return {
    local: { lanzamientos: 18, golesDetectados: 12, pases: 143 },
    visitante: { lanzamientos: 15, golesDetectados: 10, pases: 129 },
  };
}

function completeAnalysis(overrides = {}) {
  return { estado: "completo", revision: 1, estadisticas: validStats(), ...overrides };
}

test("HU27-U01 rechaza ID, query y cuerpo GET antes de consultar partido o análisis", async (t) => {
  const p = makeParty();
  const h = await harness({ partido: p });
  t.after(() => h.close());

  const invalid = await json(await request(h, "not-an-object-id"), 400);
  assert.match(invalid.mensaje, /identificador/i);
  await json(await request(h, p._id.toString(), { query: "?idUsuario=otro" }), 400);
  await json(await request(h, p._id.toString(), { rawBody: JSON.stringify({ propietario: "otro" }) }), 400);
  assert.deepEqual(h.llamadas, { partido: 0, analisis: 0 });
});

test("HU27-U02 valida contrato/proyección por propietario y mantiene marcador manual separado", async (t) => {
  const p = makeParty();
  const h = await harness({ partido: p, analisis: completeAnalysis() });
  t.after(() => h.close());

  const body = await json(await request(h, p._id.toString()), 200);
  assert.deepEqual(Object.keys(body).sort(), ["partidoId", "equipoLocal", "equipoVisitante", "estado", "revision", "estadisticas"].sort());
  assert.deepEqual(body, {
    partidoId: p._id.toString(),
    equipoLocal: p.equipoLocal,
    equipoVisitante: p.equipoVisitante,
    estado: "completo",
    revision: 1,
    estadisticas: validStats(),
  });
  assert.equal(Object.hasOwn(body, "marcador"), false);
  assert.equal(h.llamadas.partido, 1);
  assert.equal(h.llamadas.analisis, 1);

  const calls = [];
  const analyses = {
    async createIndex() {},
    findOne(filter, options) {
      calls.push({ filter, options });
      return Promise.resolve(null);
    },
    deleteMany() { return Promise.resolve({ deletedCount: 0 }); },
  };
  const parties = { async createIndex() {} };
  const adapter = await conectarPartidos({
    collection(name) {
      if (name === "partidos") return parties;
      if (name === "analisisPartidos") return analyses;
      throw new Error(`Colección inesperada: ${name}`);
    },
  });
  const partyId = new ObjectId();
  const ownerId = new ObjectId();
  await adapter.buscarAnalisisPublicadoMasReciente(partyId.toString(), ownerId);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].filter, { partidoId: partyId, idUsuario: ownerId, estado: "completo" });
  assert.deepEqual(calls[0].options.sort, { revision: -1 });
  assert.deepEqual(calls[0].options.projection, { _id: 0, revision: 1, estado: 1, estadisticas: 1 });
});

test("HU27-U03 distingue sin_resultados, ceros explícitos y rechaza análisis publicados inválidos", async (t) => {
  const p = makeParty();
  const absent = await harness({ partido: p, analisis: null });
  t.after(() => absent.close());
  assert.deepEqual(await json(await request(absent, p._id.toString()), 200), {
    partidoId: p._id.toString(),
    equipoLocal: p.equipoLocal,
    equipoVisitante: p.equipoVisitante,
    estado: "sin_resultados",
    estadisticas: null,
  });

  const zeroes = {
    local: { lanzamientos: 0, golesDetectados: 0, pases: 0 },
    visitante: { lanzamientos: 0, golesDetectados: 0, pases: 0 },
  };
  const complete = await harness({ partido: p, analisis: completeAnalysis({ estadisticas: zeroes }) });
  t.after(() => complete.close());
  const withZeroes = await json(await request(complete, p._id.toString()), 200);
  assert.equal(withZeroes.estado, "completo");
  assert.deepEqual(withZeroes.estadisticas, zeroes);
  assert.notEqual(withZeroes.estadisticas, null);

  const invalidDocuments = [
    completeAnalysis({ revision: 0 }),
    completeAnalysis({ revision: Number.MAX_SAFE_INTEGER + 1 }),
    completeAnalysis({ estado: "procesando" }),
    completeAnalysis({ estadisticas: { ...validStats(), extra: true } }),
    completeAnalysis({ estadisticas: { ...validStats(), local: { ...validStats().local, pases: -1 } } }),
    completeAnalysis({ estadisticas: { ...validStats(), visitante: { ...validStats().visitante, lanzamientos: 1.5 } } }),
  ];
  for (const invalidAnalysis of invalidDocuments) {
    const invalidHarness = await harness({ partido: p, analisis: invalidAnalysis });
    t.after(() => invalidHarness.close());
    const response = await request(invalidHarness, p._id.toString());
    const error = await json(response, 500);
    assert.deepEqual(Object.keys(error), ["mensaje"]);
    assert.doesNotMatch(JSON.stringify(error), /secreto|mongo|local|visitante|pases/i);
  }
});

