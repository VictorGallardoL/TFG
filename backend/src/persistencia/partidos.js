import { ObjectId } from "mongodb";

export async function conectarPartidos(base) {
  const partidos = base.collection("partidos");
  await partidos.createIndex({ idUsuario: 1, fecha: -1, _id: -1 });

  return {
    listarPartidos(idUsuario) {
      return partidos.find(
        { idUsuario },
        {
          projection: {
            _id: 1,
            equipoLocal: 1,
            equipoVisitante: 1,
            fecha: 1,
            ubicacion: 1,
            "marcador.local": 1,
            "marcador.visitante": 1,
          },
        },
      ).sort({ fecha: -1, _id: -1 }).toArray();
    },
    buscarPartidoPorIdYUsuario(idPartido, idUsuario) {
      return partidos.findOne(
        { _id: new ObjectId(idPartido), idUsuario },
        {
          projection: {
            _id: 1,
            equipoLocal: 1,
            equipoVisitante: 1,
            fecha: 1,
            ubicacion: 1,
            "marcador.local": 1,
            "marcador.visitante": 1,
          },
        },
      );
    },
    eliminarPartidoPorIdYUsuario(idPartido, idUsuario) {
      return partidos.deleteOne({ _id: new ObjectId(idPartido), idUsuario });
    },
    actualizarPartidoPorIdYUsuario(idPartido, idUsuario, datos) {
      const $set = {
        equipoLocal: datos.equipoLocal,
        equipoVisitante: datos.equipoVisitante,
        fecha: datos.fecha,
      };
      const $unset = {};

      if (datos.ubicacion !== undefined) $set.ubicacion = datos.ubicacion;
      else $unset.ubicacion = "";

      if (datos.marcador !== undefined) $set.marcador = datos.marcador;
      else $unset.marcador = "";

      return partidos.findOneAndUpdate(
        { _id: new ObjectId(idPartido), idUsuario },
        { $set, $unset },
        {
          returnDocument: "after",
          includeResultMetadata: false,
          projection: {
            _id: 1,
            equipoLocal: 1,
            equipoVisitante: 1,
            fecha: 1,
            ubicacion: 1,
            "marcador.local": 1,
            "marcador.visitante": 1,
          },
        },
      );
    },
    async crearPartido({
      idUsuario,
      fechaRegistro,
      equipoLocal,
      equipoVisitante,
      fecha,
      ubicacion,
      marcador,
    }) {
      const partido = {
        _id: new ObjectId(),
        idUsuario,
        equipoLocal,
        equipoVisitante,
        fecha,
        fechaRegistro,
      };

      if (ubicacion !== undefined) partido.ubicacion = ubicacion;
      if (marcador !== undefined) partido.marcador = marcador;

      await partidos.insertOne(partido, {
        forceServerObjectId: true,
        writeConcern: { w: "majority" },
      });

      return partido;
    },
  };
}
