import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { crearApp } from "../../backend/src/app.js";
import { leerConfiguracionAutenticacion } from "../../backend/src/configuracion-autenticacion.js";
import { conectarUsuarios } from "../../backend/src/persistencia/usuarios.js";
import { iniciarVite } from "./fixture-registro.mjs";
import { entornoJwtDePrueba } from "../../backend/test/jwt-fixture.mjs";

const requireBackend = createRequire(new URL("../../backend/package.json", import.meta.url));
const { MongoClient, ObjectId } = requireBackend("mongodb");
const host = "127.0.0.1";
const uri = "mongodb://127.0.0.1:27017/?serverSelectionTimeoutMS=3000";

export async function iniciarStackLogin() {
  const nombreBase = "bmvision_hu04_e2e_" + randomUUID().replaceAll("-", "");
  const cliente = new MongoClient(uri);
  const base = cliente.db(nombreBase);
  let basePropia = false;
  let usuarios;
  let frontend;
  let app;
  let gatePerfil = null;
  const servidor = createServer(async (peticion, respuesta) => {
    const ruta = new URL(peticion.url ?? "/", `http://${host}`).pathname;
    const gate = gatePerfil;
    if (gate && peticion.method === "GET" && ruta === "/api/v1/perfil") {
      gate.registrarRespuesta(peticion, respuesta);
      gate.llegada.resolve();
      await gate.liberacion;
    }
    if (!respuesta.destroyed && !respuesta.writableEnded) app(peticion, respuesta);
  });

  async function cerrar() {
    gatePerfil?.liberar();
    try {
      await frontend?.cerrar();
    } finally {
      try {
        await new Promise((resolver) => {
          servidor.close(resolver);
          servidor.closeAllConnections();
        });
      } finally {
        try {
          await usuarios?.cerrar();
        } finally {
          try {
            if (basePropia) await base.dropDatabase();
          } finally {
            await cliente.close();
          }
        }
      }
    }
  }

  try {
    await cliente.connect();
    if ((await base.listCollections({}, { nameOnly: true }).toArray()).length) {
      throw new Error("La base reservada para login E2E ya contiene recursos.");
    }
    basePropia = true;
    usuarios = await conectarUsuarios({ uri, nombreBase });
    const sesiones = await usuarios.conectarSesiones();
    const partidos = await usuarios.conectarPartidos();
    await new Promise((resolver, rechazar) => {
      servidor.once("error", rechazar);
      servidor.listen(0, host, resolver);
    });
    frontend = await iniciarVite(servidor);
    const configuracion = leerConfiguracionAutenticacion({
      ...entornoJwtDePrueba,
      NODE_ENV: "test",
      AUTH_ORIGEN: frontend.url,
      AUTH_PERMITIR_HTTP_LOCAL: "true",
    }, host);
    app = crearApp({
      crearUsuario: usuarios.crearUsuario,
      autenticacion: { configuracion, usuarios, sesiones },
      partidos,
    });
    return {
      url: frontend.url,
      async buscarPartido(id) {
        return base.collection("partidos").findOne({ _id: new ObjectId(id) });
      },
      retenerConsultasPerfil() {
        if (gatePerfil) throw new Error("Ya hay una retención de perfil activa en el fixture.");
        let resolverLlegada;
        let resolverLiberacion;
        const llegada = new Promise((resolver) => { resolverLlegada = resolver; });
        const liberacion = new Promise((resolver) => { resolverLiberacion = resolver; });
        let liberado = false;
        const cierres = [];
        const gate = {
          llegada: { resolve: resolverLlegada },
          liberacion,
          registrarRespuesta(peticion, respuesta) {
            const registro = {
              ruta: new URL(peticion.url ?? "/", `http://${host}`).pathname,
              metodo: peticion.method,
              iniciadaEn: Date.now(),
              cierre: null,
            };
            cierres.push(registro);
            respuesta.once("close", () => {
              registro.cierre = {
                ocurridoEn: Date.now(),
                writableEnded: respuesta.writableEnded,
              };
            });
          },
          cierresRespuesta() {
            return cierres.map(({ ruta, metodo, iniciadaEn, cierre }) => ({
              ruta,
              metodo,
              iniciadaEn,
              cierre: cierre ? { ...cierre } : null,
            }));
          },
          liberar() {
            if (liberado) return;
            liberado = true;
            if (gatePerfil === gate) gatePerfil = null;
            resolverLiberacion();
          },
        };
        gatePerfil = gate;
        return {
          esperarLlegada: llegada,
          cierresRespuesta: gate.cierresRespuesta,
          liberar: gate.liberar,
        };
      },
      async caducarSesiones(correo) {
        const usuario = await base.collection("usuarios").findOne({ correo }, { projection: { _id: 1 } });
        if (!usuario) throw new Error("Falta la cuenta ficticia de la prueba.");
        const cambio = await base.collection("sesiones").updateMany(
          { idUsuario: usuario._id },
          { $set: { fechaExpiracion: new Date(Date.now() - 1_000) } },
        );
        return cambio.modifiedCount;
      },
      cerrar,
    };
  } catch (error) {
    await cerrar();
    throw error;
  }
}
