import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { spawn } from "node:child_process";
import { createConnection, createServer as crearServidorTcp } from "node:net";
import { join } from "node:path";
import { setTimeout as pausa } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { crearApp } from "../../backend/src/app.js";
import { leerConfiguracionAutenticacion } from "../../backend/src/configuracion-autenticacion.js";
import { crearHashContrasena } from "../../backend/src/contrasena.js";
import { conectarUsuarios } from "../../backend/src/persistencia/usuarios.js";
import { iniciarVite } from "./fixture-registro.mjs";

const requireBackend = createRequire(new URL("../../backend/package.json", import.meta.url));
const { MongoClient, ObjectId } = requireBackend("mongodb");
const host = "127.0.0.1";
const contrasena = "CuentaFicticiaHU20!2026";
const raizRepo = fileURLToPath(new URL("../../", import.meta.url));
const raizEvidencia = join(raizRepo, ".agent-evidence", "pruebas-hu20");

async function puertoLocalLibre() {
  const servidor = crearServidorTcp();
  servidor.listen(0, host);
  await once(servidor, "listening");
  const { port } = servidor.address();
  await new Promise((resolver, rechazar) => servidor.close((error) => error ? rechazar(error) : resolver()));
  return port;
}

async function esperarMongo(puerto, proceso) {
  const limite = Date.now() + 15_000;
  do {
    if (proceso.error) throw proceso.error;
    if (proceso.hijo.exitCode !== null) throw new Error("MongoDB HU-20 terminó antes de aceptar conexiones.");
    const conexion = createConnection({ host, port: puerto });
    try {
      await once(conexion, "connect");
      return;
    } catch (error) {
      if (Date.now() >= limite || error.code !== "ECONNREFUSED") throw error;
    } finally {
      conexion.destroy();
    }
    await pausa(150);
  } while (true);
}

async function cerrarHttp(servidor) {
  if (!servidor.listening) return;
  await new Promise((resolver, rechazar) => {
    servidor.close((error) => error ? rechazar(error) : resolver());
    servidor.closeAllConnections();
  });
}

export async function iniciarModificacionUsuario({ produccion = false } = {}) {
  const ejecucion = randomUUID().replaceAll("-", "");
  const nombreBase = "bmvision_hu20_ui_" + ejecucion;
  const salida = join(raizEvidencia, ejecucion);
  await mkdir(salida, { recursive: true });
  await mkdir(join(salida, "mongo"), { recursive: true });

  const uriReplicaSetHU21 = process.env.BMVISION_HU21_TEST_URI;
  const puerto = uriReplicaSetHU21 ? null : await puertoLocalLibre();
  const ejecutable = process.env.BMVISION_HU20_MONGOD ?? (process.platform === "win32"
    ? join(process.env.ProgramFiles, "MongoDB", "Server", "8.0", "bin", "mongod.exe")
    : "mongod");
  const hijo = uriReplicaSetHU21 ? null : spawn(ejecutable, [
    "--bind_ip", host, "--port", String(puerto), "--dbpath", join(salida, "mongo"),
    "--logpath", join(salida, "mongod.log"),
  ], { windowsHide: true, stdio: "ignore" });
  const proceso = { hijo, error: null };
  const finMongo = new Promise((resolver) => {
    if (!hijo) { resolver(); return; }
    hijo.once("exit", resolver);
    hijo.once("error", (error) => { proceso.error = error; resolver(); });
  });
  const uri = uriReplicaSetHU21 ?? `mongodb://${host}:${puerto}/?serverSelectionTimeoutMS=3000`;
  const cliente = new MongoClient(uri, { connectTimeoutMS: 5000, socketTimeoutMS: 10000 });
  const base = cliente.db(nombreBase);
  const usuarios = base.collection("usuarios");
  let repositorio;
  let vite;
  let app;
  let basePropia = false;
  let cerrado = false;
  const servidor = createServer((peticion, respuesta) => {
    if (!app) { respuesta.writeHead(503).end(); return; }
    app(peticion, respuesta);
  });

  async function cerrar(resultado = {}) {
    if (cerrado) return;
    cerrado = true;
    const erroresCierre = [];
    if (basePropia) {
      try { await base.dropDatabase(); } catch (error) { erroresCierre.push({ recurso: "base MongoDB", mensaje: error.message }); }
    }
    for (const [recurso, accion] of [
      ["Vite", async () => { await vite?.cerrar(); }],
      ["Express", async () => { await cerrarHttp(servidor); }],
      ["repositorio MongoDB", async () => { await repositorio?.cerrar(); }],
      ["cliente MongoDB", async () => { await cliente.close(); }],
    ]) {
      try { await accion(); } catch (error) { erroresCierre.push({ recurso, mensaje: error.message }); }
    }
    if (hijo && hijo.exitCode === null && hijo.pid) hijo.kill();
    await finMongo;
    await writeFile(join(salida, "fixture-ui.json"), JSON.stringify({
      hu: "HU-20", ejecucion, nombreBase, entorno: produccion ? "produccion-politica" : "desarrollo-local",
      basePropia, baseConservada: true, fecha: new Date().toISOString(), resultado, erroresCierre,
      datos: "solo ficticios; no incluye tokens, contraseñas ni hashes",
    }, null, 2) + "\n", "utf8");
    if (erroresCierre.length) throw new Error("No se pudieron cerrar todos los recursos propios del fixture HU-20.");
  }

  async function sembrar(nombre, correo, rol) {
    await repositorio.crearUsuario({ nombre, correo, hashContrasena: await crearHashContrasena(contrasena) });
    const cuenta = await usuarios.findOne({ correo }, { projection: { _id: 1 } });
    assert.ok(cuenta);
    if (rol === "ADMIN") {
      const cambio = await usuarios.updateOne({ _id: cuenta._id, rol: "USER" }, { $set: { rol } });
      assert.equal(cambio.modifiedCount, 1);
    }
    return { id: cuenta._id.toHexString(), nombre, correo, rol };
  }

  try {
    if (hijo) await esperarMongo(puerto, proceso);
    await cliente.connect();
    if (hijo) {
      const servidorMongo = await cliente.db("admin").command({ serverStatus: 1 });
      assert.equal(servidorMongo.pid, hijo.pid, "El puerto no pertenece al MongoDB aislado de HU-20.");
    } else {
      const hello = await cliente.db("admin").command({ hello: 1 });
      assert.equal(hello.setName, "bmvisionHU21", "HU-20 focal debe usar el replica set HU-21 autorizado.");
      assert.equal(hello.isWritablePrimary, true);
    }
    assert.deepEqual(await base.listCollections({}, { nameOnly: true }).toArray(), []);
    basePropia = true;
    repositorio = await conectarUsuarios({ uri, nombreBase });
    const sesiones = await repositorio.conectarSesiones();
    const partidos = await repositorio.conectarPartidos();
    const admin = await sembrar("Administración ficticia HU-20", `admin.${ejecucion}@example.test`, "ADMIN");
    const usuario = await sembrar("Usuario ficticio HU-20", `usuario.${ejecucion}@example.test`, "USER");
    const objetivo = await sembrar("Objetivo ficticio HU-20", `objetivo.${ejecucion}@example.test`, "USER");
    const otro = await sembrar("Otra cuenta ficticia HU-20", `otra.${ejecucion}@example.test`, "USER");

    servidor.listen(0, host);
    await once(servidor, "listening");
    vite = await iniciarVite(servidor);
    const configuracionLocal = leerConfiguracionAutenticacion({
      NODE_ENV: "test", AUTH_ORIGEN: vite.url, AUTH_PERMITIR_HTTP_LOCAL: "true",
      AUTH_JWT_SECRET: randomBytes(32).toString("base64url"),
      AUTH_JWT_ISSUER: "hu20-ui-" + ejecucion, AUTH_JWT_AUDIENCE: "hu20-ui-" + ejecucion,
    }, host);
    const configuracion = produccion
      ? { ...configuracionLocal, desarrolloLocal: false }
      : configuracionLocal;
    app = crearApp({
      crearUsuario: repositorio.crearUsuario,
      partidos,
      autenticacion: { configuracion, sesiones, usuarios: repositorio },
    });

    console.log(`Fixture HU-20: MongoDB aislado ${nombreBase}; política ${produccion ? "producción" : "desarrollo local"}.`);
    return {
      url: vite.url, admin, usuario, objetivo, otro, contrasena, usuarios, salida, nombreBase,
      async buscarCuenta(id) {
        const cuenta = await usuarios.findOne(
          { _id: new ObjectId(id) },
          { projection: { _id: 0, nombre: 1, correo: 1, rol: 1 } },
        );
        return cuenta;
      },
      cerrar,
    };
  } catch (error) {
    await cerrar({ estado: "fallo de montaje", mensaje: error.message });
    throw error;
  }
}
