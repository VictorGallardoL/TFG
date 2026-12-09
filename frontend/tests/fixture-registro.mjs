import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { createServer as crearVite } from "vite";
import { crearApp } from "../../backend/src/app.js";
import { conectarUsuarios } from "../../backend/src/persistencia/usuarios.js";

const requireBackend = createRequire(new URL("../../backend/package.json", import.meta.url));
const { MongoClient } = requireBackend("mongodb");
const host = "127.0.0.1";
const mongoLocal = "mongodb://" + host + ":27017";
const prefijoBase = "bmvision_hu03_automated_test_e2e_";
const rutaFrontend = fileURLToPath(new URL("..", import.meta.url));
const rutaConfig = fileURLToPath(new URL("../vite.config.ts", import.meta.url));
export const rutaRegistro = "/api/v1/auth/registro";
export const claveFicticia = "BalonmanoPrueba1!";

function urlLocal(servidor) {
  const direccion = servidor?.address();
  if (!direccion || typeof direccion === "string" || direccion.address !== host) {
    throw new Error("El servidor de pruebas no escucha en el loopback esperado.");
  }
  return "http://" + host + ":" + direccion.port;
}

async function escuchar(servidor, puerto = 0) {
  const listo = once(servidor, "listening");
  servidor.listen(puerto, host);
  await listo;
}

async function cerrarHttp(servidor) {
  if (servidor.listening) {
    await new Promise((resolver, rechazar) => {
      servidor.close((error) => error ? rechazar(error) : resolver());
      servidor.closeAllConnections();
    });
  }
}

export async function iniciarVite(servidorApi) {
  const servidor = await crearVite({
    configFile: rutaConfig,
    root: rutaFrontend,
    clearScreen: false,
    logLevel: "silent",
    server: {
      host,
      port: 0,
      strictPort: true,
      hmr: false,
      proxy: {
        "^/api/v1(?:[/?]|$)": urlLocal(servidorApi),
      },
    },
  });
  try {
    await servidor.listen();
    return { url: urlLocal(servidor.httpServer), cerrar: () => servidor.close() };
  } catch (error) {
    await servidor.close();
    throw error;
  }
}

export async function iniciarFrontendAislado() {
  const inesperado = createServer((_peticion, respuesta) => {
    respuesta.writeHead(500).end("La suite de interfaz debe interceptar el registro.");
  });
  await escuchar(inesperado);
  try {
    const frontend = await iniciarVite(inesperado);
    return {
      url: frontend.url,
      async cerrar() {
        try {
          await frontend.cerrar();
        } finally {
          await cerrarHttp(inesperado);
        }
      },
    };
  } catch (error) {
    await cerrarHttp(inesperado);
    throw error;
  }
}

export async function iniciarStackReal() {
  const nombreBase = prefijoBase + randomUUID().replaceAll("-", "").slice(0, 24);
  const cliente = new MongoClient(mongoLocal, { serverSelectionTimeoutMS: 3_000 });
  const base = cliente.db(nombreBase);
  let repositorio;
  let backend;
  let frontend;
  let basePropia = false;

  async function cerrar() {
    try {
      await frontend?.cerrar();
    } finally {
      try {
        if (backend) await cerrarHttp(backend);
      } finally {
        try {
          await repositorio?.cerrar();
        } finally {
          try {
            if (basePropia) {
              await base.collection("usuarios").drop().catch((error) => {
                if (error.code !== 26) throw error;
              });
            }
          } finally {
            await cliente.close();
          }
        }
      }
    }
  }

  try {
    await cliente.connect();
    if (await base.collection("usuarios").countDocuments() > 0 ||
        (await base.listCollections({}, { nameOnly: true }).toArray()).length > 0) {
      throw new Error("La base reservada para la ejecución ya contiene recursos.");
    }
    basePropia = true;
    repositorio = await conectarUsuarios({
      uri: mongoLocal + "/?serverSelectionTimeoutMS=3000",
      nombreBase,
    });
    backend = createServer(crearApp({ crearUsuario: repositorio.crearUsuario }));
    await escuchar(backend);
    const { port } = backend.address();
    frontend = await iniciarVite(backend);
    return {
      url: frontend.url,
      buscarUsuario: (correo) => base.collection("usuarios").findOne({ correo }),
      suspenderApi: () => cerrarHttp(backend),
      reanudarApi: () => escuchar(backend, port),
      cerrar,
    };
  } catch (error) {
    await cerrar();
    throw error;
  }
}

export async function aislarNavegacion(page, url) {
  await page.context().route("**/*", (route) => {
    return new URL(route.request().url()).origin === url
      ? route.fallback()
      : route.abort("blockedbyclient");
  });
}

export function camposRegistro(page) {
  return {
    nombre: page.getByLabel("Nombre", { exact: true }),
    correo: page.getByLabel("Correo electrónico", { exact: true }),
    clave: page.getByLabel("Contraseña", { exact: true }),
    confirmacion: page.getByLabel("Confirma la contraseña", { exact: true }),
    enviar: page.getByRole("button", { name: "Crear cuenta", exact: true }),
  };
}

export async function rellenarRegistro(page, datos = {}) {
  const campos = camposRegistro(page);
  const clave = datos.clave ?? claveFicticia;
  await campos.nombre.fill(datos.nombre ?? "Cuenta ficticia");
  await campos.correo.fill(datos.correo ?? "prueba@example.test");
  await campos.clave.fill(clave);
  await campos.confirmacion.fill(datos.confirmacion ?? clave);
  return campos;
}

export function esPeticionRegistro(request) {
  return request.method() === "POST" && new URL(request.url()).pathname === rutaRegistro;
}
