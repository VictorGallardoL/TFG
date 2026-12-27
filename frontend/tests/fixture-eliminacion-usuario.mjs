import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { crearApp } from "../../backend/src/app.js";
import { leerConfiguracionAutenticacion } from "../../backend/src/configuracion-autenticacion.js";
import { crearHashContrasena } from "../../backend/src/contrasena.js";
import { conectarUsuarios } from "../../backend/src/persistencia/usuarios.js";
import { iniciarVite } from "./fixture-registro.mjs";

const requireBackend = createRequire(new URL("../../backend/package.json", import.meta.url));
const { MongoClient, ObjectId } = requireBackend("mongodb");
const host = "127.0.0.1";
const uri = process.env.BMVISION_HU21_TEST_URI;
const contrasena = "Hu21-Cuenta-Ficticia-2026!";

assert.ok(uri, "Define BMVISION_HU21_TEST_URI con el replica set bmvisionHU21 en localhost:27018.");
assert.equal(new URL(uri).searchParams.get("replicaSet"), "bmvisionHU21");
assert.equal(new URL(uri).hostname, "localhost");
assert.equal(new URL(uri).port, "27018");

async function cerrarHttp(servidor) {
  if (!servidor?.listening) return;
  await new Promise((resolver, rechazar) => {
    servidor.close((error) => error ? rechazar(error) : resolver());
    servidor.closeAllConnections();
  });
}

async function comprobarTransacciones(cliente, nombreDiagnostico) {
  const diagnostico = cliente.db(nombreDiagnostico);
  const session = cliente.startSession();
  try {
    await session.withTransaction(async () => {
      await diagnostico.collection("transaccion_a").insertOne({ _id: "hu21" }, { session });
      await diagnostico.collection("transaccion_b").insertOne({ _id: "hu21" }, { session });
    }, {
      readPreference: "primary",
      readConcern: { level: "snapshot" },
      writeConcern: { w: "majority" },
    });
    assert.equal(await diagnostico.collection("transaccion_a").countDocuments({ _id: "hu21" }), 1);
    assert.equal(await diagnostico.collection("transaccion_b").countDocuments({ _id: "hu21" }), 1);
  } finally {
    await session.endSession();
    await diagnostico.dropDatabase();
  }
}

export async function iniciarEliminacionUsuario() {
  const ejecucion = randomUUID().replaceAll("-", "");
  const nombreBase = "bmvision_hu21_ui_" + ejecucion;
  const nombreDiagnostico = nombreBase + "_tx";
  const cliente = new MongoClient(uri, { connectTimeoutMS: 5000, serverSelectionTimeoutMS: 5000 });
  const base = cliente.db(nombreBase);
  const usuarios = base.collection("usuarios");
  const partidos = base.collection("partidos");
  let repo;
  let vite;
  let app;
  let basePropia = false;
  const servidor = createServer((_peticion, respuesta) => {
    if (!app) { respuesta.writeHead(503).end(); return; }
    app(_peticion, respuesta);
  });

  async function sembrar(nombre, rol = "USER") {
    const slug = nombre.toLowerCase().replace(/[^a-z0-9]+/g, ".");
    const correo = slug + "." + ejecucion.slice(0, 8) + "@example.test";
    await repo.crearUsuario({ nombre, correo, hashContrasena: await crearHashContrasena(contrasena) });
    const cuenta = await usuarios.findOne({ correo }, { projection: { _id: 1 } });
    assert.ok(cuenta);
    if (rol === "ADMIN") {
      const resultado = await usuarios.updateOne({ _id: cuenta._id, rol: "USER" }, { $set: { rol } });
      assert.equal(resultado.modifiedCount, 1);
    }
    return { id: cuenta._id.toHexString(), nombre, correo, rol };
  }

  async function cerrarHttpSeguro() {
    await cerrarHttp(servidor);
  }

  try {
    await cliente.connect();
    const hello = await cliente.db("admin").command({ hello: 1 });
    assert.equal(hello.setName, "bmvisionHU21");
    assert.equal(hello.isWritablePrimary, true);
    await comprobarTransacciones(cliente, nombreDiagnostico);
    assert.deepEqual(await base.listCollections({}, { nameOnly: true }).toArray(), []);
    basePropia = true;

    repo = await conectarUsuarios({ uri, nombreBase });
    const sesiones = await repo.conectarSesiones();
    const partidosRepo = await repo.conectarPartidos();
    servidor.listen(0, host);
    await once(servidor, "listening");
    vite = await iniciarVite(servidor);

    const configuracion = leerConfiguracionAutenticacion({
      NODE_ENV: "test",
      AUTH_ORIGEN: vite.url,
      AUTH_PERMITIR_HTTP_LOCAL: "true",
      AUTH_JWT_SECRET: randomBytes(32).toString("base64url"),
      AUTH_JWT_ISSUER: "hu21-ui-" + ejecucion,
      AUTH_JWT_AUDIENCE: "hu21-ui-" + ejecucion,
    }, host);
    app = crearApp({
      crearUsuario: repo.crearUsuario,
      autenticacion: { configuracion, sesiones, usuarios: repo },
      partidos: partidosRepo,
    });

    const admin = await sembrar("Administracion ficticia HU-21", "ADMIN");
    const sinPartidos = await sembrar("Cuenta HU21 sin partidos");
    const conPartidos = await sembrar("Cuenta HU21 con partidos");
    const otra = await sembrar("Cuenta HU21 alternativa");
    await partidos.insertOne({
      _id: new ObjectId(),
      idUsuario: new ObjectId(conPartidos.id),
      equipoLocal: "Equipo ficticio HU21 local",
      equipoVisitante: "Equipo ficticio HU21 visitante",
      fecha: "2026-04-04",
      fechaRegistro: new Date(),
    });

    console.log("Fixture HU-21 Chromium: " + nombreBase + "; réplica bmvisionHU21 localhost:27018.");
    return {
      url: vite.url,
      admin,
      sinPartidos,
      conPartidos,
      otra,
      contrasena,
      nombreBase,
      async cerrar() {
        const errores = [];
        try { await vite?.cerrar(); } catch (error) { errores.push(error); }
        try { await cerrarHttpSeguro(); } catch (error) { errores.push(error); }
        if (basePropia) {
          try { await base.dropDatabase(); } catch (error) { errores.push(error); }
        }
        try { await repo?.cerrar(); } catch (error) { errores.push(error); }
        try { await cliente.close(); } catch (error) { errores.push(error); }
        if (errores.length) throw new AggregateError(errores, "Error al cerrar fixture " + nombreBase);
      },
    };
  } catch (error) {
    try { await vite?.cerrar(); } catch { }
    try { await cerrarHttpSeguro(); } catch { }
    if (basePropia) {
      try { await base.dropDatabase(); } catch { }
    }
    try { await repo?.cerrar(); } catch { }
    try { await cliente.close(); } catch { }
    throw error;
  }
}
