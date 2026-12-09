import { expect, test } from "@playwright/test";
import { aislarNavegacion, iniciarFrontendAislado } from "./fixture-registro.mjs";

const correo = "cuenta-ui@example.test";
const contrasena = " simple ";
const rutaLogin = "/api/v1/auth/login";
const rutaSesion = "/api/v1/auth/sesion";
const identidad = { usuario: { id: "usuario-ficticio-ui", rol: "USER" } };
let app;

test.beforeAll(async () => { app = await iniciarFrontendAislado(); });
test.afterAll(async () => { await app?.cerrar(); });
test.beforeEach(async ({ page }) => {
  await aislarNavegacion(page, app.url);
  await page.route(app.url + rutaSesion, (route) =>
    route.fulfill({ status: 401, json: { mensaje: "Sesión inválida." } }));
});

function campos(page) {
  return {
    correo: page.getByLabel("Correo electrónico", { exact: true }),
    contrasena: page.getByLabel("Contraseña", { exact: true }),
    enviar: page.getByRole("button", { name: "Iniciar sesión", exact: true }),
  };
}

async function irAlLogin(page) {
  await page.goto(app.url + "/login");
  await expect(page.getByRole("heading", { name: "Iniciar sesión", exact: true })).toBeVisible();
  await expect(campos(page).enviar).toBeEnabled();
}

async function completar(page) {
  const formulario = campos(page);
  await formulario.correo.fill(correo);
  await formulario.contrasena.fill(contrasena);
  return formulario;
}

async function comprobarRetencion(formulario) {
  await expect(formulario.correo).toHaveValue(correo);
  await expect(formulario.contrasena).toHaveValue(contrasena);
  await expect(formulario.enviar).toBeEnabled();
}

test("LFE01 enlaces desde Inicio y Registro y retorno por Volver al inicio", async ({ page }) => {
  await page.goto(app.url);
  await page.getByRole("link", { name: "Iniciar sesión", exact: true }).click();
  await expect(page).toHaveURL(app.url + "/login");
  await page.getByRole("link", { name: "Crear cuenta", exact: true }).click();
  await expect(page).toHaveURL(app.url + "/registro");
  await page.getByRole("link", { name: "Iniciar sesión", exact: true }).click();
  await expect(page).toHaveURL(app.url + "/login");
  await page.getByRole("link", { name: "Volver al inicio", exact: true }).click();
  await expect(page).toHaveURL(app.url + "/");
});

test("LFE02 errores accesibles por vacíos y correo, corrección y ningún envío inválido", async ({ page }) => {
  let peticiones = 0;
  await page.route(app.url + rutaLogin, (route) => {
    peticiones++;
    return route.fulfill({ status: 400, json: { mensaje: "Datos de prueba." } });
  });
  await irAlLogin(page);
  const formulario = campos(page);
  for (const campo of [formulario.correo, formulario.contrasena]) {
    await expect(campo).toHaveAttribute("aria-invalid", "false");
    await expect(campo).toHaveAttribute("required", "");
  }
  await formulario.enviar.click();
  await expect(formulario.correo).toBeFocused();
  await expect(formulario.correo).toHaveAccessibleDescription("Introduce tu correo electrónico.");
  await expect(formulario.contrasena).toHaveAccessibleDescription("Introduce tu contraseña.");
  await expect(page.locator("#login-correo-error").locator("..")).toHaveAttribute("aria-live", "polite");
  await expect(page.locator("#login-contrasena-error").locator("..")).toHaveAttribute("aria-live", "polite");
  await formulario.correo.fill("sin-arroba");
  await formulario.enviar.click();
  await expect(formulario.correo).toHaveAccessibleDescription("Introduce un correo electrónico válido.");
  await expect(formulario.correo).toHaveAttribute("aria-invalid", "true");
  expect(peticiones).toBe(0);
  await completar(page);
  for (const campo of [formulario.correo, formulario.contrasena]) {
    await expect(campo).toHaveAttribute("aria-invalid", "false");
    await expect(campo).not.toHaveAttribute("aria-describedby");
  }
});

test("LFE03 Tab, foco visible, ojo, autocomplete y Enter con contraseña intacta", async ({ page }) => {
  await page.route(app.url + rutaLogin, (route) =>
    route.fulfill({ status: 401, json: { mensaje: "Credenciales incorrectas." } }));
  await irAlLogin(page);
  const formulario = campos(page);
  const ojo = page.getByRole("button", { name: "Mostrar contraseña", exact: true });
  await expect(formulario.correo).toHaveAttribute("autocomplete", "username");
  await expect(formulario.contrasena).toHaveAttribute("autocomplete", "current-password");
  await expect(formulario.contrasena).toHaveAttribute("type", "password");
  await page.getByRole("link", { name: "Volver al inicio", exact: true }).focus();
  for (const elemento of [formulario.correo, formulario.contrasena, ojo, formulario.enviar]) {
    await page.keyboard.press("Tab");
    await expect(elemento).toBeFocused();
    expect(await elemento.evaluate((nodo) => nodo.matches(":focus-visible"))).toBe(true);
    await expect(elemento).toHaveCSS("outline-style", "solid");
  }
  await ojo.focus();
  await page.keyboard.press("Enter");
  await expect(formulario.contrasena).toHaveAttribute("type", "text");
  await page.getByRole("button", { name: "Ocultar contraseña", exact: true }).click();
  await expect(formulario.contrasena).toHaveAttribute("type", "password");
  await formulario.correo.fill(correo.toUpperCase());
  await formulario.contrasena.fill(contrasena);
  const peticion = page.waitForRequest((request) => new URL(request.url()).pathname === rutaLogin);
  await formulario.contrasena.press("Enter");
  const enviada = await peticion;
  expect(enviada.method()).toBe("POST");
  expect(enviada.postDataJSON()).toEqual({ correo, contrasena });
  await expect(page.getByRole("alert")).toContainText("El correo electrónico o la contraseña son incorrectos");
});

test("LFE04 carga accesible, un solo envío y paso a /app con identidad confirmada", async ({ page }) => {
  const liberar = Promise.withResolvers();
  const recibida = Promise.withResolvers();
  let peticiones = 0;
  let autenticado = false;
  await page.route(app.url + rutaSesion, (route) => route.fulfill(autenticado
    ? { status: 200, json: identidad }
    : { status: 401, json: { mensaje: "Sesión inválida." } }));
  await page.route(app.url + rutaLogin, async (route) => {
    peticiones++;
    recibida.resolve();
    await liberar.promise;
    autenticado = true;
    await route.fulfill({ status: 200, json: identidad });
  });

  try {
    await irAlLogin(page);
    const formulario = await completar(page);
    await formulario.enviar.click();
    await recibida.promise;
    await expect(page.getByRole("button", { name: "Iniciando sesión..." })).toBeDisabled();
    await expect(page.getByRole("status").filter({ hasText: "Iniciando sesión..." })).toHaveCount(1);
    await expect(page.locator("form")).toHaveAttribute("aria-busy", "true");
    await page.locator("form").dispatchEvent("submit", { bubbles: true, cancelable: true });
    expect(peticiones).toBe(1);
    liberar.resolve();
    await expect(page).toHaveURL(app.url + "/app");
    await expect(page.getByRole("heading", { name: "Panel principal" })).toBeVisible();
    expect(peticiones).toBe(1);
  } finally {
    liberar.resolve();
  }
});

for (const [codigo, mensaje] of [
  [400, /No se pudo validar la solicitud/],
  [401, /El correo electrónico o la contraseña son incorrectos/],
  [429, /Demasiados intentos/],
  [500, /no está disponible/],
]) {
  test(`LFE05 HTTP ${codigo}: aviso accesible y datos disponibles para reintentar`, async ({ page }) => {
    const marcador = "DETALLE_INTERNO_FICTICIO";
    await page.route(app.url + rutaLogin, (route) =>
      route.fulfill({ status: codigo, json: { mensaje: marcador } }));
    await irAlLogin(page);
    const formulario = await completar(page);
    await formulario.enviar.click();
    await expect(page.getByRole("alert")).toContainText(mensaje);
    await expect(page.getByRole("alert")).not.toContainText(marcador);
    await comprobarRetencion(formulario);
    await expect(page).toHaveURL(app.url + "/login");
  });
}

test("LFE06 caída de conexión, retención y siguiente petición", async ({ page }) => {
  let intentos = 0;
  await page.route(app.url + rutaLogin, (route) => ++intentos === 1
    ? route.abort("connectionfailed")
    : route.fulfill({ status: 401, json: { mensaje: "Credenciales incorrectas." } }));
  await irAlLogin(page);
  const formulario = await completar(page);
  await formulario.enviar.click();
  await expect(page.getByRole("alert")).toContainText("No se pudo conectar con el servidor");
  await comprobarRetencion(formulario);
  await formulario.enviar.click();
  await expect(page.getByRole("alert")).toContainText("El correo electrónico o la contraseña son incorrectos");
  expect(intentos).toBe(2);
});

test("LFE07 espera de 15 segundos con respuesta en curso y formulario conservado", async ({ page }) => {
  const liberar = Promise.withResolvers();
  const recibida = Promise.withResolvers();
  await page.route(app.url + rutaLogin, async (route) => {
    recibida.resolve();
    await liberar.promise;
    await route.abort().catch(() => {});
  });
  try {
    await page.clock.install();
    await irAlLogin(page);
    const formulario = await completar(page);
    await formulario.enviar.click();
    await recibida.promise;
    await expect(page.getByRole("button", { name: "Iniciando sesión..." })).toBeDisabled();
    await page.clock.runFor(14_000);
    await expect(page.getByRole("alert")).toBeEmpty();
    await page.clock.runFor(1_000);
    await expect(page.getByRole("alert")).toContainText("El inicio de sesión tardó demasiado");
    await comprobarRetencion(formulario);
  } finally {
    liberar.resolve();
  }
});

test("LFE08 fallo de conexión al comprobar sesión permite reintentar", async ({ page }, testInfo) => {
  let fase = "fallo-de-transporte";
  const solicitudesSesion = [];
  const respuestasSesion = [];
  const fallosSesion = [];
  const eventosSesion = [];
  const esSesion = (request) => new URL(request.url()).pathname === rutaSesion;
  const resumenSolicitud = (request) => ({ method: request.method(), path: new URL(request.url()).pathname });
  page.on("request", (request) => {
    if (esSesion(request)) {
      solicitudesSesion.push(request);
      eventosSesion.push({ type: "request", phase: fase, ...resumenSolicitud(request) });
    }
  });
  page.on("response", (response) => {
    if (esSesion(response.request())) {
      respuestasSesion.push(response);
      eventosSesion.push({ type: "response", phase: fase, ...resumenSolicitud(response.request()), status: response.status() });
    }
  });
  page.on("requestfailed", (request) => {
    if (esSesion(request)) {
      fallosSesion.push(request);
      eventosSesion.push({
        type: "requestfailed",
        phase: fase,
        ...resumenSolicitud(request),
        failure: request.failure()?.errorText ?? "unknown",
      });
    }
  });
  await page.route(app.url + rutaSesion, (route) => fase === "fallo-de-transporte"
    ? route.abort("connectionfailed")
    : route.fulfill({ status: 401, json: { mensaje: "Sesión inválida." } }));
  try {
    await page.goto(app.url + "/app");
    await expect(page).toHaveURL(app.url + "/app");
    await expect(page.getByRole("heading", { name: "Tu espacio personal", exact: true })).toBeVisible();
    const alertaPrivada = page.getByText(
      "No se pudo comprobar tu sesión. Comprueba tu conexión e inténtalo de nuevo.",
      { exact: true },
    );
    await expect(alertaPrivada).toHaveAttribute("role", "alert");
    await expect(page.getByRole("heading", { name: "Panel principal" })).toHaveCount(0);
    expect(solicitudesSesion.length).toBeGreaterThan(0);
    expect(fallosSesion.some(esSesion)).toBe(true);
    expect(eventosSesion.filter((evento) => evento.phase === "fallo-de-transporte" && evento.type === "response"))
      .toHaveLength(0);
    const cantidadSolicitudesAntesDeReintento = solicitudesSesion.length;
    fase = "sesion-invalida";
    const solicitudReintento = page.waitForRequest(esSesion);
    const respuestaReintento = page.waitForResponse((response) =>
      esSesion(response.request()) && response.status() === 401);
    await page.getByRole("button", { name: "Reintentar", exact: true }).click();
    const [request, response] = await Promise.all([solicitudReintento, respuestaReintento]);
    expect(solicitudesSesion.length).toBeGreaterThan(cantidadSolicitudesAntesDeReintento);
    expect(solicitudesSesion).toContain(request);
    expect(respuestasSesion).toContain(response);
    expect(response.request()).toBe(request);
    expect(response.status()).toBe(401);
    await expect(page).toHaveURL(app.url + "/login");
    await expect(campos(page).enviar).toBeEnabled();
  } finally {
    await testInfo.attach("lfe08-session-events.json", {
      body: JSON.stringify(eventosSesion, null, 2),
      contentType: "application/json",
    });
  }
});

test("LFE08b sesión inválida redirige desde /app a /login", async ({ page }) => {
  await page.route(app.url + rutaSesion, (route) =>
    route.fulfill({ status: 401, json: { mensaje: "Sesión inválida." } }));
  await page.goto(app.url + "/app");
  await expect(page).toHaveURL(app.url + "/login");
  await expect(page.getByRole("heading", { name: "Iniciar sesión", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Panel principal" })).toHaveCount(0);
});

test("LFE09 formulario responsive sin desplazamiento horizontal", async ({ page }) => {
  for (const [width, height] of [[360, 640], [768, 640], [1280, 900]]) {
    await page.setViewportSize({ width, height });
    await irAlLogin(page);
    await expect(campos(page).correo).toBeVisible();
    await expect(campos(page).contrasena).toBeVisible();
    await expect(campos(page).enviar).toBeInViewport();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
});
