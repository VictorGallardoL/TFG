import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer, request } from "node:http";
import { after, before, test } from "node:test";
import { MongoClient } from "mongodb";
import { crearApp } from "../src/app.js";
import { leerConfiguracionAutenticacion } from "../src/configuracion-autenticacion.js";
import { conectarUsuarios } from "../src/persistencia/usuarios.js";

const host = "127.0.0.1";
const origen = `http://${host}:5173`;
const uri = `mongodb://${host}:27017/?serverSelectionTimeoutMS=3000`;
const nombreBase = `bmvision_hu17_api_${randomUUID().replaceAll("-", "")}`;
const cliente = new MongoClient(uri);
const base = cliente.db(nombreBase);
const usuarios = base.collection("usuarios");
const sesiones = base.collection("sesiones");
const contrasena = "PruebaBalonmano17!";
const correoAdmin = "lista-admin@example.test";
const correoUsuario = "alba@example.test";
const correoZoe = "zoe@example.test";
const rutaListado = "/api/v1/usuarios";
const datoInterno = "hu17-dato-interno-de-prueba";
let repo;
let servidor;
let url;
let basePropia = false;
let fallarListado = false;
let consultasListado = 0;

function llamar(ruta, opciones = {}) {
  return fetch(url + ruta, { signal: AbortSignal.timeout(5000), ...opciones });
}

async function registrar(nombre, correo, rol = "USER") {
  const respuesta = await llamar("/api/v1/auth/registro", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ nombre, correo, contrasena }),
  });
  assert.equal(respuesta.status, 201);
  await respuesta.json();
  const documento = await usuarios.findOne({ correo }, { projection: { _id: 1, rol: 1 } });
  assert.ok(documento);
  assert.equal(documento.rol, "USER");
  if (rol === "ADMIN") {
    const cambio = await usuarios.updateOne({ _id: documento._id }, { $set: { rol } });
    assert.equal(cambio.modifiedCount, 1);
  }
  return documento._id;
}

async function iniciarSesion(correo, rol) {
  const respuesta = await llamar("/api/v1/auth/login", {
    method: "POST",
    headers: { Origin: origen, "Content-Type": "application/json" },
    body: JSON.stringify({ correo, contrasena }),
  });
  assert.equal(respuesta.status, 200);
  assert.equal((await respuesta.json()).usuario.rol, rol);
  const cookie = respuesta.headers.get("set-cookie")?.split(";", 1)[0];
  assert.ok(cookie?.startsWith("bmvision_sesion="));
  return cookie;
}

function listar(cookie, query = "") {
  return llamar(rutaListado + query, cookie ? { headers: { Cookie: cookie } } : {});
}

function listarConCuerpo(cookie) {
  const cuerpo = JSON.stringify({ dato: datoInterno });
  return new Promise((resolve, reject) => {
    const peticion = request(url + rutaListado, {
      method: "GET",
      headers: {
        Cookie: cookie,
        "Content-Type": "application/json",
        "Content-Length": Buffer.byteLength(cuerpo),
      },
      signal: AbortSignal.timeout(5000),
    }, (respuesta) => {
      const partes = [];
      respuesta.on("data", (parte) => partes.push(parte));
      respuesta.on("error", reject);
      respuesta.on("end", () => resolve(new Response(Buffer.concat(partes), {
        status: respuesta.statusCode,
        headers: respuesta.headers,
      })));
    });
    peticion.on("error", reject);
    peticion.end(cuerpo);
  });
}

async function comprobarJson(respuesta, estado) {
  assert.equal(respuesta.status, estado);
  assert.equal(respuesta.headers.get("cache-control"), "no-store");
  const json = await respuesta.json();
  if (estado >= 400) {
    assert.deepEqual(Object.keys(json), ["mensaje"]);
    assert.equal(typeof json.mensaje, "string");
    assert.ok(!json.mensaje.includes(datoInterno));
  }
  return json;
}

before(async () => {
  await cliente.connect();
  assert.deepEqual(await base.listCollections({}, { nameOnly: true }).toArray(), []);
  basePropia = true;
  repo = await conectarUsuarios({ uri, nombreBase });
  const configuracion = leerConfiguracionAutenticacion({
    NODE_ENV: "test",
    AUTH_ORIGEN: origen,
    AUTH_PERMITIR_HTTP_LOCAL: "true",
    AUTH_JWT_SECRET: randomBytes(32).toString("base64url"),
    AUTH_JWT_ISSUER: "bmvision-hu17-api-pruebas",
    AUTH_JWT_AUDIENCE: "bmvision-hu17-api-pruebas",
  }, host);
  servidor = createServer(crearApp({
    crearUsuario: repo.crearUsuario,
    autenticacion: {
      configuracion,
      sesiones: await repo.conectarSesiones(),
      usuarios: {
        ...repo,
        listarUsuarios() {
          consultasListado += 1;
          if (fallarListado) throw new Error(datoInterno);
          return repo.listarUsuarios();
        },
      },
    },
  }));
  servidor.listen(0, host);
  await once(servidor, "listening");
  url = `http://${host}:${servidor.address().port}`;

  await registrar("Zoe Prueba", correoZoe);
  await registrar("Administración Prueba", correoAdmin, "ADMIN");
  await registrar("Alba Prueba", correoUsuario);
});

after(async () => {
  try {
    if (servidor?.listening) {
      const cerrado = once(servidor, "close");
      servidor.close();
      servidor.closeAllConnections();
      await cerrado;
    }
  } finally {
    try {
      await repo?.cerrar();
    } finally {
      try {
        if (basePropia) await base.dropDatabase();
      } finally {
        await cliente.close();
      }
    }
  }
});

test("HU17-C01 un administrador lista todos los usuarios ordenados por correo", async () => {
  const cookie = await iniciarSesion(correoAdmin, "ADMIN");
  const cuerpo = await comprobarJson(await listar(cookie), 200);
  assert.deepEqual(cuerpo.usuarios.map(({ nombre, correo, rol }) => [nombre, correo, rol]), [
    ["Alba Prueba", correoUsuario, "USER"],
    ["Administración Prueba", correoAdmin, "ADMIN"],
    ["Zoe Prueba", correoZoe, "USER"],
  ]);
});

test("HU17-C02 un usuario autenticado recibe 403 antes de consultar el listado", async () => {
  const cookie = await iniciarSesion(correoUsuario, "USER");
  const sesion = await llamar("/api/v1/auth/sesion", { headers: { Cookie: cookie } });
  assert.equal(sesion.status, 200);
  assert.equal((await sesion.json()).usuario.rol, "USER");
  const consultasAntes = consultasListado;
  await comprobarJson(await listar(cookie), 403);
  assert.equal(consultasListado, consultasAntes);
});

test("HU17-C03 la API rechaza sesiones inválidas y aplica un cambio de rol a la misma sesión", async () => {
  await comprobarJson(await listar(), 401);
  await comprobarJson(await listar("bmvision_sesion=valor-invalido"), 401);

  const correo = "cambio-rol@example.test";
  const id = await registrar("Cambio de rol Prueba", correo, "ADMIN");
  const caducada = await iniciarSesion(correo, "ADMIN");
  await comprobarJson(await listar(caducada), 200);
  const cambioFecha = await sesiones.updateOne({ idUsuario: id }, {
    $set: { fechaExpiracion: new Date(Date.now() - 60_000) },
  });
  assert.equal(cambioFecha.modifiedCount, 1);
  await comprobarJson(await listar(caducada), 401);

  const revocada = await iniciarSesion(correo, "ADMIN");
  await comprobarJson(await listar(revocada), 200);
  const salida = await llamar("/api/v1/auth/logout", {
    method: "POST",
    headers: { Origin: origen, Cookie: revocada },
  });
  assert.equal(salida.status, 204);
  await comprobarJson(await listar(revocada), 401);

  const antesDelCambio = await iniciarSesion(correo, "ADMIN");
  await comprobarJson(await listar(antesDelCambio), 200);
  const cambioRol = await usuarios.updateOne({ _id: id }, { $set: { rol: "USER" } });
  assert.equal(cambioRol.modifiedCount, 1);
  await comprobarJson(await listar(antesDelCambio), 403);
});

test("HU17-C04 la API proyecta solo campos públicos y devuelve errores sin datos internos", async () => {
  const cookie = await iniciarSesion(correoAdmin, "ADMIN");
  await usuarios.updateOne({ correo: correoUsuario }, { $set: {
    versionCredenciales: 17,
    tokenJwt: datoInterno,
    tokenCsrf: datoInterno,
    hashToken: datoInterno,
    idSesion: datoInterno,
    datoExtra: datoInterno,
  } });
  const documentos = await usuarios.find().toArray();
  assert.ok(documentos.find(({ correo }) => correo === correoUsuario).hashContrasena);
  const cuerpo = await comprobarJson(await listar(cookie), 200);
  assert.deepEqual(Object.keys(cuerpo), ["usuarios"]);
  assert.equal(cuerpo.usuarios.length, documentos.length);
  for (const { _id, nombre, correo, rol } of documentos) {
    assert.deepEqual(cuerpo.usuarios.find((usuario) => usuario.correo === correo), {
      id: _id.toHexString(), nombre, correo, rol,
    });
  }
  await comprobarJson(await listar(cookie, `?campo=${datoInterno}`), 400);
  await comprobarJson(await listarConCuerpo(cookie), 400);

  fallarListado = true;
  try {
    const error = await comprobarJson(await listar(cookie), 500);
    assert.equal(error.mensaje, "No se pudo consultar el listado de usuarios. Inténtalo de nuevo.");
  } finally {
    fallarListado = false;
  }
});
