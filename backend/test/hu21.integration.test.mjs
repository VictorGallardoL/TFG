import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { after, before, beforeEach, test } from "node:test";
import { MongoClient, ObjectId } from "mongodb";
import { crearApp } from "../src/app.js";
import { leerConfiguracionAutenticacion } from "../src/configuracion-autenticacion.js";
import { crearHashContrasena } from "../src/contrasena.js";
import { conectarUsuarios } from "../src/persistencia/usuarios.js";

const host = "127.0.0.1";
const uri = process.env.BMVISION_HU21_TEST_URI;
const ejecucion = randomUUID().replaceAll("-", "");
const nombreBase = `bmvision_hu21_test_${ejecucion}`;
const nombreBaseDiagnostico = `${nombreBase}_tx`;
const contrasena = "Hu21-Cuenta-Ficticia-2026!";
const cookieName = "bmvision_sesion";
const opcionesTransaccion = {
  readPreference: "primary",
  readConcern: { level: "snapshot" },
  writeConcern: { w: "majority" },
};

assert.ok(uri, "Define BMVISION_HU21_TEST_URI con el replica set bmvisionHU21 en localhost:27018.");
assert.equal(new URL(uri).searchParams.get("replicaSet"), "bmvisionHU21");
assert.equal(new URL(uri).hostname, "localhost");
assert.equal(new URL(uri).port, "27018");

const cliente = new MongoClient(uri, { connectTimeoutMS: 5000, serverSelectionTimeoutMS: 5000 });
const base = cliente.db(nombreBase);
const usuarios = base.collection("usuarios");
const sesionesCollection = base.collection("sesiones");
const partidosCollection = base.collection("partidos");
const controlesCollection = base.collection("controlesSistema");
let repo;
let sesiones;
let partidos;
let app;
let servidor;
let baseCreada = false;
let url;
let configuracion;

function exigirNoStore(respuesta) {
  assert.equal(respuesta.headers.get("cache-control"), "no-store");
}

async function cuerpoJson(respuesta) {
  return respuesta.json();
}

async function sembrarUsuario(rol = "USER") {
  const correo = `${rol.toLowerCase()}-${randomUUID()}@example.test`;
  await repo.crearUsuario({
    nombre: `Cuenta ficticia ${rol} HU-21`,
    correo,
    hashContrasena: await crearHashContrasena(contrasena),
  });
  const usuario = await usuarios.findOne({ correo }, { projection: { _id: 1 } });
  assert.ok(usuario);
  if (rol === "ADMIN") {
    const resultado = await usuarios.updateOne({ _id: usuario._id, rol: "USER" }, { $set: { rol } });
    assert.equal(resultado.modifiedCount, 1);
  }
  return { id: usuario._id, correo, rol };
}

function cabeceras(auth, extras = {}) {
  return {
    Origin: configuracion.origen,
    ...(auth?.cookie ? { Cookie: auth.cookie } : {}),
    ...(auth?.csrf ? { "X-CSRF-Token": auth.csrf } : {}),
    ...extras,
  };
}

async function autenticar(usuario) {
  const respuesta = await fetch(`${url}/api/v1/auth/login`, {
    method: "POST",
    headers: { Origin: configuracion.origen, "Content-Type": "application/json" },
    body: JSON.stringify({ correo: usuario.correo, contrasena }),
  });
  assert.equal(respuesta.status, 200);
  exigirNoStore(respuesta);
  const cookie = respuesta.headers.get("set-cookie")?.split(";", 1)[0];
  assert.ok(cookie?.startsWith(`${cookieName}=`));
  const respuestaCsrf = await fetch(`${url}/api/v1/auth/csrf`, {
    headers: { Origin: configuracion.origen, Cookie: cookie },
  });
  assert.equal(respuestaCsrf.status, 200);
  exigirNoStore(respuestaCsrf);
  const { token } = await cuerpoJson(respuestaCsrf);
  assert.equal(typeof token, "string");
  return { cookie, csrf: token };
}

async function borrar(id, auth, extras = {}) {
  const headers = cabeceras(auth, extras.headers);
  if (Object.hasOwn(extras, "csrf")) {
    if (extras.csrf === null) delete headers["X-CSRF-Token"];
    else headers["X-CSRF-Token"] = extras.csrf;
  }
  if (extras.body !== undefined) headers["Content-Type"] = extras.contentType ?? "application/json";
  return fetch(`${url}/api/v1/usuarios/${id}${extras.query ?? ""}`, {
    method: "DELETE",
    headers,
    ...(extras.body !== undefined ? { body: extras.body } : {}),
    signal: AbortSignal.timeout(15000),
  });
}

async function crearPartido(auth) {
  return fetch(`${url}/api/v1/partidos`, {
    method: "POST",
    headers: cabeceras(auth, { "Content-Type": "application/json" }),
    body: JSON.stringify({
      equipoLocal: "Equipo ficticio HU-21 A",
      equipoVisitante: "Equipo ficticio HU-21 B",
      fecha: "2026-04-04",
    }),
    signal: AbortSignal.timeout(15000),
  });
}

async function sesionesDe(usuario) {
  return sesionesCollection.find({ idUsuario: usuario.id }).toArray();
}

before(async () => {
  await cliente.connect();
  const hello = await cliente.db("admin").command({ hello: 1 });
  assert.equal(hello.setName, "bmvisionHU21", "MongoDB de pruebas no es el replica set autorizado.");
  assert.equal(hello.isWritablePrimary, true, "El nodo MongoDB autorizado no está PRIMARY.");
  assert.deepEqual(await base.listCollections({}, { nameOnly: true }).toArray(), []);
  baseCreada = true;

  const diagnostico = cliente.db(nombreBaseDiagnostico);
  const session = cliente.startSession();
  try {
    await session.withTransaction(async () => {
      await diagnostico.collection("transaccion_a").insertOne({ _id: ejecucion }, { session });
      await diagnostico.collection("transaccion_b").insertOne({ _id: ejecucion }, { session });
    }, opcionesTransaccion);
    assert.equal(await diagnostico.collection("transaccion_a").countDocuments({ _id: ejecucion }), 1);
    assert.equal(await diagnostico.collection("transaccion_b").countDocuments({ _id: ejecucion }), 1);
  } finally {
    await session.endSession();
    await diagnostico.dropDatabase();
  }

  repo = await conectarUsuarios({ uri, nombreBase });
  sesiones = await repo.conectarSesiones();
  partidos = await repo.conectarPartidos();
  servidor = createServer((_peticion, respuesta) => {
    if (!app) { respuesta.writeHead(503).end(); return; }
    app(_peticion, respuesta);
  });
  servidor.listen(0, host);
  await once(servidor, "listening");
  const direccion = servidor.address();
  assert.ok(direccion && typeof direccion === "object");
  url = `http://${host}:${direccion.port}`;

  configuracion = leerConfiguracionAutenticacion({
    NODE_ENV: "test",
    AUTH_ORIGEN: url,
    AUTH_PERMITIR_HTTP_LOCAL: "true",
    AUTH_JWT_SECRET: randomBytes(32).toString("base64url"),
    AUTH_JWT_ISSUER: `hu21-api-${ejecucion}`,
    AUTH_JWT_AUDIENCE: `hu21-api-${ejecucion}`,
  }, host);
  app = crearApp({
    crearUsuario: repo.crearUsuario,
    autenticacion: { configuracion, sesiones, usuarios: repo },
    partidos,
  });
});

beforeEach(async () => {
  // Node ejecuta estos tests de nivel superior secuencialmente; la limpieza ocurre solo entre casos.
  // Cada Promise.all de carreras termina dentro de su test antes del siguiente beforeEach.
  const controlAntes = await controlesCollection.findOne({ _id: "hu21-borrado-usuarios" });
  assert.ok(controlAntes, "Debe conservarse el documento de coordinación transaccional.");
  await Promise.all([
    usuarios.deleteMany({}),
    sesionesCollection.deleteMany({}),
    partidosCollection.deleteMany({}),
  ]);
  const [numeroUsuarios, numeroSesiones, numeroPartidos, controlDespues] = await Promise.all([
    usuarios.countDocuments({}),
    sesionesCollection.countDocuments({}),
    partidosCollection.countDocuments({}),
    controlesCollection.findOne({ _id: "hu21-borrado-usuarios" }),
  ]);
  assert.deepEqual([numeroUsuarios, numeroSesiones, numeroPartidos], [0, 0, 0]);
  assert.deepEqual(controlDespues, controlAntes);
});

after(async () => {
  const errores = [];
  try {
    if (servidor?.listening) {
      await new Promise((resolver, rechazar) => {
        servidor.close((error) => error ? rechazar(error) : resolver());
        servidor.closeAllConnections();
      });
    }
  } catch (error) { errores.push(error); }
  try { await repo?.cerrar(); } catch (error) { errores.push(error); }
  if (baseCreada) {
    try { await base.dropDatabase(); } catch (error) { errores.push(error); }
  }
  try { await cliente.close(); } catch (error) { errores.push(error); }
  if (errores.length) throw new AggregateError(errores, "No se pudieron cerrar los recursos aislados de HU-21.");
});

test("HU21-01 elimina cuenta sin partidos, revoca todas las sesiones y la retira del listado", async () => {
  const admin = await sembrarUsuario("ADMIN");
  const objetivo = await sembrarUsuario();
  const authAdmin = await autenticar(admin);
  const authObjetivoA = await autenticar(objetivo);
  await autenticar(objetivo);
  assert.equal((await sesionesDe(objetivo)).length, 2);

  const respuesta = await borrar(objetivo.id, authAdmin);
  assert.equal(respuesta.status, 204);
  exigirNoStore(respuesta);
  assert.equal(await usuarios.countDocuments({ _id: objetivo.id }), 0);
  assert.equal((await sesionesDe(objetivo)).length, 0);
  assert.equal(await partidosCollection.countDocuments({ idUsuario: objetivo.id }), 0);

  const sesionAnterior = await fetch(`${url}/api/v1/auth/sesion`, { headers: cabeceras(authObjetivoA) });
  assert.equal(sesionAnterior.status, 401);
  exigirNoStore(sesionAnterior);
  const listado = await fetch(`${url}/api/v1/usuarios`, { headers: cabeceras(authAdmin) });
  assert.equal(listado.status, 200);
  exigirNoStore(listado);
  assert.equal((await cuerpoJson(listado)).usuarios.some((usuario) => usuario.id === objetivo.id.toHexString()), false);
});

test("HU21-02 rol y sesión vigentes autorizan; USER y sesiones inválidas no mutan", async () => {
  const user = await sembrarUsuario();
  const usuarioCaducado = await sembrarUsuario();
  const usuarioRevocado = await sembrarUsuario();
  const objetivo = await sembrarUsuario();
  const authUser = await autenticar(user);
  const authCaducada = await autenticar(usuarioCaducado);
  const authRevocada = await autenticar(usuarioRevocado);
  const antes = await usuarios.findOne({ _id: objetivo.id });

  const sinSesion = await borrar(objetivo.id, null);
  assert.equal(sinSesion.status, 401);
  exigirNoStore(sinSesion);
  const userNoAutorizado = await borrar(objetivo.id, authUser);
  assert.equal(userNoAutorizado.status, 403);
  exigirNoStore(userNoAutorizado);

  await sesionesCollection.updateMany({ idUsuario: new ObjectId(usuarioCaducado.id) }, { $set: { fechaExpiracion: new Date(Date.now() - 1000) } });
  const caducada = await borrar(objetivo.id, authCaducada);
  assert.equal(caducada.status, 401);
  exigirNoStore(caducada);

  const logout = await fetch(`${url}/api/v1/auth/logout`, {
    method: "POST",
    headers: { Origin: configuracion.origen, Cookie: authRevocada.cookie },
  });
  assert.equal(logout.status, 204);
  const revocada = await borrar(objetivo.id, authRevocada);
  assert.equal(revocada.status, 401);
  exigirNoStore(revocada);
  assert.deepEqual(await usuarios.findOne({ _id: objetivo.id }), antes);
  assert.equal(await sesionesCollection.countDocuments({ idUsuario: objetivo.id }), 0);
});

test("HU21-03 origen, Fetch Metadata y CSRF se rechazan con no-store y sin mutación", async () => {
  const admin = await sembrarUsuario("ADMIN");
  const objetivo = await sembrarUsuario();
  const auth = await autenticar(admin);
  const antes = await usuarios.findOne({ _id: objetivo.id });
  const casos = [
    await borrar(objetivo.id, auth, { headers: { Origin: "http://origen-ajeno.example.test" } }),
    await borrar(objetivo.id, auth, { headers: { "Sec-Fetch-Site": "cross-site" } }),
    await borrar(objetivo.id, auth, { csrf: null }),
    await borrar(objetivo.id, auth, { csrf: "csrf-ficticio-ajeno" }),
  ];
  for (const respuesta of casos) {
    assert.equal(respuesta.status, 403);
    exigirNoStore(respuesta);
  }
  assert.deepEqual(await usuarios.findOne({ _id: objetivo.id }), antes);
});

test("HU21-04 valida ID/cuerpo/query y devuelve 404 sin filtrar ni mutar", async () => {
  const admin = await sembrarUsuario("ADMIN");
  const auth = await autenticar(admin);
  const idAusente = new ObjectId();
  const casos = [
    { id: "xyz", estado: 400 },
    { id: new ObjectId().toHexString(), query: "?extra=1", estado: 400 },
    { id: new ObjectId().toHexString(), body: "{}", estado: 400 },
    { id: idAusente.toHexString(), estado: 404 },
  ];
  for (const caso of casos) {
    const respuesta = await borrar(caso.id, auth, caso);
    assert.equal(respuesta.status, caso.estado);
    exigirNoStore(respuesta);
    if (respuesta.status !== 204) {
      const datos = await cuerpoJson(respuesta);
      assert.equal(typeof datos.mensaje, "string");
    }
  }
  assert.equal(await usuarios.countDocuments({ _id: idAusente }), 0);
});

test("HU21-05 el ADMIN no puede auto-borrarse", async () => {
  const admin = await sembrarUsuario("ADMIN");
  const auth = await autenticar(admin);
  const sesionesAntes = await sesionesDe(admin);
  const respuesta = await borrar(admin.id, auth);
  assert.equal(respuesta.status, 403);
  exigirNoStore(respuesta);
  assert.equal((await cuerpoJson(respuesta)).codigo, "AUTO_BORRADO_NO_PERMITIDO");
  assert.ok(await usuarios.findOne({ _id: admin.id }));
  assert.equal((await sesionesDe(admin)).length, sesionesAntes.length);
});

test("HU21-06 la transacción protege al último ADMIN y la ruta conserva el conflicto", async () => {
  const admin = await sembrarUsuario("ADMIN");
  assert.equal(await usuarios.countDocuments({ rol: "ADMIN" }), 1);
  const auth = await autenticar(admin);
  const sesion = await sesionesCollection.findOne({ idUsuario: admin.id });
  assert.ok(sesion);
  const resultado = await repo.eliminarUsuarioAdministrativamente({
    idUsuario: admin.id.toHexString(),
    idAdministrador: admin.id.toHexString(),
    idSesionAdministrador: sesion._id,
  });
  assert.equal(resultado.tipo, "ultimoAdministrador");
  assert.ok(await usuarios.findOne({ _id: admin.id }));
  assert.equal((await sesionesDe(admin)).length, 1);

  const otroAdmin = await sembrarUsuario("ADMIN");
  const eliminacionOriginal = repo.eliminarUsuarioAdministrativamente;
  repo.eliminarUsuarioAdministrativamente = async () => ({ tipo: "ultimoAdministrador" });
  try {
    const respuesta = await borrar(otroAdmin.id, auth);
    assert.equal(respuesta.status, 409);
    exigirNoStore(respuesta);
    assert.equal((await cuerpoJson(respuesta)).codigo, "ULTIMO_ADMINISTRADOR");
  } finally {
    repo.eliminarUsuarioAdministrativamente = eliminacionOriginal;
  }
  assert.ok(auth.cookie);
});

test("HU21-07 cuenta con partidos conserva cuenta, partido y sesiones al devolver conflicto", async () => {
  const admin = await sembrarUsuario("ADMIN");
  const objetivo = await sembrarUsuario();
  const authAdmin = await autenticar(admin);
  const authObjetivo = await autenticar(objetivo);
  const respuestaPartido = await crearPartido(authObjetivo);
  assert.equal(respuestaPartido.status, 201);
  const sesionesAntes = await sesionesDe(objetivo);
  const partidosAntes = await partidosCollection.find({ idUsuario: objetivo.id }).toArray();
  assert.equal(partidosAntes.length, 1);

  const respuesta = await borrar(objetivo.id, authAdmin);
  assert.equal(respuesta.status, 409);
  exigirNoStore(respuesta);
  assert.equal((await cuerpoJson(respuesta)).codigo, "PARTIDOS_ASOCIADOS");
  assert.ok(await usuarios.findOne({ _id: objetivo.id }));
  assert.deepEqual(await sesionesDe(objetivo), sesionesAntes);
  assert.deepEqual(await partidosCollection.find({ idUsuario: objetivo.id }).toArray(), partidosAntes);
});

test("HU21-08 dos borrados concurrentes no eliminan a todos los administradores", async () => {
  const adminA = await sembrarUsuario("ADMIN");
  const adminB = await sembrarUsuario("ADMIN");
  assert.equal(await usuarios.countDocuments({ rol: "ADMIN" }), 2);
  const authA = await autenticar(adminA);
  const authB = await autenticar(adminB);
  const resultados = await Promise.all([
    borrar(adminB.id, authA),
    borrar(adminA.id, authB),
  ]);
  for (const respuesta of resultados) exigirNoStore(respuesta);
  assert.equal(resultados.filter((respuesta) => respuesta.status === 204).length, 1);
  assert.ok(resultados.every((respuesta) => [204, 401, 409].includes(respuesta.status)));
  assert.ok(await usuarios.countDocuments({ rol: "ADMIN" }) >= 1);
  assert.ok(await usuarios.countDocuments({ rol: "ADMIN" }) <= 2);
});

test("HU21-09 crear partido concurrente con borrado no produce huérfano", async () => {
  const admin = await sembrarUsuario("ADMIN");
  const objetivo = await sembrarUsuario();
  const authAdmin = await autenticar(admin);
  const authObjetivo = await autenticar(objetivo);
  const [borrado, partido] = await Promise.all([
    borrar(objetivo.id, authAdmin),
    crearPartido(authObjetivo),
  ]);
  exigirNoStore(borrado);
  exigirNoStore(partido);
  const cuentaExiste = Boolean(await usuarios.findOne({ _id: objetivo.id }));
  const partidosPersistidos = await partidosCollection.find({ idUsuario: objetivo.id }).toArray();
  if (borrado.status === 204) {
    assert.equal(cuentaExiste, false);
    assert.equal(partido.status, 401);
    assert.equal(partidosPersistidos.length, 0);
  } else {
    assert.equal(borrado.status, 409);
    assert.equal((await cuerpoJson(borrado)).codigo, "PARTIDOS_ASOCIADOS");
    assert.equal(cuentaExiste, true);
    assert.equal(partido.status, 201);
    assert.equal(partidosPersistidos.length, 1);
  }
  for (const partidoPersistido of partidosPersistidos) {
    assert.ok(await usuarios.findOne({ _id: partidoPersistido.idUsuario }));
  }
});

test("HU21-10 iniciar sesión concurrente con borrado no deja sesión tras confirmar eliminación", async () => {
  const admin = await sembrarUsuario("ADMIN");
  const objetivo = await sembrarUsuario();
  const authAdmin = await autenticar(admin);
  const [borrado, login] = await Promise.all([
    borrar(objetivo.id, authAdmin),
    autenticar(objetivo).then((auth) => ({ status: 200, auth })).catch((error) => ({ status: 0, error })),
  ]);
  exigirNoStore(borrado);
  assert.ok([204, 409].includes(borrado.status));
  if (borrado.status === 204) {
    assert.equal(await usuarios.countDocuments({ _id: objetivo.id }), 0);
    assert.equal(await sesionesCollection.countDocuments({ idUsuario: objetivo.id }), 0);
    if (login.status === 200) {
      const sesionPosterior = await fetch(`${url}/api/v1/auth/sesion`, {
        headers: { Origin: configuracion.origen, Cookie: login.auth.cookie },
      });
      assert.equal(sesionPosterior.status, 401);
      exigirNoStore(sesionPosterior);
    }
  } else {
    assert.ok(await usuarios.findOne({ _id: objetivo.id }));
    if (login.status === 200) assert.ok(await sesionesCollection.countDocuments({ idUsuario: objetivo.id }));
    else assert.equal(login.status, 0);
  }
});
