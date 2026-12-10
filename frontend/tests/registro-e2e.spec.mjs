import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import {
  aislarNavegacion, claveFicticia, camposRegistro, esPeticionRegistro,
  iniciarStackReal, rellenarRegistro,
} from "./fixture-registro.mjs";

let app;

test.beforeAll(async () => { app = await iniciarStackReal(); });
test.afterAll(async () => { await app?.cerrar(); });
test.beforeEach(async ({ page }) => { await aislarNavegacion(page, app.url); });

function correoFicticio() {
  return "alta-" + randomUUID() + "@example.test";
}

async function irAlRegistro(page) {
  await page.goto(app.url + "/registro");
  await expect(page.getByRole("heading", { name: "Crear cuenta" })).toBeVisible();
}

async function enviarYComprobar(page, codigo) {
  const respuesta = page.waitForResponse((response) => esPeticionRegistro(response.request()));
  await camposRegistro(page).enviar.click();
  expect((await respuesta).status()).toBe(codigo);
}

async function comprobarAlta(page, correo, nombre, clave) {
  await expect(page.getByRole("status").filter({ hasText: "Tu cuenta se ha creado correctamente." })).toBeVisible();
  const usuario = await app.buscarUsuario(correo);
  expect(usuario).toMatchObject({ nombre, correo, rol: "USER" });
  expect(usuario._id.toHexString()).toMatch(/^[a-f0-9]{24}$/);
  expect(usuario.hashContrasena).toMatch(/^scrypt\$1\$/);
  expect(Object.keys(usuario).sort()).toEqual(["_id", "correo", "hashContrasena", "nombre", "rol", "versionCredenciales"]);
  expect(usuario.versionCredenciales).toBe(0);
  expect(usuario.hashContrasena).not.toContain(clave);
  await expect(camposRegistro(page).clave).toHaveCount(0);
  await expect(camposRegistro(page).confirmacion).toHaveCount(0);
}

test("E2E01 Inicio → formulario → API 201 → persistencia real en MongoDB", async ({ page }) => {
  const correo = correoFicticio();
  const clave = " ÁpiceBalonmano1! ";
  await page.goto(app.url);
  await page.getByRole("navigation", { name: "Navegación principal" })
    .getByRole("link", { name: "Crear cuenta" }).click();
  await expect(page).toHaveURL(app.url + "/registro");
  await rellenarRegistro(page, {
    nombre: "  Equipo ficticio  ", correo: correo.toUpperCase(), clave,
  });
  await enviarYComprobar(page, 201);
  await comprobarAlta(page, correo, "Equipo ficticio", clave);
  await page.getByRole("link", { name: "Volver al inicio" }).click();
  await expect(page).toHaveURL(app.url + "/");
});

test("E2E02 formulario incorrecto y contraseñas distintas no persisten usuarios", async ({ page }) => {
  const correo = correoFicticio();
  const peticiones = [];
  page.on("request", (request) => {
    if (esPeticionRegistro(request)) peticiones.push(request);
  });
  await irAlRegistro(page);
  const campos = await rellenarRegistro(page, { nombre: "   ", correo });
  await campos.enviar.click();
  await expect(campos.nombre).toHaveAccessibleDescription(/Introduce tu nombre/);
  expect(await app.buscarUsuario(correo)).toBeNull();
  await campos.nombre.fill("Cuenta ficticia");
  await campos.confirmacion.fill("DistintaPrueba1!");
  await campos.enviar.click();
  await expect(campos.confirmacion).toHaveAccessibleDescription(/no coinciden/);
  expect(await app.buscarUsuario(correo)).toBeNull();
  expect(peticiones).toHaveLength(0);
});

test("E2E03 MongoDB rechaza duplicado real y otra dirección permite recuperar", async ({ page }) => {
  const correo = correoFicticio();
  await irAlRegistro(page);
  await rellenarRegistro(page, { nombre: "Original ficticia", correo });
  await enviarYComprobar(page, 201);
  const original = await app.buscarUsuario(correo);
  expect(original).toMatchObject({ correo, nombre: "Original ficticia" });

  await irAlRegistro(page);
  const campos = await rellenarRegistro(page, { correo: correo.toUpperCase() });
  await enviarYComprobar(page, 409);
  await expect(campos.correo).toHaveAccessibleDescription(/No pudimos registrar ese correo/);
  await expect(campos.clave).toHaveValue(claveFicticia);
  expect((await app.buscarUsuario(correo))._id.equals(original._id)).toBe(true);

  const alternativo = correoFicticio();
  await campos.correo.fill(alternativo);
  await expect(campos.correo).toHaveAttribute("aria-invalid", "false");
  await enviarYComprobar(page, 201);
  await comprobarAlta(page, alternativo, "Cuenta ficticia", claveFicticia);
});

test("E2E04 backend local cerrado y recuperación al volver a escuchar", async ({ page }) => {
  const correo = correoFicticio();
  await irAlRegistro(page);
  const campos = await rellenarRegistro(page, { correo });
  await app.suspenderApi();
  try {
    const respuesta = page.waitForResponse((response) => esPeticionRegistro(response.request()));
    await campos.enviar.click();
    expect((await respuesta).status()).toBeGreaterThanOrEqual(500);
    await expect(page.getByRole("alert")).toContainText(/no está disponible/);
    await expect(campos.nombre).toHaveValue("Cuenta ficticia");
    await expect(campos.correo).toHaveValue(correo);
    await expect(campos.clave).toHaveValue(claveFicticia);
    await expect(campos.confirmacion).toHaveValue(claveFicticia);
    expect(await app.buscarUsuario(correo)).toBeNull();
  } finally {
    await app.reanudarApi();
  }
  await enviarYComprobar(page, 201);
  await comprobarAlta(page, correo, "Cuenta ficticia", claveFicticia);
});

test("E2E05 alta real desde menú responsive de 360 × 640", async ({ page }) => {
  const correo = correoFicticio();
  await page.setViewportSize({ width: 360, height: 640 });
  await page.goto(app.url);
  const abrirMenu = page.getByRole("button", { name: "Abrir menú" });
  await expect(abrirMenu).toBeVisible();
  await abrirMenu.click();
  await page.getByRole("link", { name: "Crear cuenta" }).click();
  await expect(page).toHaveURL(app.url + "/registro");
  await expect.poll(() => page.evaluate(() =>
    document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await rellenarRegistro(page, { correo });
  await enviarYComprobar(page, 201);
  await comprobarAlta(page, correo, "Cuenta ficticia", claveFicticia);
});
