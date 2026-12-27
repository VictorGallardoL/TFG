import { expect, test } from "@playwright/test";
import { iniciarModificacionUsuario } from "./fixture-modificacion-usuario.mjs";

let entorno;

async function iniciarSesion(page, cuenta = entorno.admin) {
  await page.goto(entorno.url + "/login", { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("button", { name: "Iniciar sesión", exact: true })).toBeVisible();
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

async function abrirEdicion(page, cuenta = entorno.objetivo) {
  await page.goto(`${entorno.url}/app/usuarios/${cuenta.id}/editar`, { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("heading", { name: "Modificar usuario", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Guardar cambios", exact: true })).toBeEnabled();
}

async function enviarFormulario(page) {
  const solicitud = page.waitForResponse((response) => response.request().method() === "PUT"
    && new URL(response.url()).pathname.startsWith("/api/v1/usuarios/"));
  await page.getByRole("button", { name: "Guardar cambios", exact: true }).click();
  return solicitud;
}

test.beforeEach(async ({}, testInfo) => {
  entorno = await iniciarModificacionUsuario({ produccion: testInfo.title.startsWith("P02") });
});

test.afterEach(async ({}, testInfo) => {
  await entorno?.cerrar({ estado: testInfo.status, esperado: testInfo.expectedStatus });
  entorno = undefined;
});

test("P01 ADMIN edita otra cuenta, valida campos y USER no accede", async ({ page, browser }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await iniciarSesion(page);
  await abrirEdicion(page);
  await page.reload();
  await expect(page.getByLabel("Nombre", { exact: true })).toHaveValue(entorno.objetivo.nombre);
  await expect(page.getByLabel("Correo electrónico", { exact: true })).toHaveValue(entorno.objetivo.correo);
  await expect(page.locator("[name='rol'], input[type='password']")).toHaveCount(0);
  await page.screenshot({ path: `${entorno.salida}/escritorio-edicion.png`, fullPage: true });

  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.screenshot({ path: `${entorno.salida}/movil-edicion.png`, fullPage: true });
  await page.setViewportSize({ width: 1920, height: 1080 });

  let putCount = 0;
  page.on("request", (request) => {
    if (request.method() === "PUT" && new URL(request.url()).pathname.startsWith("/api/v1/usuarios/")) putCount += 1;
  });
  await page.getByLabel("Nombre", { exact: true }).fill("");
  await page.getByLabel("Correo electrónico", { exact: true }).fill("correo-invalido");
  await page.getByRole("button", { name: "Guardar cambios", exact: true }).click();
  await expect(page.getByLabel("Nombre", { exact: true })).toHaveAttribute("aria-invalid", "true");
  await expect(page.getByLabel("Correo electrónico", { exact: true })).toHaveAttribute("aria-invalid", "true");
  expect(putCount).toBe(0);

  await page.getByLabel("Nombre", { exact: true }).fill("Nombre HU-20 actualizado");
  await page.getByLabel("Correo electrónico", { exact: true }).fill(entorno.objetivo.correo);
  const respuesta = await enviarFormulario(page);
  expect(respuesta.status()).toBe(200);
  expect(respuesta.headers()["cache-control"]).toBe("no-store");
  await expect(page).toHaveURL(`${entorno.url}/app/usuarios/${entorno.objetivo.id}`);
  await expect(page.getByText("Nombre HU-20 actualizado", { exact: true })).toBeVisible();
  await expect(page.getByText(entorno.objetivo.correo, { exact: true })).toBeVisible();
  expect(await entorno.buscarCuenta(entorno.objetivo.id)).toEqual({
    nombre: "Nombre HU-20 actualizado", correo: entorno.objetivo.correo, rol: "USER",
  });

  const contextoUsuario = await browser.newContext({ serviceWorkers: "block" });
  try {
    const paginaUsuario = await contextoUsuario.newPage();
    await iniciarSesion(paginaUsuario, entorno.usuario);
    await paginaUsuario.goto(`${entorno.url}/app/usuarios/${entorno.objetivo.id}/editar`);
    await expect(paginaUsuario).toHaveURL(`${entorno.url}/app`);
    await expect(paginaUsuario.getByRole("heading", { name: "Modificar usuario", exact: true })).toHaveCount(0);
  } finally {
    await contextoUsuario.close();
  }
});

test("P02 producción rechaza cambio de correo y permite guardar solo nombre", async ({ page }) => {
  await iniciarSesion(page);
  await abrirEdicion(page);
  await page.getByLabel("Nombre", { exact: true }).fill("Nombre producción HU-20");
  await page.getByLabel("Correo electrónico", { exact: true }).fill("nuevo.hu20@example.test");
  const respuestaCorreo = await enviarFormulario(page);
  expect(respuestaCorreo.status()).toBe(503);
  expect(respuestaCorreo.headers()["cache-control"]).toBe("no-store");
  const avisoCorreo = page.getByRole("alert").filter({ hasText: "No se puede cambiar el correo en producción" });
  await expect(avisoCorreo).toContainText("No se puede cambiar el correo en producción");
  await page.screenshot({ path: `${entorno.salida}/produccion-correo-no-disponible.png`, fullPage: true });
  expect(await entorno.buscarCuenta(entorno.objetivo.id)).toEqual({
    nombre: entorno.objetivo.nombre, correo: entorno.objetivo.correo, rol: "USER",
  });

  await page.getByLabel("Correo electrónico", { exact: true }).fill(entorno.objetivo.correo);
  const respuestaNombre = await enviarFormulario(page);
  expect(respuestaNombre.status()).toBe(200);
  expect(respuestaNombre.headers()["cache-control"]).toBe("no-store");
  await expect(page).toHaveURL(`${entorno.url}/app/usuarios/${entorno.objetivo.id}`);
  await expect(page.getByText("Nombre producción HU-20", { exact: true })).toBeVisible();
  expect(await entorno.buscarCuenta(entorno.objetivo.id)).toEqual({
    nombre: "Nombre producción HU-20", correo: entorno.objetivo.correo, rol: "USER",
  });
});

test("P03 descarta cargas y escrituras obsoletas al navegar y cerrar sesión", async ({ page }) => {
  await iniciarSesion(page);
  let liberarCarga;
  let cargaRetenida;
  let primeraCarga = true;
  const cargaLista = new Promise((resolver) => { cargaRetenida = resolver; });
  const liberarCargaPromise = new Promise((resolver) => { liberarCarga = resolver; });
  const rutaCuentaAnterior = `${entorno.url}/api/v1/usuarios/${entorno.objetivo.id}`;
  const retenerCarga = async (route) => {
    if (!primeraCarga) { await route.continue(); return; }
    primeraCarga = false;
    const respuesta = await route.fetch();
    cargaRetenida();
    await liberarCargaPromise;
    try { await route.fulfill({ response: respuesta }); } catch { /* La navegación puede haber cancelado la petición. */ }
  };
  await page.route(rutaCuentaAnterior, retenerCarga);
  try {
    await page.goto(`${entorno.url}/app/usuarios/${entorno.objetivo.id}/editar`);
    await cargaLista;
    await page.getByRole("link", { name: "Volver al detalle de usuario", exact: true }).click();
    await expect(page).toHaveURL(`${entorno.url}/app/usuarios/${entorno.objetivo.id}`);
    await page.getByRole("link", { name: "Volver al listado de usuarios", exact: true }).click();
    await expect(page.getByRole("table", { name: "Gestión de usuarios" })).toBeVisible();
    await page.getByRole("table", { name: "Gestión de usuarios" })
      .getByRole("link", { name: entorno.otro.nombre, exact: true }).click();
    await page.getByRole("link", { name: "Modificar usuario", exact: true }).click();
    await expect(page.getByLabel("Nombre", { exact: true })).toHaveValue(entorno.otro.nombre);
    liberarCarga();
    await expect(page.getByLabel("Nombre", { exact: true })).toHaveValue(entorno.otro.nombre);
    await expect(page.getByLabel("Correo electrónico", { exact: true })).toHaveValue(entorno.otro.correo);
  } finally {
    liberarCarga();
    await page.unroute(rutaCuentaAnterior, retenerCarga);
  }

  let liberarGuardado;
  let guardadoRetenido;
  const guardadoLista = new Promise((resolver) => { guardadoRetenido = resolver; });
  const liberarGuardadoPromise = new Promise((resolver) => { liberarGuardado = resolver; });
  const rutaGuardar = `${entorno.url}/api/v1/usuarios/${entorno.otro.id}`;
  const retenerGuardado = async (route) => {
    const respuesta = await route.fetch();
    guardadoRetenido();
    await liberarGuardadoPromise;
    try { await route.fulfill({ response: respuesta }); } catch { /* Logout puede cancelar la espera del navegador. */ }
  };
  await page.route(rutaGuardar, retenerGuardado);
  try {
    await page.getByLabel("Nombre", { exact: true }).fill("Respuesta guardada tras logout");
    await page.getByLabel("Correo electrónico", { exact: true }).fill(entorno.otro.correo);
    const respuestaGuardado = enviarFormulario(page);
    await guardadoLista;
    const cierre = page.waitForResponse((respuesta) => respuesta.request().method() === "POST"
      && new URL(respuesta.url()).pathname === "/api/v1/auth/logout");
    await page.getByRole("button", { name: "Cerrar sesión", exact: true }).click();
    expect((await cierre).status()).toBe(204);
    await expect(page).toHaveURL(entorno.url + "/");
    liberarGuardado();
    await respuestaGuardado.catch(() => {});
    await expect(page.getByText("Respuesta guardada tras logout", { exact: true })).toHaveCount(0);
    await expect(page.getByText(entorno.otro.correo, { exact: true })).toHaveCount(0);
    expect(await entorno.buscarCuenta(entorno.otro.id)).toEqual({
      nombre: "Respuesta guardada tras logout", correo: entorno.otro.correo, rol: "USER",
    });
  } finally {
    liberarGuardado();
    await page.unroute(rutaGuardar, retenerGuardado);
  }
});
