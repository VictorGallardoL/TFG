export async function conectarSesiones(base) {
  const sesiones = base.collection("sesiones");
  await sesiones.createIndexes([
    { key: { hashToken: 1 }, unique: true },
    { key: { fechaExpiracion: 1 }, expireAfterSeconds: 0 },
  ]);

  return {
    async crearSesion({ idUsuario, hashToken, fechaCreacion, fechaExpiracion }) {
      await sesiones.insertOne(
        { idUsuario, hashToken, fechaCreacion, fechaExpiracion },
        { forceServerObjectId: true },
      );
    },
    buscarSesionVigente({ hashToken, ahora }) {
      return sesiones.findOne(
        { hashToken, fechaExpiracion: { $gt: ahora } },
        { projection: { _id: 0, idUsuario: 1 } },
      );
    },
    eliminarSesionPorHashToken(hashToken) {
      return sesiones.deleteOne({ hashToken }, { writeConcern: { w: 1 } });
    },
  };
}
