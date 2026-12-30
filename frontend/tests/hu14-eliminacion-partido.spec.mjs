import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { iniciarFrontendAislado } from "./fixture-registro.mjs";
import { iniciarStackHu14 } from "./fixture-hu14-eliminacion.mjs";

const idA = "65f000000000000000000014";
const rutaPartidos = "/api/v1/partidos";
const passwordFicticia = "DemoHu14!2026Handball";
let frontend;

test.use({
  locale: "es-ES",
  timezoneId: "Europe/Madrid",
  viewport: { width: 1920, height: 1080 },
  serviceWorkers: "block",
});

function estadoInicial() {
  return {
    cuenta: "cuenta-hu14-a",
    partido: {
      id: idA,
      equipoLocal: "Club Aurora",
      equipoVisitante: "BM Litoral",
      fecha: "2026-03-10",
      ubicacion: "Pabellón Central",
      marcador: { local: 27, visitante: 24 },
    },
    detalles: [],
    eliminaciones: [],
    estadisticasConsultas: [],
    csrf: "T".repeat(43),
    detallePosteriorAlBorrado: "404",
    estadisticasHandler: null,
    eliminarHandler: null,
    csrfHandler: null,
    cierreHandler: null,
  };
}

function respuestaJson(route, status, cuerpo, headers = {}) {
  return route.fulfill({
    status,
    contentType: "application/json",
    headers: { "Cache-Control": "no-store", ...headers },
    body: JSON.stringify(cuerpo),
  });
}

async function interceptarApi(page, state) {
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const method = request.method();

    if (url.pathname === "/api/v1/auth/sesion" && method === "GET") {
      return respuestaJson(route, 200, { usuario: { id: state.cuenta, rol: "USER" } });
    }
    if (url.pathname === "/api/v1/auth/csrf" && method === "GET") {
      return state.csrfHandler ? state.csrfHandler(route, state) : respuestaJson(route, 200, { token: state.csrf });
    }
    if (url.pathname === "/api/v1/auth/logout" && method === "POST") {
      return state.cierreHandler ? state.cierreHandler(route, state) : route.fulfill({ status: 204, body: "" });
    }
    if (url.pathname === rutaPartidos && method === "GET") {
      const partidos = state.partido ? [state.partido] : [];
      return respuestaJson(route, 200, { partidos });
    }
    const estadisticasMatch = new RegExp(`^${rutaPartidos}/([a-f\\d]{24})/analisis-visualizacion$`, "i").exec(url.pathname);
    if (estadisticasMatch && method === "GET") {
      const id = estadisticasMatch[1];
      state.estadisticasConsultas.push(id);
      if (state.estadisticasHandler) return state.estadisticasHandler(route, state, id);
      if (!state.partido || id.toLowerCase() !== state.partido.id.toLowerCase()) {
        return respuestaJson(route, 404, { mensaje: "No se encontró el partido solicitado." });
      }
      return respuestaJson(route, 200, {
        partidoId: id,
        equipoLocal: state.partido.equipoLocal,
        equipoVisitante: state.partido.equipoVisitante,
        estado: "sin_resultados",
        estadisticas: null,
        localizaciones: { estado: "sin_resultados", lanzamientos: null },
      });
    }
    if (url.pathname.startsWith(`${rutaPartidos}/`)) {
      const id = url.pathname.slice(rutaPartidos.length + 1);
      if (method === "GET") {
        state.detalles.push(id);
        if (state.eliminaciones.length > 0) {
          if (state.detallePosteriorAlBorrado === "200" && state.partido) return respuestaJson(route, 200, state.partido);
          if (state.detallePosteriorAlBorrado === "404") return respuestaJson(route, 404, { mensaje: "No se encontró el partido solicitado." });
          if (state.detallePosteriorAlBorrado === "fallo") return route.abort("failed");
          return respuestaJson(route, 500, { mensaje: "Error interno." });
        }
        if (!state.partido || id.toLowerCase() !== state.partido.id.toLowerCase()) {
          return respuestaJson(route, 404, { mensaje: "No se encontró el partido solicitado." });
        }
        return respuestaJson(route, 200, state.partido);
      }
      if (method === "DELETE") {
        state.eliminaciones.push({ id, csrf: request.headers()["x-csrf-token"] });
        if (state.eliminarHandler) return state.eliminarHandler(route, state);
        state.partido = null;
        return route.fulfill({ status: 204, headers: { "Cache-Control": "no-store" }, body: "" });
      }
    }
    return respuestaJson(route, 404, { mensaje: "No encontrado." });
  });
}

async function abrirDetalle(page, state, id = idA) {
  await interceptarApi(page, state);
  await page.goto(`${frontend.url}/app/partidos/${id}`);
  await expect(page.getByRole("heading", { name: "Detalle del partido", exact: true })).toBeVisible();
  await expect(page.getByText(state.partido.equipoLocal, { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Eliminar partido", exact: true })).toBeVisible();
}

async function completarRegistroReal(page, frontendUrl) {
  const correo = `hu14-${randomUUID()}@example.test`;
  await page.goto(`${frontendUrl}/registro`);
  await page.getByLabel("Nombre", { exact: true }).fill("Cuenta ficticia HU-14");
  await page.getByLabel("Correo electrónico", { exact: true }).fill(correo);
  await page.getByLabel("Contraseña", { exact: true }).fill(passwordFicticia);
  await page.getByLabel("Confirma la contraseña", { exact: true }).fill(passwordFicticia);
  await page.getByRole("button", { name: "Crear cuenta", exact: true }).click();
  await expect(page.getByText("Tu cuenta se ha creado correctamente.", { exact: true })).toBeVisible();

  await page.goto(`${frontendUrl}/login`);
  await page.getByLabel("Correo electrónico", { exact: true }).fill(correo);
  await page.getByLabel("Contraseña", { exact: true }).fill(passwordFicticia);
  await page.getByRole("button", { name: "Iniciar sesión", exact: true }).click();
  await page.waitForURL((url) => url.pathname === "/app", { timeout: 15_000 });

  await page.goto(`${frontendUrl}/app/partidos/nuevo`);
  await page.getByLabel("Equipo local", { exact: true }).fill("Club Aurora");
  await page.getByLabel("Equipo visitante", { exact: true }).fill("BM Litoral");
  await page.getByLabel("Fecha del partido", { exact: true }).fill("2026-03-10");
  await page.getByLabel("Ubicación (opcional)", { exact: true }).fill("Pabellón Central");
  await page.getByLabel("Resultado local", { exact: true }).fill("27");
  await page.getByLabel("Resultado visitante", { exact: true }).fill("24");
  await page.getByRole("button", { name: "Registrar partido", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Partido registrado", exact: true })).toBeVisible();
  await page.getByRole("link", { name: "Volver a Mis partidos", exact: true }).click();
  const detalle = page.getByRole("link", { name: /Ver detalle del partido: Club Aurora contra BM Litoral/ });
  await expect(detalle).toBeVisible();
  await detalle.click();
  await page.waitForURL(/\/app\/partidos\/[a-f0-9]{24}$/i, { timeout: 10_000 });
  return page.url();
}

test.beforeAll(async () => { frontend = await iniciarFrontendAislado(); });
test.afterAll(async () => { await frontend?.cerrar(); });

test("HU14-06 detalle, confirmación y cancelación mantienen foco y no envían DELETE", async ({ page }) => {
  const state = estadoInicial();
  await abrirDetalle(page, state);
  const botonAbridor = page.getByRole("button", { name: "Eliminar partido", exact: true });
  await botonAbridor.click();
  const dialogo = page.getByRole("alertdialog");
  await expect(dialogo).toBeVisible();
  await expect(dialogo.getByRole("heading", { name: "¿Eliminar partido?", exact: true })).toBeVisible();
  await expect(dialogo).toContainText("Club Aurora");
  await expect(dialogo).toContainText("BM Litoral");
  await expect(dialogo).toContainText("Esta acción es permanente y no se puede deshacer.");
  const cancelar = dialogo.getByRole("button", { name: "Cancelar", exact: true });
  const eliminar = dialogo.getByRole("button", { name: "Eliminar partido", exact: true });
  await expect(cancelar).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(eliminar).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(cancelar).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialogo).toBeHidden();
  await expect(botonAbridor).toBeFocused();
  expect(state.eliminaciones).toHaveLength(0);
  await botonAbridor.click();
  await dialogo.getByRole("button", { name: "Cancelar", exact: true }).click();
  await expect(dialogo).toBeHidden();
  await expect(page.getByText("Club Aurora", { exact: true })).toBeVisible();
  expect(state.eliminaciones).toHaveLength(0);

  const movil = await page.context().newPage();
  await movil.setViewportSize({ width: 390, height: 844 });
  const stateMovil = estadoInicial();
  await abrirDetalle(movil, stateMovil);
  await movil.getByRole("button", { name: "Eliminar partido", exact: true }).click();
  const dialogoMovil = movil.getByRole("alertdialog");
  await expect(dialogoMovil).toBeVisible();
  const caja = await dialogoMovil.boundingBox();
  expect(caja).not.toBeNull();
  expect(caja.x).toBeGreaterThanOrEqual(0);
  expect(caja.x + caja.width).toBeLessThanOrEqual(390);
  expect(await movil.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await expect(dialogoMovil.getByRole("button", { name: "Cancelar", exact: true })).toBeVisible();
  await expect(dialogoMovil.getByRole("button", { name: "Eliminar partido", exact: true })).toBeVisible();
  await expect(dialogoMovil.getByRole("button", { name: "Cancelar", exact: true })).toBeFocused();
  expect(stateMovil.eliminaciones).toHaveLength(0);
  await movil.close();
});

test("HU14-07 eliminación real actualiza el listado y anuncia confirmación", async ({ page }) => {
  const stack = await iniciarStackHu14();
  try {
    await completarRegistroReal(page, stack.url);
    await page.getByRole("button", { name: "Eliminar partido", exact: true }).click();
    const dialogo = page.getByRole("alertdialog");
    await expect(dialogo).toBeVisible();
    const eliminacion = page.waitForResponse((response) => response.request().method() === "DELETE"
      && new URL(response.url()).pathname.startsWith(`${rutaPartidos}/`));
    await dialogo.getByRole("button", { name: "Eliminar partido", exact: true }).click();
    const respuesta = await eliminacion;
    expect(respuesta.status()).toBe(204);
    expect(await respuesta.text()).toBe("");
    expect(respuesta.headers()["cache-control"]).toBe("no-store");
    await page.waitForURL((url) => url.pathname === "/app/partidos", { timeout: 10_000 });
    const confirmacion = page.getByRole("status").filter({ hasText: "El partido se eliminó correctamente." });
    await expect(confirmacion).toBeVisible();
    await expect(confirmacion).toHaveAttribute("aria-live", "polite");
    await expect(page.getByText("Aún no tienes partidos", { exact: true })).toBeVisible();
  } finally {
    await stack.cerrar();
  }
});

test("HU14-08 una doble confirmación pendiente genera un solo DELETE real", async ({ page }) => {
  const stack = await iniciarStackHu14();
  try {
    const detalleUrl = await completarRegistroReal(page, stack.url);
    const started = { resolve: null, promise: null };
    started.promise = new Promise((resolve) => { started.resolve = resolve; });
    let release;
    const waitForRelease = new Promise((resolve) => { release = resolve; });
    let deletes = 0;
    await page.route("**/api/v1/partidos/*", async (route) => {
      if (route.request().method() === "DELETE") {
        deletes += 1;
        started.resolve();
        await waitForRelease;
      }
      await route.continue();
    });
    await page.goto(detalleUrl);
    await page.getByRole("button", { name: "Eliminar partido", exact: true }).click();
    const dialogo = page.getByRole("alertdialog");
    await expect(dialogo).toBeVisible();
    const botonConfirmar = dialogo.locator(".detalle-partido-eliminar");
    const respuesta = page.waitForResponse((response) => response.request().method() === "DELETE");
    await botonConfirmar.click();
    await started.promise;
    await expect(botonConfirmar).toBeDisabled();
    await botonConfirmar.click({ force: true }).catch(() => undefined);
    expect(deletes).toBe(1);
    release();
    expect((await respuesta).status()).toBe(204);
    await page.waitForURL((url) => url.pathname === "/app/partidos", { timeout: 10_000 });
    expect(deletes).toBe(1);
  } finally {
    await stack.cerrar();
  }
});
test("HU14-09 comunica errores y reconciliación observada sin repetir DELETE", async ({ page }) => {
  const confirmado = estadoInicial();
  confirmado.eliminarHandler = (route) => respuestaJson(route, 403, { mensaje: "Seguridad" });
  await abrirDetalle(page, confirmado);
  const consultasAntesDeConfirmar = confirmado.detalles.length;
  await page.getByRole("button", { name: "Eliminar partido", exact: true }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Eliminar partido", exact: true }).click();
  await expect(page.getByRole("alert").filter({ hasText: "La solicitud fue rechazada por los controles de seguridad." })).toBeVisible();
  expect(confirmado.eliminaciones).toHaveLength(1);
  expect(confirmado.detalles).toHaveLength(consultasAntesDeConfirmar);

  const disponible = await page.context().newPage();
  const state200 = estadoInicial();
  state200.detallePosteriorAlBorrado = "200";
  state200.eliminarHandler = (route) => respuestaJson(route, 500, { mensaje: "Error interno" });
  await abrirDetalle(disponible, state200);
  const consultasAntesDe200 = state200.detalles.length;
  await disponible.getByRole("button", { name: "Eliminar partido", exact: true }).click();
  await disponible.getByRole("alertdialog").getByRole("button", { name: "Eliminar partido", exact: true }).click();
  await expect(disponible.getByRole("status").filter({ hasText: "La consulta observó que el partido sigue disponible." })).toBeVisible();
  await expect(disponible.getByRole("status").filter({ hasText: "Una petición de eliminación anterior aún podría finalizar después." })).toBeVisible();
  expect(state200.eliminaciones).toHaveLength(1);
  expect(state200.detalles).toHaveLength(consultasAntesDe200 + 1);

  const noDisponible = await page.context().newPage();
  const state404 = estadoInicial();
  state404.detallePosteriorAlBorrado = "404";
  state404.eliminarHandler = (route) => respuestaJson(route, 500, { mensaje: "Error interno" });
  await abrirDetalle(noDisponible, state404);
  const consultasAntesDe404 = state404.detalles.length;
  await noDisponible.getByRole("button", { name: "Eliminar partido", exact: true }).click();
  await noDisponible.getByRole("alertdialog").getByRole("button", { name: "Eliminar partido", exact: true }).click();
  await noDisponible.waitForURL((url) => url.pathname === "/app/partidos", { timeout: 10_000 });
  await expect(noDisponible.getByRole("status").filter({ hasText: "El partido ya no está disponible." })).toBeVisible();
  await expect(noDisponible.getByRole("status").filter({ hasText: "se eliminó correctamente" })).toHaveCount(0);
  expect(state404.eliminaciones).toHaveLength(1);
  expect(state404.detalles).toHaveLength(consultasAntesDe404 + 1);

  const noComprobable = await page.context().newPage();
  const stateFallo = estadoInicial();
  stateFallo.detallePosteriorAlBorrado = "fallo";
  stateFallo.eliminarHandler = (route) => route.abort("failed");
  await abrirDetalle(noComprobable, stateFallo);
  const consultasAntesDeFallo = stateFallo.detalles.length;
  await noComprobable.getByRole("button", { name: "Eliminar partido", exact: true }).click();
  await noComprobable.getByRole("alertdialog").getByRole("button", { name: "Eliminar partido", exact: true }).click();
  await expect(noComprobable.getByRole("status").filter({ hasText: "No se pudo comprobar el estado del partido." })).toBeVisible();
  expect(stateFallo.eliminaciones).toHaveLength(1);
  expect(stateFallo.detalles).toHaveLength(consultasAntesDeFallo + 1);
  await Promise.all([disponible.close(), noDisponible.close(), noComprobable.close()]);
});

test("HU14-10 cierre de sesión oculta datos y descarta la respuesta DELETE obsoleta", async ({ page }) => {
  const state = estadoInicial();
  let liberar;
  const pendiente = new Promise((resolve) => { liberar = resolve; });
  let llegada;
  const iniciada = new Promise((resolve) => { llegada = resolve; });
  state.eliminarHandler = async (route) => {
    llegada();
    await pendiente;
    await route.fulfill({ status: 204, headers: { "Cache-Control": "no-store" }, body: "" }).catch(() => undefined);
  };
  state.cierreHandler = (route) => route.fulfill({ status: 204, headers: { "Cache-Control": "no-store" }, body: "" });
  await abrirDetalle(page, state);
  await page.getByRole("button", { name: "Eliminar partido", exact: true }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Eliminar partido", exact: true }).click();
  await iniciada;
  await page.getByRole("button", { name: "Cerrar sesión", exact: true }).click();
  await page.waitForURL((url) => url.pathname === "/" || url.pathname === "/login", { timeout: 10_000 });
  await expect(page.getByText("Club Aurora", { exact: true })).toHaveCount(0);
  liberar();
  if (new URL(page.url()).pathname === "/") {
    await expect(page.getByRole("link", { name: "Iniciar sesión", exact: true })).toBeVisible();
  } else {
    await expect(page.getByRole("heading", { name: "Iniciar sesión", exact: true })).toBeVisible();
  }
  await expect(page.getByText("El partido se eliminó correctamente.", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Detalle del partido", exact: true })).toHaveCount(0);
  expect(state.eliminaciones).toHaveLength(1);
});


