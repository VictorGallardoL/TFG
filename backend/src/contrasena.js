import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";

const derivarClave = promisify(scrypt);
const parametros = { N: 2 ** 15, r: 8, p: 3, maxmem: 64 * 1024 * 1024 };
const bytesSal = 16;
const bytesClave = 64;
const formatoHash = ["scrypt", "1", parametros.N, parametros.r, parametros.p].join("$");
const salSenuelo = Buffer.alloc(bytesSal);
const claveSenuelo = Buffer.alloc(bytesClave);

export async function crearHashContrasena(contrasena) {
  const salt = randomBytes(bytesSal);
  const hash = await derivarClave(contrasena, salt, bytesClave, parametros);
  return [formatoHash, salt.toString("base64url"), hash.toString("base64url")].join("$");
}

function leerHashContrasena(valor) {
  if (typeof valor !== "string" || !valor.startsWith(`${formatoHash}$`)) {
    return null;
  }

  const [sal, clave, resto] = valor.slice(formatoHash.length + 1).split("$");
  if (resto !== undefined || !/^[A-Za-z0-9_-]{22}$/.test(sal) || !/^[A-Za-z0-9_-]{86}$/.test(clave)) {
    return null;
  }

  return { sal: Buffer.from(sal, "base64url"), clave: Buffer.from(clave, "base64url") };
}

export async function verificarContrasena(contrasena, hashContrasena) {
  const hash = leerHashContrasena(hashContrasena);
  // Mantiene el coste de scrypt cuando no hay una credencial utilizable.
  const derivada = await derivarClave(contrasena, hash?.sal ?? salSenuelo, bytesClave, parametros);
  const coincide = timingSafeEqual(derivada, hash?.clave ?? claveSenuelo);
  return hash !== null && coincide;
}
