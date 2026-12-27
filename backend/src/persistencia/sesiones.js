import { randomBytes } from "node:crypto";

export async function conectarSesiones(base, coordinacion = {}) {
  const sesiones = base.collection("sesiones");
  await sesiones.createIndexes([
    { key: { hashToken: 1 }, unique: true },
    { key: { fechaExpiracion: 1 }, expireAfterSeconds: 0 },
  ]);

  return {
    async crearSesion({ idUsuario, hashToken, fechaCreacion, fechaExpiracion, versionCredenciales }) {
      const versionPersistida = versionCredenciales === undefined ? 0 : versionCredenciales;
      if (!Number.isSafeInteger(versionPersistida) || versionPersistida < 0) {
        throw new TypeError("La versión de credenciales de la sesión no es válida.");
      }

      if (typeof coordinacion.ejecutarTransaccion !== "function"
        || typeof coordinacion.incrementarRevisionOperaciones !== "function") {
        throw new Error("La creación de sesiones requiere coordinación transaccional de cuenta.");
      }

      return coordinacion.ejecutarTransaccion(async (session) => {
        const cuentaVigente = await coordinacion.incrementarRevisionOperaciones(
          idUsuario,
          session,
          versionPersistida,
        );
        if (!cuentaVigente) return false;

        await sesiones.insertOne(
          { idUsuario, hashToken, fechaCreacion, fechaExpiracion, versionCredenciales: versionPersistida },
          { forceServerObjectId: true, session },
        );
        return true;
      });
    },
    buscarSesionVigente({ hashToken, ahora }) {
      return sesiones.findOne(
        { hashToken, fechaExpiracion: { $gt: ahora } },
        { projection: { _id: 1, idUsuario: 1, versionCredenciales: 1 } },
      );
    },
    async obtenerOCrearTokenCsrf(idSesion, ahora) {
      const tokenCsrf = randomBytes(32).toString("base64url");
      await sesiones.updateOne(
        {
          _id: idSesion,
          fechaExpiracion: { $gt: ahora },
          $or: [
            { tokenCsrf: { $exists: false } },
            { tokenCsrf: null },
          ],
        },
        { $set: { tokenCsrf } },
        { writeConcern: { w: 1 } },
      );

      const sesion = await sesiones.findOne(
        { _id: idSesion, fechaExpiracion: { $gt: ahora } },
        { projection: { _id: 0, tokenCsrf: 1 } },
      );
      return typeof sesion?.tokenCsrf === "string" ? sesion.tokenCsrf : null;
    },
    buscarTokenCsrfVigente(idSesion, ahora) {
      return sesiones.findOne(
        { _id: idSesion, fechaExpiracion: { $gt: ahora } },
        { projection: { _id: 0, tokenCsrf: 1 } },
      ).then((sesion) => typeof sesion?.tokenCsrf === "string" ? sesion.tokenCsrf : null);
    },
    eliminarSesionPorHashToken(hashToken) {
      return sesiones.deleteOne({ hashToken }, { writeConcern: { w: 1 } });
    },
  };
}
