import assert from "node:assert/strict";
import { configuracionJwtDePrueba, firmarJwtDePrueba, hashJwtDePrueba } from "./jwt-fixture.mjs";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { once } from "node:events";
import { createServer } from "node:http";
import { test, before, after } from "node:test";
import { MongoClient } from "mongodb";
import { crearApp } from "../src/app.js";
import { crearHashContrasena, verificarContrasena } from "../src/contrasena.js";
import { leerConfiguracionAutenticacion } from "../src/configuracion-autenticacion.js";
import { conectarUsuarios } from "../src/persistencia/usuarios.js";

const uri = "mongodb://127.0.0.1:27017/?serverSelectionTimeoutMS=2000&readPreference=primary";
const nombreBase = `bmvision_hu08_${randomUUID().replaceAll("-", "")}`;
const client = new MongoClient(uri, { readPreference: "primary" });
const db = client.db(nombreBase);
const origen = "http://127.0.0.1:5173";
const actual = "Clave-Ficticia-Actual-17!";
const nueva = "Clave-Ficticia-Nueva-18!";
const config = {
  origen,
  nombreCookie: "bmvision_sesion",
  cookieSegura: false,
  desarrolloLocal: true,
  duracionMs: 60_000,
  ...configuracionJwtDePrueba(),
};
const servers = [];
let repo;
let hashActual;

const defer = () => {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
};

// Deadline only prevents a broken fixture from hanging; it does not order phases.
async function esperarBarrera(promise, nombre, plazoMs = 15_000) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`watchdog de barrera: ${nombre}`)), plazoMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

before(async () => {
  await client.connect();
  assert.equal((await db.listCollections().toArray()).length, 0, "la base HU08 debe estar aislada y vacía");
  repo = await conectarUsuarios({ uri, nombreBase });
  hashActual = await crearHashContrasena(actual);
});

after(async () => {
  for (const server of servers) {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
  await repo?.cerrar();
  await db.dropDatabase();
  await client.close();
});

async function iniciarApp(usuarios = repo, sesiones = undefined, configuracion = config) {
  const autenticacion = {
    configuracion,
    usuarios,
    sesiones: sesiones ?? await repo.conectarSesiones(),
  };
  const server = createServer(crearApp({ crearUsuario: repo.crearUsuario, autenticacion }));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  servers.push(server);
  return `http://127.0.0.1:${server.address().port}`;
}

async function crearSesion(idUsuario, versionCredenciales = undefined) {
  const token = await firmarJwtDePrueba({ sub: idUsuario.toString() });
  const hashToken = hashJwtDePrueba(token);
  const sessionDoc = {
    idUsuario,
    hashToken,
    fechaExpiracion: new Date(Date.now() + 60_000),
    ...(versionCredenciales === undefined ? {} : { versionCredenciales }),
  };
  const insertada = await db.collection("sesiones").insertOne(sessionDoc);
  return { cookie: `bmvision_sesion=${token}`, sessionId: insertada.insertedId, token };
}

async function crearCuenta({ password = actual, legacyUser = false, legacySession = true } = {}) {
  const correo = `${randomUUID()}@example.test`;
  const hash = password === actual ? hashActual : await crearHashContrasena(password);
  const user = { nombre: "Usuario ficticio", correo, hashContrasena: hash, rol: "USER" };
  if (!legacyUser) user.versionCredenciales = 0;
  const insertada = await db.collection("usuarios").insertOne(user);
  const session = await crearSesion(insertada.insertedId, legacySession ? undefined : 0);
  return { id: insertada.insertedId, correo, hash, ...session };
}

async function llamada(base, path, method = "GET", body, cookie, headers = {}, rawBody) {
  return fetch(`${base}${path}`, {
    method,
    headers: {
      ...(cookie ? { Cookie: cookie } : {}),
      ...(body === undefined && rawBody === undefined ? {} : { "Content-Type": "application/json" }),
      ...headers,
    },
    body: rawBody ?? (body === undefined ? undefined : JSON.stringify(body)),
    signal: AbortSignal.timeout(15_000),
  });
}

async function leerCsrf(base, cuenta, headers = {}) {
  const response = await llamada(base, "/api/v1/auth/csrf", "GET", undefined, cuenta.cookie, headers);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  return (await response.json()).token;
}

async function cambiar(base, cuenta, body, extraHeaders = {}, metodo = "PUT") {
  const csrf = await leerCsrf(base, cuenta);
  return llamada(base, "/api/v1/perfil/contrasena", metodo, body, cuenta.cookie, {
    Origin: origen,
    "X-CSRF-Token": csrf,
    ...extraHeaders,
  });
}

async function perfil(base, cuenta) {
  return llamada(base, "/api/v1/perfil", "GET", undefined, cuenta.cookie);
}

async function expectError(response, status, codigo) {
  assert.equal(response.status, status);
  assert.equal(response.headers.get("cache-control"), "no-store");
  const body = await response.json();
  if (codigo) assert.equal(body.codigo, codigo);
  return body;
}

async function login(base, correo, contrasena) {
  return llamada(base, "/api/v1/auth/login", "POST", { correo, contrasena }, undefined, { Origin: origen });
}

test("HU08-I01 contrato PUT exitoso: 204 no-store y cookie actual expirada", async () => {
  const cuenta = await crearCuenta();
  const base = await iniciarApp();
  const response = await cambiar(base, cuenta, { contrasenaActual: actual, nuevaContrasena: nueva });
  assert.equal(response.status, 204);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(await response.text(), "");
  assert.match(response.headers.get("set-cookie"), /bmvision_sesion=;/);
  assert.match(response.headers.get("set-cookie"), /Max-Age=0|Expires=/i);
  for (const atributo of ["Path=/", "HttpOnly", "SameSite=Lax"]) assert.match(response.headers.get("set-cookie"), new RegExp(atributo, "i"));
});

test("HU08-I02 identidad se obtiene solo de la sesión y rechaza campos extra", async () => {
  const a = await crearCuenta();
  const b = await crearCuenta();
  const base = await iniciarApp();
  const resultado = await cambiar(base, a, { contrasenaActual: actual, nuevaContrasena: nueva, idUsuario: b.id.toString() });
  await expectError(resultado, 400, "DATOS_INVALIDOS");
  const csrf = await leerCsrf(base, a);
  const queryIdentity = await llamada(base, `/api/v1/perfil/contrasena?idUsuario=${b.id}`, "PUT", {
    contrasenaActual: actual,
    nuevaContrasena: nueva,
  }, a.cookie, { Origin: origen, "X-CSRF-Token": csrf });
  assert.equal(queryIdentity.status, 204);
  const docA = await db.collection("usuarios").findOne({ _id: a.id });
  const docB = await db.collection("usuarios").findOne({ _id: b.id });
  assert.equal(await verificarContrasena(nueva, docA.hashContrasena), true);
  assert.equal(docB.hashContrasena === b.hash, true);
  const perfilB = await perfil(base, b);
  assert.equal(perfilB.status, 200);
});

test("HU08-I03 exige Origin exacto, transporte seguro y Fetch Metadata permitido", async () => {
  const cuenta = await crearCuenta();
  const base = await iniciarApp();
  const csrf = await leerCsrf(base, cuenta);
  for (const headers of [
    { "Sec-Fetch-Site": "same-origin" },
    { Origin: "http://evil.example" },
    { Origin: "null" },
    { Origin: "invalid" },
    { Origin: origen, "Sec-Fetch-Site": "same-site" },
    { Origin: origen, "Sec-Fetch-Site": "cross-site" },
  ]) {
    const response = await llamada(base, "/api/v1/perfil/contrasena", "PUT", { contrasenaActual: actual, nuevaContrasena: nueva }, cuenta.cookie, {
      "X-CSRF-Token": csrf,
      ...headers,
    });
    assert.equal(response.status, 403);
    assert.equal(response.headers.get("cache-control"), "no-store");
  }
  const unchanged = await db.collection("usuarios").findOne({ _id: cuenta.id });
  assert.equal(unchanged.hashContrasena === cuenta.hash, true);
  assert.equal(unchanged.versionCredenciales, 0);

  const sinMetadata = await crearCuenta();
  const csrfSinMetadata = await leerCsrf(base, sinMetadata);
  const permitido = await llamada(base, "/api/v1/perfil/contrasena", "PUT", {
    contrasenaActual: actual,
    nuevaContrasena: nueva,
  }, sinMetadata.cookie, { Origin: origen, "X-CSRF-Token": csrfSinMetadata });
  assert.equal(permitido.status, 204, "Sec-Fetch-Site ausente se permite con Origin y CSRF válidos");
  const guardado = await db.collection("usuarios").findOne({ _id: sinMetadata.id });
  assert.equal(guardado.versionCredenciales, 1);
  assert.equal(await verificarContrasena(nueva, guardado.hashContrasena), true);
  assert.equal(permitido.headers.get("set-cookie")?.includes("bmvision_sesion=;"), true);
  const secure = await iniciarApp(repo, undefined, { ...config, cookieSegura: true });
  const csrfSecure = await leerCsrf(secure, cuenta, { "X-Forwarded-Proto": "https" });
  const noTls = await llamada(secure, "/api/v1/perfil/contrasena", "PUT", {
    contrasenaActual: actual,
    nuevaContrasena: nueva,
  }, cuenta.cookie, { Origin: origen, "X-CSRF-Token": csrfSecure });
  await expectError(noTls, 403);
  const sinCambioPorTransporte = await db.collection("usuarios").findOne({ _id: cuenta.id });
  assert.equal(sinCambioPorTransporte.hashContrasena === cuenta.hash, true);
  assert.equal(sinCambioPorTransporte.versionCredenciales, 0);
});

test("HU08-I04 requiere CSRF válido ligado a la sesión", async () => {
  const a = await crearCuenta();
  const b = await crearCuenta();
  const base = await iniciarApp();
  const csrfB = await leerCsrf(base, b);
  for (const token of [undefined, "inválido", csrfB]) {
    const response = await llamada(base, "/api/v1/perfil/contrasena", "PUT", { contrasenaActual: actual, nuevaContrasena: nueva }, a.cookie, {
      Origin: origen,
      ...(token ? { "X-CSRF-Token": token } : {}),
    });
    await expectError(response, 403, "CSRF_INVALIDO");
  }
  assert.equal((await db.collection("usuarios").findOne({ _id: a.id })).hashContrasena === a.hash, true);
});

test("HU08-I05 sesión ausente, expirada, revocada o usuario ausente se rechaza", async () => {
  const base = await iniciarApp();
  const absent = await llamada(base, "/api/v1/perfil/contrasena", "PUT", { contrasenaActual: actual, nuevaContrasena: nueva }, undefined, { Origin: origen });
  await expectError(absent, 401);
  const expired = await crearCuenta();
  const expiredCsrf = await leerCsrf(base, expired);
  await db.collection("sesiones").updateOne({ _id: expired.sessionId }, { $set: { fechaExpiracion: new Date(0) } });
  await expectError(await llamada(base, "/api/v1/perfil/contrasena", "PUT", { contrasenaActual: actual, nuevaContrasena: nueva }, expired.cookie, { Origin: origen, "X-CSRF-Token": expiredCsrf }), 401);
  const revoked = await crearCuenta();
  await db.collection("sesiones").deleteOne({ _id: revoked.sessionId });
  await expectError(await llamada(base, "/api/v1/perfil/contrasena", "PUT", { contrasenaActual: actual, nuevaContrasena: nueva }, revoked.cookie, { Origin: origen }), 401);
  const noUser = await crearCuenta();
  const noUserCsrf = await leerCsrf(base, noUser);
  await db.collection("usuarios").deleteOne({ _id: noUser.id });
  await expectError(await llamada(base, "/api/v1/perfil/contrasena", "PUT", { contrasenaActual: actual, nuevaContrasena: nueva }, noUser.cookie, { Origin: origen, "X-CSRF-Token": noUserCsrf }), 401);
});

test("HU08-I06 usuario y sesión legacy sin versión equivalen a versión cero", async () => {
  const cuenta = await crearCuenta({ legacyUser: true, legacySession: true });
  const base = await iniciarApp();
  assert.equal((await perfil(base, cuenta)).status, 200);
  assert.equal((await db.collection("usuarios").findOne({ _id: cuenta.id })).versionCredenciales, undefined);
  const result = await cambiar(base, cuenta, { contrasenaActual: actual, nuevaContrasena: nueva });
  assert.equal(result.status, 204);
  assert.equal((await db.collection("usuarios").findOne({ _id: cuenta.id })).versionCredenciales, 1);
  assert.equal((await db.collection("sesiones").findOne({ _id: cuenta.sessionId })).versionCredenciales, undefined);
  await expectError(await perfil(base, cuenta), 401);
});

test("HU08-I07 versión explícita inválida en usuario o sesión falla cerrada", async () => {
  const base = await iniciarApp();
  for (const [location, value] of [["usuario", null], ["sesion", "0"]]) {
    const cuenta = await crearCuenta();
    const csrf = await leerCsrf(base, cuenta);
    if (location === "usuario") await db.collection("usuarios").updateOne({ _id: cuenta.id }, { $set: { versionCredenciales: value } });
    else await db.collection("sesiones").updateOne({ _id: cuenta.sessionId }, { $set: { versionCredenciales: value } });
    await expectError(await perfil(base, cuenta), 401);
    const csrfRechazado = await llamada(base, "/api/v1/auth/csrf", "GET", undefined, cuenta.cookie);
    assert.equal(csrfRechazado.status, 401);
    const response = await llamada(base, "/api/v1/perfil/contrasena", "PUT", { contrasenaActual: actual, nuevaContrasena: nueva }, cuenta.cookie, { Origin: origen, "X-CSRF-Token": csrf });
    assert.equal(response.status, 401);
  }
});

test("HU08-I08 endpoint valida Unicode, límites, forma exacta y tipos sin normalizar", async () => {
  const base = await iniciarApp();
  const pass12 = `A1!${"x".repeat(9)}`;
  const pass128 = `A1!${"x".repeat(125)}`;
  const inputs = [
    ["11 code points", `A1!${"x".repeat(8)}`, 400],
    ["12 code points", pass12, 204],
    ["128 code points", pass128, 204],
    ["129 code points", `${pass128}x`, 400],
    ["12 astral code points", `Aa1!${"😀".repeat(8)}`, 204],
    ["spaces preserved", ` A1!${"x".repeat(8)} `, 204],
    ["unpaired surrogate", `A1!${"x".repeat(7)}\uD800`, 400],
    ["wrong field type", 123, 400],
  ];
  for (const [label, candidate, expected] of inputs) {
    const cuentaCaso = await crearCuenta();
    const current = await db.collection("usuarios").findOne({ _id: cuentaCaso.id });
    const response = await cambiar(base, cuentaCaso, { contrasenaActual: actual, nuevaContrasena: candidate });
    assert.equal(response.status, expected, label);
    assert.equal(response.headers.get("cache-control"), "no-store");
    if (expected !== 204) {
      const after = await db.collection("usuarios").findOne({ _id: cuentaCaso.id });
      assert.equal(after.hashContrasena === current.hashContrasena, true, label);
      assert.equal(after.versionCredenciales, current.versionCredenciales, label);
    } else {
      const after = await db.collection("usuarios").findOne({ _id: cuentaCaso.id });
      assert.equal(after.versionCredenciales, 1, label);
      assert.equal(await verificarContrasena(candidate, after.hashContrasena), true, label);
      assert.equal(await verificarContrasena(actual, after.hashContrasena), false, label);
    }
  }

  for (const [label, current] of [
    ["actual vacía", ""],
    ["actual no string", 7],
    ["actual sobre 128 code points", `Aa1!${"x".repeat(125)}`],
    ["actual con surrogate aislado", `Aa1!${"x".repeat(7)}\uD800`],
  ]) {
    const cuentaCaso = await crearCuenta();
    const before = await db.collection("usuarios").findOne({ _id: cuentaCaso.id });
    const response = await cambiar(base, cuentaCaso, { contrasenaActual: current, nuevaContrasena: nueva });
    assert.equal(response.status, 400, label);
    const after = await db.collection("usuarios").findOne({ _id: cuentaCaso.id });
    assert.equal(after.hashContrasena === before.hashContrasena, true, label);
    assert.equal(after.versionCredenciales, before.versionCredenciales, label);
  }

  for (const [label, raw] of [["cuerpo vacío", ""], ["JSON malformado", "{\"contrasenaActual\":"]]) {
    const cuentaCaso = await crearCuenta();
    const csrf = await leerCsrf(base, cuentaCaso);
    const before = await db.collection("usuarios").findOne({ _id: cuentaCaso.id });
    const response = await llamada(base, "/api/v1/perfil/contrasena", "PUT", undefined, cuentaCaso.cookie, {
      Origin: origen,
      "X-CSRF-Token": csrf,
    }, raw);
    assert.equal(response.status, 400, label);
    assert.equal(response.headers.get("cache-control"), "no-store");
    const after = await db.collection("usuarios").findOne({ _id: cuentaCaso.id });
    assert.equal(after.hashContrasena === before.hashContrasena, true, label);
    assert.equal(after.versionCredenciales, before.versionCredenciales, label);
  }
});

test("HU08-I09 contraseña actual incorrecta no muta y devuelve error genérico", async () => {
  const cuenta = await crearCuenta();
  const base = await iniciarApp();
  const before = await db.collection("usuarios").findOne({ _id: cuenta.id });
  const response = await cambiar(base, cuenta, { contrasenaActual: "Incorrecta-Ficticia-19!", nuevaContrasena: nueva });
  const body = await expectError(response, 403, "REAUTENTICACION_RECHAZADA");
  assert.equal(JSON.stringify(body).includes("Incorrecta-Ficticia-19!"), false);
  const after = await db.collection("usuarios").findOne({ _id: cuenta.id });
  assert.equal(after.hashContrasena === before.hashContrasena, true);
  assert.equal(after.versionCredenciales, before.versionCredenciales);
});

test("HU08-I10 contraseña idéntica no rota credenciales ni consume un fallo de reauth", async () => {
  const cuenta = await crearCuenta();
  const base = await iniciarApp();
  const before = await db.collection("usuarios").findOne({ _id: cuenta.id });
  await expectError(await cambiar(base, cuenta, { contrasenaActual: actual, nuevaContrasena: actual }), 400, "NUEVA_CONTRASENA_IGUAL");
  const after = await db.collection("usuarios").findOne({ _id: cuenta.id });
  assert.equal(after.hashContrasena === before.hashContrasena, true);
  assert.equal(after.versionCredenciales, before.versionCredenciales);
  assert.equal((await cambiar(base, cuenta, { contrasenaActual: actual, nuevaContrasena: nueva })).status, 204);
});

test("HU08-I11 errores de contraseña compartidos entre correo y contraseña limitan cinco intentos", async () => {
  const cuenta = await crearCuenta();
  const base = await iniciarApp();
  for (let intento = 0; intento < 4; intento += 1) {
    await expectError(await cambiar(base, cuenta, { contrasenaActual: "Incorrecta-Ficticia-19!", nuevaContrasena: nueva }), 403, "REAUTENTICACION_RECHAZADA");
  }
  const csrf = await leerCsrf(base, cuenta);
  const emailError = await llamada(base, "/api/v1/perfil", "PUT", {
    nombre: "Usuario ficticio",
    correo: `${randomUUID()}@example.test`,
    contrasenaActual: "Incorrecta-Ficticia-19!",
  }, cuenta.cookie, { Origin: origen, "X-CSRF-Token": csrf });
  assert.equal(emailError.status, 403);
  await expectError(await cambiar(base, cuenta, { contrasenaActual: actual, nuevaContrasena: nueva }), 429, "REAUTENTICACION_LIMITADA");
});

test("HU08-I12 saturación HTTP con nueve cuentas aisladas bloquea solo la novena sin penalizarla", async () => {
  const cuentas = await Promise.all(Array.from({ length: 9 }, () => crearCuenta()));
  const llegadas = defer();
  const liberar = defer();
  let leidas = 0;
  const users = {
    ...repo,
    buscarPerfilParaActualizarPorId: async (id) => {
      const resultado = await repo.buscarPerfilParaActualizarPorId(id);
      leidas += 1;
      if (leidas === 9) llegadas.resolve();
      await liberar.promise;
      return resultado;
    },
  };
  const base = await iniciarApp(users);
  const prepared = await Promise.all(cuentas.map(async (cuenta, indice) => ({
    cuenta,
    csrf: await leerCsrf(base, cuenta),
    candidata: `Nueva-Ficticia-${String(indice + 31)}!Clave`,
  })));
  const requests = prepared.map(({ cuenta, csrf, candidata }) => llamada(
    base,
    "/api/v1/perfil/contrasena",
    "PUT",
    { contrasenaActual: actual, nuevaContrasena: candidata },
    cuenta.cookie,
    { Origin: origen, "X-CSRF-Token": csrf },
  ));
  let falloBarrera;
  try {
    await esperarBarrera(llegadas.promise, "I12 nueve usuarios llegaron a reautenticación");
  } catch (error) {
    falloBarrera = error;
  } finally {
    liberar.resolve();
  }
  const responses = await Promise.all(requests);
  if (falloBarrera) throw falloBarrera;
  const saturation = [];
  for (const response of responses) {
    if (response.status === 429) {
      const body = await response.json();
      if (body.codigo === "CAPACIDAD_REAUTENTICACION_AGOTADA") saturation.push(body.codigo);
    }
  }
  assert.equal(saturation.length, 1);
  assert.equal(responses.filter((response) => response.status === 204).length, 8);
  const blockedIndex = responses.findIndex((response) => response.status === 429);
  const blockedUser = await db.collection("usuarios").findOne({ _id: cuentas[blockedIndex].id });
  assert.equal(blockedUser.versionCredenciales, 0);
  assert.equal(blockedUser.hashContrasena === cuentas[blockedIndex].hash, true);
});

test("HU08-I13 CAS exitoso guarda hash con sal nueva y versión incrementada atómicamente", async () => {
  const cuenta = await crearCuenta();
  const base = await iniciarApp();
  const response = await cambiar(base, cuenta, { contrasenaActual: actual, nuevaContrasena: nueva });
  assert.equal(response.status, 204);
  const after = await db.collection("usuarios").findOne({ _id: cuenta.id });
  assert.equal(after.versionCredenciales, 1);
  assert.equal(after.hashContrasena !== cuenta.hash, true);
  assert.equal(await verificarContrasena(nueva, after.hashContrasena), true);
  assert.equal(await verificarContrasena(actual, after.hashContrasena), false);
  assert.equal(after.hashContrasena.includes(nueva), false);
});

test("HU08-I14 CAS recibe el hash/version observados y persiste ambos campos juntos", async () => {
  const cuenta = await crearCuenta();
  let llamadaCAS;
  const users = {
    ...repo,
    actualizarContrasenaCondicionalmente: async (datos) => {
      llamadaCAS = datos;
      return repo.actualizarContrasenaCondicionalmente(datos);
    },
  };
  const base = await iniciarApp(users);
  assert.equal((await cambiar(base, cuenta, { contrasenaActual: actual, nuevaContrasena: nueva })).status, 204);
  assert.equal(llamadaCAS.idUsuario.toString(), cuenta.id.toString());
  assert.equal(llamadaCAS.hashContrasenaAnterior === cuenta.hash, true);
  assert.equal(llamadaCAS.versionCredencialesAnterior, 0);
  assert.equal(llamadaCAS.versionCredencialesNueva, 1);
  assert.equal(await verificarContrasena(nueva, llamadaCAS.hashContrasenaNueva), true);
  const stored = await db.collection("usuarios").findOne({ _id: cuenta.id });
  assert.equal(stored.versionCredenciales, 1);
  assert.equal(stored.hashContrasena === llamadaCAS.hashContrasenaNueva, true);
  const source = await readFile(new URL("../src/persistencia/usuarios.js", import.meta.url), "utf8");
  assert.equal(/new MongoClient\(uri,\s*\{\s*readPreference:\s*["']primary["']\s*\}\)/.test(source), true);
  assert.equal(/writeConcern:\s*\{\s*w:\s*["']majority["']\s*\}/.test(source), true);
  // La fuente/configuración confirma readPreference y writeConcern; no se afirma haber observado el comando wire.
});

test("HU08-I15 primer cambio legacy sube a uno e invalida sesión legacy sin borrarla", async () => {
  const cuenta = await crearCuenta({ legacyUser: true, legacySession: true });
  const base = await iniciarApp();
  assert.equal((await cambiar(base, cuenta, { contrasenaActual: actual, nuevaContrasena: nueva })).status, 204);
  const sessionDoc = await db.collection("sesiones").findOne({ _id: cuenta.sessionId });
  assert.ok(sessionDoc, "la invalidación no depende de borrar físicamente la sesión");
  assert.equal(sessionDoc.versionCredenciales, undefined);
  await expectError(await perfil(base, cuenta), 401);
});

test("HU08-I16 el cambio invalida todas las sesiones anteriores", async () => {
  const a = await crearCuenta();
  const second = await crearSesion(a.id, 0);
  const base = await iniciarApp();
  assert.equal((await cambiar(base, a, { contrasenaActual: actual, nuevaContrasena: nueva })).status, 204);
  await expectError(await perfil(base, a), 401);
  await expectError(await perfil(base, second), 401);
  assert.ok(await db.collection("sesiones").findOne({ _id: a.sessionId }));
  assert.ok(await db.collection("sesiones").findOne({ _id: second.sessionId }));
});

test("HU08-I17 login pausado tras leer hash usa esa versión y no emite cookie válida obsoleta", async () => {
  const cuenta = await crearCuenta();
  const leído = defer();
  const liberarLogin = defer();
  let snapshot;
  let versionInsertada;
  const users = {
    ...repo,
    buscarUsuarioPorCorreo: async (correo) => {
      snapshot = await repo.buscarUsuarioPorCorreo(correo);
      leído.resolve();
      await liberarLogin.promise;
      return snapshot;
    },
  };
  const sessions = await repo.conectarSesiones();
  const wrappedSessions = {
    ...sessions,
    crearSesion: async (datos) => {
      versionInsertada = datos.versionCredenciales;
      return sessions.crearSesion(datos);
    },
  };
  const base = await iniciarApp(users, wrappedSessions);
  const loginPendiente = login(base, cuenta.correo, actual);
  try {
    await esperarBarrera(leído.promise, "I17 login capturó hash/version");
    assert.equal((await cambiar(base, cuenta, { contrasenaActual: actual, nuevaContrasena: nueva })).status, 204);
  } finally {
    liberarLogin.resolve();
  }
  const response = await esperarBarrera(loginPendiente, "I17 login completó revalidación");
  assert.equal(snapshot.versionCredenciales, 0);
  assert.ok(versionInsertada === undefined || versionInsertada === 0);
  assert.equal(response.status, 401);
  assert.equal(response.headers.get("set-cookie"), null);
});

test("HU08-I18 contraseña vieja falla y nueva inicia sesión con la versión vigente", async () => {
  const cuenta = await crearCuenta();
  const base = await iniciarApp();
  assert.equal((await cambiar(base, cuenta, { contrasenaActual: actual, nuevaContrasena: nueva })).status, 204);
  assert.equal((await login(base, cuenta.correo, actual)).status, 401);
  const accepted = await login(base, cuenta.correo, nueva);
  assert.equal(accepted.status, 200);
  const sessionCookie = accepted.headers.get("set-cookie");
  assert.equal(/bmvision_sesion=/.test(sessionCookie ?? ""), true);
  const token = /bmvision_sesion=([^;]+)/.exec(sessionCookie)[1];
  const hashToken = createHash("sha256").update(token).digest("hex");
  const sessionDoc = await db.collection("sesiones").findOne({ hashToken });
  assert.equal(sessionDoc.versionCredenciales, 1);
});

test("HU08-I19 PUT perfil autenticado con versión V no se autoriza usando V+1", async () => {
  const cuenta = await crearCuenta();
  const entróCAS = defer();
  const liberarCAS = defer();
  const users = {
    ...repo,
    actualizarPerfilCondicionalmente: async (datos) => {
      entróCAS.resolve(datos);
      await liberarCAS.promise;
      return repo.actualizarPerfilCondicionalmente(datos);
    },
  };
  const base = await iniciarApp(users);
  const csrf = await leerCsrf(base, cuenta);
  const profilePending = llamada(base, "/api/v1/perfil", "PUT", {
    nombre: "Nombre obsoleto",
    correo: cuenta.correo,
  }, cuenta.cookie, { Origin: origen, "X-CSRF-Token": csrf });
  try {
    const data = await esperarBarrera(entróCAS.promise, "I19 perfil alcanzó CAS");
    assert.equal(data.versionCredenciales, 0);
    assert.equal((await cambiar(base, cuenta, { contrasenaActual: actual, nuevaContrasena: nueva })).status, 204);
  } finally {
    liberarCAS.resolve();
  }
  await expectError(await esperarBarrera(profilePending, "I19 perfil respondió tras liberar CAS"), 409, "PERFIL_CONFLICTO");
  assert.equal((await db.collection("usuarios").findOne({ _id: cuenta.id })).nombre, "Usuario ficticio");
});

test("HU08-I20 perfil que gana su CAS primero conserva nombre y correo al cambiar contraseña", async () => {
  const cuenta = await crearCuenta();
  const base = await iniciarApp();
  const csrf = await leerCsrf(base, cuenta);
  const correoNuevo = `${randomUUID()}@example.test`;
  const update = await llamada(base, "/api/v1/perfil", "PUT", {
    nombre: "Nombre previo",
    correo: correoNuevo,
    contrasenaActual: actual,
  }, cuenta.cookie, { Origin: origen, "X-CSRF-Token": csrf });
  assert.equal(update.status, 200);
  assert.equal((await cambiar(base, cuenta, { contrasenaActual: actual, nuevaContrasena: nueva })).status, 204);
  const stored = await db.collection("usuarios").findOne({ _id: cuenta.id });
  assert.equal(stored.nombre, "Nombre previo");
  assert.equal(stored.correo, correoNuevo);
  assert.equal(stored.versionCredenciales, 1);
});

test("HU08-I21 logout antes de auth rechaza y logout posterior a admisión no cancela CAS", async () => {
  const early = await crearCuenta();
  const baseEarly = await iniciarApp();
  const csrfEarly = await leerCsrf(baseEarly, early);
  assert.equal((await llamada(baseEarly, "/api/v1/auth/logout", "POST", undefined, early.cookie, { Origin: origen })).status, 204);
  await expectError(await llamada(baseEarly, "/api/v1/perfil/contrasena", "PUT", {
    contrasenaActual: actual,
    nuevaContrasena: nueva,
  }, early.cookie, { Origin: origen, "X-CSRF-Token": csrfEarly }), 401);
  assert.equal((await db.collection("usuarios").findOne({ _id: early.id })).versionCredenciales, 0);

  const late = await crearCuenta();
  const entróCAS = defer();
  const liberarCAS = defer();
  const users = {
    ...repo,
    actualizarContrasenaCondicionalmente: async (datos) => {
      entróCAS.resolve();
      await liberarCAS.promise;
      return repo.actualizarContrasenaCondicionalmente(datos);
    },
  };
  const base = await iniciarApp(users);
  const passwordPending = cambiar(base, late, { contrasenaActual: actual, nuevaContrasena: nueva });
  try {
    await esperarBarrera(entróCAS.promise, "I21 cambio de contraseña admitido en CAS");
    assert.equal((await llamada(base, "/api/v1/auth/logout", "POST", undefined, late.cookie, { Origin: origen })).status, 204);
    await expectError(await perfil(base, late), 401);
  } finally {
    liberarCAS.resolve();
  }
  assert.equal((await esperarBarrera(passwordPending, "I21 operación admitida finalizó después de logout")).status, 204);
  assert.equal((await db.collection("usuarios").findOne({ _id: late.id })).versionCredenciales, 1);
});

test("HU08-I22 correo y contraseña comparten cuota por usuario y el pool limita crypto", async () => {
  const cuenta = await crearCuenta();
  const base = await iniciarApp();
  for (let intento = 0; intento < 3; intento += 1) {
    const csrf = await leerCsrf(base, cuenta);
    await expectError(await llamada(base, "/api/v1/perfil", "PUT", {
      nombre: "Nuevo",
      correo: `${randomUUID()}@example.test`,
      contrasenaActual: "Incorrecta-Ficticia-19!",
    }, cuenta.cookie, { Origin: origen, "X-CSRF-Token": csrf }), 403, "REAUTENTICACION_RECHAZADA");
  }
  for (let intento = 0; intento < 2; intento += 1) {
    await expectError(await cambiar(base, cuenta, { contrasenaActual: "Incorrecta-Ficticia-19!", nuevaContrasena: nueva }), 403, "REAUTENTICACION_RECHAZADA");
  }
  await expectError(await cambiar(base, cuenta, { contrasenaActual: actual, nuevaContrasena: nueva }), 429, "REAUTENTICACION_LIMITADA");
  assert.equal((await db.collection("usuarios").findOne({ _id: cuenta.id })).versionCredenciales, 0);

  const cuentas = await Promise.all(Array.from({ length: 9 }, () => crearCuenta()));
  const nueveLecturas = defer();
  const liberarOperaciones = defer();
  let lecturas = 0;
  const users = {
    ...repo,
    buscarPerfilParaActualizarPorId: async (id) => {
      const resultado = await repo.buscarPerfilParaActualizarPorId(id);
      lecturas += 1;
      if (lecturas === 9) nueveLecturas.resolve();
      await liberarOperaciones.promise;
      return resultado;
    },
  };
  const concurrentBase = await iniciarApp(users);
  const trabajos = await Promise.all(cuentas.map(async (usuario, indice) => {
    const csrf = await leerCsrf(concurrentBase, usuario);
    const passwordChange = indice % 2 === 0;
    return {
      usuario,
      passwordChange,
      candidata: `Nueva-Mixta-${String(indice + 41)}!`,
      request: llamada(
        concurrentBase,
        passwordChange ? "/api/v1/perfil/contrasena" : "/api/v1/perfil",
        "PUT",
        passwordChange
          ? { contrasenaActual: actual, nuevaContrasena: `Nueva-Mixta-${String(indice + 41)}!` }
          : { nombre: "Correo reautenticado", correo: `${randomUUID()}@example.test`, contrasenaActual: actual },
        usuario.cookie,
        { Origin: origen, "X-CSRF-Token": csrf },
      ),
    };
  }));
  let falloBarrera;
  try {
    await esperarBarrera(nueveLecturas.promise, "I22 nueve operaciones reauth antes de scrypt");
  } catch (error) {
    falloBarrera = error;
  } finally {
    liberarOperaciones.resolve();
  }
  const responses = await Promise.all(trabajos.map((trabajo) => trabajo.request));
  if (falloBarrera) throw falloBarrera;
  let saturated = 0;
  let successes = 0;
  for (const response of responses) {
    if (response.status === 429) {
      const body = await response.json();
      if (body.codigo === "CAPACIDAD_REAUTENTICACION_AGOTADA") saturated += 1;
    } else if (response.status === 204 || response.status === 200) {
      successes += 1;
    }
  }
  assert.equal(saturated, 1);
  assert.equal(successes, 8);
  for (const [indice, trabajo] of trabajos.entries()) {
    const stored = await db.collection("usuarios").findOne({ _id: trabajo.usuario.id });
    if (responses[indice].status === 429) {
      assert.equal(stored.versionCredenciales, 0);
      continue;
    }
    if (trabajo.passwordChange) {
      assert.equal(stored.versionCredenciales, 1);
      assert.equal(await verificarContrasena(trabajo.candidata, stored.hashContrasena), true);
    } else {
      assert.equal(stored.versionCredenciales, 0);
      assert.equal(await verificarContrasena(actual, stored.hashContrasena), true);
    }
  }
});

test("HU08-I23 fallos pre-CAS y post-CAS modelados con wrappers, no como failpoint Mongo", async () => {
  for (const committed of [false, true]) {
    const cuenta = await crearCuenta();
    const users = {
      ...repo,
      actualizarContrasenaCondicionalmente: async (datos) => {
        if (committed) await repo.actualizarContrasenaCondicionalmente(datos);
        throw new Error("fallo ficticio del wrapper de prueba");
      },
    };
    const base = await iniciarApp(users);
    const response = await cambiar(base, cuenta, { contrasenaActual: actual, nuevaContrasena: nueva });
    await expectError(response, 500, "ERROR_INTERNO");
    const stored = await db.collection("usuarios").findOne({ _id: cuenta.id });
    assert.equal(stored.versionCredenciales, committed ? 1 : 0);
    assert.equal(await verificarContrasena(committed ? nueva : actual, stored.hashContrasena), true);
  }
});

test("HU08-I24 respuestas y errores no exponen contraseñas, hashes, tokens ni id interno", async (context) => {
  const logs = [];
  for (const method of ["log", "warn", "error", "info", "debug"]) {
    context.mock.method(console, method, (...args) => logs.push(args.map(String).join(" ")));
  }
  const cuenta = await crearCuenta();
  const base = await iniciarApp();
  const csrf = await leerCsrf(base, cuenta);
  const success = await llamada(base, "/api/v1/perfil/contrasena", "PUT", { contrasenaActual: actual, nuevaContrasena: nueva }, cuenta.cookie, {
    Origin: origen,
    "X-CSRF-Token": csrf,
  });
  assert.equal(success.status, 204);
  assert.equal(success.headers.get("cache-control"), "no-store");
  const successText = await success.text();

  const rejectedAccount = await crearCuenta();
  const rejectedCsrf = await leerCsrf(base, rejectedAccount);
  const rejected = await llamada(base, "/api/v1/perfil/contrasena", "PUT", {
    contrasenaActual: "Sentinel-Current-Secret-77!",
    nuevaContrasena: nueva,
  }, rejectedAccount.cookie, { Origin: origen, "X-CSRF-Token": rejectedCsrf });
  assert.equal(rejected.status, 403);
  const rejectedText = await rejected.text();

  const internalAccount = await crearCuenta();
  const internalCsrf = await leerCsrf(base, internalAccount);
  const users = {
    ...repo,
    actualizarContrasenaCondicionalmente: async () => { throw new Error("Sentinel-Internal-Error-88!"); },
  };
  const internalBase = await iniciarApp(users);
  const internal = await llamada(internalBase, "/api/v1/perfil/contrasena", "PUT", {
    contrasenaActual: actual,
    nuevaContrasena: "Sentinel-New-Secret-99!",
  }, internalAccount.cookie, { Origin: origen, "X-CSRF-Token": internalCsrf });
  assert.equal(internal.status, 500);
  const internalText = await internal.text();
  for (const response of [success, rejected, internal]) {
    assert.equal(response.headers.get("cache-control"), "no-store");
  }
  const combined = `${successText}${rejectedText}${internalText}${JSON.stringify([
    [...success.headers], [...rejected.headers], [...internal.headers],
  ])}${logs.join("|")}`;
  for (const secret of [
    actual,
    nueva,
    "Sentinel-Current-Secret-77!",
    "Sentinel-New-Secret-99!",
    "Sentinel-Internal-Error-88!",
    cuenta.hash,
    rejectedAccount.hash,
    internalAccount.hash,
    csrf,
    rejectedCsrf,
    internalCsrf,
    cuenta.token,
    rejectedAccount.token,
    internalAccount.token,
    cuenta.id.toString(),
    rejectedAccount.id.toString(),
    internalAccount.id.toString(),
  ]) {
    assert.equal(combined.includes(secret), false);
  }
});

test("HU08-I25 cookie de éxito expira con los atributos de sesión aprobados", async () => {
  const cuenta = await crearCuenta();
  const base = await iniciarApp();
  const response = await cambiar(base, cuenta, { contrasenaActual: actual, nuevaContrasena: nueva });
  assert.equal(response.status, 204);
  const cookie = response.headers.get("set-cookie");
  assert.match(cookie, /Path=\//i);
  assert.match(cookie, /HttpOnly/i);
  assert.match(cookie, /SameSite=Lax/i);
  assert.match(cookie, /Max-Age=0|Expires=/i);
});

test("HU08-I26 status matrix conserva no-store y no muta ante errores definitivos", async () => {
  const cuenta = await crearCuenta();
  const base = await iniciarApp();
  for (const [body, status, code] of [
    [{ contrasenaActual: actual, nuevaContrasena: "corta" }, 400, "DATOS_INVALIDOS"],
    [{ contrasenaActual: "incorrecta", nuevaContrasena: nueva }, 403, "REAUTENTICACION_RECHAZADA"],
    [{ contrasenaActual: actual, nuevaContrasena: actual }, 400, "NUEVA_CONTRASENA_IGUAL"],
  ]) {
    await expectError(await cambiar(base, cuenta, body), status, code);
    assert.equal((await db.collection("usuarios").findOne({ _id: cuenta.id })).versionCredenciales, 0);
  }
});

test("HU08-I27 perfil público no expone hash ni versión", async () => {
  const cuenta = await crearCuenta();
  const otra = await crearCuenta();
  const base = await iniciarApp();
  for (const [actualCuenta, ajena] of [[cuenta, otra], [otra, cuenta]]) {
    const response = await perfil(base, actualCuenta);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    const body = await response.json();
    assert.deepEqual(Object.keys(body).sort(), ["correo", "nombre"]);
    assert.equal(body.correo, actualCuenta.correo);
    assert.equal(body.correo === ajena.correo, false);
    assert.equal(JSON.stringify(body).includes(actualCuenta.hash), false);
  }

  const sessionA = await llamada(base, "/api/v1/auth/sesion", "GET", undefined, cuenta.cookie);
  const sessionB = await llamada(base, "/api/v1/auth/sesion", "GET", undefined, otra.cookie);
  for (const [response, actualCuenta, ajena] of [[sessionA, cuenta, otra], [sessionB, otra, cuenta]]) {
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    const body = await response.json();
    assert.deepEqual(Object.keys(body), ["usuario"]);
    assert.equal(body.usuario.id, actualCuenta.id.toString());
    assert.equal(body.usuario.id === ajena.id.toString(), false);
    assert.deepEqual(Object.keys(body.usuario).sort(), ["id", "rol"]);
    const serialized = JSON.stringify(body);
    for (const privateValue of [actualCuenta.hash, "versionCredenciales", "hashContrasena", "tokenCsrf"]) {
      assert.equal(serialized.includes(privateValue), false);
    }
  }

  const csrfA = await llamada(base, "/api/v1/auth/csrf", "GET", undefined, cuenta.cookie);
  const csrfB = await llamada(base, "/api/v1/auth/csrf", "GET", undefined, otra.cookie);
  for (const response of [csrfA, csrfB]) {
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
  }
  const tokenA = await csrfA.json();
  const tokenB = await csrfB.json();
  assert.deepEqual(Object.keys(tokenA), ["token"]);
  assert.deepEqual(Object.keys(tokenB), ["token"]);
  assert.equal(tokenA.token === tokenB.token, false);
});

test("HU08-I28 dos CAS con V compiten; solo ganador permite login", async () => {
  const cuenta = await crearCuenta();
  const ambosListos = defer();
  const liberar = defer();
  let llegadas = 0;
  const users = {
    ...repo,
    actualizarContrasenaCondicionalmente: async (datos) => {
      llegadas += 1;
      if (llegadas === 2) ambosListos.resolve();
      await liberar.promise;
      return repo.actualizarContrasenaCondicionalmente(datos);
    },
  };
  const base = await iniciarApp(users);
  const pA = cambiar(base, cuenta, { contrasenaActual: actual, nuevaContrasena: "Ganadora-Ficticia-19!" });
  const pB = cambiar(base, cuenta, { contrasenaActual: actual, nuevaContrasena: "Perdedora-Ficticia-20!" });
  let falloBarrera;
  try {
    await esperarBarrera(ambosListos.promise, "I28 ambos CAS listos");
  } catch (error) {
    falloBarrera = error;
  } finally {
    liberar.resolve();
  }
  const [a, b] = await esperarBarrera(Promise.all([pA, pB]), "I28 ambos resultados CAS");
  if (falloBarrera) throw falloBarrera;
  assert.deepEqual([a.status, b.status].sort(), [204, 409]);
  const winner = a.status === 204 ? "Ganadora-Ficticia-19!" : "Perdedora-Ficticia-20!";
  const loser = a.status === 409 ? "Ganadora-Ficticia-19!" : "Perdedora-Ficticia-20!";
  assert.equal((await db.collection("usuarios").findOne({ _id: cuenta.id })).versionCredenciales, 1);
  assert.equal((await login(base, cuenta.correo, winner)).status, 200);
  assert.equal((await login(base, cuenta.correo, loser)).status, 401);
});

test("HU08-I29 lectura primaria: CAS/relectura observado en Mongo primario; failover queda condicionado", async () => {
  const cuenta = await crearCuenta();
  const base = await iniciarApp();
  assert.equal((await cambiar(base, cuenta, { contrasenaActual: actual, nuevaContrasena: nueva })).status, 204);
  const primaryRead = await repo.buscarPerfilParaActualizarPorId(cuenta.id);
  assert.equal(primaryRead.versionCredenciales, 1);
  const source = await readFile(new URL("../src/persistencia/usuarios.js", import.meta.url), "utf8");
  assert.equal(/new MongoClient\(uri,\s*\{\s*readPreference:\s*["']primary["']\s*\}\)/.test(source), true);
  assert.equal(/writeConcern:\s*\{\s*w:\s*["']majority["']\s*\}/.test(source), true);
  // La conexión del repositorio usa readPreference: primary. Esta lectura recarga mediante ese repositorio.
  // No ejecuta failover ni atribuye garantías de replica set/writeConcern.
});
