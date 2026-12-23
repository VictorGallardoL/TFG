import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { createConnection, createServer as crearServidorTcp } from "node:net";
import { join } from "node:path";
import { setTimeout as pausa } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { crearApp } from "../../backend/src/app.js";
import { leerConfiguracionAutenticacion } from "../../backend/src/configuracion-autenticacion.js";
import { conectarUsuarios } from "../../backend/src/persistencia/usuarios.js";
import { iniciarVite } from "./fixture-registro.mjs";

const requireBackend = createRequire(new URL("../../backend/package.json", import.meta.url));
const { MongoClient, ObjectId } = requireBackend("mongodb");
const host = "127.0.0.1";
const contrasena = "CuentaDemoHU18!2026";
const marcadorInterno = "hu18-dato-interno-ficticio";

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
    if (proceso.hijo.exitCode !== null) throw new Error("MongoDB salió con código " + proceso.hijo.exitCode);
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

export async function iniciarConsultaUsuario() {
  const sufijo = randomUUID().replaceAll("-", "");
  const evidencias = fileURLToPath(new URL("../../.agent-evidence/", import.meta.url));
  const datosMongo = join(evidencias, "mongo-hu18-pruebas-" + sufijo);
  await mkdir(datosMongo, { recursive: true });

  const puerto = await puertoLocalLibre();
  const ejecutable = process.env.BMVISION_HU18_MONGOD ?? (process.platform === "win32"
    ? join(process.env.ProgramFiles, "MongoDB", "Server", "8.0", "bin", "mongod.exe")
    : "mongod");
  const hijo = spawn(ejecutable, [
    "--bind_ip", host, "--port", String(puerto), "--dbpath", datosMongo,
    "--logpath", join(datosMongo, "mongod.log"),
  ], { windowsHide: true, stdio: "ignore" });
  const proceso = { hijo, error: null };
  const finMongo = new Promise((resolver) => {
    hijo.once("exit", resolver);
    hijo.once("error", (error) => {
      proceso.error = error;
      resolver();
    });
  });
  const uri = `mongodb://${host}:${puerto}/?serverSelectionTimeoutMS=3000`;
  const cliente = new MongoClient(uri);
  const nombreBase = "bmvision_hu18_pruebas_" + sufijo;
  const base = cliente.db(nombreBase);
  const usuarios = base.collection("usuarios");
  const sesiones = base.collection("sesiones");
  let app;
  let frontend;
  let repositorio;
  const servidor = createServer((peticion, respuesta) => app(peticion, respuesta));
  const control = {};

  async function cerrar() {
    try {
      await frontend?.cerrar();
    } finally {
      try {
        if (servidor.listening) {
          const cerrado = once(servidor, "close");
          servidor.close();
          servidor.closeAllConnections();
          await cerrado;
        }
      } finally {
        try {
          await repositorio?.cerrar();
        } finally {
          try {
            await cliente.close();
          } finally {
            if (hijo.exitCode === null && hijo.pid) hijo.kill();
            await finMongo;
          }
        }
      }
    }
  }

  async function registrar(nombre, correo, rol = "USER") {
    const registro = await fetch(frontend.url + "/api/v1/auth/registro", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ nombre, correo, contrasena }),
      signal: AbortSignal.timeout(10_000),
    });
    assert.equal(registro.status, 201);
    const documento = await usuarios.findOne({ correo }, { projection: { _id: 1 } });
    assert.ok(documento);
    if (rol === "ADMIN") {
      const cambio = await usuarios.updateOne({ _id: documento._id }, { $set: { rol } });
      assert.equal(cambio.modifiedCount, 1);
    }
    return { id: documento._id.toHexString(), nombre, correo, rol };
  }

  try {
    await esperarMongo(puerto, proceso);
    await cliente.connect();
    const servidorMongo = await cliente.db("admin").command({ serverStatus: 1 });
    assert.equal(servidorMongo.pid, hijo.pid, "El puerto no pertenece al proceso MongoDB de HU-18");
    assert.deepEqual(await base.listCollections({}, { nameOnly: true }).toArray(), []);
    repositorio = await conectarUsuarios({ uri, nombreBase });
    const adaptadorSesiones = await repositorio.conectarSesiones();
    const partidos = await repositorio.conectarPartidos();
    servidor.listen(0, host);
    await once(servidor, "listening");
    frontend = await iniciarVite(servidor);
    const configuracion = leerConfiguracionAutenticacion({
      NODE_ENV: "test",
      AUTH_ORIGEN: frontend.url,
      AUTH_PERMITIR_HTTP_LOCAL: "true",
      AUTH_JWT_SECRET: randomBytes(32).toString("base64url"),
      AUTH_JWT_ISSUER: "bmvision-hu18-pruebas",
      AUTH_JWT_AUDIENCE: "bmvision-hu18-pruebas",
    }, host);
    app = crearApp({
      crearUsuario: repositorio.crearUsuario,
      autenticacion: {
        configuracion,
        sesiones: adaptadorSesiones,
        usuarios: {
          ...repositorio,
          async buscarUsuarioPublicoPorId(idUsuario) {
            const usuario = await repositorio.buscarUsuarioPublicoPorId(idUsuario);
            await control.antesDeResponder?.(idUsuario, usuario);
            return usuario;
          },
        },
      },
      partidos,
    });

    const admin = await registrar("Lucía Santos", "lucia@example.test", "ADMIN");
    const alba = await registrar("Alba Martín", "alba.martin.entrenamiento.balonmano.equipo.local@example.test");
    const zoe = await registrar("Zoé Solís", "zoe@example.test");
    const cambioRol = await registrar("Cuenta temporal", "temporal@example.test", "ADMIN");
    const idInexistente = new ObjectId();
    const partidoAjeno = new ObjectId();
    await base.collection("partidos").insertOne({
      _id: partidoAjeno,
      idUsuario: new ObjectId(alba.id),
      equipoLocal: "Equipo local ficticio",
      equipoVisitante: "Equipo visitante ficticio",
      fecha: "2026-03-10",
      fechaRegistro: new Date(),
    });
    await usuarios.updateOne({ _id: new ObjectId(alba.id) }, {
      $set: { tokenJwt: marcadorInterno, tokenCsrf: marcadorInterno, datoInterno: marcadorInterno },
    });
    assert.equal(await usuarios.countDocuments({ _id: idInexistente }), 0);

    console.log("Fixture HU-18: MongoDB propio en loopback, base " + nombreBase);
    return {
      url: frontend.url, admin, alba, zoe, cambioRol, contrasena, marcadorInterno,
      usuarios, sesiones, control, ObjectId, idInexistente: idInexistente.toHexString(),
      partidoAjeno: partidoAjeno.toHexString(), cerrar,
    };
  } catch (error) {
    await cerrar();
    throw error;
  }
}
