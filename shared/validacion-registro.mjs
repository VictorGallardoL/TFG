const parteLocalCorreo = /^[a-z0-9!#$%&'*+\-/=?^_`{|}~]+(?:\.[a-z0-9!#$%&'*+\-/=?^_`{|}~]+)*$/;
const etiquetaDominio = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

export function normalizarCorreo(valor) {
  return typeof valor === "string" ? valor.trim().toLowerCase() : "";
}

export function esCorreoValido(correo) {
  const partes = correo.split("@");
  if (partes.length !== 2 || correo.length > 254) {
    return false;
  }

  const [parteLocal, dominio] = partes;
  const etiquetas = dominio.split(".");
  return parteLocal.length <= 64
    && parteLocalCorreo.test(parteLocal)
    && etiquetas.length >= 2
    && etiquetas.every((etiqueta) => etiquetaDominio.test(etiqueta));
}

export function validarRegistro(datos) {
  const nombre = typeof datos?.nombre === "string" ? datos.nombre.trim() : "";
  const correo = normalizarCorreo(datos?.correo);
  const contrasena = typeof datos?.contrasena === "string" ? datos.contrasena : "";

  const longitudContrasena = [...contrasena].length;
  const requisitosContrasena = {
    minimo: longitudContrasena >= 12,
    mayuscula: /\p{Lu}/u.test(contrasena),
    minuscula: /\p{Ll}/u.test(contrasena),
    numeroOEspecial: /[\p{N}\p{P}\p{S}]/u.test(contrasena),
  };
  const excedeMaximo = longitudContrasena > 128;
  const errores = {};

  if (!nombre) {
    errores.nombre = "Introduce tu nombre.";
  } else if ([...nombre].length > 100) {
    errores.nombre = "El nombre admite hasta 100 caracteres.";
  }

  if (!correo) {
    errores.correo = "Introduce tu correo electrónico.";
  } else if (!esCorreoValido(correo)) {
    errores.correo = "Introduce un correo electrónico válido.";
  }

  if (!contrasena) {
    errores.contrasena = "Introduce una contraseña.";
  } else if (excedeMaximo) {
    errores.contrasena = "La contraseña admite hasta 128 caracteres.";
  } else if (/[\uD800-\uDFFF]/u.test(contrasena) || !Object.values(requisitosContrasena).every(Boolean)) {
    errores.contrasena = "La contraseña no cumple los requisitos.";
  }

  return { nombre, correo, contrasena, errores, requisitosContrasena, excedeMaximo };
}
