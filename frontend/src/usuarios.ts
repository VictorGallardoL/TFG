export type UsuarioPublico = {
  id: string;
  nombre: string;
  correo: string;
  rol: "ADMIN" | "USER";
};

export function esUsuarioPublico(dato: unknown): dato is UsuarioPublico {
  return Boolean(dato && typeof dato === "object"
    && Object.keys(dato).length === 4
    && "id" in dato && typeof dato.id === "string" && dato.id.length === 24 && /^[a-f0-9]+$/i.test(dato.id)
    && "nombre" in dato && typeof dato.nombre === "string"
    && "correo" in dato && typeof dato.correo === "string"
    && "rol" in dato && (dato.rol === "ADMIN" || dato.rol === "USER"));
}
