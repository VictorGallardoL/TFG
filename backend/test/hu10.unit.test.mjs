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
const configuracion = leerConfiguracionAutenticacion({ ...entornoJwtDePrueba,
  NODE_ENV: "test",
  AUTH_ORIGEN: origen,
  AUTH_PERMITIR_HTTP_LOCAL: "true",
}, host);

function posponer() {
  let resolver;
  const promesa = new Promise((resolve) => { resolver = resolve; });
  return { promesa, resolver };
}

async function crearHarness({ listarPartidos = async () => [], estadoSesion = "valida" } = {}) {
  const idUsuario = new ObjectId();
  const idSesion = new ObjectId();
  const tokenSesion = await firmarJwtDePrueba({ sub: idUsuario.toHexString() });
  const hashToken = hashJwtDePrueba(tokenSesion);
  const sesion = {
    _id: idSesion,
    idUsuario,
    hashToken,
    versionCredenciales: 0,
    fechaExpiracion: new Date(Date.now() + 60_000),
  };
  if (estadoSesion === "caducada") sesion.fechaExpiracion = new Date(0);
  const llamadas = [];
  const usuarios = {
    buscarIdentidadPorId: async (id) => id.equals(idUsuario) && estadoSesion !== "invalida"
      ? { _id: idUsuario, rol: "USER", versionCredenciales: estadoSesion === "version-distinta" ? 1 : 0 }
      : null,
  };
  const sesiones = {
    buscarSesionVigente: async ({ hashToken: recibido, ahora }) => recibido === hashToken
      && sesion.fechaExpiracion > ahora && estadoSesion !== "revocada" ? sesion : null,
  };
  const partidos = {
    listarPartidos: async (id) => {
      llamadas.push(id);
      return listarPartidos(id);
    },
  };
  const servidor = createServer(crearApp({ crearUsuario: async () => {}, autenticacion: { configuracion, usuarios, sesiones }, partidos }));
  servidor.listen(0, host);
  await once(servidor, "listening");
  return {
    base: `http://${host}:${servidor.address().port}`,
    cookie: `bmvision_sesion=${tokenSesion}`,
    idUsuario,
    llamadas,
    async cerrar() {
      servidor.closeAllConnections();
      await new Promise((resolve) => servidor.close(resolve));
    },
  };
}

function solicitud(h, { query = "", cookie = h.cookie, origin = origen, body, rawBody, method = "GET", headers = {} } = {}) {
  const requestHeaders = { ...(cookie ? { Cookie: cookie } : {}), ...(origin ? { Origin: origin } : {}), ...headers };
  if (body !== undefined) {
    requestHeaders["Content-Type"] = "application/json";
    body = JSON.stringify(body);
  }
  if (rawBody !== undefined) body = rawBody;
  const url = new URL(`${h.base}/api/v1/partidos${query}`);
  if (body !== undefined || rawBody !== undefined) {
    const contenido = rawBody ?? JSON.stringify(body);
    requestHeaders["Content-Type"] = requestHeaders["Content-Type"] ?? "application/json";
    requestHeaders["Content-Length"] = Buffer.byteLength(contenido);
    return new Promise((resolve, reject) => {
      const request = httpRequest(url, { method, headers: requestHeaders }, (response) => {
        const chunks = [];
        response.on("data", (chunk) => chunks.push(chunk));
        response.on("end", () => resolve(new Response(Buffer.concat(chunks).toString(), {
          status: response.statusCode, headers: response.headers,
        })));
      });
      request.setTimeout(10_000, () => request.destroy(new Error("request timeout")));
      request.once("error", reject);
      request.end(contenido);
    });
  }
  return fetch(url, {
    method,
    headers: requestHeaders,
    signal: AbortSignal.timeout(10_000),
  });
}

async function json(response, status) {
  assert.equal(response.status, status);
  assert.equal(response.headers.get("cache-control"), "no-store");
  return response.json();
}

function doc(idUsuario, extra = {}) {
  return {
    _id: new ObjectId(), idUsuario, equipoLocal: "Local", equipoVisitante: "Visitante",
    fecha: "2025-03-08", fechaRegistro: new Date(), ...extra,
  };
}

test("HU10-U01 listarPartidos filtra por propietario, proyecta lista permitida y ordena fecha/id descendente", async () => {
  const llamadas = [];
  const cursor = { sort(spec) { llamadas.push(["sort", spec]); return this; }, async toArray() { return []; } };
  const coleccion = {
    async createIndex() { return "indice-hu10"; },
    find(filter, options) { llamadas.push(["find", filter, options]); return cursor; },
  };
  const adapter = await conectarPartidos({ collection(nombre) { assert.equal(nombre, "partidos"); return coleccion; } });
  const propietario = new ObjectId();
  await adapter.listarPartidos(propietario);
  assert.deepEqual(llamadas[0][1], { idUsuario: propietario });
  assert.deepEqual(llamadas[0][2].projection, {
    _id: 1, equipoLocal: 1, equipoVisitante: 1, fecha: 1,
    ubicacion: 1, "marcador.local": 1, "marcador.visitante": 1,
  });
  assert.deepEqual(llamadas[1][1], { fecha: -1, _id: -1 });
});

test("HU10-U02 serializador HTTP expone allowlist y omite opciones ausentes sin confundir marcador 0-0", async (t) => {
  const privado = doc(new ObjectId(), { ubicacion: "Pabellón", marcador: { local: 0, visitante: 0 }, campoSecreto: "interno" });
  const sinOpcionales = doc(new ObjectId());
  const h = await crearHarness({ listarPartidos: async () => [privado, sinOpcionales] });
  t.after(() => h.cerrar());
  const body = await json(await solicitud(h), 200);
  assert.deepEqual(Object.keys(body), ["partidos"]);
  assert.equal(body.partidos.length, 2);
  assert.deepEqual(Object.keys(body.partidos[0]).sort(), ["equipoLocal", "equipoVisitante", "fecha", "id", "marcador", "ubicacion"].sort());
  assert.deepEqual(body.partidos[0].marcador, { local: 0, visitante: 0 });
  assert.equal(Object.hasOwn(body.partidos[1], "marcador"), false);
  assert.equal(Object.hasOwn(body.partidos[1], "ubicacion"), false);
  assert.equal(Object.hasOwn(body.partidos[0], "idUsuario"), false);
  assert.equal(Object.hasOwn(body.partidos[0], "fechaRegistro"), false);
  assert.equal(Object.hasOwn(body.partidos[0], "campoSecreto"), false);
});

test("HU10-U03 query no admitida e identificadores de propietario se rechazan antes de persistencia", async (t) => {
  const h = await crearHarness();
  t.after(() => h.cerrar());
  for (const query of ["?pagina=1", `?idUsuario=${new ObjectId()}`, `?propietario=${new ObjectId()}`]) {
    const body = await json(await solicitud(h, { query }), 400);
    assert.deepEqual(Object.keys(body), ["mensaje"]);
  }
  assert.equal(h.llamadas.length, 0);
});

test("HU10-U04 un GET con cuerpo se rechaza y no consulta persistencia", async (t) => {
  const h = await crearHarness();
  t.after(() => h.cerrar());
  const body = await json(await solicitud(h, { body: { idUsuario: new ObjectId().toString() } }), 400);
  assert.deepEqual(Object.keys(body), ["mensaje"]);
  assert.equal(h.llamadas.length, 0);
});

test("HU10-U05 un fallo interno da error genérico no-store sin divulgar detalles", async (t) => {
  const h = await crearHarness({ listarPartidos: async () => { throw new Error("secreto de persistencia"); } });
  t.after(() => h.cerrar());
  const body = await json(await solicitud(h), 500);
  assert.deepEqual(Object.keys(body), ["mensaje"]);
  assert.doesNotMatch(JSON.stringify(body), /secreto de persistencia/);
});

test("HU10-U06 GET autenticado no requiere CSRF y conserva el rechazo de origen/transporte", async (t) => {
  const h = await crearHarness({ listarPartidos: async () => [doc(h.idUsuario)] });
  t.after(() => h.cerrar());
  assert.equal((await json(await solicitud(h, { headers: { "Sec-Fetch-Site": "same-origin" } }), 200)).partidos.length, 1);
  for (const headers of [{ Origin: "http://attacker.example" }, { "Sec-Fetch-Site": "cross-site" }, { "Sec-Fetch-Site": "same-site" }]) {
    await json(await solicitud(h, { headers }), 401);
  }
  assert.equal(h.llamadas.length, 1);
});

test("HU10-U07 sesión ausente, inválida, revocada, caducada o con versión distinta no consulta partidos", async (t) => {
  for (const estadoSesion of ["invalida", "revocada", "caducada", "version-distinta"]) {
    const h = await crearHarness({ estadoSesion });
    t.after(() => h.cerrar());
    const body = await json(await solicitud(h), 401);
    assert.equal(typeof body.mensaje, "string");
    assert.equal(h.llamadas.length, 0);
  }
  const h = await crearHarness();
  t.after(() => h.cerrar());
  await json(await solicitud(h, { cookie: "" }), 401);
  await json(await solicitud(h, { cookie: "bmvision_sesion=invalida" }), 401);
  assert.equal(h.llamadas.length, 0);
});

test("HU10-U08 conectarPartidos no resuelve antes de crear índice y propaga error de inicialización", async () => {
  const inicio = posponer();
  const base = { collection: () => ({ createIndex: async () => inicio.promesa }) };
  let resuelta = false;
  const pendiente = conectarPartidos(base).then((value) => { resuelta = true; return value; });
  await Promise.resolve();
  assert.equal(resuelta, false);
  inicio.resolver("indice-hu10");
  assert.equal(await pendiente.then(() => "resuelto"), "resuelto");
  await assert.rejects(conectarPartidos({ collection: () => ({ createIndex: async () => { throw new Error("índice falló"); } }) }), /índice falló/);
});
