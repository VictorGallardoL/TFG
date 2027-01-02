import { expect, test } from "@playwright/test";
import { fileURLToPath } from "node:url";
import { createServer } from "../node_modules/vite/dist/node/index.js";

const rutaPartidos = "/api/v1/partidos";
const idRedondeo = "000000000000000000000281";
const idIgual = "000000000000000000000282";
const idExtremos = "000000000000000000000283";
const idSinLanzamientos = "000000000000000000000284";
const idIncoherente = "000000000000000000000285";
const idMarcadorA = "000000000000000000000286";
const idMarcadorB = "000000000000000000000287";
const idResponsive = "000000000000000000000288";
const nombreLocal = "Club Deportivo de Balonmano Ciudad Universitaria Norte y Sierra Alta";
const nombreVisitante = "Asociación Deportiva Balonmano de la Costa y del Valle Central";
const fixtures = new Map([
  [idRedondeo, { estadisticas: { local: { lanzamientos: 3, golesDetectados: 2, pases: 143 }, visitante: { lanzamientos: 20, golesDetectados: 11, pases: 129 } } }],
  [idIgual, { estadisticas: { local: { lanzamientos: 18, golesDetectados: 12, pases: 90 }, visitante: { lanzamientos: 12, golesDetectados: 8, pases: 80 } } }],
  [idExtremos, { estadisticas: { local: { lanzamientos: 9, golesDetectados: 0, pases: 50 }, visitante: { lanzamientos: 4, golesDetectados: 4, pases: 40 } } }],
  [idSinLanzamientos, { estadisticas: { local: { lanzamientos: 0, golesDetectados: 0, pases: 0 }, visitante: { lanzamientos: 10, golesDetectados: 6, pases: 90 } } }],
  [idIncoherente, { estadisticas: { local: { lanzamientos: 4, golesDetectados: 5, pases: 50 }, visitante: { lanzamientos: 10, golesDetectados: 6, pases: 90 } } }],
  [idMarcadorA, { marcador: { local: 31, visitante: 2 }, estadisticas: { local: { lanzamientos: 4, golesDetectados: 3, pases: 60 }, visitante: { lanzamientos: 5, golesDetectados: 2, pases: 55 } } }],
  [idMarcadorB, { marcador: { local: 0, visitante: 40 }, estadisticas: { local: { lanzamientos: 4, golesDetectados: 3, pases: 60 }, visitante: { lanzamientos: 5, golesDetectados: 2, pases: 55 } } }],
  [idResponsive, { equipoLocal: nombreLocal, equipoVisitante: nombreVisitante, estadisticas: { local: { lanzamientos: 10, golesDetectados: 6, pases: 100 }, visitante: { lanzamientos: 8, golesDetectados: 4, pases: 90 } } }],
]);

let vite;
let baseUrl;
const llamadasApi = new WeakMap();

function responder(route, status, body) {
  return route.fulfill({
    status,
    contentType: "application/json",
    headers: { "Cache-Control": "no-store" },
    body: JSON.stringify(body),
  });
}

function partido(id) {
  const fixture = fixtures.get(id);
  return {
    id,
    equipoLocal: fixture?.equipoLocal ?? "BM Ciudad Real",
    equipoVisitante: fixture?.equipoVisitante ?? "Club Balonmano Norte",
    fecha: "2026-04-04",
    ubicacion: "Pabellón ficticio de pruebas",
    marcador: fixture?.marcador ?? { local: 27, visitante: 24 },
  };
}

async function prepararRutas(page) {
  llamadasApi.set(page, { cronologia: 0, analisis: [] });
  await page.route("**/*", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== baseUrl) return route.abort("blockedbyclient");
    if (url.pathname === "/api/v1/auth/sesion" && request.method() === "GET") {
      return responder(route, 200, { usuario: { id: "cuenta-hu28-sintetica", rol: "USER" } });
    }
    const cronologia = new RegExp(`^${rutaPartidos}/([a-f\\d]{24})/cronologia$`, "i").exec(url.pathname);
    if (cronologia && request.method() === "GET") {
      llamadasApi.get(page).cronologia += 1;
      return responder(route, 404, { mensaje: "La ruta de cronología se deriva al contrato legacy de HU-28." });
    }
    const detalle = new RegExp(`^${rutaPartidos}/([a-f\\d]{24})$`, "i").exec(url.pathname);
    if (detalle && request.method() === "GET") return responder(route, 200, partido(detalle[1]));
    const resumen = new RegExp(`^${rutaPartidos}/([a-f\\d]{24})/analisis-visualizacion$`, "i").exec(url.pathname);
    if (resumen && request.method() === "GET") {
      const id = resumen[1];
      const fixture = fixtures.get(id);
      if (!fixture) return responder(route, 404, { mensaje: "Partido ficticio no disponible." });
      llamadasApi.get(page).analisis.push({ id, status: 200 });
      const lanzamientos = ["local", "visitante"].flatMap((equipo) => Array.from(
        { length: fixture.estadisticas[equipo].lanzamientos },
        (_, indice) => ({
          id: `${equipo}-${indice + 1}`,
          equipo,
          periodo: "primera_parte",
          resultado: indice < fixture.estadisticas[equipo].golesDetectados ? "gol" : "no_gol",
          estadoPosicion: "conocida",
          posicion: { xMetros: 4 + ((indice * 7) % 32), yMetros: 2 + ((indice * 3) % 16) },
        }),
      ));
      return responder(route, 200, {
        partidoId: id,
        equipoLocal: fixture.equipoLocal ?? "BM Ciudad Real",
        equipoVisitante: fixture.equipoVisitante ?? "Club Balonmano Norte",
        estado: "completo",
        revision: 1,
        estadisticas: fixture.estadisticas,
        localizaciones: { estado: lanzamientos.length ? "completo" : "sin_lanzamientos", lanzamientos },
      });
    }
    return route.fallback();
  });
}

async function abrirPartido(page, id) {
  await page.goto(`${baseUrl}/app/partidos/${id}`);
  await expect(page.getByRole("heading", { name: "Detalle del partido", exact: true })).toBeVisible();
  return page.locator(".estadisticas-partido-fila-eficacia");
}

function celdasEficacia(fila) {
  return {
    local: fila.locator(".estadisticas-partido-valor-local"),
    visitante: fila.locator(".estadisticas-partido-valor-visitante"),
  };
}

function barrasEficacia(page) {
  return page.locator(".estadisticas-partido-eficacia-barras .estadisticas-partido-eficacia-pista");
}

test.beforeAll(async () => {
  const root = fileURLToPath(new URL("../", import.meta.url));
  vite = await createServer({
    configFile: fileURLToPath(new URL("../vite.config.ts", import.meta.url)),
    root,
    clearScreen: false,
    logLevel: "error",
    server: { host: "127.0.0.1", port: 0, strictPort: false, hmr: false },
  });
  await vite.listen();
  const address = vite.httpServer.address();
  baseUrl = `http://127.0.0.1:${address.port}`;
});

test.afterAll(async () => { await vite?.close(); });

test.beforeEach(async ({ page }) => {
  await prepararRutas(page);
});

test.use({
  locale: "es-ES",
  timezoneId: "Europe/Madrid",
  reducedMotion: "reduce",
  serviceWorkers: "block",
  viewport: { width: 1280, height: 900 },
});

test("HU28-E01 calcula ambos porcentajes y redondea al máximo de un decimal en formato español", async ({ page }) => {
  const fila = await abrirPartido(page, idRedondeo);
  const celdas = celdasEficacia(fila);
  await expect(celdas.local).toHaveText(/66,7\s*%/);
  await expect(celdas.visitante).toHaveText(/55\s*%/);
  await expect(page.locator(".detalle-partido-marcador")).toHaveAttribute("aria-label", "Marcador registrado: 27 a 24");
});

test("HU28-E02 muestra eficacias iguales aunque los conteos sean distintos", async ({ page }) => {
  const fila = await abrirPartido(page, idIgual);
  const celdas = celdasEficacia(fila);
  await expect(celdas.local).toHaveText(/66,7\s*%/);
  await expect(celdas.visitante).toHaveText(/66,7\s*%/);
});

test("HU28-E03 distingue 0 % y 100 % y representa cada escala independientemente", async ({ page }) => {
  const fila = await abrirPartido(page, idExtremos);
  const celdas = celdasEficacia(fila);
  await expect(celdas.local).toHaveText("0 %");
  await expect(celdas.visitante).toHaveText("100 %");
  const rellenos = await barrasEficacia(page).locator(":scope > span").evaluateAll((elementos) => elementos.map((elemento) => elemento.style.width));
  expect(rellenos).toEqual(["0%", "100%"]);
});

test("HU28-E04 marca cero lanzamientos con raya y nombre accesible, sin valores no finitos", async ({ page }) => {
  const fila = await abrirPartido(page, idSinLanzamientos);
  const celdas = celdasEficacia(fila);
  await expect(celdas.local).toHaveText("—");
  await expect(celdas.local).toHaveAttribute("aria-label", "Sin lanzamientos");
  await expect(page.getByRole("cell", { name: "Sin lanzamientos", exact: true })).toBeVisible();
  await expect(celdas.visitante).toHaveText(/60\s*%/);
  await expect(fila).not.toContainText(/NaN|Infinity/i);
});

test("HU28-E05 rechaza goles detectados superiores a lanzamientos con un mensaje neutral", async ({ page }) => {
  const actualHttpResponses = [];
  const captureHttpResponse = (response) => {
    const path = new URL(response.url()).pathname;
    if (path === `${rutaPartidos}/${idIncoherente}/cronologia` || path === `${rutaPartidos}/${idIncoherente}/analisis-visualizacion`) {
      actualHttpResponses.push({ path, status: response.status() });
    }
  };
  page.on("response", captureHttpResponse);
  await abrirPartido(page, idIncoherente);
  const error = page.locator(".estadisticas-partido-error[role='alert']");
  await expect(error).toContainText("No se pudieron obtener estadísticas válidas para este partido.");
  const llamadas = llamadasApi.get(page);
  expect(llamadas.cronologia).toBeGreaterThan(0);
  expect(llamadas.analisis).toContainEqual({ id: idIncoherente, status: 200 });
  expect(actualHttpResponses).toContainEqual({ path: `${rutaPartidos}/${idIncoherente}/cronologia`, status: 404 });
  expect(actualHttpResponses).toContainEqual({ path: `${rutaPartidos}/${idIncoherente}/analisis-visualizacion`, status: 200 });
  page.off("response", captureHttpResponse);
  await expect(error).not.toContainText(/conexión|conexi[oó]n/i);
  await expect(page.locator(".estadisticas-partido-fila-eficacia, .estadisticas-partido-eficacia-barras")).toHaveCount(0);
});

test("HU28-E06 calcula con las estadísticas y mantiene independencia del marcador registrado", async ({ page }) => {
  const filaA = await abrirPartido(page, idMarcadorA);
  const valoresA = await filaA.innerText();
  await expect(page.locator(".detalle-partido-marcador")).toHaveAttribute("aria-label", "Marcador registrado: 31 a 2");
  const filaB = await abrirPartido(page, idMarcadorB);
  const valoresB = await filaB.innerText();
  await expect(page.locator(".detalle-partido-marcador")).toHaveAttribute("aria-label", "Marcador registrado: 0 a 40");
  expect(valoresA).toBe(valoresB);
  await expect(celdasEficacia(filaB).local).toHaveText("75 %");
  await expect(celdasEficacia(filaB).visitante).toHaveText("40 %");
});

test("HU28-E07 mantiene proporciones, accesibilidad y diseño responsive en seis anchos", async ({ page }) => {
  for (const width of [1920, 1440, 1280, 1024, 390, 320]) {
    await page.setViewportSize({ width, height: width <= 560 ? 844 : 900 });
    const fila = await abrirPartido(page, idResponsive);
    const celdas = celdasEficacia(fila);
    await expect(page.getByRole("table", { name: "Comparativa de estadísticas por equipo" })).toBeVisible();
    await expect(page.getByRole("rowheader", { name: "Eficacia de lanzamiento", exact: true })).toBeVisible();
    await expect(celdas.local).toHaveAccessibleName("Eficacia local: 60 %");
    await expect(celdas.visitante).toHaveAccessibleName("Eficacia visitante: 50 %");
    const dimensions = await page.evaluate(() => ({ viewport: document.documentElement.clientWidth, document: document.documentElement.scrollWidth }));
    expect(dimensions.document, JSON.stringify(dimensions)).toBeLessThanOrEqual(dimensions.viewport);

    const rowBox = await fila.boundingBox();
    const bars = barrasEficacia(page);
    await expect(bars).toHaveCount(2);
    const geometries = await bars.evaluateAll((elements) => elements.map((element) => {
      const track = element.getBoundingClientRect();
      const fill = element.firstElementChild.getBoundingClientRect();
      const style = getComputedStyle(element);
      return { x: track.x, y: track.y, width: track.width, height: track.height, radius: style.borderRadius, fillWidth: fill.width };
    }));
    expect(Math.abs(geometries[0].width - geometries[1].width)).toBeLessThanOrEqual(1);
    expect(geometries[0].y).toBeGreaterThanOrEqual(rowBox.y + rowBox.height - 1);
    expect(geometries[0].height).toBe(9);
    expect(geometries[0].radius).toBe("999px");
    expect(geometries[0].fillWidth / geometries[0].width).toBeCloseTo(0.6, 1);
    expect(geometries[1].fillWidth / geometries[1].width).toBeCloseTo(0.5, 1);

    const headers = page.locator(".estadisticas-partido-equipos [role='columnheader']");
    await expect(headers.nth(0)).toHaveText(nombreLocal);
    await expect(headers.nth(1)).toHaveText(nombreVisitante);
    if (width <= 560) {
      const localHeading = page.getByRole("heading", { name: nombreLocal, exact: true });
      const visitorHeading = page.getByRole("heading", { name: nombreVisitante, exact: true });
      await expect(localHeading).toBeVisible();
      await expect(visitorHeading).toBeVisible();
      const nameLayouts = await page.evaluate(() => [".detalle-partido-local h2", ".detalle-partido-visitante h2"].map((selector) => {
        const element = document.querySelector(selector);
        const parent = element.parentElement;
        const rect = element.getBoundingClientRect();
        const parentRect = parent.getBoundingClientRect();
        return {
          text: element.textContent.trim(),
          fontSize: Number.parseFloat(getComputedStyle(element).fontSize),
          clientWidth: element.clientWidth,
          scrollWidth: element.scrollWidth,
          left: rect.left,
          right: rect.right,
          parentLeft: parentRect.left,
          parentRight: parentRect.right,
        };
      }));
      expect(nameLayouts.map(({ text }) => text)).toEqual([nombreLocal, nombreVisitante]);
      for (const layout of nameLayouts) {
        expect(layout.fontSize).toBeGreaterThanOrEqual(12);
        expect(layout.scrollWidth).toBeLessThanOrEqual(layout.clientWidth + 1);
        expect(layout.left).toBeGreaterThanOrEqual(layout.parentLeft - 1);
        expect(layout.right).toBeLessThanOrEqual(layout.parentRight + 1);
      }
      const matchLayout = await page.evaluate(() => {
        const local = document.querySelector(".detalle-partido-local").getBoundingClientRect();
        const marker = document.querySelector(".detalle-partido-marcador-contenedor").getBoundingClientRect();
        const visitor = document.querySelector(".detalle-partido-visitante").getBoundingClientRect();
        return { localRight: local.right, markerLeft: marker.left, markerRight: marker.right, visitorLeft: visitor.left };
      });
      expect(matchLayout.localRight).toBeLessThanOrEqual(matchLayout.markerLeft + 1);
      expect(matchLayout.markerRight).toBeLessThanOrEqual(matchLayout.visitorLeft + 1);
    }
  }
});
