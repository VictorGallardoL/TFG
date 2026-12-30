import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { crearApp } from "../../backend/src/app.js";
import { leerConfiguracionAutenticacion } from "../../backend/src/configuracion-autenticacion.js";
import { conectarUsuarios } from "../../backend/src/persistencia/usuarios.js";
import { iniciarVite } from "./fixture-registro.mjs";

const requireBackend = createRequire(new URL("../../backend/package.json", import.meta.url));
const { MongoClient } = requireBackend("mongodb");
const host = "127.0.0.1";
const uri = process.env.BMVISION_HU21_TEST_URI;

assert.ok(uri, "Define BMVISION_HU21_TEST_URI para el replica set MongoDB aislado de pruebas.");
assert.equal(new URL(uri).hostname, "localhost");
assert.equal(new URL(uri).port, "27018");
assert.equal(new URL(uri).searchParams.get("replicaSet"), "bmvisionHU21");

async function cerrarHttp(servidor) {
  if (!servidor?.listening) return;
  await new Promise((resolver, rechazar) => {
    servidor.close((error) => error ? rechazar(error) : resolver());
    servidor.closeAllConnections();
  });
}

export async function iniciarStackHu14() {
  const ejecucion = randomUUID().replaceAll("-", "");
  const nombreBase = `bmvision_hu14_ui_${ejecucion}`;
  const cliente = new MongoClient(uri, { connectTimeoutMS: 5000, serverSelectionTimeoutMS: 5000 });
  const base = cliente.db(nombreBase);
  let repo;
  let vite;
  let app;
  let basePropia = false;
  const express = createServer((peticion, respuesta) => {
    if (!app) { respuesta.writeHead(503).end("API de prueba aún no disponible."); return; }
    app(peticion, respuesta);
  });

  async function cerrar() {
    const errores = [];
    try { await vite?.cerrar(); } catch (error) { errores.push(error); }
    try { await cerrarHttp(express); } catch (error) { errores.push(error); }
    if (basePropia) {
      try { await base.dropDatabase(); } catch (error) { errores.push(error); }
    }
    try { await repo?.cerrar(); } catch (error) { errores.push(error); }
    try { await cliente.close(); } catch (error) { errores.push(error); }
    if (errores.length) throw new AggregateError(errores, `No se pudo cerrar el fixture HU-14 ${nombreBase}.`);
  }

  try {
    await cliente.connect();
    const hello = await cliente.db("admin").command({ hello: 1 });
    assert.equal(hello.setName, "bmvisionHU21");
    assert.equal(hello.isWritablePrimary, true);
    assert.deepEqual(await base.listCollections({}, { nameOnly: true }).toArray(), []);
    basePropia = true;
    repo = await conectarUsuarios({ uri, nombreBase });
    const sesiones = await repo.conectarSesiones();
    const partidos = await repo.conectarPartidos();
    express.listen(0, host);
    await once(express, "listening");
    vite = await iniciarVite(express);
    const configuracion = leerConfiguracionAutenticacion({
      NODE_ENV: "test",
      AUTH_ORIGEN: vite.url,
      AUTH_PERMITIR_HTTP_LOCAL: "true",
      AUTH_JWT_SECRET: randomBytes(32).toString("base64url"),
      AUTH_JWT_ISSUER: `hu14-ui-${ejecucion}`,
      AUTH_JWT_AUDIENCE: `hu14-ui-${ejecucion}`,
    }, host);
    app = crearApp({
      crearUsuario: repo.crearUsuario,
      autenticacion: { configuracion, sesiones, usuarios: repo },
      partidos,
    });
    return { url: vite.url, cerrar };
  } catch (error) {
    await cerrar().catch(() => {});
    throw error;
  }
}
