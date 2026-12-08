import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { iniciarStackReal, rutaRegistro, claveFicticia } from "./fixture-registro.mjs";

const app = await iniciarStackReal();
try {
  const pagina = await fetch(app.url + "/registro", { signal: AbortSignal.timeout(8_000) });
  assert.equal(pagina.status, 200);
  assert.match(pagina.headers.get("content-type"), /text\/html/);
  await pagina.text();

  const correo = "smoke-" + randomUUID() + "@example.test";
  const enviar = () => fetch(app.url + rutaRegistro, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ nombre: "  Control ficticio  ", correo: correo.toUpperCase(), contrasena: claveFicticia }),
    signal: AbortSignal.timeout(8_000),
  });
  const alta = await enviar();
  assert.equal(alta.status, 201);
  assert.deepEqual(Object.keys(await alta.json()), ["mensaje"]);
  const usuario = await app.buscarUsuario(correo);
  assert.match(usuario._id.toHexString(), /^[a-f0-9]{24}$/);
  assert.equal(usuario.rol, "USER");
  assert.equal(usuario.nombre, "Control ficticio");
  assert.match(usuario.hashContrasena, /^scrypt\$1\$/);
  assert.ok(!usuario.hashContrasena.includes(claveFicticia));

  await app.suspenderApi();
  try {
    const fallida = await enviar();
    assert.ok(fallida.status >= 500);
    await fallida.text();
  } finally {
    await app.reanudarApi();
  }
  const duplicado = await enviar();
  assert.equal(duplicado.status, 409);
  assert.deepEqual(Object.keys(await duplicado.json()), ["mensaje"]);
  console.log("SMK01 verificado: HTML de Vite, API real 201, MongoDB, caída HTTP y recuperación con 409.");
} finally {
  await app.cerrar();
}
