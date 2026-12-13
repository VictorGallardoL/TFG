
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
import PanelLayout from "./components/PanelLayout";
import RutaPrivada from "./components/RutaPrivada";

function PaginaProvisional({
  titulo,
  descripcion,
}: {
  titulo: string;
  descripcion: string;
}) {
  return (
    <section className="panel-pagina">
      <h1>{titulo}</h1>
      <p>{descripcion}</p>
      <div className="panel-tarjeta">
        <h2>Sección en desarrollo</h2>
        <p>
          Esta funcionalidad se incorporará en los próximos
          sprints.
        </p>
      </div>
    </section>
  );
}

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
            element={
              <PaginaProvisional
                titulo="Panel principal"
                descripcion="Bienvenido a BMVISION."
              />
            }
          />
          <Route
            path="partidos"
            element={<MisPartidos />}
          />
          <Route path="partidos/nuevo" element={<RegistroPartido />} />
          <Route path="perfil" element={<Perfil />} />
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

function MisPartidos() {
  return (
    <section className="panel-pagina partidos-pagina">
      <div className="partidos-encabezado">
        <div>
          <h1>Mis partidos</h1>
          <p>Registra un partido para guardarlo en tu cuenta.</p>
        </div>
        <Link className="partidos-boton partidos-boton-principal" to="/app/partidos/nuevo">
          Registrar partido
        </Link>
      </div>
      <div className="panel-tarjeta partidos-vacio">
        <h2>Partidos</h2>
        <p>El listado de partidos estará disponible más adelante.</p>
      </div>
    </section>
  );
}
