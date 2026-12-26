import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer as crearVite } from "vite";
import { crearApp } from "../../backend/src/app.js";
import { leerConfiguracionAutenticacion } from "../../backend/src/configuracion-autenticacion.js";
import { crearHashContrasena } from "../../backend/src/contrasena.js";
import { conectarUsuarios } from "../../backend/src/persistencia/usuarios.js";

const requireBackend = createRequire(new URL("../../backend/package.json", import.meta.url));
const { MongoClient } = requireBackend("mongodb");
const repo = fileURLToPath(new URL("../../", import.meta.url));
const raizEvidencia = resolve(repo, ".agent-evidence");
const host = "127.0.0.1";
const uri = "mongodb://127.0.0.1:27017/?serverSelectionTimeoutMS=5000";
const contrasena = "CuentaFicticiaHU19!2026";

function comprobarSalida(ruta) {
  const salida = resolve(ruta);
  const tramo = relative(raizEvidencia, salida);
  if (tramo === ".." || tramo.startsWith("..\\") || tramo.startsWith("../") || isAbsolute(tramo)) {
    throw new Error("La salida de HU-19 debe estar dentro de .agent-evidence.");
  }
  return salida;
}

function crearBarrera() {
  let resolver;
  let abierta = false;
  const espera = new Promise((resolveEspera) => { resolver = resolveEspera; });
  return {
    entradas: 0,
    async entrar() {
      this.entradas += 1;
      await espera;
    },
    liberar() {
      if (!abierta) {
        abierta = true;
        resolver();
      }
    },
  };
}

function origenServidor(servidor) {
  const direccion = servidor.address();
  assert.ok(direccion && typeof direccion === "object" && direccion.address === host);
  return `http://${host}:${direccion.port}`;
}

export async function iniciarCreacionUsuario(idCaso) {
  assert.match(idCaso, /^P(?:09|10|11|12)$/);
  const ejecucion = randomUUID().replaceAll("-", "");
  const nombreBase = "bmvision_hu19_test_ui_" + ejecucion;
  const salida = comprobarSalida(process.env.HU19_EVIDENCE_DIR
    ?? join(raizEvidencia, "pruebas-hu19", ejecucion));
  const carpeta = join(salida, idCaso + "-" + ejecucion);
  await mkdir(join(carpeta, "tmp"), { recursive: true });
  const cliente = new MongoClient(uri, { connectTimeoutMS: 5000, socketTimeoutMS: 10000 });
  const base = cliente.db(nombreBase);
  const usuarios = base.collection("usuarios");
  const metricas = { postAltas: 0, invocacionesCrear: 0, respuestas: [] };
  const barreras = new Set();
  const pendientes = new Set();
  let barreraCsrf = null;
  let altaRetenida = null;
  let repositorio;
  let vite;
  let app;
  let cerrado = false;
  let basePropia = false;
  const servidor = createServer((peticion, respuesta) => {
    const ruta = new URL(peticion.url, "http://" + host).pathname;
    if (peticion.method === "POST" && ruta === "/api/v1/usuarios") {
      metricas.postAltas += 1;
      const resultado = { orden: metricas.postAltas, estado: null, conexionCerrada: false };
      metricas.respuestas.push(resultado);
      respuesta.once("finish", () => { resultado.estado = respuesta.statusCode; });
      respuesta.once("close", () => { resultado.conexionCerrada = !respuesta.writableFinished; });
    }
    if (!app) { respuesta.writeHead(503).end(); return; }
    app(peticion, respuesta);
  });

  async function observar(accion) {
    const operacion = accion();
    pendientes.add(operacion);
    try { return await operacion; } finally { pendientes.delete(operacion); }
  }

  async function cerrar(resultado = {}) {
    if (cerrado) return;
    cerrado = true;
    const erroresCierre = [];
    for (const barrera of barreras) barrera.liberar();
    await Promise.allSettled([...pendientes]);
    for (const [nombre, cerrarRecurso] of [
      ["Vite", async () => { await vite?.close(); }],
      ["Express", async () => {
        if (servidor.listening) {
          await new Promise((resolveCierre, rejectCierre) => {
            servidor.close((error) => error ? rejectCierre(error) : resolveCierre());
            servidor.closeAllConnections();
          });
        }
      }],
      ["adaptador MongoDB", async () => { await repositorio?.cerrar(); }],
      ["cliente MongoDB", async () => { await cliente.close(); }],
    ]) {
      try { await cerrarRecurso(); } catch (error) { erroresCierre.push({ recurso: nombre, mensaje: error.message }); }
    }
    await writeFile(join(carpeta, "fixture-ui.json"), JSON.stringify({
      hu: "HU-19", caso: idCaso, ejecucion, nombreBase, basePropia,
      baseConservada: true, fecha: new Date().toISOString(), metricas,
      resultado, erroresCierre, datos: "solo ficticios; sin tokens, contraseñas ni hashes",
    }, null, 2) + "\n", "utf8");
    if (erroresCierre.length) throw new Error("No se pudieron cerrar todos los recursos propios del fixture HU-19.");
  }

  async function sembrar(nombre, correo, rol, hashContrasena) {
    await repositorio.crearUsuario({ nombre, correo, hashContrasena });
    const cuenta = await usuarios.findOne({ correo }, { projection: { _id: 1 } });
    assert.ok(cuenta);
    if (rol === "ADMIN") {
      const cambio = await usuarios.updateOne({ _id: cuenta._id, rol: "USER" }, { $set: { rol } });
      assert.equal(cambio.modifiedCount, 1);
    }
    return { id: cuenta._id.toHexString(), nombre, correo, rol };
  }

  try {
    await cliente.connect();
    assert.equal((await base.command({ ping: 1 })).ok, 1);
    assert.deepEqual(await base.listCollections({}, { nameOnly: true }).toArray(), []);
    const marca = await base.createCollection("evidencia_hu19");
    await marca.insertOne({ ejecucion, caso: idCaso, fecha: new Date(), datos: "ficticios" });
    basePropia = true;
    repositorio = await conectarUsuarios({ uri, nombreBase });
    const sesiones = await repositorio.conectarSesiones();
    const partidos = await repositorio.conectarPartidos();
    const hashContrasena = await crearHashContrasena(contrasena);
    const admin = await sembrar("Administración ficticia HU-19", "admin.hu19@example.test", "ADMIN", hashContrasena);
    const usuario = await sembrar("Usuario ficticio HU-19", "usuario.hu19@example.test", "USER", hashContrasena);
    const existente = await sembrar("Cuenta existente ficticia", "existente.hu19@example.test", "USER", hashContrasena);
    servidor.listen(0, host);
    await once(servidor, "listening");
    vite = await crearVite({
      configFile: join(repo, "frontend/vite.config.ts"), root: join(repo, "frontend"),
      configLoader: "native", cacheDir: join(carpeta, "vite-cache"),
      clearScreen: false, logLevel: "silent",
      server: { host, port: 0, strictPort: true, hmr: false,
        proxy: { "^/api/v1(?:[/?]|$)": origenServidor(servidor) } },
    });
    await vite.listen();
    const url = origenServidor(vite.httpServer);
    const configuracion = leerConfiguracionAutenticacion({
      NODE_ENV: "test", AUTH_ORIGEN: url, AUTH_PERMITIR_HTTP_LOCAL: "true",
      AUTH_JWT_SECRET: randomBytes(32).toString("base64url"),
      AUTH_JWT_ISSUER: "hu19-ui-" + ejecucion, AUTH_JWT_AUDIENCE: "hu19-ui-" + ejecucion,
    }, host);
    app = crearApp({ crearUsuario: repositorio.crearUsuario, partidos,
      autenticacion: {
        configuracion,
        usuarios: {
          ...repositorio,
          crearUsuario(datos) {
            metricas.invocacionesCrear += 1;
            return observar(async () => {
              await repositorio.crearUsuario(datos);
              if (altaRetenida?.correo === datos.correo) await altaRetenida.barrera.entrar();
            });
          },
        },
        sesiones: {
          ...sesiones,
          obtenerOCrearTokenCsrf(idSesion, ahora) {
            return observar(async () => {
              const token = await sesiones.obtenerOCrearTokenCsrf(idSesion, ahora);
              if (barreraCsrf) await barreraCsrf.entrar();
              return token;
            });
          },
        },
      },
    });
    console.log(`Fixture ${idCaso}: base propia ${nombreBase}; se conservará al cerrar.`);
    return {
      url, admin, usuario, existente, contrasena, metricas,
      retenerCsrf() {
        const barrera = crearBarrera();
        barreras.add(barrera);
        barreraCsrf = barrera;
        return barrera;
      },
      retenerAlta(correo) {
        const barrera = crearBarrera();
        barreras.add(barrera);
        altaRetenida = { correo, barrera };
        return barrera;
      },
      async esperarAltasPendientes() { await Promise.allSettled([...pendientes]); },
      contarCuenta(correo) { return usuarios.countDocuments({ correo }); },
      buscarCuenta(correo) {
        return usuarios.findOne({ correo }, { projection: { _id: 0, nombre: 1, correo: 1, rol: 1 } });
      },
      cerrar,
    };
  } catch (error) {
    await cerrar({ estado: "fallo de montaje", mensaje: error.message });
    throw error;
  }
}
