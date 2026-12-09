type CampoRegistro = "nombre" | "correo" | "contrasena";

export function normalizarCorreo(valor: unknown): string;
export function esCorreoValido(correo: string): boolean;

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
