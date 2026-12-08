import { MongoClient, MongoServerError } from "mongodb";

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
    const usuarios = cliente.db(nombreBase).collection("usuarios");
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
      cerrar: () => cliente.close(),
    };
  } catch (error) {
    await cliente.close().catch(() => {});
    throw error;
  }
}
