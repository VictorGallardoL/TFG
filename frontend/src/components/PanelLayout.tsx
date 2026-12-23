
import { useContext, useState } from "react";
import {
  HandFist,
  House,
  LayoutDashboard,
  LogOut,
  CalendarDays,
  UserRound,
  UsersRound,
  Menu,
  X,
} from "lucide-react";

import { Link, NavLink, Outlet } from "react-router";
import { CierreSesionContexto } from "../autenticacion";
import "../PanelLayout.css";

const enlaces = [
  {
    ruta: "/app",
    texto: "Panel principal",
    icono: LayoutDashboard,
  },
  {
    ruta: "/app/partidos",
    texto: "Mis partidos",
    icono: CalendarDays,
  },
  {
    ruta: "/app/perfil",
    texto: "Mi perfil",
    icono: UserRound,
  },
  {
    ruta: "/app/usuarios",
    texto: "Usuarios",
    icono: UsersRound,
    soloAdmin: true,
  },
];

export default function PanelLayout() {
  const [menuAbierto, setMenuAbierto] = useState(false);
  const cierreSesion = useContext(CierreSesionContexto);
  if (!cierreSesion) {
    throw new Error("El panel requiere el contexto de la ruta privada.");
  }
  const cerrandoSesion = cierreSesion.estado === "enCurso";
  const enlacesVisibles = enlaces.filter(({ soloAdmin }) => !soloAdmin || cierreSesion.identidad.rol === "ADMIN");

  const cerrarMenu = () => setMenuAbierto(false);

  return (
    <div className="panel-layout">
      {menuAbierto && (
        <button
          className="panel-fondo-movil"
          aria-label="Cerrar navegación"
          onClick={cerrarMenu}
        />
      )}

      <aside
        id="panel-sidebar"
        className={`panel-sidebar ${
          menuAbierto ? "abierto" : ""
        }`}
      >
        <div className="panel-marca">
          <div className="panel-logo">
            <HandFist size={23} />
          </div>
          <span>BMVISION</span>

          <button
            type="button"
            className="panel-cerrar"
            aria-label="Cerrar menú"
            onClick={cerrarMenu}
          >
            <X size={22} />
          </button>
        </div>

        <nav
          className="panel-navegacion"
          aria-label="Secciones de la plataforma"
        >
          {enlacesVisibles.map(({ ruta, texto, icono: Icono }) => (
            <NavLink
              key={ruta}
              to={ruta}
              end={ruta !== "/app/partidos" && ruta !== "/app/usuarios"}
              onClick={cerrarMenu}
              className={({ isActive }) =>
                `panel-enlace ${isActive ? "activo" : ""}`
              }
            >
              <Icono size={20} />
              <span>{texto}</span>
            </NavLink>
          ))}
        </nav>

        <div className="panel-inferior">
          <Link to="/" onClick={cerrarMenu}>
            <House size={20} />
            <span>Página de inicio</span>
          </Link>
        </div>
      </aside>

      <div className="panel-contenido">
        <header className="panel-header">
          <button
            type="button"
            className="panel-menu-movil"
            aria-label="Abrir navegación"
            aria-controls="panel-sidebar"
            aria-expanded={menuAbierto}
            onClick={() => setMenuAbierto(true)}
          >
            <Menu size={24} />
          </button>

          <span>BMVISION</span>
          <button
            type="button"
            className="panel-cerrar-sesion"
            aria-disabled={cerrandoSesion}
            onClick={() => void cierreSesion.cerrarSesion()}
          >
            <LogOut size={18} aria-hidden="true" />
            {cerrandoSesion ? "Cerrando sesión..." : "Cerrar sesión"}
          </button>
        </header>

        <div className="registro-solo-lector" role="status">
          {cerrandoSesion && "Cierre de sesión en curso."}
        </div>
        <div role="alert">
          {cierreSesion.estado === "error" && (
            <p className="panel-error-cierre">
              No se pudo cerrar tu sesión. Inténtalo de nuevo.
            </p>
          )}
        </div>
        <main className="panel-main">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
