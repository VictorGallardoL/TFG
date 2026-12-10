import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { iniciarStackLogin } from "./fixture-login.mjs";
import { aislarNavegacion, claveFicticia, rellenarRegistro } from "./fixture-registro.mjs";

const rutaPerfil = "/api/v1/perfil";
const rutaSesion = "/api/v1/auth/sesion";
const rutaLogin = "/api/v1/auth/login";
const rutaLogout = "/api/v1/auth/logout";
let app;

test.beforeAll(async () => { app = await iniciarStackLogin(); });
test.afterAll(async () => { await app?.cerrar(); });
test.beforeEach(async ({ page }) => { await aislarNavegacion(page, app.url); });

function esRuta(respuesta, ruta, metodo) {
  return new URL(respuesta.url()).pathname === ruta
    && (!metodo || respuesta.request().method() === metodo);
}

async function registrar(page, nombre = "Cuenta ficticia HU-06") {
  const correo = `hu06-${randomUUID()}@example.test`;
  await page.goto(app.url + "/registro");
  const formulario = await rellenarRegistro(page, { nombre, correo, clave: claveFicticia });
  const alta = page.waitForResponse((respuesta) => esRuta(respuesta, "/api/v1/auth/registro", "POST"));
  await formulario.enviar.click();
  expect((await alta).status()).toBe(201);
  await expect(page.getByText("Tu cuenta se ha creado correctamente.")).toBeVisible();
  return { nombre, correo };
}

async function iniciarSesion(page, cuenta) {
  await page.goto(app.url + "/login");
  await page.getByLabel("Correo electrónico", { exact: true }).fill(cuenta.correo);
  await page.getByLabel("Contraseña", { exact: true }).fill(claveFicticia);
  const login = page.waitForResponse((respuesta) => esRuta(respuesta, rutaLogin, "POST"));
  await page.getByRole("button", { name: "Iniciar sesión", exact: true }).click();
  const respuesta = await login;
  expect(respuesta.status()).toBe(200);
  await expect(page).toHaveURL(app.url + "/app");
  await expect(page.getByRole("heading", { name: "Panel principal", exact: true })).toBeVisible();
}

async function crearSesion(page, nombre) {
  const cuenta = await registrar(page, nombre);
  await iniciarSesion(page, cuenta);
  return cuenta;
}

async function abrirPerfil(page) {
  const consulta = page.waitForResponse((respuesta) => esRuta(respuesta, rutaPerfil, "GET"));
  await page.getByRole("link", { name: "Mi perfil", exact: true }).click();
  return consulta;
}

async function cerrarSesion(page) {
  const cierre = page.waitForResponse((respuesta) => esRuta(respuesta, rutaLogout, "POST"));
  await page.getByRole("button", { name: "Cerrar sesión", exact: true }).click();
  const respuesta = await cierre;
  expect(respuesta.status()).toBe(204);
  await expect(page).toHaveURL(app.url + "/");
}

test("HU06-E01 navegación y perfil solo lectura devuelve los datos actuales", async ({ page }) => {
  const cuenta = await crearSesion(page, "Cuenta de lectura HU-06");
  const respuesta = await abrirPerfil(page);
  expect(respuesta.status()).toBe(200);
  expect(respuesta.headers()["cache-control"]).toBe("no-store");
  await expect(page.getByRole("heading", { name: "Mi perfil", exact: true })).toBeVisible();
  await expect(page.getByText(cuenta.nombre, { exact: true })).toBeVisible();
  await expect(page.getByText(cuenta.correo, { exact: true })).toBeVisible();
  await expect(page.locator(".perfil-datos input, .perfil-datos textarea, .perfil-datos select")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Editar datos", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Editar datos", exact: true }).click();
  await expect(page.getByLabel("Nombre", { exact: true })).toBeVisible();
  await expect(page.getByLabel("Correo electrónico", { exact: true })).toBeVisible();
  expect(await page.evaluate(() => ({
    local: Object.keys(localStorage),
    session: Object.keys(sessionStorage),
  }))).toEqual({ local: [], session: [] });
});

test("HU06-E02 conexión, HTTP 500, respuesta malformada y retry satisfactorio", async ({ page }) => {
  const cuenta = await crearSesion(page, "Cuenta de reintento HU-06");
  let modo = "conexion";
  await page.route(`**${rutaPerfil}`, async (route) => {
    if (modo === "conexion") return route.abort("failed");
    if (modo === "servidor") {
      return route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ mensaje: "detalle-interno-oculto" }) });
    }
    if (modo === "malformada") return route.fulfill({ status: 200, contentType: "application/json", body: "{" });
    return route.continue();
  });

  await page.getByRole("link", { name: "Mi perfil", exact: true }).click();
  await expect(page.getByRole("alert").getByText(/No se pudo cargar tu perfil/)).toBeVisible();
  expect(await page.locator(".perfil-error").innerText()).not.toContain("detalle-interno-oculto");

  modo = "servidor";
  const errorServidor = page.waitForResponse((respuesta) => esRuta(respuesta, rutaPerfil, "GET"));
  await page.getByRole("button", { name: "Reintentar", exact: true }).click();
  expect((await errorServidor).status()).toBe(500);
  await expect(page.getByRole("alert").getByText(/No se pudo cargar tu perfil/)).toBeVisible();

  modo = "malformada";
  const respuestaMalformada = page.waitForResponse((respuesta) => esRuta(respuesta, rutaPerfil, "GET"));
  await page.getByRole("button", { name: "Reintentar", exact: true }).click();
  expect((await respuestaMalformada).status()).toBe(200);
  await expect(page.getByRole("alert").getByText(/No se pudo cargar tu perfil/)).toBeVisible();

  modo = "normal";
  const reintento = page.waitForResponse((respuesta) => esRuta(respuesta, rutaPerfil, "GET"));
  await page.getByRole("button", { name: "Reintentar", exact: true }).click();
  expect((await reintento).status()).toBe(200);
  await expect(page.getByText(cuenta.nombre, { exact: true })).toBeVisible();
  await expect(page.getByText(cuenta.correo, { exact: true })).toBeVisible();
});

test("HU06-E03 el plazo de consulta termina en un error recuperable", async ({ page }) => {
  const cuenta = await crearSesion(page, "Cuenta de timeout HU-06");
  const gate = app.retenerConsultasPerfil();
  const iniciadoEn = Date.now();
  const eventos = [];
  page.on("request", (peticion) => {
    if (new URL(peticion.url()).pathname === rutaPerfil) eventos.push({ evento: "request", ms: Date.now() - iniciadoEn });
  });
  page.on("requestfailed", (peticion) => {
    if (new URL(peticion.url()).pathname === rutaPerfil) {
      const fallo = { evento: "requestfailed", error: peticion.failure()?.errorText, ms: Date.now() - iniciadoEn };
      eventos.push(fallo);
    }
  });
  page.on("response", (respuesta) => {
    if (esRuta(respuesta, rutaPerfil, "GET")) eventos.push({ evento: "response", status: respuesta.status(), ms: Date.now() - iniciadoEn });
  });
  await page.evaluate(() => {
    window.hu06TimeoutSignals = [];
    window.hu06PerfilFetchSignals = [];
    const fetchOriginal = window.fetch.bind(window);
    window.fetch = (input, init) => {
      const url = new URL(typeof input === "string" ? input : input.url, location.href);
      const metodo = (init?.method ?? input?.method ?? "GET").toUpperCase();
      if (url.pathname === "/api/v1/perfil" && metodo === "GET") {
        const signal = init?.signal ?? input?.signal;
        const registro = {
          secuencia: window.hu06PerfilFetchSignals.length + 1,
          ruta: url.pathname,
          metodo,
          iniciadaEn: performance.now(),
          abortadaAlIniciar: Boolean(signal?.aborted),
          abortada: Boolean(signal?.aborted),
          abortoEn: signal?.aborted ? performance.now() : null,
        };
        signal?.addEventListener("abort", () => {
          registro.abortada = signal.aborted;
          registro.abortoEn = performance.now();
        }, { once: true });
        window.hu06PerfilFetchSignals.push(registro);
      }
      return fetchOriginal(input, init);
    };
    const crearTimeout = AbortSignal.timeout.bind(AbortSignal);
    AbortSignal.timeout = (ms) => {
      const signal = crearTimeout(ms);
      signal.addEventListener("abort", () => window.hu06TimeoutSignals.push({ ms, ocurridoEn: performance.now() }));
      return signal;
    };
  });
  try {
    await page.getByRole("link", { name: "Mi perfil", exact: true }).click();
    await gate.esperarLlegada;
    eventos.push({ evento: "servidor-recibio-request-pendiente", ms: Date.now() - iniciadoEn });
    await expect(page.locator(".perfil-estado")).toBeVisible();
    await expect(page.getByRole("alert").getByText(/No se pudo cargar tu perfil/)).toBeVisible({ timeout: 20_000 });
    eventos.push({ evento: "error-visible", ms: Date.now() - iniciadoEn });
    expect(Date.now() - iniciadoEn).toBeGreaterThanOrEqual(14_000);

    const senalesPerfil = await page.evaluate(() => window.hu06PerfilFetchSignals);
    expect(senalesPerfil).toHaveLength(2);
    const [limpiezaStrictMode, timeoutPerfil] = senalesPerfil;
    expect(limpiezaStrictMode.secuencia).toBe(1);
    expect(limpiezaStrictMode.abortadaAlIniciar).toBe(false);
    expect(limpiezaStrictMode.abortada).toBe(true);
    expect(limpiezaStrictMode.abortoEn - limpiezaStrictMode.iniciadaEn).toBeLessThan(1_000);
    expect(timeoutPerfil.secuencia).toBe(2);
    expect(timeoutPerfil.abortadaAlIniciar).toBe(false);
    expect(timeoutPerfil.abortada).toBe(true);
    expect(timeoutPerfil.abortoEn - timeoutPerfil.iniciadaEn).toBeGreaterThanOrEqual(14_000);
    console.info("HU06-E03 señales fetch GET perfil", JSON.stringify(senalesPerfil));
    console.info("HU06-E03 cierres response fixture (diagnóstico)", JSON.stringify(gate.cierresRespuesta()));
    const señalesTimeout = await page.evaluate(() => window.hu06TimeoutSignals);
    expect(señalesTimeout.some((señal) => señal.ms === 15_000)).toBe(true);

    gate.liberar();
    await expect(page.locator(".perfil-datos")).toHaveCount(0);
    await expect(page.getByText(cuenta.correo, { exact: true })).toHaveCount(0);

    const respuestaRetry = page.waitForResponse((respuesta) => esRuta(respuesta, rutaPerfil, "GET") && respuesta.status() === 200);
    await page.getByRole("button", { name: "Reintentar", exact: true }).click();
    expect((await respuestaRetry).status()).toBe(200);
    await expect(page.getByText(cuenta.nombre, { exact: true })).toBeVisible();
    await expect(page.getByText(cuenta.correo, { exact: true })).toBeVisible();
    await expect(page.getByRole("alert").getByText(/No se pudo cargar tu perfil/)).toHaveCount(0);
  } catch (error) {
    const señalesTimeout = await page.evaluate(() => window.hu06TimeoutSignals);
    throw new Error(`${error.message}; elapsed=${Date.now() - iniciadoEn}ms, timeout signals=${JSON.stringify(señalesTimeout)}, events=${JSON.stringify(eventos)}`);
  } finally {
    gate.liberar();
  }
});

test("HU06-E04 un 401 del perfil revalida sesión y no genera un bucle", async ({ page }) => {
  const cuenta = await crearSesion(page, "Cuenta de sesiÃ³n vigente HU-06");
  let perfiles = 0;
  let fase = "esperando_401";
  await page.route(`**${rutaPerfil}`, async (route) => {
    perfiles += 1;
    if (fase !== "perfil_actual") {
      return route.fulfill({ status: 401, contentType: "application/json", body: JSON.stringify({ mensaje: "SesiÃ³n invÃ¡lida." }) });
    }
    return route.continue();
  });

  const respuestasPerfil = [];
  const respuestasSesion = [];
  const solicitudesSesionTras401 = [];
  const respuestasSesionTras401 = [];
  const peticionesFallidas = [];
  let perfil401Observado = false;
  const primera401 = Promise.withResolvers();
  const primeraRespuestaRevalidacion = Promise.withResolvers();
  page.on("response", (respuesta) => {
    if (esRuta(respuesta, rutaPerfil, "GET")) {
      respuestasPerfil.push(respuesta.status());
      if (respuesta.status() === 401 && !perfil401Observado) {
        perfil401Observado = true;
        fase = "esperando_revalidacion";
        primera401.resolve(respuesta);
      }
    }
    if (esRuta(respuesta, rutaSesion, "GET")) {
      respuestasSesion.push(respuesta.status());
      if (solicitudesSesionTras401.includes(respuesta.request())) {
        respuestasSesionTras401.push(respuesta.status());
        if (respuesta.status() === 200 && fase === "esperando_revalidacion") {
          fase = "perfil_actual";
          primeraRespuestaRevalidacion.resolve(respuesta);
        }
      }
    }
  });
  page.on("request", (peticion) => {
    if (fase !== "esperando_revalidacion" || new URL(peticion.url()).pathname !== rutaSesion || peticion.method() !== "GET") return;
    solicitudesSesionTras401.push(peticion);
  });
  page.on("requestfailed", (peticion) => {
    const ruta = new URL(peticion.url()).pathname;
    if (ruta === rutaPerfil || ruta === rutaSesion) {
      peticionesFallidas.push({ ruta, error: peticion.failure()?.errorText });
    }
  });
  const consultaVigente = page.waitForResponse((respuesta) => esRuta(respuesta, rutaPerfil, "GET") && respuesta.status() === 200);
  await page.getByRole("link", { name: "Mi perfil", exact: true }).click();
  try {
    expect((await primera401.promise).status()).toBe(401);
    expect((await primeraRespuestaRevalidacion.promise).status()).toBe(200);
    expect((await consultaVigente).status()).toBe(200);
  } catch (error) {
    throw new Error(`${error.message}; fase=${fase}, GET perfil statuses=${JSON.stringify(respuestasPerfil)}, GET auth/sesion statuses=${JSON.stringify(respuestasSesion)}, auth/sesion requests after profile 401=${solicitudesSesionTras401.length}, auth/sesion responses after profile 401=${JSON.stringify(respuestasSesionTras401)}, failed requests=${JSON.stringify(peticionesFallidas)}, route handler count=${perfiles}`);
  }
  await expect(page.getByText(cuenta.correo, { exact: true })).toBeVisible();
  expect(respuestasPerfil).toContain(401);
  expect(respuestasPerfil).toContain(200);
  expect(solicitudesSesionTras401.length).toBeGreaterThanOrEqual(1);
  expect(respuestasSesionTras401).toContain(200);
  expect(fase).toBe("perfil_actual");
  expect(perfiles).toBeLessThanOrEqual(4);
});
test("HU06-E05 un 401 antiguo después de iniciar otra cuenta consulta la sesión nueva", async ({ page, context }) => {
  const cuentaAnterior = await registrar(page, "Cuenta anterior HU-06");
  const segundaPestana = await context.newPage();
  await aislarNavegacion(segundaPestana, app.url);
  const cuentaNueva = await registrar(segundaPestana, "Cuenta nueva HU-06");
  await iniciarSesion(page, cuentaAnterior);

  const solicitudPerfil = Promise.withResolvers();
  const liberar401 = Promise.withResolvers();
  let contextoNuevaCuenta = false;
  const solicitudesAntiguas = [];
  let perfiles = 0;
  await page.route(`**${rutaPerfil}`, async (route) => {
    perfiles += 1;
    if (!contextoNuevaCuenta) {
      solicitudPerfil.resolve();
      solicitudesAntiguas.push(route);
      await liberar401.promise;
      return route.fulfill({ status: 401, contentType: "application/json", body: JSON.stringify({ mensaje: "Respuesta antigua." }) }).catch(() => {});
    }
    return route.continue();
  });

  try {
    await page.getByRole("link", { name: "Mi perfil", exact: true }).click();
    await solicitudPerfil.promise;

    await segundaPestana.goto(app.url + "/app");
    await expect(segundaPestana.getByRole("heading", { name: "Panel principal", exact: true })).toBeVisible();
    await cerrarSesion(segundaPestana);
    await iniciarSesion(segundaPestana, cuentaNueva);

    const respuestasPerfil = [];
    const respuestasSesion = [];
    page.on("response", (respuesta) => {
      if (esRuta(respuesta, rutaPerfil, "GET")) respuestasPerfil.push(respuesta.status());
      if (esRuta(respuesta, rutaSesion, "GET")) respuestasSesion.push(respuesta.status());
    });
    const respuesta401 = page.waitForResponse((respuesta) => esRuta(respuesta, rutaPerfil, "GET") && respuesta.status() === 401);
    const revalidacion = page.waitForResponse((respuesta) => esRuta(respuesta, rutaSesion, "GET"));
    const consultaNueva = page.waitForResponse((respuesta) => esRuta(respuesta, rutaPerfil, "GET") && respuesta.status() === 200);
    contextoNuevaCuenta = true;
    liberar401.resolve();
    try {
      expect((await respuesta401).status()).toBe(401);
      expect((await revalidacion).status()).toBe(200);
      expect((await consultaNueva).status()).toBe(200);
    } catch (error) {
      throw new Error(`${error.message}; GET perfil count/status=${JSON.stringify(respuestasPerfil)}, GET auth/sesion count/status=${JSON.stringify(respuestasSesion)}, route handler count=${perfiles}, retenciones antiguas=${solicitudesAntiguas.length}`);
    }
    await expect(page.getByText(cuentaNueva.correo, { exact: true })).toBeVisible();
    await expect(page.getByText(cuentaAnterior.correo, { exact: true })).toHaveCount(0);
    expect(respuestasPerfil).toContain(401);
    expect(respuestasPerfil).toContain(200);
  } finally {
    liberar401.resolve();
    await segundaPestana.close();
  }
});

test("HU06-E06 navegar fuera cancela la petición y Atrás vuelve a consultar el perfil", async ({ page }) => {
  const cuenta = await crearSesion(page, "Cuenta navegación HU-06");
  const solicitudInicial = Promise.withResolvers();
  const liberarSolicitud = Promise.withResolvers();
  let perfiles = 0;
  await page.route(`**${rutaPerfil}`, async (route) => {
    perfiles += 1;
    if (perfiles === 1) {
      solicitudInicial.resolve();
      await liberarSolicitud.promise;
      await route.fulfill({ status: 200, json: { nombre: "Respuesta obsoleta", correo: "obsoleto@example.test" } }).catch(() => {});
      return;
    }
    await route.continue();
  });

  try {
    await page.getByRole("link", { name: "Mi perfil", exact: true }).click();
    await solicitudInicial.promise;
    await page.getByRole("link", { name: "Mis partidos", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Mis partidos", exact: true })).toBeVisible();
    liberarSolicitud.resolve();
    await expect(page.getByText("obsoleto@example.test", { exact: true })).toHaveCount(0);

    const nuevaConsulta = page.waitForResponse((respuesta) => esRuta(respuesta, rutaPerfil, "GET") && respuesta.status() === 200);
    await page.goBack();
    await nuevaConsulta;
    await expect(page.getByRole("heading", { name: "Mi perfil", exact: true })).toBeVisible();
    await expect(page.getByText(cuenta.correo, { exact: true })).toBeVisible();
  } finally {
    liberarSolicitud.resolve();
  }
});

test("HU06-E07 logout correcto cancela la consulta pendiente y oculta el panel", async ({ page }) => {
  await crearSesion(page, "Cuenta logout HU-06");
  const solicitudInicial = Promise.withResolvers();
  const liberarSolicitud = Promise.withResolvers();
  await page.route(`**${rutaPerfil}`, async (route) => {
    solicitudInicial.resolve();
    await liberarSolicitud.promise;
    await route.fulfill({ status: 200, json: { nombre: "No mostrar tras logout", correo: "cerrada@example.test" } }).catch(() => {});
  });

  try {
    await page.getByRole("link", { name: "Mi perfil", exact: true }).click();
    await solicitudInicial.promise;
    await cerrarSesion(page);
    liberarSolicitud.resolve();
    await expect(page.locator(".panel-layout")).toHaveCount(0);
    await expect(page.getByText("cerrada@example.test", { exact: true })).toHaveCount(0);
  } finally {
    liberarSolicitud.resolve();
  }
});

test("HU06-E08 logout fallido oculta los datos hasta una lectura nueva de la sesión", async ({ page }) => {
  const cuenta = await crearSesion(page, "Cuenta logout fallido HU-06");
  const primera = await abrirPerfil(page);
  expect(primera.status()).toBe(200);
  await expect(page.getByText(cuenta.correo, { exact: true })).toBeVisible();

  const sesionPostLogoutIniciada = Promise.withResolvers();
  const liberarSesionPostLogout = Promise.withResolvers();
  const perfilPostLogoutIniciado = Promise.withResolvers();
  const liberarPerfilesPostLogout = Promise.withResolvers();
  let logoutIniciado = false;
  await page.route(`**${rutaSesion}`, async (route) => {
    if (route.request().method() !== "GET" || !logoutIniciado) return route.continue();
    sesionPostLogoutIniciada.resolve();
    await liberarSesionPostLogout.promise;
    await route.continue();
  });
  await page.route(`**${rutaPerfil}`, async (route) => {
    if (route.request().method() !== "GET" || !logoutIniciado) return route.continue();
    perfilPostLogoutIniciado.resolve();
    await liberarPerfilesPostLogout.promise;
    await route.continue();
  });
  await page.route(`**${rutaLogout}`, (route) => {
    return route.fulfill({
      status: 500,
      contentType: "application/json",
      body: JSON.stringify({ mensaje: "error interno oculto" }),
    });
  });

  try {
    const respuestaLogout = page.waitForResponse((respuesta) => esRuta(respuesta, rutaLogout, "POST"));
    logoutIniciado = true;
    await page.getByRole("button", { name: "Cerrar sesión", exact: true }).click();
    expect((await respuestaLogout).status()).toBe(500);
    await expect(page.getByText(/No se pudo cerrar tu sesión/)).toBeVisible();
    await sesionPostLogoutIniciada.promise;
    await expect(page.getByRole("status").filter({ hasText: "Se han ocultado los datos del perfil hasta confirmar el estado de la sesión" })).toBeVisible();
    await expect(page.getByText(cuenta.correo, { exact: true })).toHaveCount(0);

    const respuestaSesion = page.waitForResponse((respuesta) => esRuta(respuesta, rutaSesion, "GET"));
    liberarSesionPostLogout.resolve();
    expect((await respuestaSesion).status()).toBe(200);
    await perfilPostLogoutIniciado.promise;
    await expect(page.getByText(cuenta.correo, { exact: true })).toHaveCount(0);

    const lecturaPerfil = page.waitForResponse((respuesta) => esRuta(respuesta, rutaPerfil, "GET"));
    liberarPerfilesPostLogout.resolve();
    expect((await lecturaPerfil).status()).toBe(200);
    await expect(page.getByText(cuenta.correo, { exact: true })).toBeVisible();
    expect(await page.getByRole("alert").innerText()).not.toContain("error interno oculto");
  } finally {
    liberarSesionPostLogout.resolve();
    liberarPerfilesPostLogout.resolve();
  }
});

test("HU06-E09 móvil, teclado, foco visible y contraste del botón Reintentar", async ({ page }) => {
  await crearSesion(page, "Cuenta accesible HU-06");
  await page.setViewportSize({ width: 375, height: 812 });
  const respuestasPerfil = [];
  const respuestasSesion = [];
  const peticionesPerfil = [];
  let entradasRutaPerfil = 0;
  page.on("request", (peticion) => {
    if (new URL(peticion.url()).pathname === rutaPerfil) peticionesPerfil.push("started");
  });
  page.on("requestfailed", (peticion) => {
    if (new URL(peticion.url()).pathname === rutaPerfil) peticionesPerfil.push(`failed:${peticion.failure()?.errorText}`);
  });
  page.on("response", (respuesta) => {
    if (esRuta(respuesta, rutaPerfil, "GET")) respuestasPerfil.push(respuesta.status());
    if (esRuta(respuesta, rutaSesion, "GET")) respuestasSesion.push(respuesta.status());
  });
  await page.route(`**${rutaPerfil}`, (route) => {
    entradasRutaPerfil += 1;
    return route.fulfill({
      status: 500,
      contentType: "application/json",
      body: JSON.stringify({ mensaje: "Fallo ficticio." }),
    });
  });
  let respuestaPerfil;
  try {
    const abrirNavegacion = page.getByRole("button", { name: /Abrir navegaci/ });
    await abrirNavegacion.focus();
    await page.keyboard.press("Enter");
    await expect(abrirNavegacion).toHaveAttribute("aria-expanded", "true");
    await expect(page.getByRole("link", { name: "Mi perfil", exact: true })).toBeVisible();
    const consulta = page.waitForResponse((respuesta) => esRuta(respuesta, rutaPerfil, "GET"), { timeout: 8_000 });
    await page.getByRole("link", { name: "Mi perfil", exact: true }).click();
    respuestaPerfil = await consulta;
  } catch (error) {
    throw new Error(`${error.message}; GET perfil responses=${JSON.stringify(respuestasPerfil)}, GET auth/sesion responses=${JSON.stringify(respuestasSesion)}, profile requests=${JSON.stringify(peticionesPerfil)}, route entries=${entradasRutaPerfil}`);
  }
  expect(respuestaPerfil.status()).toBe(500);
  const reintentar = page.getByRole("button", { name: "Reintentar", exact: true });
  await expect(reintentar).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);

  await page.keyboard.press("Tab");
  for (let indice = 0; indice < 30 && !(await reintentar.evaluate((elemento) => elemento === document.activeElement)); indice += 1) {
    await page.keyboard.press("Tab");
  }
  await expect(reintentar).toBeFocused();
  expect(await reintentar.evaluate((elemento) => elemento.matches(":focus-visible"))).toBe(true);
  const contraste = await reintentar.evaluate((elemento) => {
    const canales = (color) => color.match(/[\d.]+/g).slice(0, 3).map(Number).map((valor) => {
      const lineal = valor / 255;
      return lineal <= 0.04045 ? lineal / 12.92 : ((lineal + 0.055) / 1.055) ** 2.4;
    });
    const colorTexto = canales(getComputedStyle(elemento).color);
    const colorFondo = canales(getComputedStyle(elemento).backgroundColor);
    const luminancia = (rgb) => 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
    const [claro, oscuro] = [luminancia(colorTexto), luminancia(colorFondo)].sort((a, b) => b - a);
    return (claro + 0.05) / (oscuro + 0.05);
  });
  expect(contraste).toBeGreaterThanOrEqual(4.5);

  const solicitudRetry = page.waitForResponse((respuesta) => esRuta(respuesta, rutaPerfil, "GET"));
  await page.keyboard.press("Enter");
  expect((await solicitudRetry).status()).toBe(500);
});

test("HU06-E10 pageshow real diferencia BFCache del evento simulado", async ({ page }) => {
  await page.addInitScript(() => {
    window.hu06PageShow = [];
    window.addEventListener("pageshow", (evento) => {
      window.hu06PageShow.push({ persistido: evento.persisted, ruta: location.pathname });
    });
  });
  const cuenta = await crearSesion(page, "Cuenta BFCache HU-06");
  await abrirPerfil(page);
  const revalidacion = page.waitForResponse((respuesta) => esRuta(respuesta, rutaSesion, "GET"));
  await page.evaluate(() => location.assign("/"));
  await expect(page).toHaveURL(app.url + "/");
  await page.goBack();
  expect((await revalidacion).status()).toBe(200);
  await expect(page).toHaveURL(app.url + "/app/perfil");
  await expect(page.getByText(cuenta.correo, { exact: true })).toBeVisible();
  const eventosReales = await page.evaluate(() => window.hu06PageShow);
  expect(eventosReales.some((evento) => evento.ruta === "/app/perfil")).toBe(true);
  test.info().annotations.push({
    type: "BFCache real",
    description: eventosReales.some((evento) => evento.ruta === "/app/perfil" && evento.persistido)
      ? "pageshow.persisted=true observado en una restauración real"
      : "El navegador restauró/navegó la página pero no informó BFCache (persisted=false)",
  });
});

test("HU06-E11 dispatch sintético pageshow.persisted no se confunde con BFCache real", async ({ page }) => {
  const cuenta = await crearSesion(page, "Cuenta evento sintético HU-06");
  await abrirPerfil(page);
  const revalidacion = page.waitForResponse((respuesta) => esRuta(respuesta, rutaSesion, "GET"));
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })));
  expect((await revalidacion).status()).toBe(200);
  await expect(page.getByText(cuenta.correo, { exact: true })).toBeVisible();
  test.info().annotations.push({
    type: "pageshow simulado",
    description: "Evento dispatchEvent creado por la prueba; no representa una restauración BFCache real.",
  });
});
