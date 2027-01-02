import { expect, test } from "@playwright/test";
import { iniciarFrontendAislado } from "./fixture-registro.mjs";

const id = "000000000000000000000030";
const local = "BM Sintético Local";
const visitante = "Club Sintético Visitante";
const prefix = `/api/v1/partidos/${id}`;
const partido = { id, equipoLocal: local, equipoVisitante: visitante, fecha: "2026-04-04", marcador: { local: 27, visitante: 24 } };
const shot = (key, equipo, resultado, video, partidoMs = null, periodo = "primera_parte") => ({ id: key, tipo: "lanzamiento", equipo, periodo, resultado, estadoPosicion: "desconocida", posicion: null, tiempoVideoMs: video, tiempoPartidoMs: partidoMs });
const pass = (key, equipo, video, partidoMs = null) => ({ id: key, tipo: "pase", equipo, periodo: "segunda_parte", tiempoVideoMs: video, tiempoPartidoMs: partidoMs });
const events = [shot("shot-a", "local", "gol", 1000, 62000), shot("shot-b", "visitante", "no_gol", 1000), pass("pass-a", "local", 2500), shot("shot-c", "local", "desconocido", 8000, null, "segunda_parte")];
const stats = { local: { lanzamientos: 2, golesDetectados: 1, pases: 1 }, visitante: { lanzamientos: 1, golesDetectados: 0, pases: 0 } };
const complete = (overrides = {}) => ({ partidoId: id, equipoLocal: local, equipoVisitante: visitante, estado: "completo", revision: 3, schemaVersion: 3, estadisticas: stats, cronologia: { estado: "disponible", eventos: events }, ...overrides });

let frontend;
test.beforeAll(async () => { frontend = await iniciarFrontendAislado(); });
test.afterAll(async () => { await frontend?.cerrar(); });

async function open(page, options = {}) {
  const { response = complete(), delay = 0 } = options;
  let cronologyCalls = 0;
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === "/api/v1/auth/sesion") return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ usuario: { id: "hu30-sintetico", rol: "USER" } }) });
    if (path === "/api/v1/partidos") return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ partidos: [partido] }) });
    if (path === prefix && request.method() === "GET") return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(partido) });
    if (path === `${prefix}/cronologia`) {
      cronologyCalls += 1;
      if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
      if (options.legacyResponse) return route.fulfill({ status: 404, contentType: "application/json", body: JSON.stringify({ mensaje: "La ruta de cronología se deriva al contrato legacy." }) });
      if (options.failFirst) return route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ mensaje: "Error sintético." }) });
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(response) });
    }
    if (path === `${prefix}/analisis-visualizacion` && options.legacyResponse) {
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(options.legacyResponse) });
    }
    if (path === `${prefix}/analisis-visualizacion`) return route.fulfill({ status: 404, contentType: "application/json", body: JSON.stringify({ mensaje: "No disponible." }) });
    return route.fulfill({ status: 404, contentType: "application/json", body: JSON.stringify({ mensaje: "Ruta sintética no disponible." }) });
  });
  await page.goto(`${frontend.url}/app/partidos/${id}`, { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("heading", { name: "Detalle del partido", exact: true })).toBeVisible();
  return page.getByRole("region", { name: "Estadísticas del partido", exact: true });
}

test("HU30-F01 ordena por vídeo, conserva simultáneos y muestra pases solo en registro", async ({ page }) => {
  const region = await open(page);
  await expect(region.locator(".cronologia-partido-grupo")).toHaveCount(3);
  const rows = region.locator(".cronologia-partido-registro-fila");
  await expect(rows).toHaveCount(4);
  await expect(rows.nth(0)).toContainText("Vídeo 00:01.000");
  await expect(rows.nth(1)).toContainText("Vídeo 00:01.000");
  await expect(rows.nth(2)).toContainText("Pase");
  await expect(rows.nth(2)).toContainText("Vídeo 00:02.500");
  await expect(region.locator('.cronologia-partido-grupo[data-tiempo-video-inicio-ms="1000"]')).toHaveCount(2);
  const simultaneousTimes = await rows.evaluateAll((items) => items.slice(0, 2).map((item) => item.querySelector(".cronologia-partido-registro-tiempos time")?.getAttribute("datetime")));
  expect(simultaneousTimes[0]).toBe(simultaneousTimes[1]);
  await expect(rows.nth(0).locator(".cronologia-partido-registro-tiempos")).toContainText("Partido 01:02.000");
});

test("HU30-F02 expone composición de agrupación e intervalo sin perder filas individuales", async ({ page }) => {
  const grouped = complete({ cronologia: { estado: "disponible", eventos: [shot("g1", "local", "gol", 1000), shot("m1", "local", "no_gol", 1050), shot("u1", "local", "desconocido", 1100), shot("far", "visitante", "no_gol", 60000)] }, estadisticas: { local: { lanzamientos: 3, golesDetectados: 1, pases: 0 }, visitante: { lanzamientos: 1, golesDetectados: 0, pases: 0 } } });
  const region = await open(page, { response: grouped });
  const marker = region.locator(".cronologia-partido-grupo-local");
  await expect(marker).toHaveCount(1);
  await expect(marker).toHaveAttribute("aria-label", /3 lanzamientos agrupados; 1 goles, 1 sin gol y 1 resultados desconocidos/);
  await expect(marker).toHaveAttribute("title", /intervalo de 00:01\.000 a 00:01\.100/);
  await expect(region.locator(".cronologia-partido-registro-fila")).toHaveCount(4);
});

test("HU30-F03 distingue schemas anteriores, sin análisis, eventos vacíos y referencias desconocidas", async ({ page }) => {
  const noResults = await open(page, { response: { partidoId: id, equipoLocal: local, equipoVisitante: visitante, estado: "sin_resultados", estadisticas: null, cronologia: { estado: "sin_resultados", eventos: null } } });
  await expect(noResults.locator(".cronologia-partido-vacio")).toContainText("No hay resultados de análisis");
  const schema1 = await open(page, { response: { ...complete(), schemaVersion: 1, cronologia: { estado: "sin_eventos_individuales", eventos: null } } });
  await expect(schema1.locator(".cronologia-partido-vacio")).toContainText("no contiene eventos individuales");
  const empty = await open(page, { response: { ...complete(), schemaVersion: 2, estadisticas: { local: { lanzamientos: 0, golesDetectados: 0, pases: 0 }, visitante: { lanzamientos: 0, golesDetectados: 0, pases: 0 } }, cronologia: { estado: "sin_eventos", eventos: [] } } });
  await expect(empty.locator(".cronologia-partido-vacio")).toContainText("no registra eventos");
  const unknown = await open(page, { response: { ...complete(), schemaVersion: 2, cronologia: { estado: "sin_referencias_temporales", eventos: [shot("legacy", "local", "desconocido", null)] }, estadisticas: { local: { lanzamientos: 1, golesDetectados: 0, pases: 0 }, visitante: { lanzamientos: 0, golesDetectados: 0, pases: 0 } } } });
  await expect(unknown.locator(".cronologia-partido-vacio")).toContainText("No hay lanzamientos con referencia de vídeo conocida");
  await expect(unknown.locator(".cronologia-partido-registro-fila")).toHaveCount(1);
  await expect(unknown.locator(".cronologia-partido-grupo")).toHaveCount(0);

  const legacyResponse = {
    partidoId: id,
    equipoLocal: local,
    equipoVisitante: visitante,
    estado: "completo",
    revision: 9,
    estadisticas: {
      local: { lanzamientos: 1, golesDetectados: 1, pases: 0 },
      visitante: { lanzamientos: 1, golesDetectados: 0, pases: 0 },
    },
    localizaciones: {
      estado: "completo",
      lanzamientos: [
        { id: "z-shot", equipo: "local", periodo: "primera_parte", resultado: "gol", estadoPosicion: "conocida", posicion: { xMetros: 0, yMetros: 0 } },
        { id: "a-shot", equipo: "visitante", periodo: "segunda_parte", resultado: "no_gol", estadoPosicion: "conocida", posicion: { xMetros: 40, yMetros: 20 } },
      ],
    },
  };
  const legacyPath = `${prefix}/analisis-visualizacion`;
  const chronologyResponsePromise = page.waitForResponse((response) => new URL(response.url()).pathname === `${prefix}/cronologia`);
  const legacyResponsePromise = page.waitForResponse((response) => new URL(response.url()).pathname === legacyPath);
  const legacy = await open(page, { legacyResponse });
  expect((await chronologyResponsePromise).status()).toBe(404);
  expect((await legacyResponsePromise).status()).toBe(200);
  await expect(legacy.locator(".estadisticas-partido-revision")).toHaveText("Revisión del análisis · versión 9");
  await expect(legacy.locator(".mapa-lanzamientos-punto")).toHaveCount(2);
  const mapLabels = await legacy.locator(".mapa-lanzamientos-punto").evaluateAll((points) => points.map((point) => point.getAttribute("aria-label")));
  expect(mapLabels.some((label) => label.includes("0 metros de gol A y 0 metros de banda A"))).toBe(true);
  expect(mapLabels.some((label) => label.includes("40 metros de gol A y 20 metros de banda A"))).toBe(true);
  await expect(legacy.locator(".cronologia-partido-registro-fila")).toHaveCount(2);
  const legacyRows = legacy.locator(".cronologia-partido-registro-fila");
  await expect(legacyRows.nth(0)).toContainText("Visitante");
  await expect(legacyRows.nth(0)).toContainText("Sin gol");
  await expect(legacyRows.nth(1)).toContainText("Local");
  await expect(legacyRows.nth(1)).toContainText("Gol");
  await expect(legacyRows).toContainText(["Vídeo no disponible", "Vídeo no disponible"]);
  await expect(legacy.locator(".cronologia-partido-grupo")).toHaveCount(0);
});

test("HU30-F04 anuncia carga/error y permite reintento exitoso", async ({ page }) => {
  const scenario = { failFirst: true, delay: 500 };
  const region = await open(page, scenario);
  await expect(region.getByRole("status").filter({ hasText: "Cargando cronología" })).toBeVisible();
  await expect(region.getByRole("status").filter({ hasText: "No se pudo cargar la cronología" })).toBeVisible();
  scenario.failFirst = false;
  await page.getByRole("button", { name: "Reintentar", exact: true }).click();
  await expect(region.locator(".cronologia-partido-registro-fila")).toHaveCount(4);
});

test("HU30-F05 mantiene teclado, roles y scroll interno a 390 y 320 px", async ({ page }) => {
  const region = await open(page);
  const axis = region.getByRole("region", { name: "Eje temporal compartido por los dos equipos", exact: true });
  await axis.focus();
  await expect(axis).toBeFocused();
  await expect(axis.locator(".cronologia-partido-equipo")).toHaveCount(2);
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    const dimensions = await page.evaluate(() => ({ viewport: document.documentElement.clientWidth, html: document.documentElement.scrollWidth, body: document.body.scrollWidth, axisClient: document.querySelector(".cronologia-partido-scroll").clientWidth, axisScroll: document.querySelector(".cronologia-partido-scroll").scrollWidth }));
    expect(dimensions.html - dimensions.viewport).toBeLessThanOrEqual(1);
    expect(dimensions.body - dimensions.viewport).toBeLessThanOrEqual(1);
    expect(dimensions.axisScroll).toBeGreaterThan(dimensions.axisClient);
  }
});

test("HU30-F06 conserva los 100 lanzamientos, 54 goles y 420 pases de fixture sintética", async ({ page }) => {
  const dense = [];
  const durationMs = 60 * 60 * 1000;
  const matchClock = (videoMs) => videoMs < 30 * 60 * 1000 ? videoMs : videoMs - 30 * 60 * 1000;
  for (let index = 0; index < 100; index += 1) {
    const baseTime = 30_000 + Math.round(index * (durationMs - 60_000) / 99);
    const videoMs = index > 0 && index % 20 === 1
      ? 30_000 + Math.round((index - 1) * (durationMs - 60_000) / 99)
      : index % 20 === 2
        ? 30_000 + Math.round((index - 2) * (durationMs - 60_000) / 99)
        : baseTime;
    const equipo = index % 2 === 0 ? "local" : "visitante";
    const teamIndex = Math.floor(index / 2);
    const isGoal = Math.floor((teamIndex + 1) * 27 / 50) > Math.floor(teamIndex * 27 / 50);
    dense.push({
      ...shot(`shot-${String(index + 1).padStart(3, "0")}`, equipo, isGoal ? "gol" : "no_gol", videoMs, matchClock(videoMs), videoMs < 30 * 60 * 1000 ? "primera_parte" : "segunda_parte"),
    });
  }
  for (let index = 0; index < 420; index += 1) {
    const videoMs = 15_000 + Math.round(index * (durationMs - 30_000) / 419);
    dense.push({
      ...pass(`pass-${String(index + 1).padStart(3, "0")}`, index % 2 === 0 ? "local" : "visitante", videoMs, matchClock(videoMs)),
      periodo: videoMs < 30 * 60 * 1000 ? "primera_parte" : "segunda_parte",
    });
  }
  dense.sort((a, b) => a.tiempoVideoMs - b.tiempoVideoMs || a.id.localeCompare(b.id));
  const denseStats = { local: { lanzamientos: 50, golesDetectados: 27, pases: 210 }, visitante: { lanzamientos: 50, golesDetectados: 27, pases: 210 } };
  expect(new Set(dense.map((event) => event.id)).size, "IDs individuales de la fixture deben ser únicos").toBe(520);
  expect(dense.filter((event) => event.tipo === "lanzamiento")).toHaveLength(100);
  expect(dense.filter((event) => event.tipo === "pase")).toHaveLength(420);
  for (const equipo of ["local", "visitante"]) {
    const launches = dense.filter((event) => event.tipo === "lanzamiento" && event.equipo === equipo);
    const passes = dense.filter((event) => event.tipo === "pase" && event.equipo === equipo);
    expect(launches).toHaveLength(denseStats[equipo].lanzamientos);
    expect(launches.filter((event) => event.resultado === "gol")).toHaveLength(denseStats[equipo].golesDetectados);
    expect(passes).toHaveLength(denseStats[equipo].pases);
  }
  expect(dense.every((event, index) => index === 0
    || dense[index - 1].tiempoVideoMs < event.tiempoVideoMs
    || (dense[index - 1].tiempoVideoMs === event.tiempoVideoMs && dense[index - 1].id.localeCompare(event.id) <= 0))).toBe(true);
  const chronologyResponsePromise = page.waitForResponse((response) => new URL(response.url()).pathname === `${prefix}/cronologia`);
  const region = await open(page, { response: complete({ revision: 30, estadisticas: denseStats, cronologia: { estado: "disponible", eventos: dense } }) });
  const chronologyResponse = await chronologyResponsePromise;
  expect(chronologyResponse.status(), "GET /cronologia debe responder con el contrato completo").toBe(200);
  await expect(region.locator(".cronologia-partido-registro-fila")).toHaveCount(520);
  await expect(region.locator(".cronologia-partido-grupo")).not.toHaveCount(0);
  await expect(region.getByText("520 eventos", { exact: true })).toBeVisible();
});

test("HU30-F07 el ref mide la pista visible y actualiza geometría/grupos tras resize", async ({ page }) => {
  const region = await open(page);
  const axis = region.locator(".cronologia-partido-pista-compartida");
  await expect.poll(() => axis.getAttribute("data-ancho-pista").then(Number)).toBeGreaterThan(0);
  const measured = await axis.evaluate((element) => ({ width: element.clientWidth, declared: Number(element.dataset.anchoPista), markers: [...element.querySelectorAll(".cronologia-partido-grupo")].map((marker) => ({ visible: marker.getBoundingClientRect().width > 0 && getComputedStyle(marker).visibility === "visible", center: marker.getBoundingClientRect().left + marker.getBoundingClientRect().width / 2 })) }));
  expect(measured.declared).toBe(measured.width);
  expect(measured.markers.length).toBe(3);
  expect(measured.markers.every((marker) => marker.visible)).toBe(true);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(() => axis.getAttribute("data-ancho-pista").then(Number)).toBeGreaterThan(0);
  await expect(region.locator(".cronologia-partido-registro-fila")).toHaveCount(4);
});
