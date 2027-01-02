import { ObjectId } from "mongodb";
import { conectarAnalisisPartidos } from "./analisis-partidos.js";

export async function conectarPartidos(base, coordinacion = {}) {
  const partidos = base.collection("partidos");
  let analisisPartidosPromesa;
  const obtenerAnalisisPartidos = () => {
    analisisPartidosPromesa ??= conectarAnalisisPartidos(base);
    return analisisPartidosPromesa;
  };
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
    async eliminarPartidoPorIdYUsuario(idPartido, idUsuario) {
      if (typeof coordinacion.ejecutarTransaccion !== "function") {
        throw new Error("La eliminación de partidos requiere una transacción MongoDB.");
      }

      const _id = new ObjectId(idPartido);
      const analisisPartidos = await obtenerAnalisisPartidos();
      return coordinacion.ejecutarTransaccion(async (session) => {
        const resultadoPartido = await partidos.deleteOne(
          { _id, idUsuario },
          { session },
        );
        if (resultadoPartido.deletedCount !== 1) {
          return { deletedCount: 0, analisisDeletedCount: 0 };
        }

        const resultadoAnalisis = await analisisPartidos.eliminarAnalisisPorPartido(
          idPartido,
          session,
        );
        return {
          deletedCount: 1,
          analisisDeletedCount: resultadoAnalisis.deletedCount,
        };
      });
    },
    async buscarAnalisisPublicadoMasReciente(idPartido, idUsuario) {
      const analisisPartidos = await obtenerAnalisisPartidos();
      return analisisPartidos.buscarAnalisisPublicadoMasReciente(idPartido, idUsuario);
    },
    async buscarRevisionParaVisualizacion(idPartido, idUsuario) {
      const analisisPartidos = await obtenerAnalisisPartidos();
      return analisisPartidos.buscarRevisionParaVisualizacion(idPartido, idUsuario);
    },
    async buscarRevisionParaCronologia(idPartido, idUsuario) {
      const analisisPartidos = await obtenerAnalisisPartidos();
      return analisisPartidos.buscarRevisionParaCronologia(idPartido, idUsuario);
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
      if (typeof coordinacion.ejecutarTransaccion !== "function"
        || typeof coordinacion.incrementarRevisionOperaciones !== "function") {
        throw new Error("La creación de partidos requiere coordinación transaccional de cuenta.");
      }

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

      return coordinacion.ejecutarTransaccion(async (session) => {
        const cuentaExiste = await coordinacion.incrementarRevisionOperaciones(idUsuario, session);
        if (!cuentaExiste) return null;

        await partidos.insertOne(partido, {
          forceServerObjectId: true,
          session,
        });

        return partido;
      });
    },
  };
}
