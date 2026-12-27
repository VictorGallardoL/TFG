import { expect, test } from "@playwright/test";
import { iniciarEliminacionUsuario } from "./fixture-eliminacion-usuario.mjs";

let entorno;

async function iniciarSesion(page) {
  await page.goto(entorno.url + "/login", { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("button", { name: "Iniciar sesión", exact: true })).toBeVisible();
  await page.getByLabel("Correo electrónico", { exact: true }).fill(entorno.admin.correo);
  await page.getByLabel("Contraseña", { exact: true }).fill(entorno.contrasena);
  const [respuesta] = await Promise.all([
    page.waitForResponse((response) => response.request().method() === "POST"
      && new URL(response.url()).pathname === "/api/v1/auth/login"),
    page.getByRole("button", { name: "Iniciar sesión", exact: true }).click(),
  ]);
  expect(respuesta.status()).toBe(200);
  await expect(page.getByRole("heading", { name: "Panel principal", exact: true })).toBeVisible();
}

async function abrirDetalle(page, usuario) {
  await page.goto(entorno.url + "/app/usuarios/" + usuario.id, { waitUntil: "domcontentloaded" });
  await expect(page.getByText(usuario.nombre, { exact: true })).toBeVisible();
}

test.beforeEach(async ({ page }) => {
  entorno = await iniciarEliminacionUsuario();
  await iniciarSesion(page);
});

test.afterEach(async () => {
  await entorno?.cerrar();
  entorno = undefined;
});

test("HU21-11 diálogo accesible permite cancelar sin DELETE y confirmar una eliminación", async ({ page }) => {
  let solicitudesDelete = 0;
  page.on("request", (request) => {
    if (request.method() === "DELETE" && new URL(request.url()).pathname.startsWith("/api/v1/usuarios/")) {
      solicitudesDelete += 1;
    }
  });
  await abrirDetalle(page, entorno.sinPartidos);
  const botonAbrir = page.getByRole("button", { name: "Eliminar usuario", exact: true });
  await botonAbrir.click();
  const dialogo = page.getByRole("alertdialog", { name: "¿Eliminar usuario?" });
  await expect(dialogo).toBeVisible();
  await expect(dialogo).toContainText(entorno.sinPartidos.nombre);
  await expect(dialogo).toContainText(entorno.sinPartidos.correo);
  const cancelar = dialogo.getByRole("button", { name: "Cancelar", exact: true });
  await expect(cancelar).toBeFocused();
  await cancelar.click();
  await expect(dialogo).toHaveCount(0);
  expect(solicitudesDelete).toBe(0);

  await botonAbrir.click();
  const confirmar = page.getByRole("alertdialog", { name: "¿Eliminar usuario?" })
    .getByRole("button", { name: "Eliminar usuario", exact: true });
  const respuestaDelete = page.waitForResponse((response) => response.request().method() === "DELETE"
    && new URL(response.url()).pathname === "/api/v1/usuarios/" + entorno.sinPartidos.id);
  await confirmar.click();
  const respuesta = await respuestaDelete;
  expect(respuesta.status()).toBe(204);
  expect(respuesta.headers()["cache-control"]).toBe("no-store");
  await expect(page).toHaveURL(entorno.url + "/app/usuarios");
  await expect(page.getByRole("table", { name: "Gestión de usuarios" })
    .getByText(entorno.sinPartidos.nombre, { exact: true })).toHaveCount(0);
  expect(solicitudesDelete).toBe(1);
});

test("HU21-07 interfaz anuncia el conflicto por partidos asociados", async ({ page }) => {
  await abrirDetalle(page, entorno.conPartidos);
  await page.getByRole("button", { name: "Eliminar usuario", exact: true }).click();
  const dialogo = page.getByRole("alertdialog", { name: "¿Eliminar usuario?" });
  const respuestaDelete = page.waitForResponse((response) => response.request().method() === "DELETE"
    && new URL(response.url()).pathname === "/api/v1/usuarios/" + entorno.conPartidos.id);
  await dialogo.getByRole("button", { name: "Eliminar usuario", exact: true }).click();
  const respuesta = await respuestaDelete;
  expect(respuesta.status()).toBe(409);
  expect(respuesta.headers()["cache-control"]).toBe("no-store");
  await expect(page.getByRole("region", { name: "Detalle de usuario" }).getByRole("alert"))
    .toContainText("tiene partidos asociados");
  await expect(page.getByText(entorno.conPartidos.nombre, { exact: true })).toBeVisible();
});

test("HU21-12 doble activación emite un DELETE y la carga obsoleta no reemplaza otro detalle", async ({ page }) => {
  await abrirDetalle(page, entorno.sinPartidos);
  let solicitudesDelete = 0;
  let liberarDelete;
  let deleteRetenido;
  let deleteHandlerIniciado = false;
  let finalizarDelete;
  const deleteLista = new Promise((resolver) => { deleteRetenido = resolver; });
  const liberarDeletePromise = new Promise((resolver) => { liberarDelete = resolver; });
  const deleteFinalizado = new Promise((resolver) => { finalizarDelete = resolver; });
  const rutaDelete = entorno.url + "/api/v1/usuarios/" + entorno.sinPartidos.id;
  const retenerDelete = async (route) => {
    deleteHandlerIniciado = true;
    solicitudesDelete += 1;
    try {
      const respuesta = await route.fetch();
      deleteRetenido(respuesta);
      await liberarDeletePromise;
      await route.fulfill({ response: respuesta });
    } finally {
      finalizarDelete();
    }
  };
  await page.route(rutaDelete, (route) => route.request().method() === "DELETE"
    ? retenerDelete(route)
    : route.continue());
  try {
    await page.getByRole("button", { name: "Eliminar usuario", exact: true }).click();
    const dialogo = page.getByRole("alertdialog", { name: "¿Eliminar usuario?" });
    const confirmar = dialogo.getByRole("button", { name: /Eliminar usuario|Eliminando/ });
    await confirmar.click();
    const respuestaRetenida = await deleteLista;
    expect(respuestaRetenida.status()).toBe(204);
    await expect(confirmar).toBeDisabled({ timeout: 1000 });
    await confirmar.evaluate((boton) => boton.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    expect(solicitudesDelete).toBe(1);
    liberarDelete();
    await deleteFinalizado;
    await expect(page).toHaveURL(entorno.url + "/app/usuarios");
  } finally {
    liberarDelete();
    if (deleteHandlerIniciado) await deleteFinalizado;
    await page.unroute(rutaDelete);
  }

  let liberarDetalle;
  let detalleRetenido;
  let finalizarEntrega;
  const detalleLista = new Promise((resolver) => { detalleRetenido = resolver; });
  const liberarDetallePromise = new Promise((resolver) => { liberarDetalle = resolver; });
  const entregaCompleta = new Promise((resolver) => { finalizarEntrega = resolver; });
  const rutaDetalleRetenido = entorno.url + "/api/v1/usuarios/" + entorno.conPartidos.id;
  const retenerDetalle = async (route) => {
    const respuesta = await route.fetch();
    detalleRetenido(respuesta);
    await liberarDetallePromise;
    try { await route.fulfill({ response: respuesta }); } catch { /* La navegación puede abortar la respuesta retenida. */ }
    finalizarEntrega();
  };
  await page.route(rutaDetalleRetenido, (route) => route.request().method() === "GET"
    ? retenerDetalle(route)
    : route.continue());
  try {
    await page.getByRole("table", { name: "Gestión de usuarios" })
      .getByRole("link", { name: entorno.conPartidos.nombre, exact: true }).click();
    const respuestaRetenida = await detalleLista;
    expect(respuestaRetenida.status()).toBe(200);
    await page.getByRole("link", { name: "Volver al listado de usuarios", exact: true }).click();
    await page.getByRole("table", { name: "Gestión de usuarios" })
      .getByRole("link", { name: entorno.otra.nombre, exact: true }).click();
    await expect(page).toHaveURL(entorno.url + "/app/usuarios/" + entorno.otra.id);
    await expect(page.getByText(entorno.otra.nombre, { exact: true })).toBeVisible();
    liberarDetalle();
    await entregaCompleta;
    await expect(page.getByText(entorno.conPartidos.nombre, { exact: true })).toHaveCount(0);
    await expect(page.getByText(entorno.otra.correo, { exact: true })).toBeVisible();
  } finally {
    liberarDetalle();
    await page.unroute(rutaDetalleRetenido);
  }
});
