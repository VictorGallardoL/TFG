import { expect, test } from "@playwright/test";
import { aislarNavegacion, iniciarFrontendAislado } from "./fixture-registro.mjs";
import playwrightConfig from "./playwright.config.mjs";

const perfil = { nombre: "Cuenta ficticia HU08", correo: "hu08@example.test" };
const claveActual = "ClaveActualFicticia1!";
const claveNueva = "NuevaClaveFicticia2!";
const labels = ["Contraseña actual", "Nueva contraseña", "Confirma la nueva contraseña"];
const toggles = ["Mostrar contraseña actual", "Mostrar nueva contraseña", "Mostrar confirmación de contraseña"];
const perfilRuta = "/api/v1/perfil";
const csrfRuta = "/api/v1/auth/csrf";
const sesionRuta = "/api/v1/auth/sesion";
const cambioRuta = "/api/v1/perfil/contrasena";
const logoutRuta = "/api/v1/auth/logout";
const loginRuta = "/api/v1/auth/login";
const PLAZO_NATIVO_MS = 15_000;
const PREAVISO_NATIVO_MS = 12_000;
// Three seconds permit browser event-loop scheduling and Playwright's observable DOM signal.
const TOLERANCIA_NATIVA_MS = 3_000;

function diferida() {
  let resolver;
  const promesa = new Promise((resolve) => { resolver = resolve; });
  return { promesa, resolver };
}

async function retenerRuta(page, ruta, llegada, liberacion, respuesta = { status: 200, json: {} }, registrar) {
  await page.route("**/api/v1/**", async (route) => {
    if (new URL(route.request().url()).pathname !== ruta) return route.fallback();
    registrar?.();
    llegada.resolver();
    await liberacion.promesa;
    await route.fulfill(respuesta).catch(() => {});
  });
}

async function instalarFetchSuspendido(page, path, method, phase = "fetch", statusInicial = 200) {
  await page.addInitScript(({ pathObjetivo, metodoObjetivo, fase, statusInicial }) => {
    const w = window;
    w.__hu08 = { requests: [] };
    w.__hu08Armed = false;
    w.__hu08Armar = () => { w.__hu08Armed = true; };
    const fetchOriginal = window.fetch.bind(window);
    window.fetch = (input, init = {}) => {
      const url = new URL(typeof input === "string" ? input : input.url, location.href);
      if (!w.__hu08Armed || url.pathname !== pathObjetivo || (init.method ?? "GET").toUpperCase() !== metodoObjetivo) return fetchOriginal(input, init);
      let resolver;
      const pendiente = new Promise((resolve) => { resolver = resolve; });
      const faseSolicitud = Array.isArray(fase) ? (fase[w.__hu08.requests.length] ?? fase.at(-1)) : fase;
      const request = { aborted: false, resolver, phase: faseSolicitud };
      init.signal?.addEventListener("abort", () => { request.aborted = true; }, { once: true });
      w.__hu08.requests.push(request);
      if (faseSolicitud === "json") return Promise.resolve({ status: statusInicial, json: () => pendiente });
      return pendiente;
    };
    w.__hu08Liberar = (index, status, body) => {
      const r = w.__hu08.requests[index];
      if (r?.resolver) r.resolver({ status, json: async () => body, text: async () => JSON.stringify(body) });
    };
  }, { pathObjetivo: path, metodoObjetivo: method, fase: phase, statusInicial });
}

async function liberarFetch(page, index, status = 200, body = {}) {
  await page.evaluate(({ i, s, b }) => {
    const r = window.__hu08?.requests[i];
    if (!r) return;
    if (r.phase === "json") r.resolver(b);
    else window.__hu08Liberar(i, s, b);
  }, { i: index, s: status, b: body });
}

async function liberarIdentidadSuspendida(page, index, status = 200, body = {}) {
  await page.evaluate(({ i, s, b }) => {
    const request = window.__hu08?.requests[i];
    if (!request) return;
    request.resolver({ status: s, json: async () => b, text: async () => JSON.stringify(b) });
  }, { i: index, s: status, b: body });
}

async function requestsSuspendidas(page) {
  return page.evaluate(() => (window.__hu08?.requests ?? []).map(({ aborted }) => ({ aborted })));
}

async function armarFetch(page) { await page.evaluate(() => window.__hu08Armar?.()); }

async function esperarAvisoStatus(page, texto, exacto = false) {
  const status = page.getByRole("status").filter({ hasText: texto });
  if (exacto) await expect(status).toHaveText(texto);
  else await expect(status).toContainText(texto);
  return status;
}

function alertaActiva(page, texto) {
  return page.locator('[role="alert"]:visible').filter({ hasText: texto });
}

async function calcularContrasteRenderizado(locator) {
  return locator.evaluate((node) => {
    const parse = (s) => { const m = s.match(/rgba?\(([^)]+)\)/); if (!m) return null; const p = m[1].replace(/\//g, ",").split(/[ ,]+/).filter(Boolean).map(Number); return [p[0], p[1], p[2], p[3] ?? 1]; };
    const blend = (f, b) => f.map((v, i) => i === 3 ? 1 : v * f[3] + b[i] * (1 - f[3]));
    const luminance = (c) => c.slice(0, 3).map((v) => { const x = v / 255; return x <= .04045 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4; }).reduce((a, x, i) => a + x * [.2126, .7152, .0722][i], 0);
    let bg = [255, 255, 255, 1]; const chain = []; for (let p = node; p && p !== document.documentElement; p = p.parentElement) chain.unshift(p);
    for (const p of chain) { const c = parse(getComputedStyle(p).backgroundColor); if (c) bg = blend(c, bg); }
    const fg = parse(getComputedStyle(node).color); if (!fg) return 0;
    const a = luminance(blend(fg, bg)), b = luminance(bg); return (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
  });
}

async function privacidadObservable(page, secretos) {
  return page.evaluate(async (markers) => {
    let indexedDbSecret = false;
    const indexedDbApiAvailable = typeof indexedDB.databases === "function";
    const databases = indexedDbApiAvailable ? await indexedDB.databases() : [];
    for (const descriptor of databases) {
      if (!descriptor.name) continue;
      const db = await new Promise((resolve) => {
        const request = indexedDB.open(descriptor.name);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => resolve(null);
        request.onblocked = () => resolve(null);
      });
      if (!db) continue;
      for (const storeName of [...db.objectStoreNames]) {
        await new Promise((resolve) => {
          const transaction = db.transaction(storeName, "readonly"); const request = transaction.objectStore(storeName).openCursor();
          request.onsuccess = () => {
            const cursor = request.result;
            if (!cursor) return resolve();
            let value;
            try { value = JSON.stringify(cursor.value); } catch { value = String(cursor.value); }
            const material = `${String(cursor.key)} ${value}`;
            if (markers.some((marker) => material.includes(marker))) indexedDbSecret = true;
            cursor.continue();
          };
          request.onerror = () => resolve();
        });
      }
      db.close();
    }
    const storage = `${JSON.stringify(localStorage)} ${JSON.stringify(sessionStorage)}`;
    const dom = `${location.href} ${document.body.innerText} ${[...document.querySelectorAll("input")].map((node) => node.value).join(" ")}`;
    return {
      storageSecret: markers.some((marker) => storage.includes(marker)),
      domSecret: markers.some((marker) => dom.includes(marker)),
      indexedDbSecret,
      indexedDbApiAvailable,
      storageEmpty: localStorage.length === 0 && sessionStorage.length === 0,
    };
  }, secretos);
}

function estado() {
  return { puts: 0, gets: 0, csrf: 0, logout: 0, sesiones: 0, putRespuesta: 204, csrfRespuesta: 200, sesionRespuesta: 200, logoutRespuesta: 204, sesionId: "hu08-fixture", perfil: { ...perfil } };
}

async function preparar(page, sobreescribir = {}) {
  const api = Object.assign(estado(), sobreescribir);
  await aislarNavegacion(page, app.url);
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === sesionRuta) {
      api.sesiones++;
      return route.fulfill({ status: api.sesionRespuesta, json: api.sesionRespuesta === 200 ? { usuario: { id: api.sesionId, rol: "USER" } } : { codigo: "NO_AUTENTICADO" } });
    }
    if (path === csrfRuta) {
      api.csrf++;
      return route.fulfill({ status: api.csrfRespuesta, json: api.csrfRespuesta === 200 ? { token: "token-ficticio-hu08" } : { codigo: "CSRF_INVALIDO" } });
    }
    if (path === perfilRuta && request.method() === "GET") {
      api.gets++;
      return route.fulfill({ status: 200, json: api.perfil });
    }
    if (path === perfilRuta && request.method() === "PUT") return route.fulfill({ status: 204 });
    if (path === cambioRuta && request.method() === "PUT") {
      api.puts++;
      api.bodyKeys = Object.keys(request.postDataJSON() ?? {}).sort();
      api.csrfHeaderExpected = request.headers()["x-csrf-token"] === "token-vigente";
      return route.fulfill({ status: api.putRespuesta, json: api.putRespuesta === 204 ? undefined : { codigo: api.codigo ?? "DATOS_INVALIDOS" } });
    }
    if (path === loginRuta && request.method() === "POST" && api.loginEnabled) {
      api.sesionId = "hu08-account-b";
      api.sesionRespuesta = 200;
      api.perfil = { nombre: "Cuenta ficticia B", correo: "cuenta-b@example.test" };
      return route.fulfill({ status: 200, json: { usuario: { id: api.sesionId, rol: "USER" } } });
    }
    if (path === logoutRuta) {
      api.logout++;
      return route.fulfill({ status: api.logoutRespuesta });
    }
    return route.fulfill({ status: 404, json: { codigo: "NO_ENCONTRADO" } });
  });
  await page.goto(app.url + "/app/perfil");
  await expect(page.getByText(perfil.correo, { exact: true })).toBeVisible();
  return api;
}

async function abrirSeguridad(page) {
  await page.getByRole("button", { name: "Cambiar contraseña", exact: true }).click();
  await expect(page.getByLabel(labels[0], { exact: true })).toBeVisible();
}

async function rellenarSeguridad(page, actual = claveActual, nueva = claveNueva, confirmacion = nueva) {
  for (const [label, value] of [[labels[0], actual], [labels[1], nueva], [labels[2], confirmacion]]) {
    await page.getByLabel(label, { exact: true }).fill(value);
  }
}

async function iniciarSondaDeadline(page, marcador, estadoPendiente, puntoMs = PREAVISO_NATIVO_MS) {
  await page.evaluate(({ marker, pending, checkpointMs }) => {
    const probe = { start: performance.now(), checkpoint: null, transition: null, pendingSeen: false };
    window.__hu08DeadlineProbe = probe;
    const markers = Array.isArray(marker) ? marker : [marker];
    const observer = new MutationObserver(() => {
      const bodyText = document.body?.innerText ?? "";
      const hasPending = bodyText.includes(pending);
      if (hasPending) probe.pendingSeen = true;
      const observed = markers.find((value) => bodyText.includes(value));
      if (probe.transition === null && ((probe.pendingSeen && !hasPending) || observed)) {
        probe.transition = { elapsed: performance.now() - probe.start, marker: observed ?? "pending-status-removed" };
        observer.disconnect();
      }
    });
    observer.observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true });
    window.setTimeout(() => { probe.checkpoint = performance.now() - probe.start; }, checkpointMs);
  }, { marker: marcador, pending: estadoPendiente, checkpointMs: puntoMs });
}

async function esperarCheckpointDeadline(page) {
  await page.waitForFunction(() => window.__hu08DeadlineProbe?.checkpoint !== null, null, { timeout: 20_000 });
  return page.evaluate(() => window.__hu08DeadlineProbe.checkpoint);
}

async function esperarTransicionDeadline(page) {
  await page.waitForFunction(() => window.__hu08DeadlineProbe?.transition !== null, null, { timeout: 25_000 });
  return page.evaluate(() => window.__hu08DeadlineProbe.transition.elapsed);
}

function exigirVentanaDeadline(elapsed) {
  expect(elapsed).toBeGreaterThanOrEqual(PLAZO_NATIVO_MS);
  expect(elapsed).toBeLessThanOrEqual(PLAZO_NATIVO_MS + TOLERANCIA_NATIVA_MS);
}

function exigirCheckpointAntesDeadline(elapsed) {
  expect(elapsed).toBeGreaterThanOrEqual(PREAVISO_NATIVO_MS);
  expect(elapsed).toBeLessThan(PLAZO_NATIVO_MS);
}

async function registrarEIniciarSesion(page, url, correo, clave) {
  await page.goto(url + "/registro");
  await page.getByLabel("Nombre", { exact: true }).fill("Cuenta ficticia de deadline");
  await page.getByLabel("Correo electrónico", { exact: true }).fill(correo);
  await page.getByLabel("Contraseña", { exact: true }).fill(clave);
  await page.getByLabel("Confirma la contraseña", { exact: true }).fill(clave);
  await page.getByRole("button", { name: "Crear cuenta", exact: true }).click();
  await expect(page.getByRole("status")).toContainText("Tu cuenta se ha creado correctamente.");
  await page.getByRole("link", { name: "Volver al inicio", exact: true }).click();
  await expect(page).toHaveURL(url + "/");
  await page.getByRole("link", { name: "Iniciar sesión", exact: true }).click();
  await expect(page).toHaveURL(/login/);
  await page.getByLabel("Correo electrónico", { exact: true }).fill(correo);
  await page.getByLabel("Contraseña", { exact: true }).fill(clave);
  await page.getByRole("button", { name: "Iniciar sesión", exact: true }).click();
  await expect(page).toHaveURL(/\/app\/?$/);
}

let app;
test.beforeAll(async () => { app = await iniciarFrontendAislado(); });
test.afterAll(async () => { await app?.cerrar(); });

test("HU08-E01 seguridad permanece separada de edición de datos", async ({ page }) => {
  await preparar(page);
  await abrirSeguridad(page);
  await expect(page.getByText(perfil.nombre, { exact: true })).toBeVisible();
  await expect(page.getByText(perfil.correo, { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Editar datos", exact: true })).toBeVisible();
});

test("HU08-E02 muestra dinámicamente reglas de la política compartida", async ({ page }) => {
  await preparar(page); await abrirSeguridad(page);
  await page.getByLabel(labels[1], { exact: true }).fill("a");
  const reglas = page.getByRole("list", { name: "Requisitos de la contraseña" });
  await expect(reglas).toContainText("Al menos 12 caracteres");
  await page.getByLabel(labels[1], { exact: true }).fill(claveNueva);
  await expect(reglas.locator("[data-cumplido]")).toHaveCount(4);
});

test("HU08-E03 enfoca el primer error y acepta un envío válido una sola vez", async ({ page }) => {
  const api = await preparar(page); await abrirSeguridad(page);
  await page.getByRole("button", { name: "Guardar contraseña", exact: true }).click();
  await expect(page.getByLabel(labels[0], { exact: true })).toBeFocused();
  await rellenarSeguridad(page);
  await page.getByRole("button", { name: "Guardar contraseña", exact: true }).click();
  await expect.poll(() => api.puts).toBe(1);
  expect(api.bodyKeys).toEqual(["contrasenaActual", "nuevaContrasena"]);
});

test("HU08-E04 los tres controles de mostrar son independientes", async ({ page }) => {
  await preparar(page); await abrirSeguridad(page);
  for (let i = 0; i < 3; i++) {
    const campos = labels.map((label) => page.getByLabel(label, { exact: true }));
    await page.getByRole("button", { name: toggles[i], exact: true }).click();
    await expect(campos[i]).toHaveAttribute("type", "text");
    for (let j = 0; j < 3; j++) if (i !== j) await expect(campos[j]).toHaveAttribute("type", "password");
    await page.getByRole("button", { name: toggles[i].replace("Mostrar", "Ocultar"), exact: true }).click();
  }
});

test("HU08-E05 configura autocomplete semántico y permite pegar", async ({ page }) => {
  await preparar(page); await abrirSeguridad(page);
  const campos = labels.map((label) => page.getByLabel(label, { exact: true }));
  await expect(campos[0]).toHaveAttribute("autocomplete", "current-password");
  await expect(campos[1]).toHaveAttribute("autocomplete", "new-password");
  await expect(campos[2]).toHaveAttribute("autocomplete", "new-password");
  await campos[0].fill(claveActual);
  expect(await campos[0].evaluate((input) => input.value.length > 0)).toBe(true);
});

test("HU08-E06 cancelar limpia campos y visibilidad, conserva el foco y no envía PUT", async ({ page }) => {
  const api = await preparar(page); await abrirSeguridad(page);
  await rellenarSeguridad(page); await page.getByRole("button", { name: toggles[0] }).click();
  await page.getByRole("button", { name: "Cancelar", exact: true }).click();
  await expect(page.getByRole("button", { name: "Cambiar contraseña", exact: true })).toBeFocused();
  await abrirSeguridad(page);
  for (const label of labels) await expect(page.getByLabel(label, { exact: true })).toHaveValue("");
  expect(api.puts).toBe(0);
});

test("HU08-E07 bloquea envíos duplicados durante un PUT pendiente", async ({ page }) => {
  const api = await preparar(page); await abrirSeguridad(page); await rellenarSeguridad(page);
  const llegada = diferida(); const resolver = diferida();
  await page.unroute("**/api/v1/**");
  await page.route("**/api/v1/**", async (route) => {
    if (new URL(route.request().url()).pathname === cambioRuta) { api.puts++; llegada.resolver(); await resolver.promesa; return route.fulfill({ status: 204 }); }
    return route.fulfill({ status: 200, json: new URL(route.request().url()).pathname === sesionRuta ? { usuario: { id: "x", rol: "USER" } } : new URL(route.request().url()).pathname === csrfRuta ? { token: "t" } : perfil });
  });
  await page.getByRole("button", { name: "Guardar contraseña" }).click(); await llegada.promesa;
  await page.locator(".perfil-formulario").evaluate((form) => {
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
  expect(api.puts).toBe(1); resolver.resolver();
});

test("HU08-E08 descarta la respuesta CSRF antigua tras cancelar y reabrir", async ({ page }) => {
  await instalarFetchSuspendido(page, csrfRuta, "GET"); const api = await preparar(page);
  await armarFetch(page);
  await page.getByRole("button", { name: "Cambiar contraseña" }).click();
  await expect.poll(async () => (await requestsSuspendidas(page)).length).toBe(1);
  await page.getByRole("button", { name: "Cancelar" }).click();
  await page.getByRole("button", { name: "Cambiar contraseña" }).click();
  await expect.poll(async () => (await requestsSuspendidas(page)).length).toBe(2);
  await liberarFetch(page, 0, 200, { token: "token-obsoleto" });
  await expect.poll(async () => (await requestsSuspendidas(page)).map((r) => r.aborted)).toEqual([true, false]);
  await liberarFetch(page, 1, 200, { token: "token-vigente" });
  await expect(page.getByLabel(labels[0], { exact: true })).toBeEnabled();
  await rellenarSeguridad(page); await page.getByRole("button", { name: "Guardar contraseña" }).click();
  await expect.poll(() => api.puts).toBe(1); expect(api.csrfHeaderExpected).toBe(true);
});

test("HU08-E09 descarta CSRF antiguo en fases fetch y JSON", async ({ page }) => {
  await instalarFetchSuspendido(page, csrfRuta, "GET", ["fetch", "json", "fetch"]);
  const api = await preparar(page); await armarFetch(page);
  await page.getByRole("button", { name: "Cambiar contraseña" }).click(); await expect.poll(async () => (await requestsSuspendidas(page)).length).toBe(1);
  await page.getByRole("button", { name: "Cancelar" }).click();
  await page.getByRole("button", { name: "Cambiar contraseña" }).click(); await expect.poll(async () => (await requestsSuspendidas(page)).length).toBe(2);
  await liberarFetch(page, 0, 200, { token: "csrf-antiguo-fetch" });
  await page.getByRole("button", { name: "Cancelar" }).click();
  await page.getByRole("button", { name: "Cambiar contraseña" }).click(); await expect.poll(async () => (await requestsSuspendidas(page)).length).toBe(3);
  await liberarFetch(page, 1, 200, { token: "csrf-antiguo-json" });
  await expect.poll(async () => (await requestsSuspendidas(page)).map((r) => r.aborted)).toEqual([true, true, false]);
  await liberarFetch(page, 2, 200, { token: "token-vigente" });
  await expect(page.getByLabel(labels[0], { exact: true })).toBeEnabled();
  await rellenarSeguridad(page); await page.getByRole("button", { name: "Guardar contraseña" }).click();
  await expect.poll(() => api.puts).toBe(1); expect(api.csrfHeaderExpected).toBe(true);
});
test("HU08-E10 mantiene el bloqueo de contraseña independiente durante logout", async ({ page }) => {
  await instalarFetchSuspendido(page, cambioRuta, "PUT"); const api = await preparar(page);
  await abrirSeguridad(page); await rellenarSeguridad(page); await armarFetch(page);
  await page.getByRole("button", { name: "Guardar contraseña" }).click();
  await expect.poll(async () => (await requestsSuspendidas(page)).length).toBe(1);
  api.sesionRespuesta = 401;
  await page.getByRole("button", { name: "Cerrar sesión", exact: true }).click();
  await expect.poll(() => api.logout).toBe(1);
  await expect.poll(async () => (await requestsSuspendidas(page))[0]?.aborted).toBe(true);
  await liberarFetch(page, 0, 204, {});
  await expect(page).toHaveURL(app.url + "/");
  expect(api.puts).toBe(0);
});

test("HU08-E11 cambio de cuenta descarta respuesta tardía del PUT", async ({ page }) => {
  await instalarFetchSuspendido(page, cambioRuta, "PUT"); const api = await preparar(page);
  await abrirSeguridad(page); await rellenarSeguridad(page);
  for (let i = 0; i < 3; i++) {
    await page.getByRole("button", { name: toggles[i], exact: true }).click();
    const types = await page.locator("#seguridad-contrasena-actual,#seguridad-contrasena-nueva,#seguridad-confirmacion").evaluateAll((nodes) => nodes.map((node) => node.type));
    expect(types).toEqual(types.map((_, index) => index <= i ? "text" : "password"));
  }
  await armarFetch(page);
  await page.getByRole("button", { name: "Guardar contraseña" }).click();
  await expect.poll(async () => (await requestsSuspendidas(page)).length).toBe(1);
  api.sesionRespuesta = 401;
  await page.getByRole("button", { name: "Cerrar sesión", exact: true }).click();
  await expect(page).toHaveURL(app.url + "/");
  await page.getByRole("link", { name: "Iniciar sesión", exact: true }).click();
  await expect(page).toHaveURL(/login/);
  for (const label of labels) await expect(page.getByLabel(label, { exact: true })).toHaveCount(0);
  api.loginEnabled = true;
  await page.getByLabel("Correo electrónico", { exact: true }).fill("cuenta-b@example.test");
  await page.getByLabel("Contraseña", { exact: true }).fill("CuentaBFicticia2!");
  await page.getByRole("button", { name: "Iniciar sesión", exact: true }).click();
  await page.goto(app.url + "/app/perfil");
  await expect(page.getByText("cuenta-b@example.test", { exact: true })).toBeVisible();
  await liberarFetch(page, 0, 204, {});
  await expect(page.getByText("Cuenta ficticia B", { exact: true })).toBeVisible();
  expect(api.sesionId).toBe("hu08-account-b");
});

test("HU08-E12 status HTTP inesperado no confirma ni reintenta el cambio", async ({ page }) => {
  const api = await preparar(page, { putRespuesta: 200 }); await abrirSeguridad(page); await rellenarSeguridad(page);
  await page.getByRole("button", { name: "Guardar contraseña" }).click();
  await expect(alertaActiva(page, "El resultado del cambio no está confirmado.")).toBeVisible();
  await esperarAvisoStatus(page, "La sesión sigue activa, pero eso no confirma si la contraseña se actualizó. Cierra sesión y prueba la contraseña que quieras verificar al iniciar sesión de nuevo.", true);
  await expect(page.getByText(perfil.correo, { exact: true })).toHaveCount(0);
  await expect(page.getByText("Tu contraseña se ha cambiado correctamente.", { exact: false })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Cerrar sesión e ir al inicio de sesión" })).toBeVisible();
  expect(api.puts).toBe(1);
});

test("HU08-E13 timeout CSRF no rechaza al abort y permite retry explícito", async ({ page }) => {
  await page.clock.install(); await instalarFetchSuspendido(page, csrfRuta, "GET"); const api = await preparar(page);
  await armarFetch(page); await page.getByRole("button", { name: "Cambiar contraseña" }).click(); await expect.poll(async () => (await requestsSuspendidas(page)).length).toBe(1);
  await page.clock.fastForward(15_000); await expect(alertaActiva(page, "La preparación de seguridad tardó demasiado.")).toBeVisible();
  expect((await requestsSuspendidas(page))[0].aborted).toBe(true);
  await liberarFetch(page, 0, 200, { token: "token-csrf-antiguo" }); await expect(page.getByLabel(labels[0], { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Cambiar contraseña" }).click(); await expect.poll(async () => (await requestsSuspendidas(page)).length).toBe(2);
  await liberarFetch(page, 1, 200, { token: "token-csrf-reintentado" }); await expect(page.getByLabel(labels[0], { exact: true })).toBeVisible();
  expect(api.puts).toBe(0);
});
test("HU08-E14 timeout de cambio inicia solo reconciliación de sesión", async ({ page }) => {
  await page.clock.install(); await instalarFetchSuspendido(page, cambioRuta, "PUT");
  const api = await preparar(page); await abrirSeguridad(page); await rellenarSeguridad(page); const sesionesAntes = api.sesiones; await armarFetch(page);
  await page.getByRole("button", { name: "Guardar contraseña" }).click();
  await expect.poll(async () => (await requestsSuspendidas(page)).length).toBe(1);
  await page.clock.fastForward(15_000);
  await expect(page.getByRole("button", { name: "Cerrar sesión e ir al inicio de sesión" })).toBeVisible();
  expect((await requestsSuspendidas(page))[0].aborted).toBe(true);
  await liberarFetch(page, 0, 204, {});
  await expect(page.getByRole("button", { name: "Cerrar sesión e ir al inicio de sesión" })).toBeVisible();
  expect(api.puts).toBe(0); expect(api.sesiones).toBeGreaterThan(sesionesAntes);
});
test("HU08-E15 fallo de reconciliación solo ofrece una nueva consulta GET", async ({ page }) => {
  await page.clock.install(); await instalarFetchSuspendido(page, sesionRuta, "GET");
  const api = await preparar(page, { putRespuesta: 500 }); await abrirSeguridad(page); await rellenarSeguridad(page); await armarFetch(page);
  await page.getByRole("button", { name: "Guardar contraseña" }).click();
  await expect.poll(async () => (await requestsSuspendidas(page)).length).toBe(1);
  await page.clock.fastForward(15_000);
  await expect(page.getByRole("button", { name: "Revisar el estado de la sesión" })).toBeVisible();
  expect((await requestsSuspendidas(page))[0].aborted).toBe(true);
  await page.getByRole("button", { name: "Revisar el estado de la sesión" }).click();
  await expect.poll(async () => (await requestsSuspendidas(page)).length).toBe(2);
  await esperarAvisoStatus(page, "Comprobando el estado de la sesión");
  await liberarFetch(page, 0, 200, { usuario: { id: "respuesta-obsoleta", rol: "USER" } });
  await esperarAvisoStatus(page, "Comprobando el estado de la sesión");
  await expect(page.getByText("La consulta de sesión tardó demasiado.", { exact: false })).toHaveCount(0);
  api.sesionRespuesta = 401;
  await page.evaluate(() => { window.__hu08Armed = false; });
  await liberarIdentidadSuspendida(page, 1, 401, { codigo: "NO_AUTENTICADO" });
  await expect(page).toHaveURL(/login/);
  await esperarAvisoStatus(page, "No pudimos confirmar el resultado del cambio. Inicia sesión de nuevo.", true);
  expect(api.puts).toBe(1);
});

test("HU08-E16 respuesta tardía de logout no reactiva el formulario", async ({ page }) => {
  await page.clock.install(); await instalarFetchSuspendido(page, logoutRuta, "POST");
  const api = await preparar(page, { putRespuesta: 500 }); await abrirSeguridad(page); await rellenarSeguridad(page);
  await page.getByRole("button", { name: "Guardar contraseña" }).click();
  await expect(page.getByRole("button", { name: "Cerrar sesión e ir al inicio de sesión" })).toBeVisible();
  await armarFetch(page);
  await page.getByRole("button", { name: "Cerrar sesión e ir al inicio de sesión" }).click();
  await expect.poll(async () => (await requestsSuspendidas(page)).length).toBe(1);
  await page.clock.fastForward(15_000);
  await expect(alertaActiva(page, "No se pudo confirmar el cierre de sesión.")).toBeVisible();
  expect((await requestsSuspendidas(page))[0].aborted).toBe(true);
  await page.getByRole("button", { name: "Cerrar sesión e ir al inicio de sesión" }).click();
  await expect.poll(async () => (await requestsSuspendidas(page)).length).toBe(2);
  await liberarFetch(page, 0, 204, {});
  await esperarAvisoStatus(page, "Cerrando sesión");
  await expect(page.getByRole("button", { name: "Cerrar sesión e ir al inicio de sesión" })).toHaveCount(0);
  expect(api.puts).toBe(1);
  api.sesionRespuesta = 401;
  await liberarFetch(page, 1, 204, {}); await expect(page).toHaveURL(/login/);
  await esperarAvisoStatus(page, "No pudimos confirmar el resultado del cambio. Inicia sesión de nuevo.", true);
});

test("HU08-E17 resultado incierto no ofrece una segunda operación de cambio", async ({ page }) => {
  await page.clock.install(); await instalarFetchSuspendido(page, sesionRuta, "GET", ["fetch", "fetch"]);
  const api = await preparar(page, { putRespuesta: 500 }); await abrirSeguridad(page); await rellenarSeguridad(page); await armarFetch(page);
  await page.getByRole("button", { name: "Guardar contraseña" }).click();
  await expect.poll(async () => (await requestsSuspendidas(page)).length).toBe(1);
  await page.clock.fastForward(15_000);
  await expect(page.getByRole("button", { name: "Revisar el estado de la sesión" })).toBeVisible();
  await page.getByRole("button", { name: "Revisar el estado de la sesión" }).click();
  await expect.poll(async () => (await requestsSuspendidas(page)).length).toBe(2);
  await esperarAvisoStatus(page, "Comprobando el estado de la sesión");
  await liberarFetch(page, 0, 200, { usuario: { id: "owner-a-stale", rol: "USER" } });
  await esperarAvisoStatus(page, "Comprobando el estado de la sesión");
  await expect(page.getByText("La consulta de sesión tardó demasiado.", { exact: false })).toHaveCount(0);
  await liberarIdentidadSuspendida(page, 1, 200, { usuario: { id: "owner-a-current", rol: "USER" } });
  await expect(page.getByRole("button", { name: "Cerrar sesión e ir al inicio de sesión" })).toBeVisible();
  await esperarAvisoStatus(page, "La sesión sigue activa, pero eso no confirma si la contraseña se actualizó. Cierra sesión y prueba la contraseña que quieras verificar al iniciar sesión de nuevo.", true);
  expect(api.puts).toBe(1);
});

for (const [status, code] of [[400, "DATOS_INVALIDOS"], [403, "CSRF_INVALIDO"], [409, "CAMBIO_CONTRASENA_CONFLICTO"], [429, "LIMITE_SUPERADO"], [500, "ERROR_INTERNO"], [401, "NO_AUTENTICADO"]]) {
  test(`HU08-E18 clasifica HTTP ${status} con manejo accesible`, async ({ page }) => {
    const api = await preparar(page, { putRespuesta: status, codigo: code }); await abrirSeguridad(page); await rellenarSeguridad(page);
    if (status === 401) api.sesionRespuesta = 401;
    await page.getByRole("button", { name: "Guardar contraseña" }).click();
    if (status === 401) await expect(page).toHaveURL(/login/);
    else if (status === 409 || status === 500) await expect(page.getByRole("button", { name: "Cerrar sesión e ir al inicio de sesión" })).toBeVisible();
    else {
      const error = status === 400 ? "Revisa los datos introducidos e inténtalo de nuevo." : status === 403 ? "La protección de seguridad ha caducado. Cierra el formulario y vuelve a abrirlo para actualizarla." : "No se pudo cambiar la contraseña. Revisa los datos e inténtalo de nuevo.";
      await expect(alertaActiva(page, error)).toBeVisible();
    }
    expect(api.puts).toBe(1);
  });
}
test("HU08-E19 StrictMode consume una vez el aviso y redirige con sesión aún válida", async ({ page }) => {
  const api = await preparar(page); await abrirSeguridad(page); await rellenarSeguridad(page);
  await page.getByRole("button", { name: "Guardar contraseña" }).click();
  await expect(page).toHaveURL(/\/app\/?$/);
  expect(api.puts).toBe(1); await expect(page.getByText("Tu contraseña se ha cambiado correctamente. Inicia sesión con tu nueva contraseña.", { exact: true })).toHaveCount(0);
});

test("HU08-E20 aviso de cambio se consume y no pasa a otra navegación o sesión", async ({ page }) => {
  const api = await preparar(page); await abrirSeguridad(page); await rellenarSeguridad(page); api.sesionRespuesta = 401;
  await page.getByRole("button", { name: "Guardar contraseña" }).click(); await expect(page).toHaveURL(/login/);
  await esperarAvisoStatus(page, "Tu contraseña se ha cambiado correctamente. Inicia sesión con tu nueva contraseña.", true);
  await page.getByRole("link", { name: "Crear cuenta", exact: true }).click(); await expect(page).toHaveURL(/registro/);
  await page.getByRole("link", { name: "Iniciar sesión", exact: true }).click(); await expect(page).toHaveURL(/login/);
  await expect(page.getByText("Tu contraseña se ha cambiado correctamente. Inicia sesión con tu nueva contraseña.", { exact: true })).toHaveCount(0);
  const persisted = await page.evaluate(() => `${localStorage.length}:${sessionStorage.length}`); expect(persisted).toBe("0:0");
});

test("HU08-E21 cambio completo de contraseña con Mongo y sesiones paralelas", async ({ page, browser }) => {
  const { iniciarStackLogin } = await import("./fixture-login.mjs");
  const stack = await iniciarStackLogin(); const contextB = await browser.newContext(); const pageB = await contextB.newPage();
  try {
    await aislarNavegacion(page, stack.url); await aislarNavegacion(pageB, stack.url);
    await registrarEIniciarSesion(page, stack.url, "hu08-e2e@example.test", claveActual);
    await page.goto(stack.url + "/app/perfil");
    const iniciar = async (target, clave) => {
      await target.goto(stack.url + "/login");
      await target.getByLabel("Correo electrónico", { exact: true }).fill("hu08-e2e@example.test");
      await target.getByLabel("Contraseña", { exact: true }).fill(clave);
      await target.getByRole("button", { name: "Iniciar sesión", exact: true }).click();
    };
    await iniciar(pageB, claveActual);
    await expect(page).toHaveURL(/\/app\/perfil\/?$/); await expect(pageB).toHaveURL(/\/app\/?$/);
    await page.goto(stack.url + "/app/perfil"); await pageB.goto(stack.url + "/app/perfil");
    await expect(page.getByText("hu08-e2e@example.test", { exact: true })).toBeVisible();
    await expect(pageB.getByText("hu08-e2e@example.test", { exact: true })).toBeVisible();
    await abrirSeguridad(page); await rellenarSeguridad(page, claveActual, claveNueva);
    const resultado = page.waitForResponse((response) => new URL(response.url()).pathname === cambioRuta && response.request().method() === "PUT");
    await page.getByRole("button", { name: "Guardar contraseña", exact: true }).click();
    const cambio = await resultado; expect(cambio.status()).toBe(204);
    expect(await cambio.headerValue("cache-control")).toMatch(/no-store/i);
    const cookieHeader = await cambio.headerValue("set-cookie"); expect(Boolean(cookieHeader && /expires=|max-age=0/i.test(cookieHeader))).toBe(true);
    await expect(page).toHaveURL(/login/);
    await esperarAvisoStatus(page, "Tu contraseña se ha cambiado correctamente. Inicia sesión con tu nueva contraseña.", true);
    const oldA = await page.context().request.get(stack.url + "/api/v1/auth/sesion");
    const oldB = await pageB.context().request.get(stack.url + "/api/v1/auth/sesion");
    expect(oldA.status()).toBe(401); expect(oldB.status()).toBe(401);
    await iniciar(page, claveActual); await expect(page.getByRole("alert")).toBeVisible();
    await iniciar(page, claveNueva); await expect(page).toHaveURL(/\/app\/?$/);
    await page.goto(stack.url + "/app/perfil"); await expect(page.getByText("hu08-e2e@example.test", { exact: true })).toBeVisible();
  } finally { await contextB.close(); await stack.cerrar(); }
});

test("HU08-E22 accesibilidad básica, foco y contraste renderizado", async ({ page }) => {
  const api = await preparar(page);
  const abrir = page.getByRole("button", { name: "Cambiar contraseña", exact: true });
  for (let i = 0; i < 30 && !(await abrir.evaluate((node) => node === document.activeElement)); i++) await page.keyboard.press("Tab");
  await expect(abrir).toBeFocused(); await page.keyboard.press("Enter");
  const actual = page.getByLabel(labels[0], { exact: true }); await expect(actual).toBeFocused();
  for (const label of labels) await expect(page.getByLabel(label, { exact: true })).toBeVisible();
  await page.keyboard.insertText(claveActual); await page.keyboard.press("Tab"); await page.keyboard.press("Tab");
  await expect(page.getByLabel(labels[1], { exact: true })).toBeFocused(); await page.keyboard.insertText(claveNueva);
  await page.keyboard.press("Tab"); await page.keyboard.press("Tab");
  await expect(page.getByLabel(labels[2], { exact: true })).toBeFocused(); await page.keyboard.insertText(claveNueva);
  await page.keyboard.press("Tab"); await page.keyboard.press("Tab"); await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Guardar contraseña", exact: true })).toBeFocused();
  const ratios = await page.evaluate(() => {
    const rgb = (value) => {
      const m = value.match(/rgba?\(([^)]+)\)/i); if (!m) return null;
      const p = m[1].replace(/\//g, ",").split(/[ ,]+/).filter(Boolean).map(Number);
      return p.length >= 3 ? [p[0], p[1], p[2], p[3] ?? 1] : null;
    };
    const blend = (front, back) => front.map((v, i) => i === 3 ? 1 : v * front[3] + back[i] * (1 - front[3]));
    const background = (el) => {
      let out = [255, 255, 255, 1];
      const chain = []; for (let n = el; n && n !== document.documentElement; n = n.parentElement) chain.unshift(n);
      for (const n of chain) { const c = rgb(getComputedStyle(n).backgroundColor); if (c) out = blend(c, out); }
      return out;
    };
    const linear = (v) => { const x = v / 255; return x <= .04045 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4; };
    const luminance = (c) => linear(c[0]) * .2126 + linear(c[1]) * .7152 + linear(c[2]) * .0722;
    const contrast = (a, b) => { const x = luminance(a), y = luminance(b); return (Math.max(x, y) + .05) / (Math.min(x, y) + .05); };
    const textNodes = [...document.querySelectorAll(".perfil-seguridad label,.perfil-seguridad input,.perfil-seguridad button,.perfil-requisitos li span,.perfil-aviso-seguridad")]
      .filter((el) => el.getClientRects().length && getComputedStyle(el).visibility !== "hidden");
    const textRatios = textNodes.map((el) => {
      const style = getComputedStyle(el); const fg = rgb(style.color); const bg = background(el);
      return fg ? contrast(blend(fg, bg), bg) : 0;
    });
    const controls = [...document.querySelectorAll(".perfil-seguridad input,.perfil-seguridad button")].filter((el) => el.getClientRects().length);
    const uiRatios = controls.map((el) => {
      const style = getComputedStyle(el); const border = rgb(style.borderTopColor); const bg = background(el); const adjacent = background(el.parentElement);
      if (border && border[3] > 0 && parseFloat(style.borderTopWidth) > 0) return contrast(blend(border, bg), bg);
      const fill = rgb(style.backgroundColor);
      if (fill && fill[3] > 0) return contrast(bg, adjacent);
      const iconOrText = rgb(style.color);
      return iconOrText ? contrast(blend(iconOrText, bg), bg) : 0;
    });
    const focused = document.getElementById("seguridad-contrasena-actual"); focused.focus();
    const fs = getComputedStyle(focused); const outline = rgb(fs.outlineColor); const adjacent = background(focused.parentElement);
    const focus = outline && parseFloat(fs.outlineWidth) > 0 && fs.outlineStyle !== "none" ? contrast(blend(outline, adjacent), adjacent) : 0;
    return { minText: Math.min(...textRatios), minUi: Math.min(...uiRatios), focus };
  });
  expect(ratios.minText).toBeGreaterThanOrEqual(4.5); expect(ratios.minUi).toBeGreaterThanOrEqual(3); expect(ratios.focus).toBeGreaterThanOrEqual(3);
  for (let i = 0; i < 7; i++) await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Guardar contraseña", exact: true })).toBeFocused();
  api.putRespuesta = 400; api.codigo = "DATOS_INVALIDOS"; await page.keyboard.press("Enter");
  const literalError = "Revisa los datos introducidos e inténtalo de nuevo.";
  const errorDefinitivo = page.getByRole("alert").filter({ hasText: literalError });
  await expect(errorDefinitivo).toHaveText(literalError); await expect(errorDefinitivo).toHaveAttribute("role", "alert");
  expect(await calcularContrasteRenderizado(errorDefinitivo)).toBeGreaterThanOrEqual(4.5);
  await rellenarSeguridad(page); api.putRespuesta = 500; api.codigo = "ERROR_INTERNO";
  await page.getByRole("button", { name: "Guardar contraseña", exact: true }).click();
  await expect(alertaActiva(page, "El resultado del cambio no está confirmado.")).toBeVisible(); await expect(page.getByRole("button", { name: "Cerrar sesión e ir al inicio de sesión" })).toBeVisible();
  const literalIncierto = "La sesión sigue activa, pero eso no confirma si la contraseña se actualizó. Cierra sesión y prueba la contraseña que quieras verificar al iniciar sesión de nuevo.";
  const estadoIncierto = page.getByRole("status").filter({ hasText: literalIncierto });
  await expect(estadoIncierto).toHaveText(literalIncierto); await expect(estadoIncierto).toHaveAttribute("role", "status");
  expect(await calcularContrasteRenderizado(estadoIncierto)).toBeGreaterThanOrEqual(4.5);
  const mensajeContrast = await page.locator('[role="alert"],[role="status"]').evaluateAll((nodes) => {
    const parse = (s) => { const m = s.match(/rgba?\(([^)]+)\)/); if (!m) return null; const p = m[1].replace(/\//g, ",").split(/[ ,]+/).filter(Boolean).map(Number); return [p[0], p[1], p[2], p[3] ?? 1]; };
    const blend = (f, b) => f.map((v, i) => i === 3 ? 1 : v * f[3] + b[i] * (1 - f[3]));
    const lum = (c) => c.slice(0, 3).map((v) => { const x = v / 255; return x <= .04045 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4; }).reduce((a, x, i) => a + x * [.2126, .7152, .0722][i], 0);
    const ratios = nodes.filter((n) => n.getClientRects().length).map((n) => {
      let bg = [255, 255, 255, 1]; const chain = []; for (let p = n; p && p !== document.documentElement; p = p.parentElement) chain.unshift(p);
      for (const p of chain) { const c = parse(getComputedStyle(p).backgroundColor); if (c) bg = blend(c, bg); }
      const fg = parse(getComputedStyle(n).color); if (!fg) return 0;
      const a = lum(blend(fg, bg)), b = lum(bg); return (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
    });
    return Math.min(...ratios);
  });
  expect(mensajeContrast).toBeGreaterThanOrEqual(4.5); expect(api.puts).toBe(2);
  api.sesionRespuesta = 401;
  await page.getByRole("button", { name: "Cerrar sesión e ir al inicio de sesión" }).click(); await expect(page).toHaveURL(/login/);
  api.sesionRespuesta = 200; await page.goto(app.url + "/app/perfil"); await expect(page.getByText(perfil.correo, { exact: true })).toBeVisible();
  api.putRespuesta = 204; api.sesionRespuesta = 401; await abrirSeguridad(page); await rellenarSeguridad(page);
  await page.getByRole("button", { name: "Guardar contraseña", exact: true }).click();
  const avisoExito = page.getByRole("status").filter({ hasText: "Tu contraseña se ha cambiado correctamente. Inicia sesión con tu nueva contraseña." });
  await expect(avisoExito).toHaveText("Tu contraseña se ha cambiado correctamente. Inicia sesión con tu nueva contraseña.");
  const ratioExito = await avisoExito.evaluate((node) => {
    const parse = (s) => { const m = s.match(/rgba?\(([^)]+)\)/); if (!m) return null; const p = m[1].replace(/\//g, ",").split(/[ ,]+/).filter(Boolean).map(Number); return [p[0], p[1], p[2], p[3] ?? 1]; };
    const blend = (f, b) => f.map((v, i) => i === 3 ? 1 : v * f[3] + b[i] * (1 - f[3]));
    const luminance = (c) => c.slice(0, 3).map((v) => { const x = v / 255; return x <= .04045 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4; }).reduce((a, x, i) => a + x * [.2126, .7152, .0722][i], 0);
    let bg = [255, 255, 255, 1]; const chain = []; for (let p = node; p && p !== document.documentElement; p = p.parentElement) chain.unshift(p);
    for (const p of chain) { const c = parse(getComputedStyle(p).backgroundColor); if (c) bg = blend(c, bg); }
    const fg = parse(getComputedStyle(node).color); if (!fg) return 0;
    const a = luminance(blend(fg, bg)), b = luminance(bg); return (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
  });
  expect(ratioExito).toBeGreaterThanOrEqual(4.5);
});

for (const viewport of [{ width: 360, height: 800 }, { width: 768, height: 900 }, { width: 1280, height: 900 }]) {
  test(`HU08-E23 responsive ${viewport.width}px sin overflow`, async ({ page }) => {
    await page.setViewportSize(viewport); await preparar(page); await abrirSeguridad(page);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  });
}

test("HU08-E24 credenciales no llegan a Web Storage, IndexedDB, DOM, URL, logs o artefactos", async ({ page }, testInfo) => {
  const sanitizedLogs = [];
  const sentinels = [claveActual, claveNueva, "token-ficticio-hu08", "token-vigente"];
  page.on("console", (message) => { const raw = message.text(); sanitizedLogs.push({ secret: sentinels.some((s) => raw.includes(s)), tokenLike: /csrf|bearer|session[_ -]?id/i.test(raw) }); });
  page.on("pageerror", (error) => { const raw = error.message; sanitizedLogs.push({ secret: sentinels.some((s) => raw.includes(s)), tokenLike: /csrf|bearer|session[_ -]?id/i.test(raw) }); });
  const api = await preparar(page); await abrirSeguridad(page); await rellenarSeguridad(page); await page.getByRole("button", { name: "Cancelar" }).click();
  let privacy = await privacidadObservable(page, sentinels);
  expect(privacy).toEqual({ storageSecret: false, domSecret: false, indexedDbSecret: false, indexedDbApiAvailable: true, storageEmpty: true });
  await abrirSeguridad(page); await rellenarSeguridad(page); api.sesionRespuesta = 401;
  await page.getByRole("button", { name: "Guardar contraseña" }).click();
  await expect(page).toHaveURL(/login/); privacy = await privacidadObservable(page, sentinels);
  expect(privacy.storageSecret || privacy.domSecret || privacy.indexedDbSecret).toBe(false);
  api.sesionRespuesta = 200; api.putRespuesta = 500;
  await page.goto(app.url + "/app/perfil"); await expect(page.getByText(perfil.correo, { exact: true })).toBeVisible();
  await abrirSeguridad(page); await rellenarSeguridad(page); await page.getByRole("button", { name: "Guardar contraseña" }).click();
  await expect(page.getByRole("button", { name: "Cerrar sesión e ir al inicio de sesión" })).toBeVisible();
  privacy = await privacidadObservable(page, sentinels);
  expect(privacy.storageSecret || privacy.domSecret || privacy.indexedDbSecret).toBe(false);
  expect(sanitizedLogs.some((entry) => entry.secret || entry.tokenLike)).toBe(false);
  const use = testInfo.project.use;
  const trace = use.trace ?? playwrightConfig.use.trace;
  const screenshot = use.screenshot ?? playwrightConfig.use.screenshot;
  const video = use.video ?? playwrightConfig.use.video;
  expect(trace === undefined || trace === "off").toBe(true);
  expect(screenshot === undefined || screenshot === "off").toBe(true);
  expect(video === undefined || video === "off").toBe(true);
});

test("HU08-E25 refs de contraseña se desmontan; respuesta tardía no modifica el remount", async ({ page }) => {
  await instalarFetchSuspendido(page, cambioRuta, "PUT"); const api = await preparar(page); await abrirSeguridad(page); await rellenarSeguridad(page);
  for (const toggle of toggles) await page.getByRole("button", { name: toggle, exact: true }).click();
  await page.evaluate(() => { window.__hu08DetachedInputs = ["seguridad-contrasena-actual", "seguridad-contrasena-nueva", "seguridad-confirmacion"].map((id) => document.getElementById(id)); });
  const typesWhileVisible = await page.locator("#seguridad-contrasena-actual,#seguridad-contrasena-nueva,#seguridad-confirmacion").evaluateAll((nodes) => nodes.map((node) => node.type));
  expect(typesWhileVisible).toEqual(["text", "text", "text"]);
  await page.getByRole("button", { name: "Cancelar", exact: true }).click();
  const detached = await page.evaluate(() => (window.__hu08DetachedInputs ?? []).map((node) => ({ attached: node.isConnected, empty: node.value === "" })));
  expect(detached).toEqual([{ attached: false, empty: true }, { attached: false, empty: true }, { attached: false, empty: true }]);
  await abrirSeguridad(page);
  for (const [index] of labels.entries()) { const input = page.locator(`#${["seguridad-contrasena-actual", "seguridad-contrasena-nueva", "seguridad-confirmacion"][index]}`); expect(await input.evaluate((node) => node.value === "")).toBe(true); await expect(input).toHaveAttribute("type", "password"); }
  await rellenarSeguridad(page); await armarFetch(page); await page.getByRole("button", { name: "Guardar contraseña" }).click();
  await expect.poll(async () => (await requestsSuspendidas(page)).length).toBe(1);
  await page.evaluate(() => { window.__hu08PendingNodes = ["seguridad-contrasena-actual", "seguridad-contrasena-nueva", "seguridad-confirmacion"].map((id) => document.getElementById(id)); });
  await page.getByRole("link", { name: "Página de inicio", exact: true }).click(); await expect(page).toHaveURL(app.url + "/");
  await expect(page.getByRole("heading", { name: /Nueva forma de analizar partidos de balonmano/ })).toBeVisible();
  const pendingDetached = await page.evaluate(() => (window.__hu08PendingNodes ?? []).map((node) => ({ attached: node.isConnected, empty: node.value === "" })));
  expect(pendingDetached).toEqual([{ attached: false, empty: true }, { attached: false, empty: true }, { attached: false, empty: true }]);
  expect((await requestsSuspendidas(page))[0].aborted).toBe(true);
  await page.goBack(); await expect(page.getByText(perfil.correo, { exact: true })).toBeVisible();
  await liberarFetch(page, 0, 204, {});
  await expect(page.getByRole("button", { name: "Cambiar contraseña" })).toBeVisible();
  await abrirSeguridad(page);
  for (const [index] of labels.entries()) { const input = page.locator(`#${["seguridad-contrasena-actual", "seguridad-contrasena-nueva", "seguridad-confirmacion"][index]}`); expect(await input.evaluate((node) => node.value === "")).toBe(true); await expect(input).toHaveAttribute("type", "password"); }
  expect(api.puts).toBe(0);
});
test("HU08-E26 resultado incierto permite reconciliar sin reenvío", async ({ page }) => {
  const api = await preparar(page, { putRespuesta: 500 }); await abrirSeguridad(page); await rellenarSeguridad(page);
  await page.getByRole("button", { name: "Guardar contraseña" }).click();
  await expect(page.getByRole("button", { name: "Cerrar sesión e ir al inicio de sesión" })).toBeVisible();
  expect(api.puts).toBe(1);
});

test("HU08-E27 logout fallido conserva la edición HU07 separada de seguridad", async ({ page }) => {
  const api = await preparar(page, { logoutRespuesta: 500 }); await page.getByRole("button", { name: "Editar datos", exact: true }).click();
  const nombre = page.getByLabel("Nombre", { exact: true }); await expect(nombre).toBeVisible(); await nombre.fill("Borrador ficticio");
  await page.getByRole("button", { name: "Cerrar sesión", exact: true }).click(); await expect.poll(() => api.logout).toBe(1);
  await expect(page.getByRole("alert")).toBeVisible();
  expect(await nombre.evaluate((node) => node.value === "Borrador ficticio")).toBe(true);
  await expect(page.getByLabel(labels[0], { exact: true })).toHaveCount(0); expect(api.puts).toBe(0);
});
test("HU08-E28 sesión caducada conduce a login sin revelar seguridad", async ({ page }) => {
  const api = await preparar(page);
  api.sesionRespuesta = 401;
  await page.goto(app.url + "/app/perfil");
  await expect(page).toHaveURL(/login/);
  for (const label of labels) await expect(page.getByLabel(label, { exact: true })).toHaveCount(0);
});

test("HU08-E29 deadline nativo CSRF permite retry y descarta token tardío", async ({ page }) => {
  test.setTimeout(45_000); const api = await preparar(page); const llegada = diferida(); const liberar = diferida(); let consultas = 0;
  const marker = "La preparación de seguridad tardó demasiado.";
  await page.route("**/api/v1/**", async (route) => {
    if (new URL(route.request().url()).pathname !== csrfRuta) return route.fallback();
    if (consultas++ > 0) return route.fallback();
    llegada.resolver(); await liberar.promesa; await route.fulfill({ status: 200, json: { token: "token-csrf-antiguo" } }).catch(() => {});
  });
  await iniciarSondaDeadline(page, marker, "Preparando el formulario seguro"); await page.getByRole("button", { name: "Cambiar contraseña" }).click(); await llegada.promesa;
  const preDeadline = await esperarCheckpointDeadline(page); exigirCheckpointAntesDeadline(preDeadline);
  await esperarAvisoStatus(page, "Preparando el formulario seguro");
  await expect(page.getByText(marker, { exact: false })).toHaveCount(0);
  const elapsed = await esperarTransicionDeadline(page); exigirVentanaDeadline(elapsed);
  await expect(page.getByText(marker, { exact: false })).toBeVisible();
  liberar.resolver(); await expect(page.getByLabel(labels[0], { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Cambiar contraseña" }).click(); await expect(page.getByLabel(labels[0], { exact: true })).toBeVisible();
  expect(consultas).toBe(2); expect(api.puts).toBe(0);
});
test("HU08-E30 backend real persiste antes de liberar tarde la respuesta PUT", async ({ page }) => {
  test.setTimeout(45_000);
  const { iniciarStackLogin } = await import("./fixture-login.mjs");
  const stack = await iniciarStackLogin(); const correo = "hu08-deadline@example.test";
  const llegada = diferida(); const liberar = diferida(); let puts = 0; let statusBackend = 0; let noStore = false; let cookieExpirada = false;
  try {
    await aislarNavegacion(page, stack.url); await registrarEIniciarSesion(page, stack.url, correo, claveActual);
    await page.goto(stack.url + "/app/perfil"); await expect(page.getByText(correo, { exact: true })).toBeVisible();
    await abrirSeguridad(page); await rellenarSeguridad(page);
    await page.route("**/api/v1/perfil/contrasena", async (route) => {
      if (route.request().method() !== "PUT") return route.fallback();
      puts++;
      const upstream = await route.fetch();
      statusBackend = upstream.status();
      const headers = upstream.headers();
      noStore = /no-store/i.test(headers["cache-control"] ?? "");
      cookieExpirada = /expires=|max-age=0/i.test(headers["set-cookie"] ?? "");
      llegada.resolver();
      await liberar.promesa;
      await route.fulfill({ response: upstream }).catch(() => {});
    });
    const marker = "No pudimos confirmar el resultado del cambio. Inicia sesión de nuevo.";
    const timingMarkers = ["No se pudo confirmar el resultado", marker];
    await iniciarSondaDeadline(page, timingMarkers, "Cambiando contraseña"); await page.getByRole("button", { name: "Guardar contraseña", exact: true }).click(); await llegada.promesa;
    expect(statusBackend).toBe(204); expect(noStore).toBe(true); expect(cookieExpirada).toBe(true);
    const preDeadline = await esperarCheckpointDeadline(page); exigirCheckpointAntesDeadline(preDeadline);
    await esperarAvisoStatus(page, "Cambiando contraseña");
    await expect(page.getByText(marker, { exact: true })).toHaveCount(0);
    const elapsed = await esperarTransicionDeadline(page); exigirVentanaDeadline(elapsed);
    await esperarAvisoStatus(page, marker, true);
    expect(puts).toBe(1);
    liberar.resolver();
    await esperarAvisoStatus(page, marker, true);
    await expect(page.getByLabel("Contraseña", { exact: true })).toHaveCount(1);
    expect(await page.getByLabel("Contraseña", { exact: true }).evaluate((input) => input.value === "")).toBe(true);
    await page.getByLabel("Correo electrónico", { exact: true }).fill(correo);
    await page.getByLabel("Contraseña", { exact: true }).fill(claveActual);
    await page.getByRole("button", { name: "Iniciar sesión", exact: true }).click();
    await expect(page.getByRole("alert")).toBeVisible();
    await page.getByLabel("Correo electrónico", { exact: true }).fill(correo);
    await page.getByLabel("Contraseña", { exact: true }).fill(claveNueva);
    await page.getByRole("button", { name: "Iniciar sesión", exact: true }).click();
    await expect(page).toHaveURL(/\/app\/?$/);
    await page.goto(stack.url + "/app/perfil"); await expect(page.getByText(correo, { exact: true })).toBeVisible();
    expect(puts).toBe(1);
  } finally { liberar.resolver(); await stack.cerrar(); }
});
test("HU08-E31 deadline nativo de reconciliación conserva reintento GET-only", async ({ page }) => {
  test.setTimeout(45_000); const api = await preparar(page, { putRespuesta: 500 }); await abrirSeguridad(page); await rellenarSeguridad(page);
  const marker = "La consulta de sesión tardó demasiado.";
  const llegadas = [diferida(), diferida()]; const liberaciones = [diferida(), diferida()]; let consultas = 0;
  await page.route("**/api/v1/**", async (route) => {
    if (new URL(route.request().url()).pathname !== sesionRuta) return route.fallback();
    const indice = consultas++; llegadas[indice]?.resolver(); await (liberaciones[indice] ?? liberaciones[1]).promesa;
    await route.fulfill({ status: 200, json: { usuario: { id: `sesion-${indice}`, rol: "USER" } } }).catch(() => {});
  });
  await iniciarSondaDeadline(page, marker, "Comprobando el estado de la sesión"); await page.getByRole("button", { name: "Guardar contraseña", exact: true }).click(); await llegadas[0].promesa;
  const preDeadline = await esperarCheckpointDeadline(page); exigirCheckpointAntesDeadline(preDeadline);
  await esperarAvisoStatus(page, "Comprobando el estado de la sesión");
  await expect(page.getByText(marker, { exact: false })).toHaveCount(0);
  const elapsed = await esperarTransicionDeadline(page); exigirVentanaDeadline(elapsed);
  await expect(page.getByText(marker, { exact: false })).toBeVisible();
  expect(api.puts).toBe(1); await page.getByRole("button", { name: "Revisar el estado de la sesión" }).click(); await llegadas[1].promesa;
  expect(consultas).toBe(2);
  await esperarAvisoStatus(page, "Comprobando el estado de la sesión");
  await liberaciones[0].resolver(); await esperarAvisoStatus(page, "Comprobando el estado de la sesión");
  await expect(page.getByText(marker, { exact: false })).toHaveCount(0);
  await liberaciones[1].resolver(); await expect(page.getByRole("button", { name: "Cerrar sesión e ir al inicio de sesión" })).toBeVisible();
  expect(api.puts).toBe(1);
});
test("HU08-E32 deadline nativo de logout descarta respuesta tardía", async ({ page }) => {
  test.setTimeout(45_000); const api = await preparar(page, { putRespuesta: 500 });
  await abrirSeguridad(page); await rellenarSeguridad(page); await page.getByRole("button", { name: "Guardar contraseña" }).click();
  await expect(page.getByRole("button", { name: "Cerrar sesión e ir al inicio de sesión" })).toBeVisible();
  const marker = "No se pudo confirmar el cierre de sesión.";
  const llegada = diferida(); const liberar = diferida(); await retenerRuta(page, logoutRuta, llegada, liberar, { status: 204 }, () => { api.logout++; });
  await iniciarSondaDeadline(page, marker, "Cerrando sesión"); await page.getByRole("button", { name: "Cerrar sesión e ir al inicio de sesión" }).click(); await llegada.promesa;
  const preDeadline = await esperarCheckpointDeadline(page); exigirCheckpointAntesDeadline(preDeadline);
  await esperarAvisoStatus(page, "Cerrando sesión");
  await expect(page.getByText(marker, { exact: false })).toHaveCount(0);
  const elapsed = await esperarTransicionDeadline(page); exigirVentanaDeadline(elapsed);
  await expect(alertaActiva(page, marker)).toBeVisible();
  expect(api.logout).toBe(1); expect(api.puts).toBe(1); liberar.resolver();
  await expect(page).toHaveURL(/app\/perfil/);
  await expect(alertaActiva(page, marker)).toBeVisible();
  await expect(page.getByText(perfil.correo, { exact: true })).toHaveCount(0);
});

test("HU08-E33 logout fallido abandona reconciliación pendiente y reintenta solo GET", async ({ page }) => {
  await page.clock.install();
  await instalarFetchSuspendido(page, sesionRuta, "GET");
  const api = await preparar(page, { logoutRespuesta: 500 });
  await armarFetch(page);
  await page.getByRole("button", { name: "Cerrar sesión", exact: true }).click();
  await expect.poll(async () => (await requestsSuspendidas(page)).length).toBe(1);
  await esperarAvisoStatus(page, "Comprobando la sesión para proteger los datos del perfil");

  await page.clock.fastForward(15_000);
  await expect(alertaActiva(page, "La comprobación de sesión tardó demasiado.")).toBeVisible();
  await expect(page.getByText(perfil.correo, { exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Cambiar contraseña", exact: true })).toHaveCount(0);
  expect((await requestsSuspendidas(page))[0].aborted).toBe(true);

  await page.getByRole("button", { name: "Reintentar comprobación de sesión", exact: true }).click();
  await expect.poll(async () => (await requestsSuspendidas(page)).length).toBe(2);
  await liberarIdentidadSuspendida(page, 0, 200, { usuario: { id: api.sesionId, rol: "USER" } });
  await esperarAvisoStatus(page, "Comprobando la sesión para proteger los datos del perfil");
  await expect(alertaActiva(page, "La comprobación de sesión tardó demasiado.")).toHaveCount(0);
  await expect(page.getByText(perfil.correo, { exact: true })).toHaveCount(0);
  await liberarIdentidadSuspendida(page, 1, 200, { usuario: { id: api.sesionId, rol: "USER" } });
  await expect(page.getByText(perfil.correo, { exact: true })).toBeVisible();
  expect(api.logout).toBe(1);
  expect(api.puts).toBe(0);
  expect(api.csrf).toBe(0);
  expect((await requestsSuspendidas(page)).map((request) => request.aborted)).toEqual([true, false]);
});

test("HU08-E34 no permite editar ni usar CSRF hasta confirmar la identidad después de logout fallido", async ({ page }) => {
  await instalarFetchSuspendido(page, sesionRuta, "GET");
  const api = await preparar(page, { logoutRespuesta: 500 });
  let csrfSolicitudes = 0;
  let putsPerfil = 0;
  let tokenPerfil = "";
  let putsContrasena = 0;
  let tokenContrasena = "";
  await page.route("**/api/v1/auth/csrf", async (route) => {
    csrfSolicitudes++;
    return route.fulfill({ status: 200, json: { token: `csrf-nuevo-${csrfSolicitudes}` } });
  });
  await page.route("**/api/v1/perfil", async (route) => {
    if (route.request().method() !== "PUT") return route.fallback();
    putsPerfil++;
    tokenPerfil = route.request().headers()["x-csrf-token"] ?? "";
    const body = route.request().postDataJSON();
    return route.fulfill({ status: 200, json: { nombre: body.nombre, correo: perfil.correo } });
  });
  await page.route("**/api/v1/perfil/contrasena", async (route) => {
    if (route.request().method() !== "PUT") return route.fallback();
    putsContrasena++;
    tokenContrasena = route.request().headers()["x-csrf-token"] ?? "";
    return route.fulfill({ status: 204 });
  });

  await page.getByRole("button", { name: "Editar datos", exact: true }).click();
  const nombre = page.getByLabel("Nombre", { exact: true });
  await nombre.fill("Borrador no secreto HU08");
  await expect(page.getByRole("button", { name: "Guardar cambios", exact: true })).toBeEnabled();
  await abrirSeguridad(page);
  await rellenarSeguridad(page);
  expect(csrfSolicitudes).toBe(1);
  await armarFetch(page);
  await page.getByRole("button", { name: "Cerrar sesión", exact: true }).click();
  await expect.poll(async () => (await requestsSuspendidas(page)).length).toBe(1);
  await expect(page.getByText(perfil.correo, { exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Cambiar contraseña", exact: true })).toHaveCount(0);
  await expect(page.getByLabel("Nombre", { exact: true })).toHaveCount(0);
  for (const label of labels) await expect(page.getByLabel(label, { exact: true })).toHaveCount(0);
  expect(csrfSolicitudes).toBe(1);
  expect(putsPerfil).toBe(0);
  expect(putsContrasena).toBe(0);
  expect(api.logout).toBe(1);

  await liberarIdentidadSuspendida(page, 0, 200, { usuario: { id: api.sesionId, rol: "USER" } });
  await expect(page.getByLabel("Nombre", { exact: true })).toHaveValue("Borrador no secreto HU08");
  await expect.poll(() => csrfSolicitudes).toBe(2);
  await expect(page.getByRole("button", { name: "Guardar cambios", exact: true })).toBeEnabled();
  expect(csrfSolicitudes).toBe(2);
  expect(await page.locator("input").evaluateAll((nodes) => nodes.every((node) => !node.value.includes("ClaveActualFicticia1!") && !node.value.includes("NuevaClaveFicticia2!")))).toBe(true);

  await page.getByRole("button", { name: "Guardar cambios", exact: true }).click();
  await expect.poll(() => putsPerfil).toBe(1);
  expect(tokenPerfil).toBe("csrf-nuevo-2");
  expect(putsContrasena).toBe(0);
  await abrirSeguridad(page);
  await expect.poll(() => csrfSolicitudes).toBe(3);
  await rellenarSeguridad(page);
  await page.getByRole("button", { name: "Guardar contraseña", exact: true }).click();
  await expect.poll(() => putsContrasena).toBe(1);
  expect(tokenContrasena).toBe("csrf-nuevo-3");
  expect(api.logout).toBe(1);
});
