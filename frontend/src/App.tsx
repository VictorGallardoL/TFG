
import {
  BrowserRouter,
  Link,
  Route,
  Routes,
} from "react-router";

import Inicio from "./pages/Inicio";
import Login from "./pages/Login";
import Registro from "./pages/Registro";
import Perfil from "./pages/Perfil";
import RegistroPartido from "./pages/RegistroPartido";
import PanelPrincipal from "./pages/PanelPrincipal";
import MisPartidos from "./pages/MisPartidos";
import DetallePartido from "./pages/DetallePartido";
import EditarPartido from "./pages/EditarPartido";
import GestionUsuarios from "./pages/GestionUsuarios";
import DetalleUsuario from "./pages/DetalleUsuario";
import CrearUsuario from "./pages/CrearUsuario";
import EditarUsuario from "./pages/EditarUsuario";
import PanelLayout from "./components/PanelLayout";
import RutaPrivada from "./components/RutaPrivada";

export default function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/" element={<Inicio />} />
        <Route path="/login" element={<Login />} />
        <Route path="/registro" element={<Registro />} />

        <Route
          path="/app"
          element={
            <RutaPrivada>
              <PanelLayout />
            </RutaPrivada>
          }
        >
          <Route
            index
            element={<PanelPrincipal />}
          />
          <Route
            path="partidos"
            element={<MisPartidos />}
          />
          <Route path="partidos/:idPartido" element={<DetallePartido />} />
          <Route path="partidos/:idPartido/editar" element={<EditarPartido />} />
          <Route path="partidos/nuevo" element={<RegistroPartido />} />
          <Route path="perfil" element={<Perfil />} />
          <Route path="usuarios" element={<GestionUsuarios />} />
          <Route path="usuarios/nuevo" element={<CrearUsuario />} />
          <Route path="usuarios/:idUsuario/editar" element={<EditarUsuario />} />
          <Route path="usuarios/:idUsuario" element={<DetalleUsuario />} />
        </Route>

        <Route
          path="*"
          element={
            <main className="panel-no-encontrada">
              <h1>Página no encontrada</h1>
              <Link to="/">Volver al inicio</Link>
            </main>
          }
        />
      </Routes>
    </BrowserRouter>
  );
}
