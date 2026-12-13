import { ObjectId } from "mongodb";

export function conectarPartidos(base) {
  const partidos = base.collection("partidos");

  return {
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
