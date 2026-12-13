import { expect, test } from "@playwright/test";
import { iniciarFrontendAislado, aislarNavegacion } from "./fixture-registro.mjs";

const rutaSesion = "/api/v1/auth/sesion";
const rutaPartidos = "/api/v1/partidos";
const idA = "000000000000000000000001";
const idB = "000000000000000000000002";
const fichaA = {
  id: idA,
  equipoLocal: "BM Ciudad Real",
  equipoVisitante: "Club Balonmano Norte",
  fecha: "2025-03-16",
  ubicacion: "Pabellón Central",
};
const respuestaA = {
  partidos: [fichaA, { ...fichaA, id: idB, equipoLocal: "Equipo con marcador", marcador: { local: 0, visitante: 0 } }],
};
let frontend;
const estados = new WeakMap();

function diferida() {
  let resolve;
  let reject;
  const promise = new Promise((resolver, rechazar) => { resolve = resolver; reject = rechazar; });
  return { promise, resolve, reject };
}

function jsonResponse(route, status, json) {
  return route.fulfill({
    status,
    contentType: "application/json",
    headers: { "Cache-Control": "no-store" },
    body: JSON.stringify(json),
  });
}

async function irAlListado(page) {
  await page.goto(`${frontend.url}/app/partidos`);
  await expect(page.getByRole("heading", { name: "Mis partidos", exact: true })).toBeVisible();
}

async function prepararListado(page, estado) {
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request();
    const pathname = new URL(request.url()).pathname;
    if (pathname === rutaSesion && request.method() === "GET") {
      estado.sesiones += 1;
      if (estado.sessionHandler) return estado.sessionHandler(route, estado);
      return jsonResponse(route, 200, { usuario: { id: estado.cuenta, rol: "USER" } });
    }
    if (pathname === rutaPartidos && request.method() === "GET") {
      estado.listados += 1;
      if (estado.listHandler) return estado.listHandler(route, estado);
      return jsonResponse(route, 200, respuestaA);
    }
    if (pathname === "/api/v1/auth/logout" && request.method() === "POST") {
      if (estado.logoutHandler) return estado.logoutHandler(route, estado);
      return jsonResponse(route, 204, {});
    }
    return route.fallback();
  });
}

test.beforeAll(async () => { frontend = await iniciarFrontendAislado(); });
test.afterAll(async () => { await frontend?.cerrar(); });
test.beforeEach(async ({ page }) => {
  const estado = {
    cuenta: "usuario-a",
    sesiones: 0,
    listados: 0,
    sessionHandler: null,
    listHandler: null,
    logoutHandler: null,
  };
  estados.set(page, estado);
  await aislarNavegacion(page, frontend.url);
  await prepararListado(page, estado);
});

test("HU10-B01 @cross-browser muestra tarjetas, marcador desconocido y 0-0, contador y CTA", async ({ page }) => {
  await irAlListado(page);
  await expect(page.getByText("2 partidos registrados", { exact: true })).toBeVisible();
  const tarjetaCiudadReal = page.locator(".mis-partidos-tarjeta").filter({ hasText: "BM Ciudad Real" });
  await expect(tarjetaCiudadReal.getByText("BM Ciudad Real", { exact: true })).toBeVisible();
  await expect(tarjetaCiudadReal.getByText("Club Balonmano Norte", { exact: true })).toBeVisible();
  await expect(page.locator(".mis-partidos-marcador[aria-label='Marcador desconocido']")).toContainText("Sin marcador");
  await expect(page.locator(".mis-partidos-marcador[aria-label='Marcador: 0 a 0']")).toBeVisible();
  await expect(tarjetaCiudadReal.getByText("Pabellón Central", { exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Registrar partido", exact: true })).toBeVisible();
  const enlaceTarjeta = page.locator("a.mis-partidos-tarjeta").filter({ hasText: "BM Ciudad Real" });
  await expect(enlaceTarjeta).toHaveAttribute("href", `/app/partidos/${idA}`);
  await enlaceTarjeta.focus();
  await expect(enlaceTarjeta).toBeFocused();
  await expect(enlaceTarjeta).toHaveCSS("outline-style", "solid");
  const estado = estados.get(page);
  estado.listHandler = (route) => jsonResponse(route, 200, { partidos: [fichaA] });
  await page.reload();
  await expect(page.locator(".mis-partidos-conteo")).toHaveText("1 partido registrado");
  await expect(page.locator(".mis-partidos-tarjeta")).toHaveCount(1);
});

test("HU10-B02 @cross-browser lista vacía con estado accesible y CTA", async ({ page }) => {
  estados.get(page).listHandler = (route) => jsonResponse(route, 200, { partidos: [] });
  await irAlListado(page);
  await expect(page.locator(".mis-partidos-conteo")).toHaveText("0 partidos registrados");
  await expect(page.getByRole("heading", { name: "Aún no tienes partidos", exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Registrar partido", exact: true })).toBeVisible();
  await expect(page.locator(".mis-partidos-seccion")).toHaveAttribute("aria-busy", "false");
});

test("HU10-B03 @cross-browser HTTP 401 revalida identidad, oculta datos privados y no entra en bucle", async ({ page }) => {
  const estado = estados.get(page);
  const inicial = { sesiones: 0, listados: 0 };
  estado.sessionHandler = (route) => {
    inicial.sesiones += 1;
    return jsonResponse(route, 200, { usuario: { id: estado.cuenta, rol: "USER" } });
  };
  estado.listHandler = (route) => {
    inicial.listados += 1;
    return jsonResponse(route, 401, { mensaje: "La sesión no es válida." });
  };
  await irAlListado(page);
  await expect(page.locator(".partido-mensaje-error")).toBeVisible();
  await expect(page.locator(".partido-mensaje-error button")).toHaveCount(1);
  expect(inicial.listados).toBeGreaterThanOrEqual(1);
  expect(inicial.sesiones).toBeGreaterThanOrEqual(2);
  await expect(page.getByText("BM Ciudad Real", { exact: true })).toHaveCount(0);
  const listadosAntes = inicial.listados;
  const sesionesAntes = inicial.sesiones;
  await page.locator(".partido-mensaje-error button").click();
  await expect.poll(() => inicial.listados).toBe(listadosAntes + 1);
  expect(inicial.sesiones).toBeGreaterThan(sesionesAntes);
  await expect(page.getByText("BM Ciudad Real", { exact: true })).toHaveCount(0);
  expect(inicial.listados).toBeLessThanOrEqual(listadosAntes + 1);

  // Comprueba por separado la invalidación final y el redirect si la revalidación devuelve 401.
  const invalida = await page.context().newPage();
  try {
    await aislarNavegacion(invalida, frontend.url);
    let listadoIniciado = false;
    let solicitudes = 0;
    await invalida.route("**/api/v1/**", async (route) => {
      const request = route.request();
      const pathname = new URL(request.url()).pathname;
      if (pathname === rutaSesion && request.method() === "GET") {
        return listadoIniciado
          ? jsonResponse(route, 401, { mensaje: "La sesión no es válida." })
          : jsonResponse(route, 200, { usuario: { id: "usuario-a", rol: "USER" } });
      }
      if (pathname === rutaPartidos && request.method() === "GET") {
        solicitudes += 1;
        listadoIniciado = true;
        return jsonResponse(route, 401, { mensaje: "La sesión no es válida." });
      }
      return route.fallback();
    });
    await invalida.goto(`${frontend.url}/app/partidos`);
    await expect(invalida).toHaveURL(`${frontend.url}/login`);
    await expect(invalida.getByText("BM Ciudad Real", { exact: true })).toHaveCount(0);
    expect(solicitudes).toBeLessThanOrEqual(2);
  } finally {
    await invalida.close();
  }
});

test("HU10-B04 respuesta malformada produce error recuperable y el reintento carga un listado válido", async ({ page }) => {
  const estado = estados.get(page);
  let fase = "malformada";
  estado.listHandler = (route) => fase === "malformada"
    ? jsonResponse(route, 200, { partidos: [{ ...fichaA, idUsuario: "secreto" }] })
    : jsonResponse(route, 200, respuestaA);
  await irAlListado(page);
  await expect(page.locator(".partido-mensaje-error")).toBeVisible();
  await expect(page.getByText("BM Ciudad Real", { exact: true })).toHaveCount(0);
  fase = "válida";
  await page.locator(".partido-mensaje-error button").click();
  await expect(page.getByText("BM Ciudad Real", { exact: true })).toBeVisible();
});

test("HU10-B05 @cross-browser conserva la fecha de calendario en ambas zonas horarias", async ({ browser }) => {
  for (const timezoneId of ["Pacific/Kiritimati", "America/Los_Angeles"]) {
    const context = await browser.newContext({ timezoneId });
    try {
      const page = await context.newPage();
      await aislarNavegacion(page, frontend.url);
      await page.route("**/api/v1/auth/sesion", (route) => jsonResponse(route, 200, { usuario: { id: "usuario-a", rol: "USER" } }));
      await page.route("**/api/v1/partidos", (route) => jsonResponse(route, 200, { partidos: [{ ...fichaA, fecha: "2025-03-16" }] }));
      await page.goto(`${frontend.url}/app/partidos`);
      await expect(page.locator("time[datetime='2025-03-16']")).toContainText("16 de marzo de 2025");
    } finally {
      await context.close();
    }
  }
});

test("HU10-B06 @cross-browser diseño responsive, nombres largos, teclado y contraste", async ({ page }) => {
  const nombres = "Equipo de balonmano con denominación extraordinariamente extensa ".repeat(2).slice(0, 100);
  estados.get(page).listHandler = (route) => jsonResponse(route, 200, {
    partidos: [{ ...fichaA, equipoLocal: nombres, equipoVisitante: nombres, marcador: { local: 0, visitante: 0 } }],
  });
  await irAlListado(page);
  for (const [width, columns] of [[390, 1], [800, 2], [1280, 3]]) {
    await page.setViewportSize({ width, height: 900 });
    const gridColumns = await page.locator(".mis-partidos-lista").evaluate((element) =>
      getComputedStyle(element).gridTemplateColumns.trim().split(/\s+/).length);
    expect(gridColumns).toBe(columns);
    const metrics = await page.evaluate(() => ({
      pageWidth: document.documentElement.scrollWidth,
      viewportWidth: document.documentElement.clientWidth,
      grid: document.querySelector(".mis-partidos-lista").getBoundingClientRect(),
      card: document.querySelector(".mis-partidos-tarjeta").getBoundingClientRect(),
      marker: document.querySelector(".mis-partidos-marcador").getBoundingClientRect(),
      local: document.querySelector(".mis-partidos-equipo-local h3").getBoundingClientRect(),
      visitor: document.querySelector(".mis-partidos-equipo-visitante h3").getBoundingClientRect(),
    }));
    expect(metrics.pageWidth).toBeLessThanOrEqual(metrics.viewportWidth);
    expect(metrics.local.right).toBeLessThanOrEqual(metrics.marker.left + 1);
    expect(metrics.visitor.left).toBeGreaterThanOrEqual(metrics.marker.right - 1);
    if (width === 1280) expect(metrics.card.width).toBeLessThan(metrics.grid.width * 0.5);
  }
  await page.setViewportSize({ width: 390, height: 900 });
  const contrast = await page.locator(".mis-partidos-equipo-local h3").evaluate((element) => {
    const rgb = (color) => color.match(/[\d.]+/g).slice(0, 3).map(Number);
    const luminance = (color) => rgb(color).map((value) => {
      const channel = value / 255;
      return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
    }).reduce((sum, value, index) => sum + value * [0.2126, 0.7152, 0.0722][index], 0);
    const foreground = luminance(getComputedStyle(element).color);
    let node = element.parentElement;
    let background = "rgb(255, 255, 255)";
    while (node && node !== document.body) {
      const color = getComputedStyle(node).backgroundColor;
      if (color !== "rgba(0, 0, 0, 0)" && color !== "transparent") { background = color; break; }
      node = node.parentElement;
    }
    const light = luminance(background);
    return (Math.max(foreground, light) + 0.05) / (Math.min(foreground, light) + 0.05);
  });
  expect(contrast).toBeGreaterThanOrEqual(4.5);
  const enlacePartido = page.locator("a.mis-partidos-tarjeta");
  await expect(enlacePartido).toHaveAttribute("href", `/app/partidos/${idA}`);
  await enlacePartido.focus();
  await expect(enlacePartido).toHaveCSS("outline-style", "solid");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(`${frontend.url}/app/partidos/${idA}`);
  await expect(page.getByRole("heading", { name: "Detalle del partido", exact: true })).toBeVisible();
  await page.getByRole("link", { name: "Volver a Mis partidos", exact: true }).click();
  await expect(page).toHaveURL(`${frontend.url}/app/partidos`);
  const link = page.getByRole("link", { name: "Registrar partido", exact: true });
  await link.focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(`${frontend.url}/app/partidos/nuevo`);
});

test("HU10-B07 @cross-browser @stability cancelación de StrictMode no presenta timeout falso", async ({ page }) => {
  await page.addInitScript(() => {
    const original = window.fetch.bind(window);
    window.__hu10Calls = [];
    window.fetch = (input, init = {}) => {
      const url = new URL(typeof input === "string" ? input : input.url, location.href);
      if (url.pathname !== "/api/v1/partidos") return original(input, init);
      let resolver;
      const promesa = new Promise((resolve) => { resolver = resolve; });
      const solicitud = { signal: init.signal, aborted: Boolean(init.signal?.aborted), resolver };
      window.__hu10Calls.push(solicitud);
      init.signal?.addEventListener("abort", () => { solicitud.aborted = true; }, { once: true });
      return promesa;
    };
  });
  await irAlListado(page);
  await expect.poll(() => page.evaluate(() => window.__hu10Calls.some((solicitud) => solicitud.aborted))).toBe(true);
  const activas = await page.evaluate(() => window.__hu10Calls
    .filter((solicitud) => !solicitud.aborted)
    .map((solicitud) => window.__hu10Calls.indexOf(solicitud)));
  expect(activas.length).toBeGreaterThan(0);
  await page.evaluate((indices) => {
    const response = new Response(JSON.stringify({ partidos: [{
      id: "000000000000000000000001", equipoLocal: "Vigente", equipoVisitante: "Visitante", fecha: "2025-03-16",
    }] }), { status: 200, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
    for (const index of indices) window.__hu10Calls[index].resolver(response.clone());
  }, activas);
  await expect(page.getByText("Vigente", { exact: true })).toBeVisible();
  await expect(page.locator(".partido-mensaje-error")).toHaveCount(0);
});

test("HU10-B08 @cross-browser @stability el timeout vence aunque fetch ignore AbortSignal", async ({ page }) => {
  await page.clock.install();
  await page.addInitScript(() => {
    const original = window.fetch.bind(window);
    window.__hu10Phase = "initial";
    window.__hu10Late = [];
    window.fetch = (input, init = {}) => {
      const url = new URL(typeof input === "string" ? input : input.url, location.href);
      if (url.pathname !== "/api/v1/partidos") return original(input, init);
      if (window.__hu10Phase === "initial") {
        return new Promise((resolve) => window.__hu10Late.push({ resolve, signal: init.signal }));
      }
      return Promise.resolve(new Response(JSON.stringify({ partidos: [{
        id: "000000000000000000000002", equipoLocal: "Resultado actual", equipoVisitante: "Equipo B", fecha: "2025-03-16",
      }] }), { status: 200, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } }));
    };
  });
  await irAlListado(page);
  await expect.poll(() => page.evaluate(() => window.__hu10Late.length)).toBeGreaterThanOrEqual(1);
  await page.clock.runFor(15_001);
  await expect(page.locator(".partido-mensaje-error")).toContainText("La consulta tardó demasiado");
  await expect.poll(() => page.evaluate(() => window.__hu10Late.some((llamada) => llamada.signal?.aborted))).toBe(true);
  await page.evaluate(() => { window.__hu10Phase = "retry"; });
  await page.locator(".partido-mensaje-error button").click();
  await expect(page.getByText("Resultado actual", { exact: true })).toBeVisible();
  await page.evaluate(() => {
    for (const llamada of window.__hu10Late) {
      llamada.resolve(new Response(JSON.stringify({ partidos: [{
        id: "000000000000000000000003", equipoLocal: "Respuesta obsoleta", equipoVisitante: "X", fecha: "2025-03-16",
      }] }), { status: 200, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } }));
    }
  });
  await expect(page.getByText("Respuesta obsoleta", { exact: true })).toHaveCount(0);
  await expect(page.getByText("Resultado actual", { exact: true })).toBeVisible();
});

test("HU10-B09 @cross-browser @stability el timeout también cubre la lectura del cuerpo JSON", async ({ page }) => {
  await page.clock.install();
  await page.addInitScript(() => {
    const original = window.fetch.bind(window);
    window.__hu10Phase = "initial";
    window.__hu10Body = [];
    window.fetch = (input, init = {}) => {
      const url = new URL(typeof input === "string" ? input : input.url, location.href);
      if (url.pathname !== "/api/v1/partidos") return original(input, init);
      if (window.__hu10Phase === "initial") {
        const response = new Response(JSON.stringify({ partidos: [] }), {
          status: 200,
          headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
        });
        response.json = () => new Promise((resolve) => window.__hu10Body.push({ resolve, signal: init.signal }));
        return Promise.resolve(response);
      }
      return Promise.resolve(new Response(JSON.stringify({ partidos: [{
        id: "000000000000000000000004", equipoLocal: "Carga recuperada", equipoVisitante: "Equipo B", fecha: "2025-03-16",
      }] }), { status: 200, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } }));
    };
  });
  await irAlListado(page);
  await expect.poll(() => page.evaluate(() => window.__hu10Body.length)).toBeGreaterThanOrEqual(1);
  await page.clock.runFor(15_001);
  await expect(page.locator(".partido-mensaje-error")).toContainText("La consulta tardó demasiado");
  await expect.poll(() => page.evaluate(() => window.__hu10Body.some((cuerpo) => cuerpo.signal?.aborted))).toBe(true);
  await page.evaluate(() => { window.__hu10Phase = "retry"; });
  await page.locator(".partido-mensaje-error button").click();
  await expect(page.getByText("Carga recuperada", { exact: true })).toBeVisible();
  await page.evaluate(() => {
    for (const cuerpo of window.__hu10Body) cuerpo.resolve({ partidos: [{
      id: "000000000000000000000005", equipoLocal: "Cuerpo obsoleto", equipoVisitante: "X", fecha: "2025-03-16",
    }] });
  });
  await expect(page.getByText("Cuerpo obsoleto", { exact: true })).toHaveCount(0);
  await expect(page.getByText("Carga recuperada", { exact: true })).toBeVisible();
});

test("HU10-B10 @cross-browser descarta una respuesta pendiente tras desmontaje y cambio de cuenta", async ({ page }) => {
  const estado = estados.get(page);
  await page.addInitScript(() => {
    const original = window.fetch.bind(window);
    window.__hu10Identidad = null;
    window.__hu10ListadosPendientes = [];
    window.fetch = (input, init = {}) => {
      const url = new URL(typeof input === "string" ? input : input.url, location.href);
      if (url.pathname === "/api/v1/auth/sesion") {
        return original(input, init).then(async (response) => {
          window.__hu10Identidad = (await response.clone().json()).usuario.id;
          return response;
        });
      }
      if (url.pathname === "/api/v1/partidos") {
        const cuenta = window.__hu10Identidad;
        if (cuenta === "usuario-a") return new Promise((resolve) => window.__hu10ListadosPendientes.push({ cuenta, resolve, signal: init.signal }));
        return Promise.resolve(new Response(JSON.stringify({ partidos: [{
          id: "000000000000000000000006", equipoLocal: "Partido de B", equipoVisitante: "Equipo B", fecha: "2025-03-16",
        }] }), { status: 200, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } }));
      }
      return original(input, init);
    };
  });
  estado.sessionHandler = (route) => jsonResponse(route, 200, { usuario: { id: estado.cuenta, rol: "USER" } });
  await irAlListado(page);
  await expect.poll(() => page.evaluate(() => window.__hu10ListadosPendientes.length)).toBeGreaterThanOrEqual(1);
  await page.evaluate(() => { history.pushState({}, "", "/"); dispatchEvent(new PopStateEvent("popstate")); });
  estado.cuenta = "usuario-b";
  await page.evaluate(() => { history.pushState({}, "", "/app/partidos"); dispatchEvent(new PopStateEvent("popstate")); });
  await expect(page.getByText("Partido de B", { exact: true })).toBeVisible();
  await page.evaluate(() => window.__hu10ListadosPendientes[0].resolve(new Response(JSON.stringify({ partidos: [{
    id: "000000000000000000000007", equipoLocal: "Partido privado de A", equipoVisitante: "A", fecha: "2025-03-16",
  }] }), { status: 200, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } })));
  await expect(page.getByText("Partido privado de A", { exact: true })).toHaveCount(0);
  await expect(page.getByText("Partido de B", { exact: true })).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.__hu10ListadosPendientes[0].signal.aborted)).toBe(true);
});

test("HU10-B11 @cross-browser logout fallido mantiene ocultos los datos hasta revalidar cuenta y listado", async ({ page }) => {
  const estado = estados.get(page);
  const logout = diferida();
  const liberarLogout = diferida();
  const llegadaSesion = diferida();
  const liberarSesion = diferida();
  const llegadaListado = diferida();
  const liberarListado = diferida();
  let cierreFallido = false;
  estado.logoutHandler = async (route) => {
    logout.resolve();
    await liberarLogout.promise;
    cierreFallido = true;
    return jsonResponse(route, 503, { mensaje: "Error de red." });
  };
  estado.sessionHandler = (route) => {
    if (!cierreFallido) return jsonResponse(route, 200, { usuario: { id: "usuario-a", rol: "USER" } });
    llegadaSesion.resolve();
    return liberarSesion.promise.then(() => jsonResponse(route, 200, { usuario: { id: "usuario-b", rol: "USER" } }));
  };
  estado.listHandler = (route) => {
    if (!cierreFallido) return jsonResponse(route, 200, respuestaA);
    llegadaListado.resolve();
    return liberarListado.promise.then(() => jsonResponse(route, 200, { partidos: [{
      id: "000000000000000000000008", equipoLocal: "Partido de B", equipoVisitante: "Equipo B", fecha: "2025-03-16",
    }] }));
  };
  await irAlListado(page);
  await expect(page.getByText("BM Ciudad Real", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Cerrar sesión", exact: true }).click();
  await logout.promise;
  await expect(page.getByText("Cierre de sesión en curso.", { exact: true })).toBeVisible();
  await expect(page.getByText("BM Ciudad Real", { exact: true })).toHaveCount(0);
  estado.cuenta = "usuario-b";
  liberarLogout.resolve();
  await expect(page.getByText("No se pudo cerrar tu sesión. Inténtalo de nuevo.", { exact: true })).toBeVisible();
  await llegadaSesion.promise;
  await expect(page.getByText("BM Ciudad Real", { exact: true })).toHaveCount(0);
  await expect(page.getByText("Partido de B", { exact: true })).toHaveCount(0);
  liberarSesion.resolve();
  await llegadaListado.promise;
  await expect(page.getByText("BM Ciudad Real", { exact: true })).toHaveCount(0);
  await expect(page.getByText("Partido de B", { exact: true })).toHaveCount(0);
  liberarListado.resolve();
  await expect(page.getByText("Partido de B", { exact: true })).toBeVisible();
  await expect(page.getByText("BM Ciudad Real", { exact: true })).toHaveCount(0);
});
