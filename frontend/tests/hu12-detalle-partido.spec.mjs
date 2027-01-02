import { expect, test } from "@playwright/test";
import { aislarNavegacion, iniciarFrontendAislado } from "./fixture-registro.mjs";

const idA = "000000000000000000000001";
const idB = "000000000000000000000002";
const rutaSesion = "/api/v1/auth/sesion";
const rutaLista = "/api/v1/partidos";
const partidoA = {
  id: idA, equipoLocal: "BM Ciudad Real", equipoVisitante: "Club Balonmano Norte",
  fecha: "2025-03-16", ubicacion: "Pabellón Central", marcador: { local: 0, visitante: 0 },
};
let frontend;
const estados = new WeakMap();

function deferred() {
  let resolve;
  const promise = new Promise((resolver) => { resolve = resolver; });
  return { promise, resolve };
}

function reply(route, status, body) {
  return route.fulfill({ status, contentType: "application/json", headers: { "Cache-Control": "no-store" }, body: JSON.stringify(body) });
}

function replyWithoutStatistics(route, id, party) {
  return reply(route, 200, {
    partidoId: id,
    equipoLocal: party.equipoLocal,
    equipoVisitante: party.equipoVisitante,
    estado: "sin_resultados",
    estadisticas: null,
    localizaciones: { estado: "sin_resultados", lanzamientos: null },
  });
}

function detallePath(id = idA) { return `/api/v1/partidos/${id}`; }
function cardLink(page, id = idA) { return page.locator(`a.mis-partidos-tarjeta[href="/app/partidos/${id}"]`); }
function retryButton(page) { return page.locator(".detalle-partido-mensaje button"); }

async function routeApi(page, state) {
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === rutaSesion && request.method() === "GET") {
      state.sessionCalls += 1;
      return state.sessionHandler ? state.sessionHandler(route, state) : reply(route, 200, { usuario: { id: state.account, rol: "USER" } });
    }
    if (path === rutaLista && request.method() === "GET") return reply(route, 200, { partidos: [partidoA] });
    if (/^\/api\/v1\/partidos\/[a-f\d]{24}\/cronologia$/i.test(path) && request.method() === "GET") {
      return reply(route, 404, { mensaje: "La ruta de cronología no está disponible en esta fixture HU-12." });
    }
    const estadisticasMatch = new RegExp(`^${rutaLista}/([a-f\\d]{24})/analisis-visualizacion$`, "i").exec(path);
    if (estadisticasMatch && request.method() === "GET") {
      const id = estadisticasMatch[1];
      state.statsCalls.push(id);
      if (state.statsHandler) return state.statsHandler(route, id, state);
      const partidoStats = state.statsPartido ?? (id === idA ? partidoA : { ...partidoA, id });
      return replyWithoutStatistics(route, id, partidoStats);
    }
    if (path.startsWith(`${rutaLista}/`) && request.method() === "GET") {
      const id = path.slice(rutaLista.length + 1);
      state.detailCalls.push(id);
      return state.detailHandler ? state.detailHandler(route, id, state) : reply(route, 200, id === idA ? partidoA : { ...partidoA, id });
    }
    if (path === "/api/v1/auth/logout" && request.method() === "POST") {
      if (state.logoutHandler) return state.logoutHandler(route, state);
      return route.fulfill({ status: 204, body: "" });
    }
    return route.fallback();
  });
}

async function goDetail(page, id = idA) {
  await page.goto(`${frontend.url}/app/partidos/${id}`);
  await expect(page.getByRole("heading", { name: "Detalle del partido", exact: true })).toBeVisible();
}

test.beforeAll(async () => { frontend = await iniciarFrontendAislado(); });
test.afterAll(async () => { await frontend?.cerrar(); });
test.beforeEach(async ({ page }) => {
  const state = { account: "cuenta-a", sessionCalls: 0, detailCalls: [], statsCalls: [], detailHandler: null, statsHandler: null, statsPartido: null, sessionHandler: null, logoutHandler: null };
  estados.set(page, state);
  await aislarNavegacion(page, frontend.url);
  await routeApi(page, state);
});

test("HU12-E01 tarjeta completa ofrece enlace semántico y navegación por ratón y teclado", async ({ page }) => {
  await page.goto(`${frontend.url}/app/partidos`);
  const link = cardLink(page);
  await expect(link).toHaveAttribute("href", `/app/partidos/${idA}`);
  await link.focus();
  await expect(link).toBeFocused();
  await expect(link).toHaveCSS("outline-style", "solid");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(`${frontend.url}/app/partidos/${idA}`);
  await expect(page.getByRole("heading", { name: "Detalle del partido", exact: true })).toBeVisible();
  await page.getByRole("link", { name: "Volver a Mis partidos", exact: true }).click();
  await expect(page).toHaveURL(`${frontend.url}/app/partidos`);
  await cardLink(page).click();
  await expect(page).toHaveURL(`${frontend.url}/app/partidos/${idA}`);
  await expect(page.getByRole("heading", { name: "Detalle del partido", exact: true })).toBeVisible();
});

test("HU12-E02 detalle completo y resultado explícito 0-0", async ({ page }) => {
  await goDetail(page);
  await expect(page.getByRole("heading", { name: "BM Ciudad Real", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Club Balonmano Norte", exact: true })).toBeVisible();
  await expect(page.locator(".detalle-partido-marcador[aria-label='Marcador registrado: 0 a 0']")).toBeVisible();
  await expect(page.locator("time[datetime='2025-03-16']")).toBeVisible();
  await expect(page.getByText("Pabellón Central", { exact: true })).toBeVisible();
  await expect(page.getByText("idUsuario", { exact: false })).toHaveCount(0);
  await expect(page.locator(".detalle-partido-tarjeta")).toHaveCount(3);
  await expect(page.locator(".estadisticas-partido-vacio:not(.mapa-lanzamientos-vacio)")).toContainText("No hay resultados de análisis disponibles para este partido.");
});

test("HU12-E03 marcador desconocido y campos opcionales ausentes", async ({ page }) => {
  const state = estados.get(page);
  state.detailHandler = (route) => reply(route, 200, { id: idA, equipoLocal: "Local", equipoVisitante: "Visitante", fecha: "2025-03-16" });
  state.statsPartido = { id: idA, equipoLocal: "Local", equipoVisitante: "Visitante" };
  await goDetail(page);
  await expect(page.locator(".detalle-partido-marcador[aria-label='Marcador registrado desconocido']")).toBeVisible();
  await expect(page.locator(".detalle-partido-marcador[aria-label='Marcador registrado: 0 a 0']")).toHaveCount(0);
  await expect(page.getByText("Ubicación", { exact: true })).toHaveCount(0);
  await expect(page.locator(".estadisticas-partido-vacio:not(.mapa-lanzamientos-vacio)")).toBeVisible();
});

test("HU12-E04 URL directa, recarga y regreso al listado", async ({ page }) => {
  await goDetail(page);
  await page.reload();
  await expect(page.locator(".detalle-partido-marcador[aria-label='Marcador registrado: 0 a 0']")).toBeVisible();
  await page.getByRole("link", { name: "Volver a Mis partidos", exact: true }).click();
  await expect(page).toHaveURL(`${frontend.url}/app/partidos`);
  await expect(page.getByRole("heading", { name: "Mis partidos", exact: true })).toBeVisible();
});

test("HU12-E05 cambio de ID descarta respuesta obsoleta y oculta datos anteriores", async ({ page }) => {
  const anterior = deferred();
  const llegadaA = deferred();
  const state = estados.get(page);
  state.detailHandler = (route, id) => {
    if (id === idA) { llegadaA.resolve(); return anterior.promise.then(() => reply(route, 200, partidoA)); }
    return reply(route, 200, { ...partidoA, id, equipoLocal: "Equipo B", equipoVisitante: "Visitante B", marcador: { local: 22, visitante: 21 } });
  };
  state.statsHandler = (route, id) => replyWithoutStatistics(route, id,
    id === idA ? partidoA : { ...partidoA, id, equipoLocal: "Equipo B", equipoVisitante: "Visitante B" });
  await goDetail(page);
  await llegadaA.promise;
  await page.evaluate((id) => { history.pushState({}, "", `/app/partidos/${id}`); dispatchEvent(new PopStateEvent("popstate")); }, idB);
  await expect(page.getByRole("heading", { name: "Equipo B", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "BM Ciudad Real", exact: true })).toHaveCount(0);
  anterior.resolve();
  await expect(page.getByRole("heading", { name: "BM Ciudad Real", exact: true })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Equipo B", exact: true })).toBeVisible();
});

test("HU12-E06 404 después de un detalle válido no deja datos anteriores", async ({ page }) => {
  const state = estados.get(page);
  state.detailHandler = (route, id) => id === idA ? reply(route, 200, partidoA) : reply(route, 404, { mensaje: "No se encontró este partido." });
  await goDetail(page);
  await page.evaluate((id) => { history.pushState({}, "", `/app/partidos/${id}`); dispatchEvent(new PopStateEvent("popstate")); }, idB);
  await expect(page.getByText("No se encontró este partido.", { exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "BM Ciudad Real", exact: true })).toHaveCount(0);
  await expect(page.locator(".detalle-partido-marcador")).toHaveCount(0);
  await page.goto(`${frontend.url}/app/partidos/${idB}`);
  await expect(page.getByText("No se encontró este partido.", { exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "BM Ciudad Real", exact: true })).toHaveCount(0);
});

test("HU12-E07 error recuperable permite reintentar", async ({ page }) => {
  let phase = "error";
  estados.get(page).detailHandler = (route) => phase === "error" ? reply(route, 500, { mensaje: "interno" }) : reply(route, 200, partidoA);
  await goDetail(page);
  await expect(page.locator(".detalle-partido-mensaje[role='alert']")).toContainText("No se pudo cargar el partido");
  phase = "ok";
  await retryButton(page).click();
  await expect(page.getByRole("heading", { name: "BM Ciudad Real", exact: true })).toBeVisible();
});

test("HU12-E08 JSON malformado, campos no permitidos e ID discordante no muestran datos", async ({ page }) => {
  const state = estados.get(page);
  let phase = "json-invalido";
  state.sessionHandler = (route) => reply(route, 200, { usuario: { id: state.account, rol: "USER" } });
  state.detailHandler = (route) => {
    if (phase === "json-invalido") return route.fulfill({ status: 200, contentType: "application/json", body: "{" });
    if (phase === "campo-interno") return reply(route, 200, { ...partidoA, idUsuario: "privado" });
    if (phase === "id-distinto") return reply(route, 200, { ...partidoA, id: idB });
    return reply(route, 200, partidoA);
  };
  await goDetail(page);
  for (const siguiente of ["campo-interno", "id-distinto", "valido"]) {
    await expect(page.locator(".detalle-partido-mensaje[role='alert']")).toContainText("No se pudo cargar el partido");
    await expect(page.getByRole("heading", { name: "BM Ciudad Real", exact: true })).toHaveCount(0);
    phase = siguiente;
    await retryButton(page).click();
  }
  await expect(page.getByRole("heading", { name: "BM Ciudad Real", exact: true })).toBeVisible();
});

test("HU12-E09 401 revalida una vez y la sesión persistentemente inválida no crea bucle", async ({ page }) => {
  const state = estados.get(page);
  let detail401Issued = false;
  let revalidationConfirmed = false;
  let revalidationCalls = 0;
  state.sessionHandler = (route) => {
    if (detail401Issued && !revalidationConfirmed) {
      revalidationCalls += 1;
      revalidationConfirmed = true;
    }
    return reply(route, 200, { usuario: { id: state.account, rol: "USER" } });
  };
  state.detailHandler = (route) => {
    if (!detail401Issued) {
      detail401Issued = true;
      return reply(route, 401, { mensaje: "no válida" });
    }
    return revalidationConfirmed ? reply(route, 200, partidoA) : reply(route, 401, { mensaje: "no válida" });
  };
  await goDetail(page);
  await expect(page.getByRole("heading", { name: "BM Ciudad Real", exact: true })).toBeVisible();
  expect(revalidationCalls).toBe(1);
  expect(state.detailCalls.length).toBeGreaterThanOrEqual(2);

  const otra = await page.context().newPage();
  try {
    let detalleCalls = 0;
    let sesiones = 0;
    let detalle401Emitido = false;
    await aislarNavegacion(otra, frontend.url);
    await otra.route("**/api/v1/**", async (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === rutaSesion) {
        if (!detalle401Emitido) return reply(route, 200, { usuario: { id: "cuenta-a", rol: "USER" } });
        sesiones += 1;
        return reply(route, 401, { mensaje: "sesión inválida" });
      }
      if (path === detallePath()) { detalleCalls += 1; detalle401Emitido = true; return reply(route, 401, { mensaje: "sesión inválida" }); }
      return route.fallback();
    });
    await otra.goto(`${frontend.url}/app/partidos/${idA}`);
    await expect(otra).toHaveURL(`${frontend.url}/login`);
    expect(sesiones).toBeGreaterThanOrEqual(1);
    expect(sesiones).toBeLessThanOrEqual(3);
    expect(detalleCalls).toBeGreaterThanOrEqual(1);
    await expect(otra.getByRole("heading", { name: "BM Ciudad Real", exact: true })).toHaveCount(0);
  } finally { await otra.close(); }
});

test("HU12-E10 StrictMode cancela montaje normal sin aviso falso de timeout", async ({ page }) => {
  await page.addInitScript((party) => {
    const fetchOriginal = window.fetch.bind(window);
    window.__hu12DetallePendiente = [];
    window.fetch = (input, init = {}) => {
      const path = new URL(typeof input === "string" ? input : input.url, location.href).pathname;
      if (path.endsWith("/cronologia")) {
        return Promise.resolve(new Response(JSON.stringify({ mensaje: "Ruta de cronología no simulada en esta fixture HU-12." }), { status: 404, headers: { "Content-Type": "application/json" } }));
      }
      if (path.endsWith("/analisis-visualizacion")) {
        const id = path.split("/").at(-2);
        return Promise.resolve(new Response(JSON.stringify({ partidoId: id, equipoLocal: party.equipoLocal, equipoVisitante: party.equipoVisitante, estado: "sin_resultados", estadisticas: null, localizaciones: { estado: "sin_resultados", lanzamientos: null } }), { status: 200, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } }));
      }
      if (!path.startsWith("/api/v1/partidos/")) return fetchOriginal(input, init);
      return new Promise((resolve) => {
        const request = { resolve, signal: init.signal, aborted: Boolean(init.signal?.aborted) };
        init.signal?.addEventListener("abort", () => { request.aborted = true; }, { once: true });
        window.__hu12DetallePendiente.push(request);
      });
    };
  }, partidoA);
  await goDetail(page);
  await expect.poll(() => page.evaluate(() => window.__hu12DetallePendiente.some((request) => request.aborted))).toBe(true);
  const activas = await page.evaluate(() => window.__hu12DetallePendiente
    .filter((request) => !request.aborted).map((request) => window.__hu12DetallePendiente.indexOf(request)));
  expect(activas.length).toBeGreaterThan(0);
  await page.evaluate((indices) => {
    const respuesta = new Response(JSON.stringify({
      id: "000000000000000000000001", equipoLocal: "BM Ciudad Real", equipoVisitante: "Club Balonmano Norte",
      fecha: "2025-03-16", ubicacion: "Pabellón Central", marcador: { local: 0, visitante: 0 },
    }), { status: 200, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
    for (const indice of indices) window.__hu12DetallePendiente[indice].resolve(respuesta.clone());
  }, activas);
  await expect(page.getByRole("heading", { name: "BM Ciudad Real", exact: true })).toBeVisible();
  await expect(page.locator(".detalle-partido-mensaje[role='alert']")).toHaveCount(0);
  await page.evaluate(() => {
    const obsoleta = new Response(JSON.stringify({
      id: "000000000000000000000001", equipoLocal: "Obsoleto", equipoVisitante: "X", fecha: "2025-03-16",
    }), { status: 200, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
    for (const solicitud of window.__hu12DetallePendiente) if (solicitud.aborted) solicitud.resolve(obsoleta.clone());
  });
  await expect(page.getByRole("heading", { name: "Obsoleto", exact: true })).toHaveCount(0);
});

test("HU12-E11 timeout cubre fetch pendiente y lectura JSON pendiente", async ({ page }) => {
  await page.clock.install();
  await page.addInitScript((ficha) => {
    const original = window.fetch.bind(window);
    window.__detailPhase = "fetch";
    window.__detailPending = [];
    window.fetch = (input, init = {}) => {
      const path = new URL(typeof input === "string" ? input : input.url, location.href).pathname;
      if (path.endsWith("/cronologia")) {
        return Promise.resolve(new Response(JSON.stringify({ mensaje: "Ruta de cronología no simulada en esta fixture HU-12." }), { status: 404, headers: { "Content-Type": "application/json" } }));
      }
      if (path.endsWith("/analisis-visualizacion")) {
        const id = path.split("/").at(-2);
        return Promise.resolve(new Response(JSON.stringify({ partidoId: id, equipoLocal: ficha.equipoLocal, equipoVisitante: ficha.equipoVisitante, estado: "sin_resultados", estadisticas: null, localizaciones: { estado: "sin_resultados", lanzamientos: null } }), { status: 200, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } }));
      }
      if (!path.startsWith("/api/v1/partidos/")) return original(input, init);
      if (window.__detailPhase === "fetch") return new Promise((resolve) => window.__detailPending.push({ resolve, signal: init.signal }));
      if (window.__detailPhase === "body") return Promise.resolve({ status: 200, json: () => new Promise(() => {}), headers: new Headers({ "Content-Type": "application/json" }) });
      return Promise.resolve(new Response(JSON.stringify(ficha), { status: 200, headers: { "Content-Type": "application/json" } }));
    };
  }, partidoA);
  await goDetail(page);
  await expect.poll(() => page.evaluate(() => window.__detailPending.length)).toBeGreaterThan(0);
  await page.clock.runFor(15_001);
  await expect(page.locator(".detalle-partido-mensaje[role='alert']")).toContainText("La consulta tardó demasiado");
  await expect.poll(() => page.evaluate(() => window.__detailPending.some((request) => request.signal?.aborted))).toBe(true);
  await page.evaluate(() => { window.__detailPhase = "body"; });
  await retryButton(page).click();
  await page.clock.runFor(15_001);
  await expect(page.locator(".detalle-partido-mensaje[role='alert']")).toContainText("La consulta tardó demasiado");
  await page.evaluate(() => { window.__detailPhase = "success"; });
  await retryButton(page).click();
  await expect(page.getByRole("heading", { name: "BM Ciudad Real", exact: true })).toBeVisible();
});

test("HU12-E12 respuestas aisladas por cuenta y logout fallido se reconcilian sin restaurar datos antiguos", async ({ page }) => {
  const state = estados.get(page);
  const oldResponse = deferred();
  const oldStarted = deferred();
  const confirmedDetailStarted = deferred();
  const confirmedDetailResponse = deferred();
  let account = "cuenta-a";
  let holdConfirmedDetail = false;
  state.detailHandler = (route, _id, _current) => {
    if (account === "cuenta-a") { oldStarted.resolve(); return oldResponse.promise.then(() => reply(route, 200, partidoA)); }
    if (holdConfirmedDetail) {
      confirmedDetailStarted.resolve();
      return confirmedDetailResponse.promise.then(() => reply(route, 200, { ...partidoA, equipoLocal: "Partido cuenta B" }));
    }
    return reply(route, 200, { ...partidoA, equipoLocal: "Partido cuenta B" });
  };
  state.statsHandler = (route, id) => replyWithoutStatistics(route, id,
    account === "cuenta-a" ? partidoA : { ...partidoA, equipoLocal: "Partido cuenta B" });
  await goDetail(page);
  await oldStarted.promise;
  account = "cuenta-b";
  state.sessionHandler = (_route) => reply(_route, 200, { usuario: { id: account, rol: "USER" } });
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await expect(page.getByRole("heading", { name: "Partido cuenta B", exact: true })).toBeVisible();
  oldResponse.resolve();
  await expect(page.getByRole("heading", { name: "BM Ciudad Real", exact: true })).toHaveCount(0);

  const logoutStarted = deferred();
  const finishLogout = deferred();
  state.logoutHandler = async (route) => { logoutStarted.resolve(); await finishLogout.promise; return reply(route, 500, { mensaje: "fallo" }); };
  const closeButton = page.getByRole("button", { name: "Cerrar sesión", exact: false });
  await closeButton.click();
  await expect(page.getByText("Cierre de sesión en curso.", { exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Partido cuenta B", exact: true })).toHaveCount(0);
  await logoutStarted.promise;
  holdConfirmedDetail = true;
  finishLogout.resolve();
  await expect(page.getByText("No se pudo cerrar tu sesión. Inténtalo de nuevo.", { exact: true })).toBeVisible();
  await confirmedDetailStarted.promise;
  await expect(page.getByRole("heading", { name: "Partido cuenta B", exact: true })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "BM Ciudad Real", exact: true })).toHaveCount(0);
  confirmedDetailResponse.resolve();
  await expect(page.getByRole("heading", { name: "Partido cuenta B", exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("heading", { name: "Partido cuenta B", exact: true })).toBeVisible();
});

test("HU12-E13 navegación lateral mantiene activo solo el destino válido de cada sección", async ({ page }) => {
  const rutas = [
    ["/app", "Panel principal"], ["/app/perfil", "Mi perfil"], ["/app/partidos", "Mis partidos"],
    ["/app/partidos/nuevo", "Mis partidos"], [`/app/partidos/${idA}`, "Mis partidos"],
  ];
  for (const [path, activeName] of rutas) {
    await page.goto(`${frontend.url}${path}`);
    await expect(page).toHaveURL(`${frontend.url}${path}`);
    const links = page.getByRole("navigation", { name: "Secciones de la plataforma" }).getByRole("link");
    await expect(links.filter({ hasText: activeName })).toHaveClass(/activo/);
    await expect(links.filter({ hasText: activeName })).toHaveAttribute("aria-current", "page");
    await expect(links.locator("[aria-current='page']")).toHaveCount(0);
    expect(await links.evaluateAll((items) => items.filter((item) => item.getAttribute("aria-current") === "page").length)).toBe(1);
  }
  await page.goto(`${frontend.url}/app/partidos-extra`);
  await expect(page).toHaveURL(`${frontend.url}/app/partidos-extra`);
  await expect(page.getByRole("heading", { name: "Mis partidos", exact: true })).toHaveCount(0);
  const sectionNav = page.getByRole("navigation", { name: "Secciones de la plataforma" });
  if (await sectionNav.count()) await expect(sectionNav.locator(".activo")).toHaveCount(0);
});

test("HU12-E14 responsive, foco, semántica y contraste", async ({ page }) => {
  await goDetail(page);
  for (const width of [390, 800, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    const sizes = await page.evaluate(() => ({ width: document.documentElement.clientWidth, scroll: document.documentElement.scrollWidth }));
    expect(sizes.scroll).toBeLessThanOrEqual(sizes.width);
  }
  const back = page.getByRole("link", { name: "Volver a Mis partidos", exact: true });
  await back.focus();
  await expect(back).toBeFocused();
  await expect(back).toHaveCSS("outline-style", "solid");
  await expect(page.locator(".detalle-partido-pagina")).toHaveAttribute("aria-busy", "false");
  const contrast = await page.getByRole("heading", { name: "BM Ciudad Real", exact: true }).evaluate((element) => {
    const rgb = (color) => color.match(/[\d.]+/g).slice(0, 3).map(Number);
    const lum = (color) => rgb(color).map((value) => { const c = value / 255; return c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4; }).reduce((sum, value, i) => sum + value * [.2126, .7152, .0722][i], 0);
    let parent = element.parentElement; let bg = "rgb(255,255,255)";
    while (parent && parent !== document.body) { const current = getComputedStyle(parent).backgroundColor; if (current !== "rgba(0, 0, 0, 0)" && current !== "transparent") { bg = current; break; } parent = parent.parentElement; }
    const foreground = lum(getComputedStyle(element).color); const background = lum(bg);
    return (Math.max(foreground, background) + .05) / (Math.min(foreground, background) + .05);
  });
  expect(contrast).toBeGreaterThanOrEqual(4.5);
});
