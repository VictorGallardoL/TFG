import assert from "node:assert/strict";
import { scryptSync } from "node:crypto";
import { test } from "node:test";
import { validarRegistro } from "../../shared/validacion-registro.mjs";
import { crearHashContrasena } from "../src/contrasena.js";

const registroValido = {
  nombre: "Ariadna de Prueba",
  correo: "ariadna@example.test",
  contrasena: "CuentaFicticia1",
};

const casosNombre = [
  ["U03", "nombre ausente", undefined, false],
  ["U04", "nombre vacío", "", false],
  ["U05", "nombre compuesto por espacios Unicode", " \u00a0\t\n ", false],
  ["U06", "nombre de 1 carácter", "Á", true],
  ["U07", "nombre de 100 caracteres Unicode, incluidos astrales", "𐐀".repeat(100), true],
  ["U08", "nombre de 101 caracteres", "a".repeat(101), false],
];

test("U01 detecta los tres campos obligatorios ausentes", () => {
  assert.deepEqual(Object.keys(validarRegistro({}).errores).sort(), ["contrasena", "correo", "nombre"]);
});

test("U02 acepta una combinación completa de campos válidos", () => {
  assert.deepEqual(validarRegistro(registroValido).errores, {});
});

for (const [id, descripcion, nombre, valido] of casosNombre) {
  test(`${id} ${descripcion}`, () => {
    assert.equal(!validarRegistro({ ...registroValido, nombre }).errores.nombre, valido);
  });
}

test("U09 recorta el contorno del nombre y conserva sus espacios internos", () => {
  const resultado = validarRegistro({ ...registroValido, nombre: " \t Ana  María \u00a0" });
  assert.equal(resultado.nombre, "Ana  María");
  assert.deepEqual(resultado.errores, {});
});

const casosCorreo = [
  ["U10", "correo vacío", "", false],
  ["U11", "correo sin arroba", "ana.example.test", false],
  ["U12", "correo con dos arrobas", "ana@@example.test", false],
  ["U13", "correo con punto interior repetido", "a..na@example.test", false],
  ["U14", "correo con guion inicial de etiqueta", "ana@-example.test", false],
  ["U15", "correo con espacios interiores", "a na@example.test", false],
  ["U16", "correo con etiqueta de dominio demasiado larga", `ana@${"a".repeat(64)}.test`, false],
  ["U17", "correo con parte local demasiado larga", `${"a".repeat(65)}@example.test`, false],
  ["U18", "correo con subdominio, alias y puntos", "ana.maria+alta@sub.example.test", true],
];

for (const [id, descripcion, correo, valido] of casosCorreo) {
  test(`${id} ${descripcion}`, () => {
    assert.equal(!validarRegistro({ ...registroValido, correo }).errores.correo, valido);
  });
}

test("U19 recorta y convierte el correo a minúsculas", () => {
  const resultado = validarRegistro({ ...registroValido, correo: " \t ANA.MARIA@EXAMPLE.TEST \u00a0" });
  assert.equal(resultado.correo, "ana.maria@example.test");
  assert.deepEqual(resultado.errores, {});
});

const casosContrasena = [
  ["U20", "contraseña de 11 caracteres", "Aa1".padEnd(11, "a"), false],
  ["U21", "contraseña de 12 caracteres con número", "Aa1".padEnd(12, "a"), true],
  ["U22", "contraseña de 128 caracteres", "Aa1".padEnd(128, "a"), true],
  ["U23", "contraseña de 129 caracteres", "Aa1".padEnd(129, "a"), false],
  ["U24", "sin mayúsculas", "soloMinusculas1!".toLowerCase(), false],
  ["U25", "sin minúsculas", "SOLOMAYUSCULAS1!", false],
  ["U26", "sin números ni caracteres especiales", "SoloLetrasValidas", false],
  ["U27", "solo letras y espacios", "Solo Letras Largas", false],
  ["U28", "con carácter especial y sin números", "ClaveEspecial!", true],
  ["U29", "Unicode con letras y número no ASCII", "ÁrbolAzul一٢ñ", true],
  ["U30", "símbolo astral que cuenta como un carácter", `Aa${"🤾".repeat(10)}`, true],
  ["U31", "con espacios exteriores e interiores significativos", " Frase de Prueba1 ", true],
  ["U32", "con sustituto Unicode aislado", "FraseDePrueba1\uD800", false],
];

for (const [id, descripcion, contrasena, valido] of casosContrasena) {
  test(`${id} ${descripcion}`, () => {
    const resultado = validarRegistro({ ...registroValido, contrasena });
    assert.equal(!resultado.errores.contrasena, valido);
    assert.equal(resultado.contrasena, contrasena);
    assert.equal(resultado.excedeMaximo, id === "U23");
  });
}

test("U33 señala con exactitud los requisitos que faltan para la interfaz", () => {
  const resultado = validarRegistro({ ...registroValido, contrasena: "abc!" });
  assert.deepEqual(resultado.requisitosContrasena, {
    minimo: false,
    mayuscula: false,
    minuscula: true,
    numeroOEspecial: true,
  });
});

test("U34 rechaza tipos incorrectos sin convertirlos a texto", () => {
  for (const registro of [null, [], 17, "texto", { nombre: {}, correo: ["ana@example.test"], contrasena: true }]) {
    const resultado = validarRegistro(registro);
    assert.deepEqual(Object.keys(resultado.errores).sort(), ["contrasena", "correo", "nombre"]);
    assert.deepEqual([resultado.nombre, resultado.correo, resultado.contrasena], ["", "", ""]);
  }
});

test("U35 valida formato, sal y parámetros del hash scrypt mediante derivación independiente", async () => {
  const contrasena = " Frase Ficticia1 🤾 ";
  const resultado = await crearHashContrasena(contrasena);
  const [algoritmo, version, N, r, p, sal, hash, extra] = resultado.split("$");
  assert.deepEqual([algoritmo, version, N, r, p], ["scrypt", "1", "32768", "8", "3"]);
  assert.equal(extra, undefined);
  const salBinaria = Buffer.from(sal, "base64url");
  const hashBinario = Buffer.from(hash, "base64url");
  assert.equal(salBinaria.length, 16);
  assert.equal(hashBinario.length, 64);
  const parametros = { N: Number(N), r: Number(r), p: Number(p), maxmem: 64 * 1024 * 1024 };
  assert.deepEqual(scryptSync(contrasena, salBinaria, hashBinario.length, parametros), hashBinario);
  assert.notDeepEqual(scryptSync(contrasena.trim(), salBinaria, hashBinario.length, parametros), hashBinario);
  assert.ok(!resultado.includes(contrasena));
});

test("U36 genera sales y hashes distintos para contraseñas iguales", async () => {
  const [primero, segundo] = await Promise.all([
    crearHashContrasena(registroValido.contrasena),
    crearHashContrasena(registroValido.contrasena),
  ]);
  assert.notEqual(primero.split("$")[5], segundo.split("$")[5]);
  assert.notEqual(primero.split("$")[6], segundo.split("$")[6]);
});

test("U37 rechaza un correo con una sola etiqueta de dominio", () => {
  const resultado = validarRegistro({ ...registroValido, correo: "ana@localhost" });
  assert.ok(resultado.errores.correo);
});

test("U38 aplica el límite de 254 caracteres del correo", () => {
  const base = `${"a".repeat(64)}@${"b".repeat(63)}.${"c".repeat(63)}.${"d".repeat(61)}`;
  assert.equal(base.length, 254);
  assert.equal(validarRegistro({ ...registroValido, correo: base }).errores.correo, undefined);
  assert.ok(validarRegistro({ ...registroValido, correo: base + "d" }).errores.correo);
});
