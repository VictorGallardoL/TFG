import { ObjectId } from "mongodb";

export async function conectarAnalisisPartidos(base) {
  const analisis = base.collection("analisisPartidos");
  await analisis.createIndex(
    { partidoId: 1, idUsuario: 1, revision: 1 },
    { unique: true },
  );

  return {
    buscarAnalisisPublicadoMasReciente(idPartido, idUsuario) {
      return analisis.findOne(
        {
          partidoId: new ObjectId(idPartido),
          idUsuario,
          estado: "completo",
        },
        {
          projection: {
            _id: 0,
            revision: 1,
            estado: 1,
            estadisticas: 1,
          },
          sort: { revision: -1 },
        },
      );
    },
    buscarRevisionParaVisualizacion(idPartido, idUsuario) {
      return analisis.findOne(
        {
          partidoId: new ObjectId(idPartido),
          idUsuario,
          estado: "completo",
        },
        {
          projection: {
            _id: 0,
            revision: 1,
            schemaVersion: 1,
            estado: 1,
            estadisticas: 1,
            lanzamientos: 1,
            eventos: 1,
          },
          sort: { revision: -1 },
        },
      );
    },
    buscarRevisionParaCronologia(idPartido, idUsuario) {
      return analisis.findOne(
        {
          partidoId: new ObjectId(idPartido),
          idUsuario,
          estado: "completo",
        },
        {
          projection: {
            _id: 0,
            revision: 1,
            schemaVersion: 1,
            estado: 1,
            estadisticas: 1,
            lanzamientos: 1,
            eventos: 1,
          },
          sort: { revision: -1 },
        },
      );
    },
    eliminarAnalisisPorPartido(idPartido, session) {
      return analisis.deleteMany(
        { partidoId: new ObjectId(idPartido) },
        { session },
      );
    },
  };
}
