import { expect, test } from "@playwright/test";
import { iniciarFrontendAislado } from "./fixture-registro.mjs";

const id = "000000000000000000000029";
const local = "BM Sintético Local";
const visitante = "Club Sintético Visitante";
const routePrefix = "/api/v1/partidos";
const partido = { id, equipoLocal: local, equipoVisitante: visitante, fecha: "2026-04-04", marcador: { local: 27, visitante: 24 } };
const shot = (id, equipo, resultado, xMetros, yMetros) => ({ id, equipo, resultado, periodo: "primera_parte", estadoPosicion: "conocida", posicion: { xMetros, yMetros } });
const unknown = (id, equipo, resultado) => ({ id, equipo, resultado, periodo: "segunda_parte", estadoPosicion: "desconocida", posicion: null });
const fixtures = {
  complete: {
    estadisticas: { local: { lanzamientos: 3, golesDetectados: 2, pases: 42 }, visitante: { lanzamientos: 3, golesDetectados: 1, pases: 39 } },
    launches: [shot("l1", "local", "gol", 8, 5), shot("l2", "local", "no_gol", 16, 7), shot("l3", "local", "desconocido", 29, 15), shot("v1", "visitante", "gol", 10, 13), shot("v2", "visitante", "no_gol", 22, 4), shot("v3", "visitante", "desconocido", 35, 11)],
  },
  overlap: {
    estadisticas: { local: { lanzamientos: 2, golesDetectados: 1, pases: 42 }, visitante: { lanzamientos: 2, golesDetectados: 1, pases: 39 } },
    launches: [shot("sl1", "local", "gol", 20, 10), shot("sl2", "local", "no_gol", 20, 10), shot("sv1", "visitante", "gol", 20, 10), shot("sv2", "visitante", "no_gol", 20, 10)],
  },
  limits: {
    estadisticas: { local: { lanzamientos: 1, golesDetectados: 1, pases: 1 }, visitante: { lanzamientos: 1, golesDetectados: 0, pases: 1 } },
    launches: [shot("min", "local", "gol", 0, 0), shot("max", "visitante", "no_gol", 40, 20)],
  },
  unknown: {
    estadisticas: { local: { lanzamientos: 2, golesDetectados: 1, pases: 42 }, visitante: { lanzamientos: 1, golesDetectados: 0, pases: 39 } },
    launches: [unknown("ul1", "local", "gol"), unknown("ul2", "local", "no_gol"), unknown("uv1", "visitante", "no_gol")],
  },
  empty: { estadisticas: { local: { lanzamientos: 0, golesDetectados: 0, pases: 0 }, visitante: { lanzamientos: 0, golesDetectados: 0, pases: 0 } }, launches: [] },
};

let frontend;
test.beforeAll(async () => { frontend = await iniciarFrontendAislado(); });
test.afterAll(async () => { await frontend?.cerrar(); });

async function open(page, scenario = "complete", options = {}) {
  let release;
  const blocked = new Promise((resolve) => { release = resolve; });
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === "/api/v1/auth/sesion" && request.method() === "GET") {
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ usuario: { id: "cuenta-hu29-sintetica", rol: "USER" } }) });
    }
    if (path === routePrefix && request.method() === "GET") return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ partidos: [partido] }) });
    if (path === `${routePrefix}/${id}` && request.method() === "GET") return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(partido) });
    if (path === `${routePrefix}/${id}/cronologia` && request.method() === "GET") {
      return route.fulfill({ status: 404, contentType: "application/json", body: JSON.stringify({ mensaje: "La ruta de cronología se deriva al contrato legacy de HU-29." }) });
    }
    if (path === `${routePrefix}/${id}/analisis-visualizacion` && request.method() === "GET") {
      if (options.block) await blocked;
      if (options.status && options.status !== 200) return route.fulfill({ status: options.status, contentType: "application/json", body: JSON.stringify({ mensaje: "Error sintético HU-29." }) });
      if (scenario === "sin-resultados") return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ partidoId: id, equipoLocal: local, equipoVisitante: visitante, estado: "sin_resultados", estadisticas: null, localizaciones: { estado: "sin_resultados", lanzamientos: null } }) });
      if (scenario === "schema1") return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ partidoId: id, equipoLocal: local, equipoVisitante: visitante, estado: "completo", revision: 1, estadisticas: fixtures.complete.estadisticas, localizaciones: { estado: "sin_datos", lanzamientos: null } }) });
      const data = fixtures[scenario];
      const estadoLocalizaciones = data.launches.length === 0 ? "sin_lanzamientos"
        : data.launches.every((lanzamiento) => lanzamiento.estadoPosicion === "desconocida") ? "sin_coordenadas" : "completo";
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ partidoId: id, equipoLocal: local, equipoVisitante: visitante, estado: "completo", revision: 2, estadisticas: data.estadisticas, localizaciones: { estado: estadoLocalizaciones, lanzamientos: data.launches } }) });
    }
    return route.fulfill({ status: 404, contentType: "application/json", body: JSON.stringify({ mensaje: "Ruta sintética no disponible." }) });
  });
  await page.goto(`${frontend.url}/app/partidos/${id}`, { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("heading", { name: "Detalle del partido", exact: true })).toBeVisible();
  return release;
}

test("HU29-F01 ambos equipos, conteos y geometría IHF 40×20", async ({ page }) => {
  await open(page);
  const svg = page.locator(".mapa-lanzamientos-svg");
  await expect(svg).toHaveAttribute("viewBox", "0 0 40 20");
  await expect(page.locator(".mapa-lanzamientos-punto")).toHaveCount(6);
  await expect(page.locator(".mapa-lanzamientos-leyenda")).toContainText(local);
  await expect(page.locator(".mapa-lanzamientos-leyenda")).toContainText(visitante);
  const geometry = await svg.evaluate((element) => ({
    area: element.querySelector(".pista-linea-area").getAttribute("d"),
    nine: element.querySelector(".pista-linea-discontinua").getAttribute("d"),
    marks: element.querySelector(".pista-linea-corta").getAttribute("d"),
    goal: element.querySelector(".pista-porteria").getAttribute("d"),
  }));
  expect(geometry.area).toContain("A 6 6");
  expect(geometry.nine).toContain("A 9 9");
  expect(geometry.marks).toContain("M 7 9.5 V 10.5");
  expect(geometry.marks).toContain("M 4 9.925 V 10.075");
  expect(geometry.goal).toContain("M 0 8.5 V 11.5");
  const metric = await page.locator(".mapa-lanzamientos-punto").first().locator(".mapa-lanzamientos-marca").evaluate((element) => [Number(element.getAttribute("cx")), Number(element.getAttribute("cy"))]);
  expect(metric).toEqual([8, 5]);
  await expect(page.getByText("Representados con este filtro: 6 · Sin posición: 0", { exact: true })).toBeVisible();
});

test("HU29-F02 Ambos, Local y Visitante filtran marcadores y actualizan contadores", async ({ page }) => {
  await open(page);
  await expect(page.getByRole("button", { name: "Ambos", exact: true })).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Local", exact: true }).click();
  await expect(page.locator(".mapa-lanzamientos-punto")).toHaveCount(3);
  await expect(page.getByText("Representados con este filtro: 3 · Sin posición: 0", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Visitante", exact: true }).click();
  await expect(page.locator(".mapa-lanzamientos-punto")).toHaveCount(3);
  const labels = await page.locator(".mapa-lanzamientos-punto").evaluateAll((items) => items.map((item) => item.getAttribute("aria-label")));
  expect(labels.every((label) => label.includes(", visitante,"))).toBe(true);
});

test("HU29-F03 equipos y resultados usan símbolos, rellenos y nombres accesibles distintos", async ({ page }) => {
  await open(page);
  await expect(page.locator(".mapa-lanzamientos-punto")).toHaveCount(6);
  const marks = await page.locator(".mapa-lanzamientos-punto").evaluateAll((items) => items.map((item) => {
    const mark = item.querySelector(".mapa-lanzamientos-marca");
    return { label: item.getAttribute("aria-label"), shape: mark.tagName.toLowerCase(), fill: mark.getAttribute("fill"), stroke: mark.getAttribute("stroke"), dash: mark.getAttribute("stroke-dasharray") };
  }));
  expect(marks.some((mark) => mark.shape === "circle" && mark.stroke === "#116db4")).toBe(true);
  expect(marks.some((mark) => mark.shape === "path" && mark.stroke === "#5b778f")).toBe(true);
  expect(marks.some((mark) => mark.fill === "#116db4" || mark.fill === "#5b778f")).toBe(true);
  expect(marks.some((mark) => mark.fill === "#ffffff")).toBe(true);
  expect(marks.some((mark) => mark.dash === "2 1" && mark.label.includes("resultado desconocido"))).toBe(true);
});

test("HU29-F04 separa superpuestos con anclaje y conserva límites métricos reales", async ({ page }) => {
  await open(page, "overlap");
  await expect(page.locator(".mapa-lanzamientos-guia")).toHaveCount(4);
  const anchors = await page.locator(".mapa-lanzamientos-anclaje").evaluateAll((items) => items.map((item) => [Number(item.getAttribute("cx")), Number(item.getAttribute("cy"))]));
  expect(anchors).toHaveLength(4);
  expect(anchors.every(([x, y]) => x === 20 && y === 10)).toBe(true);
  await open(page, "limits");
  await expect(page.locator(".estadisticas-partido-revision")).toHaveText("Revisión del análisis · versión 2");
  await expect(page.locator(".mapa-lanzamientos-punto")).toHaveCount(2);
  const labels = await page.locator(".mapa-lanzamientos-punto").evaluateAll((items) => items.map((item) => item.getAttribute("aria-label")));
  expect(labels.some((label) => label.includes("0 metros de gol A y 0 metros de banda A"))).toBe(true);
  expect(labels.some((label) => label.includes("40 metros de gol A y 20 metros de banda A"))).toBe(true);
  const boundaryAnchors = await page.locator(".mapa-lanzamientos-anclaje").evaluateAll((items) => items.map((item) => [Number(item.getAttribute("cx")), Number(item.getAttribute("cy"))]));
  expect(boundaryAnchors).toContainEqual([0, 0]);
  expect(boundaryAnchors).toContainEqual([40, 20]);
});

test("HU29-F05 cuenta lanzamientos sin posición sin dibujar coordenadas ficticias", async ({ page }) => {
  await open(page, "unknown");
  await expect(page.locator(".mapa-lanzamientos-punto")).toHaveCount(0);
  await expect(page.locator(".mapa-lanzamientos-resumen")).toHaveText("Representados: 0 · Sin posición: 3");
  await expect(page.locator(".mapa-lanzamientos-vacio")).toContainText("3 lanzamientos registrados, sin coordenadas de origen disponibles.");
  await page.getByRole("button", { name: "Local", exact: true }).click();
  await expect(page.locator(".mapa-lanzamientos-resumen")).toHaveText("Representados: 0 · Sin posición: 2");
});

test("HU29-F06 diferencia ausencia de análisis, schema 1 y ausencia de lanzamientos", async ({ page }) => {
  await open(page, "sin-resultados");
  await expect(page.locator(".mapa-lanzamientos-vacio")).toContainText("No hay resultados de análisis para localizar lanzamientos.");
  await expect(page.locator(".mapa-lanzamientos-filtros")).toHaveCount(0);
  await open(page, "schema1");
  await expect(page.locator(".mapa-lanzamientos-vacio")).toContainText("no incluye ubicaciones de lanzamientos");
  await expect(page.locator(".mapa-lanzamientos-filtros")).toHaveCount(0);
  await open(page, "empty");
  await expect(page.locator(".mapa-lanzamientos-vacio")).toContainText("no registra lanzamientos");
  await expect(page.locator(".mapa-lanzamientos-filtros")).toHaveCount(0);
});

test("HU29-F07 carga, error y reintento conservan anuncios accesibles", async ({ page }) => {
  const release = await open(page, "complete", { block: true });
  await expect(page.locator(".estadisticas-partido-carga")).toHaveAttribute("role", "status");
  release();
  await expect(page.locator(".mapa-lanzamientos-punto")).toHaveCount(6);
  let reintento = false;
  let calls = 0;
  await page.route(`**${routePrefix}/${id}/analisis-visualizacion`, async (route) => {
    calls += 1;
    if (!reintento) return route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ mensaje: "Error sintético." }) });
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ partidoId: id, equipoLocal: local, equipoVisitante: visitante, estado: "completo", revision: 2, estadisticas: fixtures.complete.estadisticas, localizaciones: { estado: "completo", lanzamientos: fixtures.complete.launches } }) });
  });
  await page.reload({ waitUntil: "domcontentloaded" });
  const estadisticas = page.getByRole("region", { name: "Estadísticas del partido", exact: true });
  await expect(estadisticas.getByRole("alert")).toBeVisible();
  expect(calls).toBeGreaterThan(0);
  reintento = true;
  await page.getByRole("button", { name: "Reintentar", exact: true }).click();
  await expect(page.locator(".mapa-lanzamientos-punto")).toHaveCount(6);
});

test("HU29-F08 accesibilidad y adaptación a 390 y 320 px sin desbordamientos", async ({ page }) => {
  await open(page);
  await expect(page.getByText("Cómo leer la pista", { exact: true })).toBeVisible();
  await expect(page.locator(".mapa-lanzamientos-svg")).toHaveAttribute("role", "group");
  await expect(page.getByRole("img", { name: /Lanzamiento 1, local,/ })).toBeAttached();
  const desktopTransform = await page.locator(".mapa-lanzamientos-marca").first().evaluate((element) => getComputedStyle(element).transform);
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    const layout = await page.evaluate(() => {
      const pista = document.querySelector(".mapa-lanzamientos-svg").getBoundingClientRect();
      const filtros = document.querySelector(".mapa-lanzamientos-filtros");
      const leyenda = document.querySelector(".mapa-lanzamientos-leyenda");
      return { viewport: document.documentElement.clientWidth, html: document.documentElement.scrollWidth, body: document.body.scrollWidth, ratio: pista.width / pista.height, filtersOverflow: filtros.scrollWidth - filtros.clientWidth, legendOverflow: leyenda.scrollWidth - leyenda.clientWidth, transform: getComputedStyle(document.querySelector(".mapa-lanzamientos-marca")).transform };
    });
    expect(layout.html - layout.viewport).toBeLessThanOrEqual(1);
    expect(layout.body - layout.viewport).toBeLessThanOrEqual(1);
    expect(layout.filtersOverflow).toBeLessThanOrEqual(1);
    expect(layout.legendOverflow).toBeLessThanOrEqual(1);
    expect(Math.abs(layout.ratio - 2)).toBeLessThan(0.015);
    expect(layout.transform).not.toBe(desktopTransform);
  }
});
