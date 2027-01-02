import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer, request as httpRequest } from "node:http";
import { test } from "node:test";
import { ObjectId } from "mongodb";
import { crearApp } from "../src/app.js";
import { leerConfiguracionAutenticacion } from "../src/configuracion-autenticacion.js";
import { entornoJwtDePrueba, firmarJwtDePrueba, hashJwtDePrueba } from "./jwt-fixture.mjs";

const host = "127.0.0.1";
const origin = "http://127.0.0.1:5173";
const config = leerConfiguracionAutenticacion({ ...entornoJwtDePrueba, NODE_ENV: "test", AUTH_ORIGEN: origin, AUTH_PERMITIR_HTTP_LOCAL: "true" }, host);
const stats = (local, visitante, golesLocal = 0, golesVisitante = 0, pasesLocal = 1, pasesVisitante = 1) => ({
  local: { lanzamientos: local, golesDetectados: golesLocal, pases: pasesLocal },
  visitante: { lanzamientos: visitante, golesDetectados: golesVisitante, pases: pasesVisitante },
});
const shot = (id, equipo, resultado = "no_gol", tiempoVideoMs = null) => ({
  id, tipo: "lanzamiento", equipo, periodo: "primera_parte", resultado,
  estadoPosicion: "desconocida", posicion: null, tiempoVideoMs, tiempoPartidoMs: null,
});
const pass = (id, equipo, tiempoVideoMs = null) => ({ id, tipo: "pase", equipo, periodo: "segunda_parte", tiempoVideoMs, tiempoPartidoMs: null });

async function harness(analysis) {
  const ownerId = new ObjectId();
  const partyId = new ObjectId();
  const sessionId = new ObjectId();
  const token = await firmarJwtDePrueba({ sub: ownerId.toHexString() });
  const partidos = {
    buscarPartidoPorIdYUsuario: async (id, owner) => id === partyId.toHexString() && owner.equals(ownerId)
      ? { _id: partyId, equipoLocal: "Local sintético", equipoVisitante: "Visitante sintético" } : null,
    buscarRevisionParaCronologia: async (id, owner) => id === partyId.toHexString() && owner.equals(ownerId) ? analysis : null,
  };
  const server = createServer(crearApp({
    crearUsuario: async () => {},
    autenticacion: {
      configuracion: config,
      usuarios: { buscarIdentidadPorId: async (id) => id.equals(ownerId) ? { _id: ownerId, rol: "USER", versionCredenciales: 0 } : null },
      sesiones: { buscarSesionVigente: async ({ hashToken }) => hashToken === hashJwtDePrueba(token)
        ? { _id: sessionId, idUsuario: ownerId, versionCredenciales: 0, fechaExpiracion: new Date(Date.now() + 60_000) } : null },
    },
    partidos,
  }));
  server.listen(0, host);
  await once(server, "listening");
  return {
    id: partyId.toHexString(), cookie: `bmvision_sesion=${token}`,
    async get(id = partyId.toHexString(), cookie = `bmvision_sesion=${token}`) {
      return new Promise((resolve, reject) => {
        const request = httpRequest(`http://${host}:${server.address().port}/api/v1/partidos/${id}/cronologia`, { headers: { Origin: origin, Cookie: cookie } }, (response) => {
          const chunks = [];
          response.on("data", (chunk) => chunks.push(chunk));
          response.on("end", () => resolve({ status: response.statusCode, headers: response.headers, body: JSON.parse(Buffer.concat(chunks).toString("utf8")) }));
        });
        request.once("error", reject);
        request.end();
      });
    },
    async close() { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); },
  };
}

test("HU30-U01 adapta schemas 1/2/3 y conserva desconocidos sin inventar referencias", async (t) => {
  const v1 = await harness({ estado: "completo", revision: 1, schemaVersion: 1, estadisticas: stats(0, 0) });
  const v2 = await harness({ estado: "completo", revision: 2, schemaVersion: 2, estadisticas: stats(1, 0), lanzamientos: [{ id: "legacy-shot", equipo: "local", periodo: "primera_parte", resultado: "gol", estadoPosicion: "desconocida", posicion: null }] });
  const v3 = await harness({ estado: "completo", revision: 3, schemaVersion: 3, estadisticas: stats(1, 0, 1, 0, 0, 0), eventos: [shot("unknown-shot", "local", "gol")] });
  t.after(async () => { await Promise.all([v1.close(), v2.close(), v3.close()]); });
  const old = (await v1.get()).body;
  assert.equal(old.cronologia.estado, "sin_eventos_individuales");
  assert.equal(old.cronologia.eventos, null);
  const legacy = (await v2.get()).body.cronologia.eventos[0];
  assert.equal(legacy.tiempoVideoMs, null);
  assert.equal(legacy.tiempoPartidoMs, null);
  const current = (await v3.get()).body.cronologia.eventos[0];
  assert.equal(current.tiempoVideoMs, null);
  assert.equal(current.tiempoPartidoMs, null);
});

test("HU30-U02 ordena por vídeo y resuelve simultáneos/desconocidos por ID", async (t) => {
  const h = await harness({ estado: "completo", revision: 3, schemaVersion: 3, estadisticas: stats(3, 0, 0, 0, 1, 0), eventos: [shot("z", "local", "no_gol", 9000), shot("b", "local", "no_gol", 1000), shot("a", "local", "no_gol", 1000), pass("c", "local", null)] });
  t.after(() => h.close());
  const result = await h.get();
  assert.equal(result.status, 200);
  assert.deepEqual(result.body.cronologia.eventos.map((event) => [event.id, event.tiempoVideoMs]), [["a", 1000], ["b", 1000], ["z", 9000], ["c", null]]);
  assert.equal(result.body.cronologia.eventos[0].tiempoPartidoMs, null);
});

test("HU30-U03 rechaza IDs duplicados y conteos de lanzamientos/goles/pases incoherentes", async (t) => {
  const base = { estado: "completo", revision: 3, schemaVersion: 3, estadisticas: stats(1, 0, 1, 0, 1, 0) };
  const invalid = [
    { ...base, eventos: [shot("dup", "local", "gol"), shot("dup", "local", "gol"), pass("p", "local")] },
    { ...base, eventos: [shot("s", "local", "no_gol"), pass("p", "local")] },
    { ...base, eventos: [shot("s", "local", "gol")] },
  ];
  for (const analysis of invalid) {
    const h = await harness(analysis);
    t.after(() => h.close());
    const response = await h.get();
    assert.equal(response.status, 500);
    assert.deepEqual(Object.keys(response.body), ["mensaje"]);
  }
});
