import { expect, test } from "@playwright/test";
import { iniciarCreacionUsuario } from "./fixture-creacion-usuario.mjs";

let entorno;
const rutaAlta = "/app/usuarios/nuevo";
const rutaApi = "/api/v1/usuarios";

function formulario(page) {
  return page.getByRole("region", { name: "Crear usuario", exact: true });
}

function esPostAlta(request) {
  return request.method() === "POST" && new URL(request.url()).pathname === rutaApi;
}

async function iniciarSesion(page, cuenta = entorno.admin) {
  await page.goto(entorno.url + "/login", { waitUntil: "domcontentloaded" });
  await expect(page.locator("form[aria-busy='false']")).toBeVisible();
  await page.getByLabel("Correo electrónico", { exact: true }).fill(cuenta.correo);
  await page.getByLabel("Contraseña", { exact: true }).fill(entorno.contrasena);
  const [respuesta] = await Promise.all([
    page.waitForResponse((response) => response.request().method() === "POST"
      && new URL(response.url()).pathname === "/api/v1/auth/login"),
    page.getByRole("button", { name: "Iniciar sesión", exact: true }).click(),
  ]);
  expect(respuesta.status()).toBe(200);
  await expect(page.getByRole("heading", { name: "Panel principal", exact: true })).toBeVisible();
}

async function abrirAlta(page) {
  await page.goto(entorno.url + rutaAlta, { waitUntil: "domcontentloaded" });
  await expect(formulario(page).getByRole("heading", { name: "Crear usuario", exact: true })).toBeVisible();
  await expect(formulario(page).getByRole("button", { name: "Crear usuario", exact: true })).toBeEnabled();
}

async function rellenar(page, nombre, correo, confirmacion = entorno.contrasena) {
  const region = formulario(page);
  await region.getByLabel("Nombre", { exact: true }).fill(nombre);
  await region.getByLabel("Correo electrónico", { exact: true }).fill(correo);
  await region.getByLabel("Contraseña", { exact: true }).fill(entorno.contrasena);
  await region.getByLabel("Confirma la contraseña", { exact: true }).fill(confirmacion);
}

test.beforeEach(async ({}, testInfo) => {
  const id = /^P\d{2}/.exec(testInfo.title)?.[0];
  entorno = await iniciarCreacionUsuario(id);
});

test.afterEach(async ({}, testInfo) => {
  await entorno?.cerrar({ estado: testInfo.status, esperado: testInfo.expectedStatus });
  entorno = undefined;
});

test("P09 acceso ADMIN, protección inicial, ruta directa y vista móvil", async ({ page, browser }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await iniciarSesion(page);
  const barrera = entorno.retenerCsrf();
  await page.goto(entorno.url + "/app/usuarios", { waitUntil: "domcontentloaded" });
  await page.getByRole("link", { name: "Crear usuario", exact: true }).click();
  await expect(page).toHaveURL(entorno.url + rutaAlta);
  const region = formulario(page);
  await expect(region.getByRole("heading", { name: "Crear usuario", exact: true })).toBeVisible();
  await expect.poll(() => barrera.entradas).toBeGreaterThan(0);
  await expect(region.getByText("Preparando el formulario seguro…", { exact: true })).toBeVisible();
  await expect(region.getByRole("button", { name: "Crear usuario", exact: true })).toBeDisabled();
  expect(entorno.metricas.postAltas).toBe(0);
  barrera.liberar();
  await expect(region.getByRole("button", { name: "Crear usuario", exact: true })).toBeEnabled();
  await expect(region.getByRole("combobox")).toHaveCount(0);
  await expect(region.locator("[name='rol']")).toHaveCount(0);
  await expect(region.getByText("Completa los datos de la nueva cuenta. Se asignará el rol USER.", { exact: true })).toBeVisible();
  await region.getByLabel("Nombre", { exact: true }).focus();
  await expect(region.getByLabel("Nombre", { exact: true })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(region.getByLabel("Correo electrónico", { exact: true })).toBeFocused();
  await abrirAlta(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(formulario(page).getByLabel("Nombre", { exact: true })).toBeVisible();
  await expect(formulario(page).getByLabel("Correo electrónico", { exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

  const contextoUsuario = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: "block" });
  try {
    const paginaUsuario = await contextoUsuario.newPage();
    await iniciarSesion(paginaUsuario, entorno.usuario);
    await paginaUsuario.goto(entorno.url + rutaAlta);
    await expect(paginaUsuario).toHaveURL(entorno.url + "/app");
    await expect(paginaUsuario.getByRole("heading", { name: "Crear usuario", exact: true })).toHaveCount(0);
    await expect(paginaUsuario.getByRole("link", { name: "Usuarios", exact: true })).toHaveCount(0);
  } finally {
    await contextoUsuario.close();
  }
  expect(entorno.metricas.postAltas).toBe(0);
});

test("P10 campos obligatorios y confirmación distinta sin enviar POST", async ({ page }) => {
  await iniciarSesion(page);
  await abrirAlta(page);
  const region = formulario(page);
  await region.getByRole("button", { name: "Crear usuario", exact: true }).click();
  await expect(region.getByLabel("Nombre", { exact: true })).toBeFocused();
  for (const campo of ["nombre", "correo", "contrasena", "confirmacion"]) {
    const entrada = region.locator(`#crear-usuario-${campo}`);
    await expect(entrada).toHaveAttribute("aria-invalid", "true");
    await expect(entrada).toHaveAttribute("aria-describedby", new RegExp(`crear-usuario-${campo}-error`));
    await expect(region.locator(`#crear-usuario-${campo}-error`)).toBeVisible();
  }
  expect(entorno.metricas.postAltas).toBe(0);
  await rellenar(page, "Cuenta ficticia P10", "p10.hu19@example.test", "ConfirmacionDistinta!2026");
  await region.getByRole("button", { name: "Crear usuario", exact: true }).click();
  await expect(region.getByLabel("Confirma la contraseña", { exact: true })).toBeFocused();
  await expect(region.locator("#crear-usuario-confirmacion-error")).toHaveText("Las contraseñas no coinciden.");
  await expect(region.getByLabel("Confirma la contraseña", { exact: true })).toHaveAttribute("aria-invalid", "true");
  expect(entorno.metricas.postAltas).toBe(0);
});

test("P11 duplicado recuperable, doble envío y regreso a listado y detalle", async ({ page }) => {
  await iniciarSesion(page);
  await abrirAlta(page);
  const clavesPayload = [];
  page.on("request", (request) => {
    if (esPostAlta(request)) clavesPayload.push(Object.keys(request.postDataJSON()).sort());
  });
  await rellenar(page, "Cuenta ficticia P11", entorno.existente.correo);
  const [duplicado] = await Promise.all([
    page.waitForResponse((response) => esPostAlta(response.request())),
    formulario(page).getByRole("button", { name: "Crear usuario", exact: true }).click(),
  ]);
  expect(duplicado.status()).toBe(409);
  expect(duplicado.headers()["cache-control"]).toBe("no-store");
  await expect(formulario(page).locator("#crear-usuario-correo-error")).toBeVisible();
  await expect(formulario(page).getByRole("alert")).toBeFocused();
  expect(entorno.metricas.postAltas).toBe(1);
  expect(await entorno.contarCuenta(entorno.existente.correo)).toBe(1);
  const correo = "p11.hu19@example.test";
  await formulario(page).getByLabel("Correo electrónico", { exact: true }).fill(correo);
  const barrera = entorno.retenerAlta(correo);
  const respuestaCreacion = page.waitForResponse((response) => esPostAlta(response.request()) && response.status() === 201);
  // Se instala manejador inmediatamente para que un fallo anterior a liberar la barrera no deje un rechazo sin atender.
  void respuestaCreacion.catch(() => {});
  await formulario(page).locator("form").evaluate((form) => {
    form.requestSubmit();
    form.requestSubmit();
  });
  await expect.poll(() => barrera.entradas).toBe(1);
  await expect(formulario(page).getByRole("button", { name: "Creando usuario…", exact: true })).toBeDisabled();
  expect(entorno.metricas.postAltas).toBe(2);
  expect(await entorno.contarCuenta(correo)).toBe(1);
  barrera.liberar();
  const creada = await respuestaCreacion;
  expect(creada.headers()["cache-control"]).toBe("no-store");
  await expect(formulario(page).getByRole("heading", { name: "Usuario creado", exact: true })).toBeVisible();
  await expect(formulario(page).locator("input[type='password']")).toHaveCount(0);
  expect(await entorno.buscarCuenta(correo)).toEqual({ nombre: "Cuenta ficticia P11", correo, rol: "USER" });
  expect(clavesPayload).toEqual([
    ["contrasena", "correo", "nombre"], ["contrasena", "correo", "nombre"],
  ]);
  await formulario(page).locator(".panel-tarjeta").getByRole("link", { name: "Volver al listado de usuarios", exact: true }).click();
  await page.getByRole("table", { name: "Gestión de usuarios" })
    .getByRole("link", { name: "Cuenta ficticia P11", exact: true }).click();
  const detalle = page.getByRole("region", { name: "Detalle de usuario", exact: true });
  await expect(detalle.getByRole("heading", { name: "Detalle de usuario", exact: true })).toBeVisible();
  await expect(detalle.getByText(correo, { exact: true })).toBeVisible();
  await expect(detalle.getByText("USER", { exact: true })).toBeVisible();
  expect(entorno.metricas.postAltas).toBe(2);
});

test("P12 timeout real, estado incierto y descarte tras logout y otra sesión", async ({ page }) => {
  await iniciarSesion(page);
  await abrirAlta(page);
  const correo = "p12.hu19@example.test";
  const barrera = entorno.retenerAlta(correo);
  await rellenar(page, "Cuenta ficticia P12", correo);
  await formulario(page).getByRole("button", { name: "Crear usuario", exact: true }).click();
  await expect.poll(() => barrera.entradas).toBe(1);
  expect(await entorno.contarCuenta(correo)).toBe(1);
  await expect(formulario(page).getByRole("alert")).toContainText("No se pudo confirmar la creación.", { timeout: 22000 });
  await expect(formulario(page).getByRole("link", { name: "Consultar listado de usuarios", exact: true })).toBeVisible();
  await expect(formulario(page).getByRole("button", { name: "Crear usuario", exact: true })).toBeDisabled();
  // Solo se compara longitud; un fallo no vuelca el contenido del campo secreto en el informe.
  expect((await formulario(page).getByLabel("Contraseña", { exact: true }).inputValue()).length).toBe(0);
  expect((await formulario(page).getByLabel("Confirma la contraseña", { exact: true }).inputValue()).length).toBe(0);
  expect(entorno.metricas.postAltas).toBe(1);
  const [cierre] = await Promise.all([
    page.waitForResponse((response) => response.request().method() === "POST"
      && new URL(response.url()).pathname === "/api/v1/auth/logout"),
    page.getByRole("button", { name: "Cerrar sesión", exact: true }).click(),
  ]);
  expect(cierre.status()).toBe(204);
  await expect(page).toHaveURL(entorno.url + "/");
  await expect(page.locator(".crear-usuario")).toHaveCount(0);
  await expect(page.getByText(correo, { exact: true })).toHaveCount(0);
  barrera.liberar();
  await entorno.esperarAltasPendientes();
  await iniciarSesion(page, entorno.usuario);
  await expect(page.getByRole("heading", { name: "Usuario creado", exact: true })).toHaveCount(0);
  await expect(page.getByText("Cuenta ficticia P12", { exact: true })).toHaveCount(0);
  await expect(page.getByText(correo, { exact: true })).toHaveCount(0);
  expect(entorno.metricas.postAltas).toBe(1);
  expect(await entorno.contarCuenta(correo)).toBe(1);
});
