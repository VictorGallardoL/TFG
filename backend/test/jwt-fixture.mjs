import { createHash, randomBytes } from "node:crypto";
import { SignJWT } from "jose";

export const claveJwtDePrueba = Buffer.alloc(32, 0x42);
export const entornoJwtDePrueba = Object.freeze({
  AUTH_JWT_SECRET: claveJwtDePrueba.toString("base64url"),
  AUTH_JWT_ISSUER: "bmvision-test-issuer",
  AUTH_JWT_AUDIENCE: "bmvision-test-audience",
});

export function configuracionJwtDePrueba() {
  return {
    claveFirma: claveJwtDePrueba,
    emisor: entornoJwtDePrueba.AUTH_JWT_ISSUER,
    audiencia: entornoJwtDePrueba.AUTH_JWT_AUDIENCE,
  };
}

export function hashJwtDePrueba(token) {
  return createHash("sha256").update(token).digest("hex");
}

export async function firmarJwtDePrueba({
  sub = "507f1f77bcf86cd799439011",
  jti = randomBytes(32).toString("base64url"),
  iss = entornoJwtDePrueba.AUTH_JWT_ISSUER,
  aud = entornoJwtDePrueba.AUTH_JWT_AUDIENCE,
  iat = Math.floor(Date.now() / 1000),
  exp = Math.floor(Date.now() / 1000) + 3600,
  claims = {},
  header = { alg: "HS256", typ: "JWT" },
  clave = claveJwtDePrueba,
} = {}) {
  const payload = { iss, aud, sub, iat, exp, jti, ...claims };
  return new SignJWT(payload).setProtectedHeader(header).sign(clave);
}
