import { MongoClient, MongoServerError } from "mongodb";
import { conectarSesiones } from "./sesiones.js";

export class CorreoDuplicadoError extends Error {
  constructor() {
    super("El correo electrónico ya está registrado.");
    this.name = "CorreoDuplicadoError";
  }
}

export async function conectarUsuarios({ uri, nombreBase }) {
  const cliente = new MongoClient(uri);

  try {
    await cliente.connect();
    const base = cliente.db(nombreBase);
    const usuarios = base.collection("usuarios");
    await usuarios.createIndex({ correo: 1 }, { unique: true });

    return {
      async crearUsuario({ nombre, correo, hashContrasena }) {
        try {
          await usuarios.insertOne(
            { nombre, correo, hashContrasena, rol: "USER" },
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
          { projection: { _id: 1, rol: 1, hashContrasena: 1 } },
        );
      },
      buscarIdentidadPorId(idUsuario) {
        return usuarios.findOne(
          { _id: idUsuario },
          { projection: { _id: 1, rol: 1 } },
        );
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
          { projection: { _id: 0, nombre: 1, correo: 1, hashContrasena: 1 } },
        );
      },
      async actualizarPerfilCondicionalmente({
        idUsuario,
        nombreOriginal,
        correoOriginal,
        nombre,
        correo,
      }) {
        try {
          return await usuarios.findOneAndUpdate(
            { _id: idUsuario, nombre: nombreOriginal, correo: correoOriginal },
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
      conectarSesiones: () => conectarSesiones(base),
      cerrar: () => cliente.close(),
    };
  } catch (error) {
    await cliente.close().catch(() => {});
    throw error;
  }
}
