import assert from "node:assert/strict";
import { entornoJwtDePrueba, firmarJwtDePrueba, hashJwtDePrueba } from "./jwt-fixture.mjs";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { test } from "node:test";
import { ObjectId } from "mongodb";
import { crearApp } from "../src/app.js";
import { leerConfiguracionAutenticacion } from "../src/configuracion-autenticacion.js";

const origen = "http://127.0.0.1:5173";
const cookie = "bmvision_sesion";
const tokenCsrf = randomBytes(32).toString("base64url");
const configuracion = leerConfiguracionAutenticacion({ ...entornoJwtDePrueba,
  NODE_ENV: "test",
  AUTH_ORIGEN: origen,
  AUTH_PERMITIR_HTTP_LOCAL: "true",
}, "127.0.0.1");

function posponer() {
  let resolver;
  const promesa = new Promise((resolve) => { resolver = resolve; });
  return { promesa, resolver };
}

async function crearHarness({ crearPartido } = {}) {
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
  const llamadas = [];
  const persistir = crearPartido ?? (async (datos) => ({ ...datos, _id: new ObjectId() }));
  const usuarios = {
    buscarIdentidadPorId: async (id) => id.equals(idUsuario)
      ? { _id: idUsuario, rol: "USER", versionCredenciales: 0 }
      : null,
  };
  const sesiones = {
    buscarSesionVigente: async ({ hashToken: recibido, ahora }) => recibido === hashToken
      && sesion.fechaExpiracion > ahora ? sesion : null,
    buscarTokenCsrfVigente: async (id, ahora) => id.equals(idSesion)
      && sesion.fechaExpiracion > ahora ? tokenCsrf : null,
  };
  const autenticacion = { configuracion, usuarios, sesiones };
  const partidos = {
    crearPartido: async (datos) => {
      llamadas.push(datos);
      return await persistir(datos);
    },
  };
  const servidor = createServer(crearApp({
    crearUsuario: async () => {},
    autenticacion,
    partidos,
  }));
  servidor.listen(0, "127.0.0.1");
  await once(servidor, "listening");
  return {
    base: `http://127.0.0.1:${servidor.address().port}`,
    cookie: `${cookie}=${tokenSesion}`,
    idUsuario,
    llamadas,
    async cerrar() {
      servidor.closeAllConnections();
      await new Promise((resolve) => servidor.close(resolve));
    },
  };
}

function datosValidos(sobrescribir = {}) {
  return {
    equipoLocal: "Local",
    equipoVisitante: "Visitante",
    fecha: "2024-02-29",
    ...sobrescribir,
  };
}

function peticion(harness, body, headers = {}) {
  return fetch(`${harness.base}/api/v1/partidos`, {
    method: "POST",
    headers: {
      Cookie: harness.cookie,
      Origin: origen,
      "X-CSRF-Token": tokenCsrf,
      "Content-Type": "application/json",
      ...headers,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });
}

async function respuestaJson(response, status) {
  assert.equal(response.status, status);
  assert.equal(response.headers.get("cache-control"), "no-store");
  return response.json();
}

test("HU11-U01 creación mínima devuelve datos públicos y deriva propietario/fecha del servidor", async (t) => {
  const h = await crearHarness();
  t.after(() => h.cerrar());

  const response = await peticion(h, datosValidos({ equipoLocal: " Local ", equipoVisitante: " Visitante " }));
  const body = await respuestaJson(response, 201);
  assert.equal(body.equipoLocal, "Local");
  assert.equal(body.equipoVisitante, "Visitante");
  assert.equal(body.fecha, "2024-02-29");
  assert.equal(typeof body.id, "string");
  assert.ok(Number.isFinite(Date.parse(body.fechaRegistro)));
  assert.equal(Object.hasOwn(body, "idUsuario"), false);
  assert.equal(h.llamadas.length, 1);
  assert.equal(h.llamadas[0].idUsuario.toString(), h.idUsuario.toString());
  assert.ok(h.llamadas[0].fechaRegistro instanceof Date);
});

test("HU11-U02 equipos obligatorios: tipos, espacios y límites 1/100 aceptados, 101 rechazados", async (t) => {
  const h = await crearHarness();
  t.after(() => h.cerrar());

  for (const body of [
    { equipoVisitante: "Visitante", fecha: "2024-02-29" },
    { ...datosValidos(), equipoLocal: 7 },
    { ...datosValidos(), equipoVisitante: null },
    { ...datosValidos(), equipoLocal: "   " },
    { ...datosValidos(), equipoVisitante: "\u2003" },
    { ...datosValidos(), equipoLocal: "L".repeat(101) },
    { ...datosValidos(), equipoVisitante: "V".repeat(101) },
  ]) {
    await respuestaJson(await peticion(h, body), 400);
  }
  assert.equal(h.llamadas.length, 0);

  const unoYCien = await peticion(h, datosValidos({ equipoLocal: "L", equipoVisitante: "V".repeat(100) }));
  const bodyUnoYCien = await respuestaJson(unoYCien, 201);
  assert.equal(bodyUnoYCien.equipoLocal, "L");
  assert.equal(bodyUnoYCien.equipoVisitante.length, 100);

  const cienYUno = await peticion(h, datosValidos({ equipoLocal: "L".repeat(100), equipoVisitante: "V" }));
  const bodyCienYUno = await respuestaJson(cienYUno, 201);
  assert.equal(bodyCienYUno.equipoLocal.length, 100);
  assert.equal(bodyCienYUno.equipoVisitante, "V");
  assert.equal(h.llamadas.length, 2);
});

test("HU11-U03 fecha exige calendario válido YYYY-MM-DD", async (t) => {
  const h = await crearHarness();
  t.after(() => h.cerrar());

  for (const fecha of ["2024-2-29", "2024/02/29", "2023-02-29", "2024-04-31", "0000-01-01", "2024-00-10"]) {
    await respuestaJson(await peticion(h, datosValidos({ fecha })), 400);
  }
  assert.equal(h.llamadas.length, 0);

  await respuestaJson(await peticion(h, datosValidos({ fecha: "2024-02-29" })), 201);
  assert.equal(h.llamadas[0].fecha, "2024-02-29");
});

test("HU11-U04 ubicación opcional se recorta, se omite vacía y limita a 150", async (t) => {
  const h = await crearHarness();
  t.after(() => h.cerrar());

  const omitida = await respuestaJson(await peticion(h, datosValidos()), 201);
  assert.equal(Object.hasOwn(omitida, "ubicacion"), false);
  const vacia = await respuestaJson(await peticion(h, datosValidos({ ubicacion: " \u2003 " })), 201);
  assert.equal(Object.hasOwn(vacia, "ubicacion"), false);
  const normalizada = await respuestaJson(await peticion(h, datosValidos({ ubicacion: "  Pabellón  " })), 201);
  assert.equal(normalizada.ubicacion, "Pabellón");
  const limite = await respuestaJson(await peticion(h, datosValidos({ ubicacion: "U".repeat(150) })), 201);
  assert.equal(limite.ubicacion.length, 150);
  await respuestaJson(await peticion(h, datosValidos({ ubicacion: "U".repeat(151) })), 400);
  await respuestaJson(await peticion(h, datosValidos({ ubicacion: 7 })), 400);
});

test("HU11-U05 marcador desconocido no equivale a marcador explícito 0-0", async (t) => {
  const h = await crearHarness();
  t.after(() => h.cerrar());

  const desconocido = await respuestaJson(await peticion(h, datosValidos()), 201);
  assert.equal(Object.hasOwn(desconocido, "marcador"), false);
  assert.equal(Object.hasOwn(h.llamadas[0], "marcador"), true);
  assert.equal(h.llamadas[0].marcador, undefined);

  const ceroCero = await respuestaJson(await peticion(h, datosValidos({ marcador: { local: 0, visitante: 0 } })), 201);
  assert.deepEqual(ceroCero.marcador, { local: 0, visitante: 0 });
  assert.deepEqual(h.llamadas[1].marcador, { local: 0, visitante: 0 });
});

test("HU11-U06 marcador opcional rechaza datos parciales o fuera de contrato", async (t) => {
  const h = await crearHarness();
  t.after(() => h.cerrar());

  const invalidos = [
    { local: 1 },
    { visitante: 1 },
    null,
    [],
    "0-0",
    { local: 1, visitante: 2, periodo: 1 },
    { local: -1, visitante: 0 },
    { local: 0.5, visitante: 0 },
    { local: Number.MAX_SAFE_INTEGER + 1, visitante: 0 },
  ];
  for (const marcador of invalidos) {
    await respuestaJson(await peticion(h, datosValidos({ marcador })), 400);
  }
  assert.equal(h.llamadas.length, 0);
});

test("HU11-U07 rechaza identificadores de propietario y cualquier propiedad adicional", async (t) => {
  const h = await crearHarness();
  t.after(() => h.cerrar());

  for (const campo of ["idUsuario", "ownerId", "propietarioId", "idPartido", "arbitrario"]) {
    await respuestaJson(await peticion(h, datosValidos({ [campo]: new ObjectId().toString() })), 400);
  }
  assert.equal(h.llamadas.length, 0);
});

test("HU11-U08 un fallo del adaptador da 500 no-store sin filtrar detalles", async (t) => {
  const control = posponer();
  const h = await crearHarness({ crearPartido: async () => {
    control.resolver();
    throw new Error("detalle interno secreto");
  } });
  t.after(() => h.cerrar());

  const response = await peticion(h, datosValidos());
  const body = await respuestaJson(response, 500);
  assert.equal(await control.promesa.then(() => true), true);
  assert.equal(Object.keys(body).sort().join(","), "mensaje");
  assert.doesNotMatch(JSON.stringify(body), /detalle interno secreto/);
});
