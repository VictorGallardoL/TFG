import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer as createServerHttp } from "node:http";
import { createConnection, createServer as createServerTcp } from "node:net";
import { after, before, describe, test } from "node:test";
import { setTimeout as pausa } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { inspect } from "node:util";
import { MongoClient, ObjectId } from "mongodb";
import { crearApp } from "../src/app.js";
import { conectarUsuarios } from "../src/persistencia/usuarios.js";

const host = "127.0.0.1";
const uri = `mongodb://${host}:27017/?serverSelectionTimeoutMS=2000`;
const nombreBase = `bmvision_hu03_automated_test_backend_${randomBytes(12).toString("hex")}`;
const ruta = "/api/v1/auth/registro";
const registro = {
  nombre: "Ariadna de Prueba",
  correo: "ariadna@example.test",
  contrasena: " Frase Ficticia1 ",
};

function assertRespuesta(respuesta, estado) {
  assert.equal(respuesta.status, estado);
  assert.match(respuesta.tipo, /^application\/json\b/);
  assert.deepEqual(Object.keys(respuesta.cuerpo), ["mensaje"]);
  assert.equal(typeof respuesta.cuerpo.mensaje, "string");
  assert.ok(respuesta.cuerpo.mensaje.length > 0);
  assert.ok(!JSON.stringify(respuesta.cuerpo).includes(registro.contrasena));
}

function assertSinDatosSensibles(texto, marcadores) {
  for (const marcador of marcadores) {
    assert.ok(!texto.includes(marcador), "La salida contiene un marcador sensible de prueba");
  }
}

function esEscuchaRestringida(error) {
  return ["EACCES", "EPERM"].includes(error.code);
}

async function escuchar(servidor) {
  servidor.listen(0, host);
  await once(servidor, "listening");
  return servidor.address().port;
}

async function cerrarServidor(servidor) {
  if (!servidor?.listening) return;
  const cerrado = once(servidor, "close");
  servidor.close();
  await cerrado;
}

async function reservarPuerto() {
  const reserva = createServerTcp();
  // server.js exige un PORT positivo. El sistema elige un puerto efímero, que
  // debe liberarse antes de arrancar al hijo y podría ser retomado en ese intervalo.
  try {
    return await escuchar(reserva);
  } finally {
    await cerrarServidor(reserva);
  }
}

function arrancarBackend(puerto, conexion) {
  const proceso = spawn(process.execPath, [fileURLToPath(new URL("../src/server.js", import.meta.url))], {
    env: {
      ...process.env,
      NODE_ENV: "test",
      HOST: host,
      PORT: String(puerto),
      MONGODB_DB: nombreBase,
      MONGODB_URI: conexion,
      AUTH_ORIGEN: `http://${host}:${puerto}`,
      AUTH_PERMITIR_HTTP_LOCAL: "true",
      AUTH_DURACION_SEGUNDOS: "28800",
    },
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 6000,
    windowsHide: true,
  });
  const terminado = once(proceso, "close");
  let salida = "";
  const listo = new Promise((resolver) => {
    proceso.stdout.setEncoding("utf8").on("data", (datos) => {
      salida += datos;
      if (salida.includes("API de BMVISION iniciada.")) resolver(true);
    });
  });
  proceso.stderr.setEncoding("utf8").on("data", (datos) => { salida += datos; });
  return { proceso, terminado, listo, leerSalida: () => salida };
}

async function observarEscucha(puerto, terminado) {
  let observando = true;
  const dejarDeObservar = () => { observando = false; };
  void terminado.then(dejarDeObservar, dejarDeObservar);
  while (observando) {
    const socket = createConnection({ host, port: puerto });
    try {
      await once(socket, "connect", { signal: AbortSignal.timeout(250) });
      return true;
    } catch (error) {
      if (error.code !== "ECONNREFUSED") throw error;
    } finally {
      socket.destroy();
    }
    await pausa(25);
  }
  return false;
}

describe("Registro mediante Express y MongoDB local", () => {
  const inspector = new MongoClient(uri);
  const base = inspector.db(nombreBase);
  const usuarios = base.collection("usuarios");
  let repositorio;
  let servidor;
  let url;
  let bloqueo;
  let baseUtilizada = false;

  before(async () => {
    try {
      await base.command({ ping: 1 });
    } catch (error) {
      if (error.name !== "MongoServerSelectionError") throw error;
      bloqueo = "No se alcanzó MongoDB local en 127.0.0.1:27017 desde el proceso de pruebas";
      return;
    }

    const colecciones = await base.listCollections({}, { nameOnly: true }).toArray();
    assert.deepEqual(colecciones, [], "La base aislada debe estar vacía antes de usarla");
    baseUtilizada = true;
    repositorio = await conectarUsuarios({ uri, nombreBase });
    const app = crearApp({ crearUsuario: repositorio.crearUsuario });
    servidor = createServerHttp(app);
    try {
      url = `http://${host}:${await escuchar(servidor)}`;
    } catch (error) {
      if (!esEscuchaRestringida(error)) throw error;
      bloqueo = `El entorno impide escuchar en loopback (${error.code})`;
    }
  });

  after(async () => {
    try {
      await cerrarServidor(servidor);
    } finally {
      try {
        await repositorio?.cerrar();
      } finally {
        try {
          if (baseUtilizada) await base.dropDatabase();
        } finally {
          await inspector.close();
        }
      }
    }
  });

  async function enviar(cuerpo, origen = url) {
    const respuesta = await fetch(origen + ruta, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: typeof cuerpo === "string" ? cuerpo : JSON.stringify(cuerpo),
      signal: AbortSignal.timeout(8000),
    });
    return {
      status: respuesta.status,
      tipo: respuesta.headers.get("content-type"),
      cuerpo: await respuesta.json(),
    };
  }

  function caso(titulo, verificar) {
    test(titulo, { timeout: 15000 }, async (t) => {
      if (bloqueo) {
        t.skip(bloqueo);
        return;
      }
      await verificar(t);
    });
  }

  caso("I01 POST válido devuelve 201 y persiste datos normalizados, ObjectId, USER y hash", async () => {
    const correo = "Ariadna.I01@Example.TEST";
    const respuesta = await enviar({ ...registro, nombre: " \t Alicia  Peña  ", correo: ` ${correo}  ` });
    assertRespuesta(respuesta, 201);

    const usuario = await usuarios.findOne({ correo: correo.toLowerCase() });
    assert.ok(usuario?._id instanceof ObjectId);
    assert.deepEqual(Object.keys(usuario).sort(), ["_id", "correo", "hashContrasena", "nombre", "rol", "versionCredenciales"]);
    assert.equal(usuario.nombre, "Alicia  Peña");
    assert.equal(usuario.correo, correo.toLowerCase());
    assert.equal(usuario.rol, "USER");
    assert.equal(usuario.versionCredenciales, 0);
    assert.match(usuario.hashContrasena, /^scrypt\$1\$32768\$8\$3\$/);
    assertSinDatosSensibles(JSON.stringify(usuario), [registro.contrasena, registro.contrasena.trim()]);
    assertSinDatosSensibles(JSON.stringify(respuesta.cuerpo), [
      usuario.hashContrasena,
      ...usuario.hashContrasena.split("$").slice(5),
    ]);
  });

  caso("I02 datos inválidos y tipos incorrectos devuelven 400 sin persistir documentos", async () => {
    const casos = [
      { nombre: "   ", correo: "i02-a@example.test" },
      { nombre: "a".repeat(101), correo: "i02-b@example.test" },
      { contrasena: "solo letras sin requisitos", correo: "i02-c@example.test" },
      { contrasena: { plano: registro.contrasena }, correo: "i02-d@example.test" },
      { correo: "i02-e@example" },
    ];
    for (const cambios of casos) {
      assertRespuesta(await enviar({ ...registro, ...cambios }), 400);
      assert.equal(await usuarios.countDocuments({ correo: cambios.correo }), 0);
    }
  });

  caso("I03 JSON malformado y cuerpo por encima del límite devuelven 400 sin fuga", async () => {
    const marcador = "MARCADOR_JSON_INVALIDO_I03";
    const malformado = await enviar(`{"contrasena":"${marcador}",`);
    const demasiadoGrande = await enviar({ ...registro, nombre: "x".repeat(17000) });
    assertRespuesta(malformado, 400);
    assertRespuesta(demasiadoGrande, 400);
    assertSinDatosSensibles(JSON.stringify([malformado, demasiadoGrande]), [marcador]);
  });

  caso("I04 ignora el rol ADMIN, el identificador, la confirmación y un hash enviados por el cliente", async () => {
    const correo = "i04@example.test";
    const idCliente = new ObjectId();
    const respuesta = await enviar({
      ...registro,
      correo,
      _id: idCliente,
      rol: "ADMIN",
      confirmacion: "valor-no-persistible-I04",
      hashContrasena: "hash-controlado-por-cliente-I04",
    });
    assertRespuesta(respuesta, 201);
    const usuario = await usuarios.findOne({ correo });
    assert.equal(usuario.rol, "USER");
    assert.ok(usuario._id instanceof ObjectId);
    assert.ok(!usuario._id.equals(idCliente));
    assert.equal(usuario.confirmacion, undefined);
    assert.match(usuario.hashContrasena, /^scrypt\$/);
  });

  caso("I05 correo duplicado con cambios de capitalización y espacios devuelve 409", async () => {
    const correo = "i05@example.test";
    assertRespuesta(await enviar({ ...registro, correo }), 201);
    assertRespuesta(await enviar({ ...registro, correo: " I05@EXAMPLE.TEST " }), 409);
    assert.equal(await usuarios.countDocuments({ correo }), 1);
  });

  caso("I06 dos solicitudes simultáneas para el mismo correo dejan un documento y un 409", async () => {
    const correo = "i06@example.test";
    const respuestas = await Promise.all([
      enviar({ ...registro, correo }),
      enviar({ ...registro, correo: correo.toUpperCase() }),
    ]);
    assert.deepEqual(respuestas.map(({ status }) => status).sort(), [201, 409]);
    for (const respuesta of respuestas) assertRespuesta(respuesta, respuesta.status);
    assert.equal(await usuarios.countDocuments({ correo }), 1);
    assert.ok((await usuarios.indexes()).some(({ key, unique }) => key.correo === 1 && unique));
  });

  caso("I07 rechazo real de MongoDB devuelve 500 genérico sin trazas ni datos privados en el log", async (t) => {
    const nombre = "MARCADOR_INTERNO_MONGO_I07";
    const correo = "i07@example.test";
    const salidas = [];
    for (const metodo of ["log", "info", "warn", "error", "debug", "trace"]) {
      t.mock.method(console, metodo, (...parametros) => salidas.push(inspect(parametros, {
        depth: null,
        maxArrayLength: null,
        maxStringLength: null,
        customInspect: false,
      })));
    }

    await base.command({ collMod: "usuarios", validator: { nombre: { $ne: nombre } } });
    try {
      const respuesta = await enviar({ ...registro, nombre, correo });
      assertRespuesta(respuesta, 500);
      assert.equal(respuesta.cuerpo.mensaje, "No se pudo completar el registro. Inténtalo de nuevo.");
      assert.equal(await usuarios.countDocuments({ correo }), 0);
      assertSinDatosSensibles(JSON.stringify([respuesta.cuerpo, salidas]), [
        nombre, correo, registro.contrasena.trim(), "MongoServerError", "Document failed validation", "stack",
      ]);
    } finally {
      await base.command({ collMod: "usuarios", validator: {} });
    }
  });

  caso("I09 el punto de entrada real arranca con MongoDB y registra por HTTP", async () => {
    const puerto = await reservarPuerto();
    const { proceso, terminado, listo, leerSalida } = arrancarBackend(puerto, uri);
    const correo = "i09@example.test";
    try {
      const inicio = await Promise.race([listo, terminado.then(() => false)]);
      assert.equal(inicio, true, "El proceso debe anunciar que la API está escuchando");
      const respuesta = await enviar({ ...registro, correo }, `http://${host}:${puerto}`);
      assertRespuesta(respuesta, 201);
      assert.equal(await usuarios.countDocuments({ correo }), 1);
    } finally {
      if (proceso.exitCode === null && proceso.signalCode === null) proceso.kill();
      await terminado;
    }
    assertSinDatosSensibles(leerSalida(), [correo, registro.contrasena.trim(), "mongodb://"]);
  });
});

test("I08 MongoDB inaccesible al arrancar termina con mensaje seguro y sin exponer conexión", { timeout: 10000 }, async (t) => {
  let conexiones = 0;
  const noMongo = createServerTcp((socket) => {
    conexiones += 1;
    socket.destroy();
  });
  const secreto = "MARCADOR_PRIVADO_CONEXION_I08";
  try {
    let puertoMongo;
    let puertoHttp;
    try {
      puertoMongo = await escuchar(noMongo);
      puertoHttp = await reservarPuerto();
    } catch (error) {
      if (!esEscuchaRestringida(error)) throw error;
      t.skip(`El entorno no permite preparar el endpoint loopback no MongoDB (${error.code})`);
      return;
    }
    assert.notEqual(puertoHttp, puertoMongo);
    const conexion = `mongodb://test:${secreto}@${host}:${puertoMongo}/?serverSelectionTimeoutMS=500`;
    const { terminado, leerSalida } = arrancarBackend(puertoHttp, conexion);
    const [[codigo, senal], escuchoHttp] = await Promise.all([terminado, observarEscucha(puertoHttp, terminado)]);
    const salida = leerSalida();
    assert.equal(codigo, 1);
    assert.equal(senal, null);
    assert.ok(conexiones > 0);
    assert.equal(escuchoHttp, false, "La API no debe aceptar conexiones mientras falla el arranque");
    assert.match(salida, /No se pudo iniciar la API de BMVISION\./);
    assertSinDatosSensibles(salida, [secreto, "mongodb://", "MongoServerSelectionError", "API de BMVISION iniciada"]);
  } finally {
    await cerrarServidor(noMongo);
  }
});
