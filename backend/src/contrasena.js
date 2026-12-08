import { randomBytes, scrypt } from "node:crypto";
import { promisify } from "node:util";

const derivarClave = promisify(scrypt);
const parametros = { N: 2 ** 15, r: 8, p: 3, maxmem: 64 * 1024 * 1024 };

export async function crearHashContrasena(contrasena) {
  const salt = randomBytes(16);
  const hash = await derivarClave(contrasena, salt, 64, parametros);

  return [
    "scrypt",
    "1",
    parametros.N,
    parametros.r,
    parametros.p,
    salt.toString("base64url"),
    hash.toString("base64url"),
  ].join("$");
}
