import { MongoClient, MongoServerError, ObjectId } from "mongodb";
import { conectarPartidos } from "./partidos.js";
import { conectarSesiones } from "./sesiones.js";

const proyeccionUsuarioPublico = { _id: 1, nombre: 1, correo: 1, rol: 1 };
const idControlBorradoUsuarios = "hu21-borrado-usuarios";
const campoRevisionOperaciones = "revisionOperacionesHU21";
const opcionesTransaccion = {
  readPreference: "primary",
  readConcern: { level: "snapshot" },
  writeConcern: { w: "majority" },
};

function versionCredenciales(documento) {
  if (!documento || typeof documento !== "object") return null;
  if (!Object.hasOwn(documento, "versionCredenciales")) return 0;
  const version = documento.versionCredenciales;
  return Number.isSafeInteger(version) && version >= 0 ? version : null;
}

export class CorreoDuplicadoError extends Error {
  constructor() {
    super("El correo electrónico ya está registrado.");
    this.name = "CorreoDuplicadoError";
  }
}

export async function conectarUsuarios({ uri, nombreBase }) {
  const cliente = new MongoClient(uri, { readPreference: "primary" });

  try {
    await cliente.connect();
    const base = cliente.db(nombreBase);
    const usuarios = base.collection("usuarios");
    const sesiones = base.collection("sesiones");
    const partidos = base.collection("partidos");
    const controlesSistema = base.collection("controlesSistema");

    const hello = await base.admin().command({ hello: 1 });
    if (typeof hello.setName !== "string" || !hello.setName || hello.isWritablePrimary !== true) {
      throw new Error("MongoDB debe ser un replica set con nodo PRIMARY para iniciar BMVISION.");
    }

    await usuarios.createIndex({ correo: 1 }, { unique: true });
    try {
      await controlesSistema.updateOne(
        { _id: idControlBorradoUsuarios },
        { $setOnInsert: { revision: 0 } },
        { upsert: true, writeConcern: { w: "majority" } },
      );
    } catch (error) {
      if (!(error instanceof MongoServerError) || error.code !== 11000) throw error;
      await controlesSistema.updateOne(
        { _id: idControlBorradoUsuarios },
        { $setOnInsert: { revision: 0 } },
        { writeConcern: { w: "majority" } },
      );
    }

    async function ejecutarTransaccion(operacion) {
      const session = cliente.startSession();
      try {
        return await session.withTransaction(
          () => operacion(session),
          opcionesTransaccion,
        );
      } finally {
        await session.endSession();
      }
    }

    async function incrementarRevisionOperaciones(idUsuario, session, versionCredenciales) {
      const filtro = { _id: idUsuario };
      if (versionCredenciales !== undefined) {
        if (!Number.isSafeInteger(versionCredenciales) || versionCredenciales < 0) return false;
        if (versionCredenciales === 0) {
          filtro.$or = [
            { versionCredenciales: 0 },
            { versionCredenciales: { $exists: false } },
          ];
        } else {
          filtro.versionCredenciales = versionCredenciales;
        }
      }

      const resultado = await usuarios.updateOne(
        filtro,
        { $inc: { [campoRevisionOperaciones]: 1 } },
        { session },
      );
      return resultado.matchedCount === 1;
    }

    return {
      async crearUsuario({ nombre, correo, hashContrasena }) {
        try {
          await usuarios.insertOne(
            { nombre, correo, hashContrasena, versionCredenciales: 0, rol: "USER" },
            { forceServerObjectId: true, writeConcern: { w: 1 } },
          );
        } catch (error) {
          if (
            error instanceof MongoServerError &&
            error.code === 11000 &&
            error.keyPattern?.correo === 1 &&
            Object.keys(error.keyPattern).length === 1
          ) {
            throw new CorreoDuplicadoError();
          }

          throw error;
        }
      },
      buscarUsuarioPorCorreo(correo) {
        return usuarios.findOne(
          { correo },
          { projection: { _id: 1, rol: 1, hashContrasena: 1, versionCredenciales: 1 } },
        );
      },
      buscarIdentidadPorId(idUsuario) {
        return usuarios.findOne(
          { _id: idUsuario },
          { projection: { _id: 1, rol: 1, versionCredenciales: 1 } },
        );
      },
      listarUsuarios() {
        return usuarios.find({}, { projection: proyeccionUsuarioPublico })
          .sort({ correo: 1 })
          .toArray();
      },
      buscarUsuarioPublicoPorId(idUsuario) {
        return usuarios.findOne(
          { _id: new ObjectId(idUsuario) },
          { projection: proyeccionUsuarioPublico },
        );
      },
      async actualizarUsuarioCondicionalmente({ idUsuario, nombreAnterior, correoAnterior, nombre, correo }) {
        const cambios = { nombre };
        if (correo !== correoAnterior) cambios.correo = correo;

        try {
          return await usuarios.findOneAndUpdate(
            { _id: new ObjectId(idUsuario), nombre: nombreAnterior, correo: correoAnterior },
            { $set: cambios },
            {
              projection: proyeccionUsuarioPublico,
              returnDocument: "after",
              writeConcern: { w: 1 },
            },
          );
        } catch (error) {
          if (
            error instanceof MongoServerError &&
            error.code === 11000 &&
            error.keyPattern?.correo === 1 &&
            Object.keys(error.keyPattern).length === 1
          ) {
            throw new CorreoDuplicadoError();
          }

          throw error;
        }
      },
      buscarPerfilPorId(idUsuario) {
        return usuarios.findOne(
          { _id: idUsuario },
          { projection: { _id: 0, nombre: 1, correo: 1 } },
        );
      },
      buscarPerfilParaActualizarPorId(idUsuario) {
        return usuarios.findOne(
          { _id: idUsuario },
          { projection: { _id: 0, nombre: 1, correo: 1, hashContrasena: 1, versionCredenciales: 1 } },
        );
      },
      async actualizarContrasenaCondicionalmente({
        idUsuario,
        hashContrasenaAnterior,
        versionCredencialesAnterior,
        hashContrasenaNueva,
        versionCredencialesNueva,
      }) {
        if (!Number.isSafeInteger(versionCredencialesAnterior)
          || versionCredencialesAnterior < 0
          || versionCredencialesAnterior === Number.MAX_SAFE_INTEGER
          || versionCredencialesNueva !== versionCredencialesAnterior + 1
          || typeof hashContrasenaAnterior !== "string"
          || typeof hashContrasenaNueva !== "string") {
          return false;
        }

        const filtro = { _id: idUsuario, hashContrasena: hashContrasenaAnterior };
        if (versionCredencialesAnterior === 0) {
          filtro.$or = [
            { versionCredenciales: 0 },
            { versionCredenciales: { $exists: false } },
          ];
        } else {
          filtro.versionCredenciales = versionCredencialesAnterior;
        }

        const resultado = await usuarios.updateOne(
          filtro,
          {
            $set: {
              hashContrasena: hashContrasenaNueva,
              versionCredenciales: versionCredencialesNueva,
            },
          },
          { writeConcern: { w: "majority" } },
        );
        return resultado.matchedCount === 1;
      },
      async actualizarPerfilCondicionalmente({
        idUsuario,
        nombreOriginal,
        correoOriginal,
        nombre,
        correo,
        versionCredenciales,
      }) {
        if (!Number.isSafeInteger(versionCredenciales) || versionCredenciales < 0) {
          return null;
        }

        const filtro = { _id: idUsuario, nombre: nombreOriginal, correo: correoOriginal };
        if (versionCredenciales === 0) {
          filtro.$or = [
            { versionCredenciales: 0 },
            { versionCredenciales: { $exists: false } },
          ];
        } else {
          filtro.versionCredenciales = versionCredenciales;
        }

        try {
          return await usuarios.findOneAndUpdate(
            filtro,
            { $set: { nombre, correo } },
            {
              projection: { _id: 0, nombre: 1, correo: 1 },
              returnDocument: "after",
              writeConcern: { w: 1 },
            },
          );
        } catch (error) {
          if (
            error instanceof MongoServerError &&
            error.code === 11000 &&
            error.keyPattern?.correo === 1 &&
            Object.keys(error.keyPattern).length === 1
          ) {
            throw new CorreoDuplicadoError();
          }

          throw error;
        }
      },
      async eliminarUsuarioAdministrativamente({ idUsuario, idAdministrador, idSesionAdministrador }) {
        const idObjetivo = new ObjectId(idUsuario);
        const idAdmin = new ObjectId(idAdministrador);

        return ejecutarTransaccion(async (session) => {
          const bloqueoAdmin = await controlesSistema.updateOne(
            { _id: idControlBorradoUsuarios },
            { $inc: { revision: 1 } },
            { session },
          );
          if (bloqueoAdmin.matchedCount !== 1) {
            throw new Error("No está disponible la coordinación transaccional de borrados administrativos.");
          }

          const administrador = await usuarios.findOne(
            { _id: idAdmin, rol: "ADMIN" },
            { session, projection: { _id: 1, versionCredenciales: 1 } },
          );
          const sesionAdmin = await sesiones.findOne(
            {
              _id: idSesionAdministrador,
              idUsuario: idAdmin,
              fechaExpiracion: { $gt: new Date() },
            },
            { session, projection: { versionCredenciales: 1 } },
          );
          const versionAdmin = versionCredenciales(administrador);
          const versionSesion = versionCredenciales(sesionAdmin);
          if (!administrador || !sesionAdmin
            || versionAdmin === null || versionSesion === null
            || versionAdmin !== versionSesion) {
            return { tipo: "sesionNoValida" };
          }

          const revisionObjetivo = await incrementarRevisionOperaciones(idObjetivo, session);
          if (!revisionObjetivo) return { tipo: "noEncontrado" };

          const objetivo = await usuarios.findOne(
            { _id: idObjetivo },
            { session, projection: { rol: 1 } },
          );
          if (!objetivo) return { tipo: "noEncontrado" };

          const tienePartidos = await partidos.findOne(
            { idUsuario: idObjetivo },
            { session, projection: { _id: 1 } },
          );
          if (tienePartidos) return { tipo: "partidosAsociados" };

          if (objetivo.rol === "ADMIN") {
            const cantidadAdministradores = await usuarios.countDocuments(
              { rol: "ADMIN" },
              { session },
            );
            if (cantidadAdministradores <= 1) return { tipo: "ultimoAdministrador" };
          }

          const sesionesRevocadas = await sesiones.deleteMany(
            { idUsuario: idObjetivo },
            { session },
          );
          const eliminado = await usuarios.deleteOne(
            { _id: idObjetivo },
            { session },
          );
          if (eliminado.deletedCount !== 1) return { tipo: "noEncontrado" };

          return {
            tipo: "eliminado",
            sesionesRevocadas: sesionesRevocadas.deletedCount,
          };
        });
      },
      conectarPartidos: () => conectarPartidos(base, {
        ejecutarTransaccion,
        incrementarRevisionOperaciones,
      }),
      conectarSesiones: () => conectarSesiones(base, {
        ejecutarTransaccion,
        incrementarRevisionOperaciones,
      }),
      cerrar: () => cliente.close(),
    };
  } catch (error) {
    await cliente.close().catch(() => {});
    throw error;
  }
}
