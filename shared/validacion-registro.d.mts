type CampoRegistro = "nombre" | "correo" | "contrasena";

export function validarRegistro(datos: unknown): {
  nombre: string;
  correo: string;
  contrasena: string;
  errores: Partial<Record<CampoRegistro, string>>;
  requisitosContrasena: {
    minimo: boolean;
    mayuscula: boolean;
    minuscula: boolean;
    numeroOEspecial: boolean;
  };
  excedeMaximo: boolean;
};
