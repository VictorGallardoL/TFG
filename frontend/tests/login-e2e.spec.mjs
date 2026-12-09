import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { iniciarStackLogin } from "./fixture-login.mjs";
import { aislarNavegacion, rellenarRegistro } from "./fixture-registro.mjs";

const rutaSesion = "/api/v1/auth/sesion";
const rutaLogin = "/api/v1/auth/login";
const clave = " Balonmano-Prueba1 ";
let app;

test.beforeAll(async () => { app = await iniciarStackLogin(); });
test.afterAll(async () => { await app?.cerrar(); });
test.beforeEach(async ({ page }) => { await aislarNavegacion(page, app.url); });

async function registrarCuentaFicticia(page) {
  const correo = "cuenta-" + randomUUID() + "@example.test";
  await page.goto(app.url + "/registro");
  const { enviar } = await rellenarRegistro(page, { correo, clave });
  const registro = page.waitForResponse((response) =>
    new URL(response.url()).pathname === "/api/v1/auth/registro");
  await enviar.click();
  expect((await registro).status()).toBe(201);
  await expect(page.getByText("Tu cuenta se ha creado correctamente.")).toBeVisible();
  return correo;
}

async function iniciarSesion(page, correo) {
  await page.goto(app.url + "/login");
  await page.getByLabel("Correo electrónico", { exact: true }).fill(correo.toUpperCase());
  await page.getByLabel("Contraseña", { exact: true }).fill(clave);
  const login = page.waitForResponse((response) => new URL(response.url()).pathname === rutaLogin);
  await page.getByRole("button", { name: "Iniciar sesión", exact: true }).click();
  const respuesta = await login;
  expect(respuesta.status()).toBe(200);
  expect(respuesta.headers()["cache-control"]).toBe("no-store");
  // Verify the server's wire header. Playwright WebKit reports SameSite=None in cookie
  // metadata despite receiving Lax; effective cross-site rejection is separately covered
  // by .agent-evidence/samesite-repro/app-guard-* and WebKit is not used to assert enforcement.
  const atributosCookie = ((await respuesta.headerValue("set-cookie")) ?? "")
    .split(";")
    .slice(1)
    .map((atributo) => atributo.trim().toLowerCase());
  expect(atributosCookie).toContain("samesite=lax");
  const cuerpo = await respuesta.json();
  expect(cuerpo).toEqual({ usuario: { id: expect.any(String), rol: "USER" } });
  await expect(page).toHaveURL(app.url + "/app");
  await expect(page.getByRole("heading", { name: "Panel principal" })).toBeVisible();
  return cuerpo;
}

test("LE2E01 alta real, cookie, recarga, /login con sesión y Web Storage vacío", async ({ page, context }) => {
  const correo = await registrarCuentaFicticia(page);
  const identidad = await iniciarSesion(page, correo);
  const cookies = await context.cookies(app.url);
  expect(cookies.map(({ name, httpOnly, secure }) => ({ name, httpOnly, secure }))).toContainEqual({
    name: "bmvision_sesion",
    httpOnly: true,
    secure: false,
  });
  const accesible = await page.evaluate(() => ({
    cookies: document.cookie,
    local: Object.keys(localStorage),
    sesion: Object.keys(sessionStorage),
  }));
  expect(accesible).toEqual({ cookies: "", local: [], sesion: [] });
  const sesion = page.waitForResponse((response) => new URL(response.url()).pathname === rutaSesion);
  await page.reload();
  const respuesta = await sesion;
  expect(respuesta.status()).toBe(200);
  expect(respuesta.headers()["cache-control"]).toBe("no-store");
  expect(await respuesta.json()).toEqual(identidad);
  await expect(page.getByRole("heading", { name: "Panel principal" })).toBeVisible();
  await page.goto(app.url + "/login");
  await expect(page).toHaveURL(app.url + "/app");
  await expect(page.getByRole("heading", { name: "Panel principal" })).toBeVisible();
});

test("LE2E02 las rutas privadas exigen sesión vigente y rechazan una sesión caducada", async ({ page }) => {
  for (const ruta of ["/app", "/app/partidos", "/app/perfil"]) {
    const sesion = page.waitForResponse((response) => new URL(response.url()).pathname === rutaSesion);
    await page.goto(app.url + ruta);
    expect((await sesion).status()).toBe(401);
    await expect(page).toHaveURL(app.url + "/login");
    await expect(page.getByRole("heading", { name: "Iniciar sesión", exact: true })).toBeVisible();
  }
  const correo = await registrarCuentaFicticia(page);
  await iniciarSesion(page, correo);
  expect(await app.caducarSesiones(correo)).toBe(1);
  const caducada = page.waitForResponse((response) => new URL(response.url()).pathname === rutaSesion);
  await page.reload();
  const respuesta = await caducada;
  expect(respuesta.status()).toBe(401);
  expect(respuesta.headers()["cache-control"]).toBe("no-store");
  await expect(page).toHaveURL(app.url + "/login");
  await expect(page.getByRole("heading", { name: "Panel principal" })).toHaveCount(0);
});
