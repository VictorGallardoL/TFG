import { MongoClient, MongoServerError, ObjectId } from "mongodb";
import { conectarPartidos } from "./partidos.js";
import { conectarSesiones } from "./sesiones.js";

const proyeccionUsuarioPublico = { _id: 1, nombre: 1, correo: 1, rol: 1 };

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
    await usuarios.createIndex({ correo: 1 }, { unique: true });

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
      conectarPartidos: () => conectarPartidos(base),
      conectarSesiones: () => conectarSesiones(base),
      cerrar: () => cliente.close(),
    };
  } catch (error) {
    await cliente.close().catch(() => {});
    throw error;
  }
}
