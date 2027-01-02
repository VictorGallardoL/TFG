import { expect, test } from "@playwright/test";
import { aislarNavegacion, iniciarFrontendAislado } from "./fixture-registro.mjs";
import { fileURLToPath } from "node:url";

const idA = "000000000000000000000027";
const idB = "000000000000000000000028";
const idC = "000000000000000000000029";
const idLargo = "000000000000000000000030";
const rutaPartidos = "/api/v1/partidos";
const rutaSesion = "/api/v1/auth/sesion";
const fixtureDisponible = {
  local: { lanzamientos: 18, golesDetectados: 12, pases: 143 },
  visitante: { lanzamientos: 15, golesDetectados: 10, pases: 129 },
};
const fixtureCeros = {
  local: { lanzamientos: 0, golesDetectados: 0, pases: 0 },
  visitante: { lanzamientos: 0, golesDetectados: 0, pases: 0 },
};
const fixtureVisitanteSuperior = {
  local: { lanzamientos: 9, golesDetectados: 6, pases: 81 },
  visitante: { lanzamientos: 11, golesDetectados: 8, pases: 92 },
};
const metricas = [
  ["Lanzamientos", "lanzamientos"],
  ["Goles detectados", "golesDetectados"],
  ["Pases", "pases"],
];
const partidoA = {
  id: idA,
  equipoLocal: "BM Ciudad Real",
  equipoVisitante: "Club Balonmano Norte",
  fecha: "2026-04-04",
  ubicacion: "Pabellón de pruebas",
  marcador: { local: 27, visitante: 24 },
};
const partidoB = {
  id: idB,
  equipoLocal: "Equipo B local",
  equipoVisitante: "Equipo B visitante",
  fecha: "2026-04-04",
  marcador: { local: 0, visitante: 0 },
};
const partidoC = {
  id: idC,
  equipoLocal: "Equipo C local",
  equipoVisitante: "Equipo C visitante",
  fecha: "2026-04-04",
  marcador: { local: 1, visitante: 2 },
};
const nombreLargoLocal = "Club Deportivo de Balonmano Ciudad Universitaria Norte y Sierra Alta";
const nombreLargoVisitante = "Asociación Deportiva Balonmano de la Costa y del Valle Central";
const partidoLargo = {
  id: idLargo,
  equipoLocal: nombreLargoLocal,
  equipoVisitante: nombreLargoVisitante,
  fecha: "2026-04-04",
  marcador: { local: 18, visitante: 17 },
};
const partidos = new Map([[idA, partidoA], [idB, partidoB], [idC, partidoC], [idLargo, partidoLargo]]);
const analisis = new Map([[idA, fixtureDisponible], [idB, fixtureCeros], [idC, fixtureVisitanteSuperior], [idLargo, fixtureDisponible]]);
const mp4Fixture = fileURLToPath(new URL("./fixtures/hu26-sintetico.mp4", import.meta.url));

let frontend;
const estados = new WeakMap();

function alignmentContainers(page) {
  return page.locator(".detalle-partido-encabezado.detalle-partido-contenedor, .detalle-partido-tarjeta.detalle-partido-contenedor");
}

function deferred() {
  let resolve;
  const promise = new Promise((resolver) => { resolve = resolver; });
  return { promise, resolve };
}

function reply(route, status, body) {
  return route.fulfill({
    status,
    contentType: "application/json",
    headers: { "Cache-Control": "no-store" },
    body: JSON.stringify(body),
  });
}

function responseEstadisticas(partido, estadisticas, revision = 1) {
  if (estadisticas === null) {
    return {
      partidoId: partido.id,
      equipoLocal: partido.equipoLocal,
      equipoVisitante: partido.equipoVisitante,
      estado: "sin_resultados",
      estadisticas: null,
      localizaciones: { estado: "sin_resultados", lanzamientos: null },
    };
  }
  const lanzamientos = ["local", "visitante"].flatMap((equipo) => Array.from(
    { length: estadisticas[equipo].lanzamientos },
    (_, indice) => ({
      id: `${equipo}-${indice + 1}`,
      equipo,
      periodo: "primera_parte",
      resultado: indice < estadisticas[equipo].golesDetectados ? "gol" : "no_gol",
      estadoPosicion: "conocida",
      posicion: { xMetros: 4 + ((indice * 7) % 32), yMetros: 2 + ((indice * 3) % 16) },
    }),
  ));
  return {
    partidoId: partido.id,
    equipoLocal: partido.equipoLocal,
    equipoVisitante: partido.equipoVisitante,
    estado: "completo",
    revision,
    estadisticas,
    localizaciones: { estado: lanzamientos.length ? "completo" : "sin_lanzamientos", lanzamientos },
  };
}

async function routeApi(page, state) {
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === rutaSesion && request.method() === "GET") {
      return state.sessionHandler
        ? state.sessionHandler(route)
        : reply(route, 200, { usuario: { id: "cuenta-hu27-sintetica", rol: "USER" } });
    }
    if (path === rutaPartidos && request.method() === "GET") return reply(route, 200, { partidos: [partidoA] });
    const chronologyMatch = new RegExp(`^${rutaPartidos}/([a-f\\d]{24})/cronologia$`).exec(path);
    if (chronologyMatch && request.method() === "GET") {
      return reply(route, 404, { mensaje: "La ruta de cronología no está disponible en esta fixture HU-27." });
    }
    const statisticsMatch = new RegExp(`^${rutaPartidos}/([a-f\\d]{24})/analisis-visualizacion$`).exec(path);
    if (statisticsMatch && request.method() === "GET") {
      const id = statisticsMatch[1];
      if (state.statisticsHandler) return state.statisticsHandler(route, id);
      const partido = partidos.get(id);
      const stats = analisis.get(id) ?? null;
      if (!partido) return reply(route, 404, { mensaje: "No se encontró el partido solicitado." });
      const revision = id === idA ? 2 : 1;
      return reply(route, 200, responseEstadisticas(partido, stats, revision));
    }
    const detailMatch = new RegExp(`^${rutaPartidos}/([a-f\\d]{24})$`).exec(path);
    if (detailMatch && request.method() === "GET") {
      if (state.detailHandler) return state.detailHandler(route, detailMatch[1]);
      const partido = partidos.get(detailMatch[1]);
      if (!partido) return reply(route, 404, { mensaje: "No se encontró el partido solicitado." });
      return reply(route, 200, partido);
    }
    if (path === "/api/v1/auth/logout" && request.method() === "POST") return route.fulfill({ status: 204, body: "" });
    return route.fallback();
  });
}

async function goDetail(page, id = idA) {
  await page.goto(`${frontend.url}/app/partidos/${id}`);
  await expect(page.getByRole("heading", { name: "Detalle del partido", exact: true })).toBeVisible();
}

async function assertComparison(page, party, fixture, revision = 1) {
  await expect(page.locator(".estadisticas-partido-revision")).toHaveText(`Revisión del análisis · versión ${revision}`);
  const headings = page.locator(".estadisticas-partido-equipos [role='columnheader']");
  await expect(headings).toHaveCount(2);
  await expect(headings.nth(0)).toHaveText(party.equipoLocal);
  await expect(headings.nth(1)).toHaveText(party.equipoVisitante);
  const rows = page.locator(".estadisticas-partido-fila");
  await expect(rows).toHaveCount(metricas.length);
  const todasLasFilas = page.locator(".estadisticas-partido-fila, .estadisticas-partido-fila-eficacia");
  await expect(todasLasFilas).toHaveCount(metricas.length + 1);
  for (let index = 0; index < metricas.length; index += 1) {
    const [label, field] = metricas[index];
    const row = rows.nth(index);
    await expect(row.locator(".estadisticas-partido-etiqueta")).toHaveText(label);
    const expected = [fixture.local[field], fixture.visitante[field]].map(String);
    await expect(row.locator(".estadisticas-partido-valor-local")).toHaveText(expected[0]);
    await expect(row.locator(".estadisticas-partido-valor-visitante")).toHaveText(expected[1]);

    const segments = row.locator(".estadisticas-partido-barra");
    await expect(segments).toHaveCount(2);
    await expect(segments.nth(0)).toHaveClass(/estadisticas-partido-barra-local/);
    await expect(segments.nth(1)).toHaveClass(/estadisticas-partido-barra-visitante/);
    const actualWidths = await segments.evaluateAll((elements) => elements.map((element) => Number.parseFloat(element.style.width)));
    const sum = fixture.local[field] + fixture.visitante[field];
    const expectedWidths = sum === 0
      ? [0, 0]
      : [(fixture.local[field] / sum) * 100, (fixture.visitante[field] / sum) * 100];
    expect(actualWidths[0]).toBeCloseTo(expectedWidths[0], 2);
    expect(actualWidths[1]).toBeCloseTo(expectedWidths[1], 2);
  }

  const filaEficacia = page.locator(".estadisticas-partido-fila-eficacia");
  await expect(filaEficacia.locator(".estadisticas-partido-etiqueta")).toHaveText("Eficacia de lanzamiento");
  const eficacias = [fixture.local, fixture.visitante].map((equipo, indice) => {
    if (equipo.lanzamientos === 0) {
      return { texto: "—", accesible: "Sin lanzamientos", porcentaje: 0 };
    }
    const porcentaje = (equipo.golesDetectados / equipo.lanzamientos) * 100;
    const numero = new Intl.NumberFormat("es-ES", { maximumFractionDigits: 1 }).format(porcentaje);
    return {
      texto: `${numero}\u00a0%`,
      accesible: `Eficacia ${indice === 0 ? "local" : "visitante"}: ${numero}\u00a0%`,
      porcentaje,
    };
  });
  const celdasEficacia = [
    filaEficacia.locator(".estadisticas-partido-valor-local"),
    filaEficacia.locator(".estadisticas-partido-valor-visitante"),
  ];
  for (let indice = 0; indice < celdasEficacia.length; indice += 1) {
    await expect(celdasEficacia[indice]).toHaveText(eficacias[indice].texto);
    await expect(celdasEficacia[indice]).toHaveAttribute("aria-label", eficacias[indice].accesible);
  }
  const barrasEficacia = page.locator(".estadisticas-partido-eficacia-barras .estadisticas-partido-eficacia-pista");
  await expect(barrasEficacia).toHaveCount(2);
  const medidasEficacia = await barrasEficacia.evaluateAll((elements) => elements.map((element) => {
    const track = element.getBoundingClientRect();
    const fill = element.firstElementChild.getBoundingClientRect();
    return { top: track.top, width: track.width, height: track.height, radius: getComputedStyle(element).borderRadius, fillWidth: fill.width };
  }));
  const cajaFilaEficacia = await filaEficacia.boundingBox();
  expect(Math.abs(medidasEficacia[0].width - medidasEficacia[1].width)).toBeLessThanOrEqual(1);
  expect(medidasEficacia[0].top).toBeGreaterThanOrEqual(cajaFilaEficacia.y + cajaFilaEficacia.height - 1);
  expect(medidasEficacia[0].height).toBe(9);
  expect(medidasEficacia[0].radius).toBe("999px");
  for (let indice = 0; indice < medidasEficacia.length; indice += 1) {
    expect(medidasEficacia[indice].fillWidth / medidasEficacia[indice].width)
      .toBeCloseTo(eficacias[indice].porcentaje / 100, 2);
  }
}

async function assertNoHorizontalOverflow(page) {
  const dimensions = await page.evaluate(() => ({
    viewport: document.documentElement.clientWidth,
    document: document.documentElement.scrollWidth,
    body: document.body.scrollWidth,
  }));
  expect(dimensions.document, JSON.stringify(dimensions)).toBeLessThanOrEqual(dimensions.viewport);
  expect(dimensions.body, JSON.stringify(dimensions)).toBeLessThanOrEqual(dimensions.viewport);
}

test.use({
  locale: "es-ES",
  timezoneId: "Europe/Madrid",
  viewport: { width: 1920, height: 1080 },
  reducedMotion: "reduce",
  serviceWorkers: "block",
});

test.beforeAll(async () => { frontend = await iniciarFrontendAislado(); });
test.afterAll(async () => { await frontend?.cerrar(); });
test.beforeEach(async ({ page }) => {
  const state = { statisticsHandler: null, detailHandler: null, sessionHandler: null };
  estados.set(page, state);
  await aislarNavegacion(page, frontend.url);
  await routeApi(page, state);
});

test("HU27-E01 comparativa disponible alinea tarjetas, marcador y filas local/visitante", async ({ page }) => {
  await goDetail(page);
  await expect(page.locator(".detalle-partido-contenedor")).toHaveCount(5);
  await expect(page.locator(".detalle-partido-tarjeta")).toHaveCount(3);
  await expect(page.locator(".detalle-partido-marcador-etiqueta")).toHaveText("Marcador registrado");
  await expect(page.locator(".detalle-partido-marcador")).toHaveAttribute("aria-label", "Marcador registrado: 27 a 24");
  await assertComparison(page, partidoA, fixtureDisponible, 2);
  await expect(page.locator(".detalle-partido-volver.detalle-partido-contenedor")).toHaveCount(1);
  const aligned = alignmentContainers(page);
  await expect(aligned).toHaveCount(4);
  const containers = await aligned.evaluateAll((elements) => elements.map((element) => {
    const rect = element.getBoundingClientRect();
    return { left: rect.left, width: rect.width };
  }));
  for (const rect of containers.slice(1)) {
    expect(Math.abs(rect.left - containers[0].left)).toBeLessThanOrEqual(1);
    expect(Math.abs(rect.width - containers[0].width)).toBeLessThanOrEqual(1);
  }
});

test("HU27-E02 partido sin resultados no muestra filas ni revisión de análisis", async ({ page }) => {
  const partidoVacio = { ...partidoB, id: idB, equipoLocal: "Sin análisis local", equipoVisitante: "Sin análisis visitante" };
  estados.get(page).detailHandler = (route) => reply(route, 200, partidoVacio);
  estados.get(page).statisticsHandler = (route) => reply(route, 200, responseEstadisticas(partidoVacio, null));
  await goDetail(page, idB);
  await expect(page.getByText("No hay resultados de análisis disponibles para este partido.", { exact: true })).toBeVisible();
  await expect(page.locator(".estadisticas-partido-fila")).toHaveCount(0);
  await expect(page.locator(".estadisticas-partido-fila-eficacia, .estadisticas-partido-eficacia-barras")).toHaveCount(0);
  await expect(page.locator(".estadisticas-partido-revision, .estadisticas-partido-insignia")).toHaveCount(0);
  await expect(page.locator(".detalle-partido-marcador")).toHaveAttribute("aria-label", "Marcador registrado: 0 a 0");
});

test("HU27-E03 valores cero permanecen visibles y sus barras están vacías", async ({ page }) => {
  await goDetail(page, idB);
  const zeroParty = { ...partidoB, id: idB };
  await assertComparison(page, zeroParty, fixtureCeros, 1);
  await expect(page.locator(".estadisticas-partido-fila .estadisticas-partido-valor")).toHaveText(["0", "0", "0", "0", "0", "0"]);
});

test("HU27-E04 seis anchos conservan la comparativa con nombres largos y botones móviles", async ({ page }) => {
  await goDetail(page, idLargo);
  for (const width of [1920, 1440, 1280, 1024, 390, 320]) {
    await page.setViewportSize({ width, height: width <= 560 ? 844 : 900 });
    await assertComparison(page, partidoLargo, fixtureDisponible, 1);
    await assertNoHorizontalOverflow(page);
    await expect(page.locator(".detalle-partido-volver.detalle-partido-contenedor")).toHaveCount(1);
    const aligned = alignmentContainers(page);
    await expect(aligned).toHaveCount(4);
    const containers = await aligned.evaluateAll((elements) => elements.map((element) => {
      const rect = element.getBoundingClientRect();
      return { left: rect.left, width: rect.width };
    }));
    for (const rect of containers.slice(1)) {
      expect(Math.abs(rect.left - containers[0].left)).toBeLessThanOrEqual(1);
      expect(Math.abs(rect.width - containers[0].width)).toBeLessThanOrEqual(1);
    }
    if (width <= 560) {
      const buttons = await page.locator(".detalle-partido-acciones .partidos-boton").evaluateAll((elements) => elements.map((element) => {
        const rect = element.getBoundingClientRect();
        return { left: rect.left, width: rect.width, top: rect.top };
      }));
      expect(buttons).toHaveLength(2);
      expect(Math.abs(buttons[0].left - buttons[1].left)).toBeLessThanOrEqual(1);
      expect(Math.abs(buttons[0].width - buttons[1].width)).toBeLessThanOrEqual(1);
      expect(buttons[1].top).toBeGreaterThan(buttons[0].top);
    }
  }
});

test("HU27-E05 carga, error y reintento de estadísticas descartan una respuesta de otro partido", async ({ page }) => {
  const firstStarted = deferred();
  const finishFirst = deferred();
  const staleStarted = deferred();
  const finishStale = deferred();
  let initialFailures = true;
  const state = estados.get(page);
  state.statisticsHandler = (route, id) => {
    if (id === idA && initialFailures) {
      firstStarted.resolve();
      return finishFirst.promise.then(() => reply(route, 500, { mensaje: "fallo sintético" }));
    }
    if (id === idB) {
      staleStarted.resolve();
      return finishStale.promise.then(() => reply(route, 200, responseEstadisticas(partidoB, fixtureCeros, 1))).catch(() => {});
    }
    const party = partidos.get(id);
    const stats = id === idC ? fixtureVisitanteSuperior : fixtureDisponible;
    return reply(route, 200, responseEstadisticas(party, stats, 3));
  };
  await goDetail(page);
  await expect(page.locator(".estadisticas-partido-carga")).toBeVisible();
  await firstStarted.promise;
  finishFirst.resolve();
  await expect(page.locator(".estadisticas-partido-error[role='alert']")).toContainText("No se pudieron obtener estadísticas válidas para este partido.");
  initialFailures = false;
  await page.locator(".estadisticas-partido-error").getByRole("button", { name: "Reintentar", exact: true }).click();
  await assertComparison(page, partidoA, fixtureDisponible, 3);

  await page.evaluate((id) => {
    history.pushState({}, "", `/app/partidos/${id}`);
    dispatchEvent(new PopStateEvent("popstate"));
  }, idB);
  await staleStarted.promise;
  await expect(page.getByRole("heading", { name: partidoB.equipoLocal, exact: true })).toBeVisible();
  await page.evaluate((id) => {
    history.pushState({}, "", `/app/partidos/${id}`);
    dispatchEvent(new PopStateEvent("popstate"));
  }, idC);
  await expect(page.getByRole("heading", { name: partidoC.equipoLocal, exact: true })).toBeVisible();
  await assertComparison(page, partidoC, fixtureVisitanteSuperior, 3);
  finishStale.resolve();
  await expect(page.locator(".estadisticas-partido-revision")).toHaveText("Revisión del análisis · versión 3");
  await assertComparison(page, partidoC, fixtureVisitanteSuperior, 3);
});

test("HU27-E06 tarjeta de vídeo conserva validación, metadatos y reproducción real", async ({ page }) => {
  await goDetail(page);
  const input = page.locator("input#video-partido-archivo[type='file']");
  await expect(input).toHaveCount(1);
  await input.setInputFiles(mp4Fixture);
  await expect(page.locator(".video-partido-metadatos")).toBeVisible({ timeout: 20_000 });
  const player = page.locator("video.video-partido-reproductor");
  await expect(player).toHaveCount(1);
  await expect(player).toHaveAttribute("controls", "");
  const media = await player.evaluate(async (element) => {
    element.muted = true;
    await element.play();
    const value = {
      duration: element.duration,
      width: element.videoWidth,
      height: element.videoHeight,
      playing: !element.paused,
    };
    element.pause();
    return value;
  });
  expect(media.duration).toBeGreaterThan(0);
  expect(media.width).toBeGreaterThan(0);
  expect(media.height).toBeGreaterThan(0);
  expect(media.playing).toBe(true);
  await expect(page.locator(".detalle-partido-video-card .video-partido-metadatos")).toBeVisible();
  await assertComparison(page, partidoA, fixtureDisponible, 2);
});

test("HU27-E07 sidebar cubre la ventana durante scroll, mantiene el enlace inferior y el menú móvil", async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 720 });
  await goDetail(page, idLargo);
  await expect(page.locator(".detalle-partido-tarjeta")).toHaveCount(3);
  await expect(page.locator(".estadisticas-partido-comparativa")).toBeVisible();
  const initialScroll = await page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight);
  expect(initialScroll).toBeGreaterThan(300);
  const sidebar = page.locator(".panel-sidebar");
  await expect(sidebar).toBeVisible();
  await page.evaluate(() => window.scrollTo(0, 300));
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
  const state = await sidebar.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const main = document.querySelector(".panel-main").getBoundingClientRect();
    return {
      position: getComputedStyle(element).position,
      background: getComputedStyle(element).backgroundColor,
      top: rect.top,
      bottom: rect.bottom,
      height: rect.height,
      right: rect.right,
      mainLeft: main.left,
      viewportHeight: window.innerHeight,
    };
  });
  expect(state.position).toBe("sticky");
  expect(Math.abs(state.top)).toBeLessThanOrEqual(1);
  expect(Math.abs(state.height - state.viewportHeight)).toBeLessThanOrEqual(1);
  expect(Math.abs(state.bottom - state.viewportHeight)).toBeLessThanOrEqual(1);
  expect(state.background).not.toBe("rgb(255, 255, 255)");
  expect(state.right).toBeLessThanOrEqual(state.mainLeft + 1);
  const home = page.getByRole("link", { name: "Página de inicio", exact: true });
  await expect(home).toHaveCount(1);
  const homeBox = await home.boundingBox();
  expect(homeBox).not.toBeNull();
  expect(Math.abs(state.bottom - homeBox.y - homeBox.height - 24)).toBeLessThanOrEqual(2);

  await page.setViewportSize({ width: 390, height: 844 });
  const mobileSidebar = page.locator(".panel-sidebar");
  await expect(mobileSidebar).toBeHidden();
  await page.getByRole("button", { name: "Abrir navegación", exact: true }).click();
  await expect(page.locator(".panel-sidebar.abierto")).toBeVisible();
  await page.getByRole("button", { name: "Cerrar menú", exact: true }).click();
  await expect(page.locator(".panel-sidebar.abierto")).toBeHidden();
});
