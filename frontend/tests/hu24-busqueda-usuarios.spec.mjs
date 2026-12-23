import { expect, test } from "@playwright/test";
import { iniciarConsultaUsuario } from "./fixture-detalle-usuario.mjs";
import { aislarNavegacion } from "./fixture-registro.mjs";

const rutaListado = "/app/usuarios";
const rutaApi = "/api/v1/usuarios";
const rutaLogout = "/api/v1/auth/logout";
const titulo = "Gestión de usuarios";
const mensajeSinCoincidencias = "No se encontraron usuarios que coincidan con la búsqueda.";
let entorno;

test.beforeAll(async () => { entorno = await iniciarConsultaUsuario(); });
test.afterAll(async () => { await entorno?.cerrar(); });

function buscador(page) {
  return page.getByRole("searchbox", { name: "Buscar usuarios por nombre o correo", exact: true });
}

function limpiar(page) {
  return page.getByRole("button", { name: "Limpiar búsqueda", exact: true });
}

function filas(page) {
  return page.getByRole("table", { name: titulo }).locator("tbody").getByRole("link");
}

function contador(page) {
  return page.getByRole("region", { name: titulo }).locator("header").getByRole("status");
}

function cerrarSesion(page) {
  return page.getByRole("button", { name: "Cerrar sesión", exact: true }).click();
}

async function iniciarSesion(page, cuenta) {
  await page.goto(entorno.url + "/login");
  await page.getByLabel("Correo electrónico", { exact: true }).fill(cuenta.correo);
  await page.getByLabel("Contraseña", { exact: true }).fill(entorno.contrasena);
  await page.getByRole("button", { name: "Iniciar sesión", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Panel principal", exact: true })).toBeVisible();
}

function nombresEnOrden() {
  return [entorno.alba.nombre, entorno.admin.nombre, entorno.cambioRol.nombre, entorno.zoe.nombre];
}

async function abrirListado(page) {
  await page.getByRole("link", { name: "Usuarios", exact: true }).click();
  await expect(page).toHaveURL(entorno.url + rutaListado);
  await expect(filas(page)).toHaveText(nombresEnOrden());
}

async function mostrarListadoAdmin(page) {
  await aislarNavegacion(page, entorno.url);
  await iniciarSesion(page, entorno.admin);
  await abrirListado(page);
}

async function esperarDetalle(page, cuenta) {
  await expect(page).toHaveURL(entorno.url + rutaListado + "/" + cuenta.id);
  const detalle = page.getByRole("region", { name: "Detalle de usuario" });
  await expect(detalle.getByText(cuenta.nombre, { exact: true })).toBeVisible();
  await expect(detalle.getByText(cuenta.correo, { exact: true })).toBeVisible();
}

function esLecturaListado(respuesta) {
  return new URL(respuesta.url()).pathname === rutaApi && respuesta.request().method() === "GET";
}

test("HU24-C01 búsqueda parcial por nombre y correo, orden y ausencia de HTTP", async ({ page }) => {
  await mostrarListadoAdmin(page);
  const peticiones = [];
  const registrarPeticion = (peticion) => {
    if (["http:", "https:"].includes(new URL(peticion.url()).protocol)) {
      peticiones.push({ metodo: peticion.method(), ruta: new URL(peticion.url()).pathname });
    }
  };

  page.on("request", registrarPeticion);
  try {
    await buscador(page).pressSequentially("a");
    await expect(filas(page)).toHaveText(nombresEnOrden());
    await buscador(page).pressSequentially("l");
    const nombresPorNombre = [entorno.alba.nombre, entorno.cambioRol.nombre];
    await expect(filas(page)).toHaveText(nombresPorNombre);
    const uiPorNombre = await filas(page).allTextContents();

    await buscador(page).fill("");
    await buscador(page).pressSequentially("entrenamiento");
    await expect(filas(page)).toHaveText([entorno.alba.nombre]);
    console.log("Filas por nombre:", uiPorNombre, "| Filas por correo:", await filas(page).allTextContents(),
      "| Peticiones HTTP durante la búsqueda:", peticiones.length);
    expect(peticiones).toEqual([]);
  } finally {
    page.off("request", registrarPeticion);
  }
});

test("HU24-C02 normaliza mayúsculas, acentos y espacios exteriores", async ({ page }) => {
  await mostrarListadoAdmin(page);
  for (const consulta of ["  ZOÉ  ", "zoe", "ZoÉ"]) {
    await buscador(page).fill(consulta);
    await expect(filas(page)).toHaveText([entorno.zoe.nombre]);
  }
  await buscador(page).fill("  ENTRENAMIENTO  ");
  await expect(filas(page)).toHaveText([entorno.alba.nombre]);
  await buscador(page).fill("   ");
  await expect(filas(page)).toHaveText(nombresEnOrden());
  await expect(contador(page)).toHaveText("4 usuarios registrados");
});

test("HU24-C03 contador, sin coincidencias y listado vacío", async ({ page }) => {
  await mostrarListadoAdmin(page);
  await buscador(page).fill("zoe");
  await expect(contador(page)).toHaveText("Mostrando 1 de 4 usuarios");
  await buscador(page).fill("sin coincidencias");
  await expect(contador(page)).toHaveText("Mostrando 0 de 4 usuarios");
  await expect(page.getByText(mensajeSinCoincidencias, { exact: true })).toBeVisible();
  await expect(page.getByText("No hay usuarios registrados.", { exact: true })).toHaveCount(0);

  await page.route(entorno.url + rutaApi, (route) => route.fulfill({ json: { usuarios: [] } }));
  await page.reload();
  await expect(contador(page)).toHaveText("0 usuarios registrados");
  await expect(page.getByText("No hay usuarios registrados.", { exact: true })).toBeVisible();
  await expect(page.getByText(mensajeSinCoincidencias, { exact: true })).toHaveCount(0);
  await expect(buscador(page)).toHaveCount(0);
});

test("HU24-C04 limpieza con teclado, detalle y uso móvil", async ({ page, browser }) => {
  await mostrarListadoAdmin(page);
  await buscador(page).fill("alba");
  await expect(filas(page)).toHaveText([entorno.alba.nombre]);
  await page.keyboard.press("Tab");
  await expect(limpiar(page)).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(buscador(page)).toBeFocused();
  await expect(buscador(page)).toHaveValue("");
  await expect(contador(page)).toHaveText("4 usuarios registrados");
  await expect(filas(page)).toHaveText(nombresEnOrden());

  await buscador(page).fill("alba");
  await page.keyboard.press("Tab");
  await expect(limpiar(page)).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(filas(page)).toBeFocused();
  await page.keyboard.press("Enter");
  await esperarDetalle(page, entorno.alba);

  const contextoMovil = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 1,
    isMobile: true,
    hasTouch: true,
    reducedMotion: "reduce",
    serviceWorkers: "block",
    storageState: await page.context().storageState(),
  });
  try {
    const movil = await contextoMovil.newPage();
    await aislarNavegacion(movil, entorno.url);
    await movil.goto(entorno.url + rutaListado);
    await expect(filas(movil)).toHaveText(nombresEnOrden());
    await buscador(movil).fill("zoe");
    await expect(buscador(movil)).toBeInViewport();
    await expect(limpiar(movil)).toBeInViewport();
    await expect(filas(movil)).toHaveText([entorno.zoe.nombre]);
    await expect(filas(movil)).toBeInViewport();
    const dimensiones = await movil.evaluate(() => ({
      contenido: document.documentElement.scrollWidth,
      ventana: document.documentElement.clientWidth,
    }));
    expect(dimensiones.ventana).toBe(390);
    expect(dimensiones.contenido).toBeLessThanOrEqual(dimensiones.ventana);
    await limpiar(movil).tap();
    await expect(buscador(movil)).toHaveValue("");
    await expect(filas(movil)).toHaveText(nombresEnOrden());
    await movil.getByRole("table", { name: titulo }).getByRole("link", { name: entorno.zoe.nombre, exact: true }).tap();
    await esperarDetalle(movil, entorno.zoe);
  } finally {
    await contextoMovil.close();
  }
});

test("HU24-C05 aísla el listado al cerrar sesión y cambiar de cuenta", async ({ page }) => {
  await mostrarListadoAdmin(page);
  await buscador(page).fill("zoe");
  await expect(filas(page)).toHaveText([entorno.zoe.nombre]);

  const permitirEntrega = Promise.withResolvers();
  const logoutRecibido = Promise.withResolvers();
  await page.route(entorno.url + rutaLogout, async (route) => {
    try {
      const respuesta = await route.fetch();
      logoutRecibido.resolve(respuesta.status());
      await permitirEntrega.promise;
      await route.fulfill({ response: respuesta });
    } catch (error) {
      logoutRecibido.reject(error);
      throw error;
    }
  }, { times: 1 });

  try {
    await cerrarSesion(page);
    expect(await logoutRecibido.promise).toBe(204);
    await expect(page.getByText("Cierre de sesión en curso.", { exact: true })).toBeAttached();
    await expect(buscador(page)).toHaveCount(0);
    await expect(filas(page)).toHaveCount(0);
    await expect(page.getByText("Mostrando 1 de 4 usuarios", { exact: true })).toHaveCount(0);
  } finally {
    permitirEntrega.resolve();
  }
  await expect(page).toHaveURL(entorno.url + "/");

  await iniciarSesion(page, entorno.cambioRol);
  const lecturaNueva = page.waitForResponse(esLecturaListado);
  await abrirListado(page);
  expect((await lecturaNueva).status()).toBe(200);
  await expect(buscador(page)).toHaveValue("");
  await expect(contador(page)).toHaveText("4 usuarios registrados");

  await cerrarSesion(page);
  await expect(page).toHaveURL(entorno.url + "/");
  await iniciarSesion(page, entorno.alba);
  await page.goto(entorno.url + rutaListado);
  await expect(page).toHaveURL(entorno.url + "/app");
  await expect(page.getByRole("heading", { name: "Panel principal", exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Usuarios", exact: true })).toHaveCount(0);
  await expect(buscador(page)).toHaveCount(0);
  await expect(filas(page)).toHaveCount(0);
});
