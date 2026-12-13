import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { aislarNavegacion, claveFicticia, iniciarFrontendAislado, rellenarRegistro } from "./fixture-registro.mjs";
import { iniciarStackLogin } from "./fixture-login.mjs";

const rutaSesion = "/api/v1/auth/sesion";
const rutaCsrf = "/api/v1/auth/csrf";
const rutaPartidos = "/api/v1/partidos";
const tokenA = "A".repeat(43);
const tokenB = "B".repeat(43);
let frontend;
const estados = new WeakMap();

function diferida() {
  let resolver;
  const promesa = new Promise((resolve) => { resolver = resolve; });
  return { promesa, resolver };
}

function respuestaPartido({ id = "65f000000000000000000001", equipoLocal = "Local", equipoVisitante = "Visitante", fecha = "2025-03-16", ubicacion, marcador } = {}) {
  return {
    id,
    equipoLocal,
    equipoVisitante,
    fecha,
    ...(ubicacion ? { ubicacion } : {}),
    ...(marcador ? { marcador } : {}),
    fechaRegistro: "2025-03-16T12:00:00.000Z",
  };
}

async function responder(route, status, json, headers = {}) {
  await route.fulfill({
    status,
    contentType: "application/json",
    headers: { "Cache-Control": "no-store", ...headers },
    body: JSON.stringify(json),
  });
}

async function irAlFormulario(page) {
  await page.goto(frontend.url + "/app/partidos/nuevo");
  await expect(page.getByRole("heading", { name: "Registrar partido", exact: true })).toBeVisible();
  await expect(page.getByLabel("Equipo local", { exact: true })).toBeEnabled();
}

async function completarDatos(page, { marcador = false, ubicacion } = {}) {
  await page.getByLabel("Equipo local", { exact: true }).fill("  Local de prueba  ");
  await page.getByLabel("Equipo visitante", { exact: true }).fill("Visitante de prueba");
  await page.getByLabel("Fecha del partido", { exact: true }).fill("2025-03-16");
  if (ubicacion !== undefined) await page.getByLabel("Ubicación (opcional)", { exact: true }).fill(ubicacion);
  if (marcador) {
    await page.getByLabel("Resultado local", { exact: true }).fill("0");
    await page.getByLabel("Resultado visitante", { exact: true }).fill("0");
  }
}

test.beforeAll(async () => { frontend = await iniciarFrontendAislado(); });
test.afterAll(async () => { await frontend?.cerrar(); });
test.beforeEach(async ({ page }) => {
  const estado = {
    cuenta: "usuario-a",
    sessionStatus: 200,
    csrfToken: tokenA,
    csrfCount: 0,
    postBodies: [],
    postHeaders: [],
    postHandler: null,
    csrfHandler: null,
  };
  estados.set(page, estado);
  await aislarNavegacion(page, frontend.url);
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request();
    const pathname = new URL(request.url()).pathname;
    if (pathname === rutaSesion && request.method() === "GET") {
      if (estado.sessionHandler) return estado.sessionHandler(route, estado);
      if (estado.sessionStatus !== 200) return responder(route, estado.sessionStatus, { mensaje: "La sesión no es válida." });
      return responder(route, 200, { usuario: { id: estado.cuenta, rol: "USER" } });
    }
    if (pathname === rutaCsrf && request.method() === "GET") {
      estado.csrfCount += 1;
      if (estado.csrfHandler) return estado.csrfHandler(route, estado);
      return responder(route, 200, { token: estado.csrfToken });
    }
    if (pathname === rutaPartidos && request.method() === "POST") {
      estado.postBodies.push(request.postDataJSON());
      estado.postHeaders.push(request.headers());
      if (estado.postHandler) return estado.postHandler(route, request, estado);
      return responder(route, 201, respuestaPartido());
    }
    return route.fallback();
  });
});

test("B01 ruta privada, acceso desde Mis partidos y sesión ausente", async ({ page }) => {
  const estado = estados.get(page);
  await page.goto(frontend.url + "/app/partidos");
  await page.getByRole("link", { name: "Registrar partido", exact: true }).click();
  await expect(page).toHaveURL(frontend.url + "/app/partidos/nuevo");
  await expect(page.getByLabel("Equipo local", { exact: true })).toBeVisible();

  estado.sessionStatus = 401;
  await page.goto(frontend.url + "/app/partidos/nuevo");
  await expect(page).toHaveURL(frontend.url + "/login");
  await expect(page.getByLabel("Equipo local", { exact: true })).toHaveCount(0);
});

test("B02 validación de obligatorios, límites y teclado accesible", async ({ page }) => {
  const estado = estados.get(page);
  await irAlFormulario(page);
  const local = page.getByLabel("Equipo local", { exact: true });
  const visitante = page.getByLabel("Equipo visitante", { exact: true });
  await local.focus();
  await page.keyboard.press("Tab");
  await expect(visitante).toBeFocused();
  await page.getByRole("button", { name: "Registrar partido", exact: true }).click();
  await expect(local).toHaveAttribute("aria-invalid", "true");
  await expect(local).toHaveAttribute("aria-describedby", "partido-equipo-local-error");
  await expect(local).toBeFocused();
  expect(estado.postBodies).toHaveLength(0);

  await local.fill("   ");
  await visitante.fill("Visitante correcto");
  await page.getByLabel("Fecha del partido", { exact: true }).fill("2025-03-16");
  await page.getByRole("button", { name: "Registrar partido", exact: true }).click();
  await expect(local).toHaveAttribute("aria-invalid", "true");
  expect(estado.postBodies).toHaveLength(0);
});

test("B03 marcador parcial se bloquea con error accesible", async ({ page }) => {
  const estado = estados.get(page);
  await irAlFormulario(page);
  await completarDatos(page);
  const marcadorLocal = page.getByLabel("Resultado local", { exact: true });
  const marcadorVisitante = page.getByLabel("Resultado visitante", { exact: true });
  await marcadorLocal.fill("2");
  await page.getByRole("button", { name: "Registrar partido", exact: true }).click();
  await expect(marcadorVisitante).toHaveAttribute("aria-invalid", "true");
  await expect(marcadorVisitante).toHaveAttribute("aria-describedby", "partido-marcador-visitante-error");
  expect(estado.postBodies).toHaveLength(0);
});

test("B04 opcionales vacíos se omiten del cuerpo", async ({ page }) => {
  const estado = estados.get(page);
  await irAlFormulario(page);
  await completarDatos(page, { ubicacion: "   " });
  await page.getByRole("button", { name: "Registrar partido", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Partido registrado", exact: true })).toBeVisible();
  expect(estado.postBodies).toHaveLength(1);
  expect(estado.postBodies[0]).toEqual({ equipoLocal: "Local de prueba", equipoVisitante: "Visitante de prueba", fecha: "2025-03-16" });
  expect(estado.postBodies[0]).not.toHaveProperty("ubicacion");
  expect(estado.postBodies[0]).not.toHaveProperty("marcador");
});

test("B05 marcador 0-0 explícito y confirmación accesible tras 201 válido", async ({ page }) => {
  const estado = estados.get(page);
  await irAlFormulario(page);
  await completarDatos(page, { marcador: true });
  const respuesta = page.waitForResponse((response) => new URL(response.url()).pathname === rutaPartidos);
  await page.getByRole("button", { name: "Registrar partido", exact: true }).click();
  expect((await respuesta).status()).toBe(201);
  await expect(page.getByRole("status").getByRole("heading", { name: "Partido registrado", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Registrar otro partido", exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Volver a Mis partidos", exact: true })).toBeVisible();
  expect(estado.postBodies[0]).toEqual({
    equipoLocal: "Local de prueba",
    equipoVisitante: "Visitante de prueba",
    fecha: "2025-03-16",
    marcador: { local: 0, visitante: 0 },
  });
});

test("B06 un doble clic produce un único POST", async ({ page }) => {
  const estado = estados.get(page);
  const llegada = diferida();
  const liberar = diferida();
  estado.postHandler = async (route) => {
    llegada.resolver();
    await liberar.promesa;
    return responder(route, 201, respuestaPartido());
  };
  await irAlFormulario(page);
  await completarDatos(page);
  const boton = page.getByRole("button", { name: "Registrar partido", exact: true });
  await boton.dblclick({ delay: 80 });
  await llegada.promesa;
  expect(estado.postBodies).toHaveLength(1);
  await expect(page.locator(".partido-formulario button[type=submit]")).toBeDisabled();
  liberar.resolver();
  await expect(page.getByRole("heading", { name: "Partido registrado", exact: true })).toBeVisible();
  expect(estado.postBodies).toHaveLength(1);
});

test("B07 timeout descarta 201 tardío cuando fetch ignora AbortSignal", async ({ page }) => {
  await page.addInitScript(() => {
    const originalFetch = window.fetch.bind(window);
    window.__hu11PostPendiente = null;
    window.fetch = (input, init = {}) => {
      const url = new URL(typeof input === "string" ? input : input.url, window.location.href);
      if (init.method === "POST" && url.pathname === "/api/v1/partidos") {
        return new Promise((resolve) => {
          window.__hu11PostPendiente = { resolve, signal: init.signal, body: init.body };
        });
      }
      return originalFetch(input, init);
    };
  });
  await irAlFormulario(page);
  await completarDatos(page);
  await page.getByRole("button", { name: "Registrar partido", exact: true }).click();
  await expect.poll(async () => page.evaluate(() => Boolean(window.__hu11PostPendiente))).toBe(true);
  const signalAborted = await page.waitForTimeout(15_100).then(() => page.evaluate(() => window.__hu11PostPendiente.signal.aborted));
  const alertaAntesDeRespuesta = await page.locator(".partido-mensaje").isVisible().catch(() => false);
  const textoAntesDeRespuesta = alertaAntesDeRespuesta ? await page.locator(".partido-mensaje").innerText() : "";
  await page.evaluate(() => {
    const pendiente = window.__hu11PostPendiente;
    pendiente.resolve(new Response(JSON.stringify({ id: "65f000000000000000000099", equipoLocal: "Local de prueba", equipoVisitante: "Visitante de prueba", fecha: "2025-03-16", fechaRegistro: "2025-03-16T12:00:00.000Z" }), {
      status: 201,
      headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
    }));
  });
  const confirmacionTardia = await page.getByRole("heading", { name: "Partido registrado", exact: true }).isVisible().catch(() => false);
  expect(signalAborted, "el cliente debe agotar el plazo").toBe(true);
  expect(textoAntesDeRespuesta, "debe avisar antes de recibir la respuesta tardía").toMatch(/podr[ií]a haberse guardado/i);
  expect(confirmacionTardia, "un 201 tardío debe descartarse después del timeout").toBe(false);
});

test("B08 transporte, 500, estado inesperado y 201 malformado no acreditan éxito", async ({ page }) => {
  const estado = estados.get(page);
  const escenarios = [
    { nombre: "transporte", responder: (route) => route.abort("connectionreset") },
    { nombre: "500", responder: (route) => responder(route, 500, { mensaje: "Error interno." }) },
    { nombre: "estado inesperado", responder: (route) => responder(route, 418, { mensaje: "Respuesta no prevista." }) },
    { nombre: "201 JSON malformado", responder: (route) => route.fulfill({ status: 201, contentType: "application/json", body: "{" }) },
  ];
  for (const escenario of escenarios) {
    await irAlFormulario(page);
    await completarDatos(page);
    estado.postHandler = (route) => escenario.responder(route);
    let escenarioInvocado = false;
    await page.route("**/api/v1/partidos**", async (route) => {
      escenarioInvocado = true;
      const request = route.request();
      estado.postBodies.push(request.postDataJSON());
      estado.postHeaders.push(request.headers());
      return escenario.responder(route);
    });
    await page.getByRole("button", { name: "Registrar partido", exact: true }).click();
    expect(escenarioInvocado, `se debe ejecutar el escenario ${escenario.nombre}`).toBe(true);
    await expect.soft(page.locator(".partido-mensaje")).toContainText(/no se pudo confirmar|podr[ií]a haberse guardado/i);
    await expect.soft(page.getByRole("heading", { name: "Partido registrado", exact: true })).toHaveCount(0);
    expect(estado.postBodies).toHaveLength(escenarios.indexOf(escenario) + 1);
    await expect(page.getByRole("link", { name: "Volver a Mis partidos", exact: true })).toBeVisible();
    await page.unroute("**/api/v1/partidos**");
  }
});

test("B09 responsive y uso por teclado en móvil y escritorio", async ({ page }) => {
  await irAlFormulario(page);
  for (const viewport of [{ width: 390, height: 844 }, { width: 1280, height: 900 }]) {
    await page.setViewportSize(viewport);
    const anchuras = await page.evaluate(() => ({
      documento: document.documentElement.scrollWidth,
      ventana: document.documentElement.clientWidth,
      tarjeta: document.querySelector(".partido-formulario-tarjeta")?.getBoundingClientRect().width,
    }));
    expect(anchuras.documento).toBeLessThanOrEqual(anchuras.ventana);
    expect(anchuras.tarjeta).toBeGreaterThan(0);
    await page.getByLabel("Equipo local", { exact: true }).focus();
    await expect(page.getByLabel("Equipo local", { exact: true })).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(page.getByLabel("Equipo visitante", { exact: true })).toBeFocused();
  }
});

test("B10 flujo navegador a API y MongoDB real persiste propietario y respuesta", async ({ page, context, browserName }) => {
  test.skip(browserName !== "chromium", "B10 se ejecuta una sola vez en Chromium.");
  const app = await iniciarStackLogin();
  try {
    await context.unrouteAll({ behavior: "wait" });
    await page.unroute("**/api/v1/**");
    await context.route("**/*", (route) => new URL(route.request().url()).origin === app.url
      ? route.fallback()
      : route.abort("blockedbyclient"));
    const correo = "hu11-" + randomUUID() + "@example.test";
    await page.goto(app.url + "/registro");
    await rellenarRegistro(page, { correo, clave: claveFicticia });
    const alta = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/v1/auth/registro");
    await page.getByRole("button", { name: "Crear cuenta", exact: true }).click();
    expect((await alta).status()).toBe(201);

    await expect(page.getByRole("status")).toContainText("Tu cuenta se ha creado correctamente.");
    const login = await page.request.post(app.url + "/api/v1/auth/login", {
      headers: { Origin: app.url },
      data: { correo, contrasena: claveFicticia },
    });
    expect(login.status()).toBe(200);
    const identidad = await login.json();

    await page.goto(app.url + "/app/partidos");
    await page.getByRole("link", { name: "Registrar partido", exact: true }).click();
    await completarDatos(page, { marcador: true, ubicacion: "  Pista de pruebas  " });
    const creada = page.waitForResponse((response) => new URL(response.url()).pathname === rutaPartidos);
    await page.getByRole("button", { name: "Registrar partido", exact: true }).click();
    const respuesta = await creada;
    expect(respuesta.status()).toBe(201);
    expect(respuesta.headers()["cache-control"]).toMatch(/no-store/i);
    const publico = await respuesta.json();
    expect(Object.keys(publico).sort()).toEqual(["equipoLocal", "equipoVisitante", "fecha", "fechaRegistro", "id", "marcador", "ubicacion"].sort());
    expect(publico).toMatchObject({ equipoLocal: "Local de prueba", equipoVisitante: "Visitante de prueba", fecha: "2025-03-16", ubicacion: "Pista de pruebas", marcador: { local: 0, visitante: 0 } });
    expect(publico.id).toMatch(/^[a-f0-9]{24}$/);
    await expect(page.getByRole("heading", { name: "Partido registrado", exact: true })).toBeVisible();

    const guardado = await app.buscarPartido(publico.id);
    expect(guardado).toMatchObject({
      idUsuario: expect.anything(),
      equipoLocal: "Local de prueba",
      equipoVisitante: "Visitante de prueba",
      fecha: "2025-03-16",
      ubicacion: "Pista de pruebas",
      marcador: { local: 0, visitante: 0 },
      fechaRegistro: expect.any(Date),
    });
    expect(guardado.idUsuario.toString()).toBe(identidad.usuario.id);
    expect(guardado._id.toString()).toBe(publico.id);
    expect(await context.cookies(app.url)).toContainEqual(expect.objectContaining({ name: "bmvision_sesion" }));

    const lecturaListado = page.waitForResponse((response) =>
      new URL(response.url()).pathname === rutaPartidos && response.request().method() === "GET");
    await page.getByRole("link", { name: "Volver a Mis partidos", exact: true }).click();
    const respuestaListado = await lecturaListado;
    expect(respuestaListado.status()).toBe(200);
    expect(respuestaListado.headers()["cache-control"]).toMatch(/no-store/i);
    const listado = await respuestaListado.json();
    expect(Object.keys(listado).sort()).toEqual(["partidos"]);
    expect(listado.partidos).toContainEqual({
      id: publico.id,
      equipoLocal: "Local de prueba",
      equipoVisitante: "Visitante de prueba",
      fecha: "2025-03-16",
      ubicacion: "Pista de pruebas",
      marcador: { local: 0, visitante: 0 },
    });
    expect(listado.partidos[0]).not.toHaveProperty("idUsuario");
    expect(listado.partidos[0]).not.toHaveProperty("fechaRegistro");
    await expect(page.getByRole("heading", { name: "Mis partidos", exact: true })).toBeVisible();
    await expect(page.getByText("Local de prueba", { exact: true })).toBeVisible();

    const enlaceDetalle = page.locator(`a.mis-partidos-tarjeta[href="/app/partidos/${publico.id}"]`);
    await expect(enlaceDetalle).toBeVisible();
    const lecturaDetalle = page.waitForResponse((response) =>
      new URL(response.url()).pathname === `${rutaPartidos}/${publico.id}` && response.request().method() === "GET");
    await enlaceDetalle.click();
    const respuestaDetalle = await lecturaDetalle;
    expect(respuestaDetalle.status()).toBe(200);
    expect(respuestaDetalle.headers()["cache-control"]).toMatch(/no-store/i);
    const detalle = await respuestaDetalle.json();
    expect(Object.keys(detalle).sort()).toEqual(["id", "equipoLocal", "equipoVisitante", "fecha", "ubicacion", "marcador"].sort());
    expect(detalle).toEqual({
      id: publico.id,
      equipoLocal: "Local de prueba",
      equipoVisitante: "Visitante de prueba",
      fecha: "2025-03-16",
      ubicacion: "Pista de pruebas",
      marcador: { local: 0, visitante: 0 },
    });
    await expect(page.getByRole("heading", { name: "Detalle del partido", exact: true })).toBeVisible();
    await expect(page.locator(".detalle-partido-marcador[aria-label='Marcador: 0 a 0']")).toBeVisible();
    await page.reload();
    await expect(page.getByRole("heading", { name: "Detalle del partido", exact: true })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Local de prueba", exact: true })).toBeVisible();
  } finally {
    await app.cerrar();
  }
});

test("B11 HTTP 400, 401 y 403 tienen mensajes, no confirman y protegen sesión", async ({ page }) => {
  const estado = estados.get(page);
  const casos = [
    { status: 400, body: { mensaje: "Revisa los datos del partido." }, mensaje: "Revisa los datos del partido." },
    { status: 403, body: { codigo: "CSRF_INVALIDO", mensaje: "No se pudo validar la solicitud." }, mensaje: "No se pudo validar la solicitud." },
    { status: 401, body: { mensaje: "La sesión no es válida." }, mensaje: "La sesión no está disponible." },
  ];
  for (const caso of casos) {
    await irAlFormulario(page);
    await completarDatos(page);
    estado.postHandler = async (route) => {
      if (caso.status === 401) estado.sessionStatus = 401;
      return responder(route, caso.status, caso.body);
    };
    const respuesta = page.waitForResponse((response) => new URL(response.url()).pathname === rutaPartidos);
    await page.getByRole("button", { name: "Registrar partido", exact: true }).click();
    const recibida = await respuesta;
    expect(recibida.status()).toBe(caso.status);
    expect(recibida.headers()["cache-control"]).toMatch(/no-store/i);
    if (caso.status === 401) {
      await expect(page).toHaveURL(frontend.url + "/login");
      await expect(page.getByRole("heading", { name: "Partido registrado", exact: true })).toHaveCount(0);
    } else {
      await expect(page.locator(".partido-mensaje")).toContainText(caso.mensaje);
      await expect(page.getByRole("heading", { name: "Partido registrado", exact: true })).toHaveCount(0);
    }
    expect(estado.postBodies).toHaveLength(casos.indexOf(caso) + 1);
  }
});

test("B12 CSRF/POST tardíos no actualizan una vista desmontada ni cruzan cuentas", async ({ page }) => {
  const estado = estados.get(page);
  const csrfA = [];
  estado.csrfHandler = async (route, actual) => {
    if (actual.cuenta === "usuario-a") {
      const llegada = diferida();
      const liberar = diferida();
      csrfA.push({ llegada, liberar });
      llegada.resolver();
      await liberar.promesa;
      return responder(route, 200, { token: tokenA });
    }
    return responder(route, 200, { token: tokenB });
  };
  await page.goto(frontend.url + "/app/partidos/nuevo");
  await expect.poll(() => csrfA.length).toBeGreaterThanOrEqual(1);
  await page.evaluate(() => { history.pushState({}, "", "/"); dispatchEvent(new PopStateEvent("popstate")); });
  estado.cuenta = "usuario-b";
  await page.evaluate(() => { history.pushState({}, "", "/app/partidos/nuevo"); dispatchEvent(new PopStateEvent("popstate")); });
  await expect(page.getByLabel("Equipo local", { exact: true })).toBeEnabled();
  for (const solicitud of csrfA) solicitud.liberar.resolver();
  await completarDatos(page);

  const postLlegada = diferida();
  const liberarPost = diferida();
  let tokenPostB = "";
  estado.postHandler = async (route, request) => {
    tokenPostB = request.headers()["x-csrf-token"] ?? "";
    postLlegada.resolver();
    await liberarPost.promesa;
    return responder(route, 201, respuestaPartido({ id: "partido-de-B", equipoLocal: "Local de prueba", equipoVisitante: "Visitante de prueba" }));
  };
  await page.getByRole("button", { name: "Registrar partido", exact: true }).click();
  await postLlegada.promesa;
  expect(tokenPostB).toBe(tokenB);

  await page.evaluate(() => { history.pushState({}, "", "/"); dispatchEvent(new PopStateEvent("popstate")); });
  estado.cuenta = "usuario-c";
  await page.evaluate(() => { history.pushState({}, "", "/app/partidos/nuevo"); dispatchEvent(new PopStateEvent("popstate")); });
  await expect(page.getByLabel("Equipo local", { exact: true })).toBeEnabled();
  liberarPost.resolver();
  await expect(page.getByRole("heading", { name: "Registrar partido", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Partido registrado", exact: true })).toHaveCount(0);
  await expect(page.getByLabel("Equipo local", { exact: true })).toHaveValue("");
  await expect(page.getByText("partido-de-B", { exact: true })).toHaveCount(0);
});

test("B13 StrictMode obtiene CSRF real sin mostrar un aviso falso", async ({ browser, browserName }) => {
  test.skip(browserName !== "chromium", "La integración StrictMode + backend real se ejecuta en Chromium.");
  const app = await iniciarStackLogin();
  const correo = `hu11-csrf-${randomUUID()}@example.test`;
  const contrasena = "BalonmanoPrueba1!";
  let context;

  try {
    context = await browser.newContext();
    const realPage = await context.newPage();
    await realPage.goto(`${app.url}/login`);
    const registro = await realPage.evaluate(async ({ correo, contrasena }) => {
      const respuesta = await fetch("/api/v1/auth/registro", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ nombre: "Prueba CSRF HU-11", correo, contrasena }),
      });
      return respuesta.status;
    }, { correo, contrasena });
    expect(registro).toBe(201);

    const login = await realPage.evaluate(async ({ correo, contrasena }) => {
      const respuesta = await fetch("/api/v1/auth/login", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ correo, contrasena }),
      });
      return respuesta.status;
    }, { correo, contrasena });
    expect(login).toBe(200);

    const csrfResponse = realPage.waitForResponse((response) =>
      new URL(response.url()).pathname === rutaCsrf && response.status() === 200);
    await realPage.goto(`${app.url}/app/partidos/nuevo`);
    const csrf = await csrfResponse;
    const cuerpo = await csrf.json();
    expect(cuerpo.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    await expect(realPage.getByRole("heading", { name: "Registrar partido", exact: true })).toBeVisible();
    await expect(realPage.getByLabel("Equipo local", { exact: true })).toBeEnabled();
    await expect(realPage.locator(".partido-mensaje")).toHaveCount(0);
  } finally {
    await context?.close();
    await app.cerrar();
  }
});

test("B14 timeout CSRF real permite reintentar y descarta la respuesta tardía", async ({ page, browserName }) => {
  test.skip(browserName !== "webkit", "El timeout CSRF con respuesta tardía se ejecuta en WebKit.");
  await page.addInitScript(() => {
    const fetchOriginal = window.fetch.bind(window);
    window.__hu11CsrfPendientes = [];
    window.fetch = (input, init = {}) => {
      const url = new URL(typeof input === "string" ? input : input.url, window.location.href);
      if (url.pathname === "/api/v1/auth/csrf" && (init.method ?? "GET") === "GET") {
        return new Promise((resolver) => window.__hu11CsrfPendientes.push({ resolver, signal: init.signal }));
      }
      return fetchOriginal(input, init);
    };
  });

  await page.goto(`${frontend.url}/app/partidos/nuevo`);
  await expect(page.getByRole("heading", { name: "Registrar partido", exact: true })).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.__hu11CsrfPendientes.length)).toBeGreaterThanOrEqual(2);
  await expect.poll(() => page.evaluate(() => window.__hu11CsrfPendientes[0].signal.aborted)).toBe(true);
  const indiceAnterior = await page.evaluate(() => {
    const llamadas = window.__hu11CsrfPendientes;
    return llamadas.reduce((ultimo, llamada, indice) => !llamada.signal.aborted ? indice : ultimo, -1);
  });
  expect(indiceAnterior).toBeGreaterThanOrEqual(1);
  await page.waitForTimeout(15_100);
  const timeoutAbortado = await page.evaluate((indice) => window.__hu11CsrfPendientes[indice].signal.aborted, indiceAnterior);
  expect(timeoutAbortado).toBe(true);
  await expect(page.locator(".partido-mensaje")).toContainText("La preparación de seguridad tardó demasiado.");

  await page.getByRole("button", { name: "Reintentar protección de seguridad", exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.__hu11CsrfPendientes.length)).toBeGreaterThan(indiceAnterior + 1);
  const indiceVigente = await page.evaluate(() => {
    const llamadas = window.__hu11CsrfPendientes;
    return llamadas.reduce((ultimo, llamada, indice) => !llamada.signal.aborted ? indice : ultimo, -1);
  });
  const tokenNuevo = "C".repeat(43);
  await page.evaluate(({ indice, token }) => {
    window.__hu11CsrfPendientes[indice].resolver(new Response(JSON.stringify({ token }), {
      status: 200,
      headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
    }));
  }, { indice: indiceVigente, token: tokenNuevo });
  await expect(page.getByLabel("Equipo local", { exact: true })).toBeEnabled();
  await expect(page.locator(".partido-mensaje")).toHaveCount(0);

  await page.evaluate(({ token }) => {
    for (const llamada of window.__hu11CsrfPendientes) {
      if (llamada.signal.aborted) {
        llamada.resolver(new Response(JSON.stringify({ token }), {
          status: 200,
          headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
        }));
      }
    }
  }, { token: "D".repeat(43) });
  await page.waitForTimeout(50);
  await expect(page.locator(".partido-mensaje")).toHaveCount(0);

  const estado = estados.get(page);
  estado.postHandler = (route) => responder(route, 201, respuestaPartido());
  await completarDatos(page);
  await page.getByRole("button", { name: "Registrar partido", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Partido registrado", exact: true })).toBeVisible();
  expect(estado.postHeaders[0]["x-csrf-token"]).toBe(tokenNuevo);
});

test("B15 una petición CSRF cancelada no altera la obtención posterior", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "La sustitución de una operación CSRF se ejecuta en Chromium.");
  await page.addInitScript(() => {
    const fetchOriginal = window.fetch.bind(window);
    window.__hu11CsrfPendientes = [];
    window.fetch = (input, init = {}) => {
      const url = new URL(typeof input === "string" ? input : input.url, window.location.href);
      if (url.pathname === "/api/v1/auth/csrf" && (init.method ?? "GET") === "GET") {
        return new Promise((resolver) => window.__hu11CsrfPendientes.push({ resolver, signal: init.signal }));
      }
      return fetchOriginal(input, init);
    };
  });

  await page.goto(`${frontend.url}/app/partidos/nuevo`);
  await expect(page.getByRole("heading", { name: "Registrar partido", exact: true })).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.__hu11CsrfPendientes.length)).toBeGreaterThanOrEqual(2);
  const indiceAnterior = await page.evaluate(() => {
    const llamadas = window.__hu11CsrfPendientes;
    return llamadas.reduce((ultimo, llamada, indice) => !llamada.signal.aborted ? indice : ultimo, -1);
  });
  expect(indiceAnterior).toBeGreaterThanOrEqual(1);
  await page.evaluate(() => { history.pushState({}, "", "/app/partidos"); dispatchEvent(new PopStateEvent("popstate")); });
  await expect(page.getByRole("heading", { name: "Mis partidos", exact: true })).toBeVisible();
  await expect.poll(() => page.evaluate((indice) => window.__hu11CsrfPendientes[indice].signal.aborted, indiceAnterior)).toBe(true);

  await page.evaluate(() => { history.pushState({}, "", "/app/partidos/nuevo"); dispatchEvent(new PopStateEvent("popstate")); });
  await expect(page.getByRole("heading", { name: "Registrar partido", exact: true })).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.__hu11CsrfPendientes.length)).toBeGreaterThanOrEqual(4);
  const indiceVigente = await page.evaluate(() => {
    const llamadas = window.__hu11CsrfPendientes;
    return llamadas.reduce((ultimo, llamada, indice) => !llamada.signal.aborted ? indice : ultimo, -1);
  });
  const tokenNuevo = "E".repeat(43);
  await page.evaluate(({ indice, token }) => {
    window.__hu11CsrfPendientes[indice].resolver(new Response(JSON.stringify({ token }), {
      status: 200,
      headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
    }));
  }, { indice: indiceVigente, token: tokenNuevo });
  await expect(page.getByLabel("Equipo local", { exact: true })).toBeEnabled();
  await expect(page.locator(".partido-mensaje")).toHaveCount(0);

  await page.evaluate(({ token, indiceVigente }) => {
    for (let indice = 0; indice < window.__hu11CsrfPendientes.length; indice += 1) {
      if (indice === indiceVigente) continue;
      window.__hu11CsrfPendientes[indice].resolver(new Response(JSON.stringify({ token }), {
        status: 200,
        headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
      }));
    }
  }, { token: "F".repeat(43), indiceVigente });
  await page.waitForTimeout(50);
  await expect(page.locator(".partido-mensaje")).toHaveCount(0);

  const estado = estados.get(page);
  estado.postHandler = (route) => responder(route, 201, respuestaPartido());
  await completarDatos(page);
  await page.getByRole("button", { name: "Registrar partido", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Partido registrado", exact: true })).toBeVisible();
  expect(estado.postHeaders[0]["x-csrf-token"]).toBe(tokenNuevo);
});
