import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { iniciarStackLogin } from "./fixture-login.mjs";
import {
  aislarNavegacion,
  claveFicticia,
  iniciarFrontendAislado,
  rellenarRegistro,
} from "./fixture-registro.mjs";

const rutaSesion = "/api/v1/auth/sesion";
const rutaPartidos = "/api/v1/partidos";
const buscador = () => ({ name: "Buscar partidos por equipo", exact: true });
const ids = {
  doceMarzo: "000000000000000000000004",
  diezMarzoAtletico: "000000000000000000000003",
  diezMarzoClub: "000000000000000000000002",
  veinteFebrero: "000000000000000000000001",
};
const partidos = [
  {
    id: ids.doceMarzo,
    equipoLocal: "Balonmano Norte",
    equipoVisitante: "Deportivo Gijón",
    fecha: "2026-03-12",
  },
  {
    id: ids.diezMarzoAtletico,
    equipoLocal: "Atlético de Málaga",
    equipoVisitante: "Balonmano Águilas",
    fecha: "2026-03-10",
  },
  {
    id: ids.diezMarzoClub,
    equipoLocal: "Club Unión Deportiva",
    equipoVisitante: "Balonmano Ciudad Real",
    fecha: "2026-03-10",
  },
  {
    id: ids.veinteFebrero,
    equipoLocal: "Élite Logroño",
    equipoVisitante: "Deportivo Almería",
    fecha: "2026-02-20",
  },
];

let frontend;

function respuestaJson(route, status, datos) {
  return route.fulfill({
    status,
    contentType: "application/json",
    headers: { "Cache-Control": "no-store" },
    body: JSON.stringify(datos),
  });
}

function diferida() {
  let resolver;
  const promesa = new Promise((resolve) => { resolver = resolve; });
  return { promesa, resolver };
}

async function prepararInterfaz(page, estado) {
  await aislarNavegacion(page, frontend.url);
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request();
    const pathname = new URL(request.url()).pathname;
    if (pathname === rutaSesion && request.method() === "GET") {
      return respuestaJson(route, 200, { usuario: { id: estado.cuenta, rol: "USER" } });
    }
    if (pathname === rutaPartidos && request.method() === "GET") {
      estado.listados += 1;
      const lista = estado.partidos[estado.cuenta] ?? [];
      return respuestaJson(route, 200, { partidos: lista });
    }
    if (pathname === "/api/v1/auth/logout" && request.method() === "POST") {
      if (estado.logout) return estado.logout(route);
      return route.fulfill({ status: 204, headers: { "Cache-Control": "no-store" } });
    }
    const idDetalle = /^\/api\/v1\/partidos\/([a-f\d]{24})$/i.exec(pathname);
    if (idDetalle && request.method() === "GET") {
      const partido = estado.partidos[estado.cuenta]?.find(({ id }) => id === idDetalle[1]);
      return partido
        ? respuestaJson(route, 200, partido)
        : respuestaJson(route, 404, { mensaje: "No se pudo encontrar el partido." });
    }
    return respuestaJson(route, 404, { mensaje: "Ruta de interfaz no preparada." });
  });
}

async function abrirListado(page, estado, numeroPartidos) {
  await prepararInterfaz(page, estado);
  await page.goto(`${frontend.url}/app/partidos`);
  await expect(page.locator(".mis-partidos-seccion")).toHaveAttribute("aria-busy", "false");
  await expect(page.locator(".mis-partidos-tarjeta")).toHaveCount(numeroPartidos);
  if (numeroPartidos === 0) {
    await expect(page.getByRole("heading", { name: "Aún no tienes partidos", exact: true })).toBeVisible();
    await expect(page.getByRole("searchbox", buscador())).toHaveCount(0);
    await expect(page.getByLabel("Desde", { exact: true })).toHaveCount(0);
    await expect(page.getByLabel("Hasta", { exact: true })).toHaveCount(0);
  } else {
    await expect(page.getByRole("searchbox", buscador())).toBeVisible();
  }
}

async function registrarCuentaYPartidos(page, url, registros) {
  const correo = `hu16-${randomUUID()}@example.test`;
  await page.goto(`${url}/registro`);
  const formulario = await rellenarRegistro(page, {
    nombre: "Cuenta ficticia HU-16",
    correo,
    clave: claveFicticia,
  });
  const alta = page.waitForResponse((response) =>
    new URL(response.url()).pathname === "/api/v1/auth/registro"
    && response.request().method() === "POST");
  await formulario.enviar.click();
  expect((await alta).status()).toBe(201);
  await expect(page.getByRole("status")).toContainText("Tu cuenta se ha creado correctamente.");

  await page.goto(`${url}/login`);
  await page.getByLabel("Correo electrónico", { exact: true }).fill(correo);
  await page.getByLabel("Contraseña", { exact: true }).fill(claveFicticia);
  const login = page.waitForResponse((response) =>
    new URL(response.url()).pathname === "/api/v1/auth/login"
    && response.request().method() === "POST");
  await page.getByRole("button", { name: "Iniciar sesión", exact: true }).click();
  expect((await login).status()).toBe(200);
  await expect(page).toHaveURL(`${url}/app`);

  const status = await page.evaluate(async (datos) => {
    const csrfResponse = await fetch("/api/v1/auth/csrf", { cache: "no-store" });
    if (!csrfResponse.ok) throw new Error(`CSRF respondió ${csrfResponse.status}`);
    const { token } = await csrfResponse.json();
    const resultados = [];
    for (const partido of datos) {
      const response = await fetch("/api/v1/partidos", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-CSRF-Token": token },
        body: JSON.stringify(partido),
      });
      resultados.push(response.status);
    }
    return resultados;
  }, registros);
  expect(status).toEqual(registros.map(() => 201));
}

test.beforeAll(async () => { frontend = await iniciarFrontendAislado(); });
test.afterAll(async () => { await frontend?.cerrar(); });

test("CP01 · aplica límites inicial, final e intervalo inclusivo en el stack real (CA01)", async ({ page }) => {
  const stack = await iniciarStackLogin();
  const registros = [
    { equipoLocal: "Equipo Doce", equipoVisitante: "Rival Doce", fecha: "2026-03-12" },
    { equipoLocal: "Equipo Diez", equipoVisitante: "Rival Diez", fecha: "2026-03-10" },
    { equipoLocal: "Equipo Veinte", equipoVisitante: "Rival Veinte", fecha: "2026-02-20" },
    { equipoLocal: "Equipo Enero", equipoVisitante: "Rival Enero", fecha: "2026-01-18" },
  ];
  try {
    await aislarNavegacion(page, stack.url);
    await registrarCuentaYPartidos(page, stack.url, registros);
    await page.goto(`${stack.url}/app/partidos`);
    await expect(page.locator(".mis-partidos-seccion")).toHaveAttribute("aria-busy", "false");
    await expect(page.locator(".mis-partidos-tarjeta")).toHaveCount(4);
    await expect(page.getByText("4 partidos registrados", { exact: true })).toBeVisible();

    const desde = page.getByLabel("Desde", { exact: true });
    const hasta = page.getByLabel("Hasta", { exact: true });
    await desde.fill("2026-02-20");
    await expect(page.locator(".mis-partidos-tarjeta")).toHaveCount(3);
    await expect(page.getByText("Mostrando 3 de 4 partidos", { exact: true })).toBeVisible();
    await desde.fill("");
    await hasta.fill("2026-02-20");
    await expect(page.locator(".mis-partidos-tarjeta")).toHaveCount(2);
    await expect(page.getByText("Mostrando 2 de 4 partidos", { exact: true })).toBeVisible();
    await hasta.fill("");
    await desde.fill("2026-02-20");
    await hasta.fill("2026-03-10");
    await expect(page.locator(".mis-partidos-tarjeta")).toHaveCount(2);
    await expect(page.locator('.mis-partidos-tarjeta time[datetime="2026-02-20"]')).toHaveCount(1);
    await expect(page.locator('.mis-partidos-tarjeta time[datetime="2026-03-10"]')).toHaveCount(1);
  } finally {
    await stack.cerrar();
  }
});

test("CP02 · selecciona un día y recupera resultados tras intervalo inválido (CA02)", async ({ page }) => {
  const estado = { cuenta: "cuenta-a", partidos: { "cuenta-a": partidos }, listados: 0 };
  await abrirListado(page, estado, partidos.length);
  const desde = page.getByLabel("Desde", { exact: true });
  const hasta = page.getByLabel("Hasta", { exact: true });
  const tarjetas = page.locator(".mis-partidos-tarjeta");

  await desde.fill("2026-03-10");
  await hasta.fill("2026-03-10");
  await expect(tarjetas).toHaveCount(2);
  await expect(page.getByText("Mostrando 2 de 4 partidos", { exact: true })).toBeVisible();

  await desde.fill("2026-03-12");
  await hasta.fill("2026-02-20");
  const alerta = page.getByRole("alert").filter({ hasText: "La fecha inicial no puede ser posterior a la fecha final." });
  await expect(alerta).toBeVisible();
  await expect(desde).toHaveAttribute("aria-invalid", "true");
  await expect(hasta).toHaveAttribute("aria-invalid", "true");
  await expect(desde).toHaveAttribute("aria-describedby", "error-intervalo-fechas");
  await expect(hasta).toHaveAttribute("aria-describedby", "error-intervalo-fechas");
  await expect(desde).toHaveValue("2026-03-12");
  await expect(hasta).toHaveValue("2026-02-20");
  await expect(tarjetas).toHaveCount(0);
  await expect(page.locator(".mis-partidos-resultados")).toHaveCount(0);
  await expect(page.getByText(/Mostrando 0 de/)).toHaveCount(0);

  await hasta.fill("2026-03-12");
  await expect(alerta).toHaveCount(0);
  await expect(tarjetas).toHaveCount(1);
  await expect(tarjetas).toContainText("Balonmano Norte");
});

test("CP03 · combina fechas y búsqueda normalizada mediante AND (CA03)", async ({ page }) => {
  const estado = { cuenta: "cuenta-a", partidos: { "cuenta-a": partidos }, listados: 0 };
  await abrirListado(page, estado, partidos.length);
  const desde = page.getByLabel("Desde", { exact: true });
  const hasta = page.getByLabel("Hasta", { exact: true });
  const campo = page.getByRole("searchbox", buscador());
  const tarjetas = page.locator(".mis-partidos-tarjeta");

  await desde.fill("2026-03-10");
  await hasta.fill("2026-03-10");
  await expect(tarjetas).toHaveCount(2);
  await campo.fill("  ATLETICO  ");
  await expect(tarjetas).toHaveCount(1);
  await expect(tarjetas).toContainText("Atlético de Málaga");
  await expect(page.getByText("Mostrando 1 de 4 partidos", { exact: true })).toBeVisible();

  await campo.fill("ÁGUIL");
  await expect(tarjetas).toHaveCount(1);
  await expect(tarjetas).toContainText("Balonmano Águilas");
  await campo.fill("Ciudad");
  await expect(tarjetas).toHaveCount(1);
  await expect(tarjetas).toContainText("Balonmano Ciudad Real");

  await desde.fill("2026-02-20");
  await hasta.fill("2026-02-20");
  await expect(tarjetas).toHaveCount(0);
  await expect(page.getByText("Mostrando 0 de 4 partidos", { exact: true })).toBeVisible();
  await expect(page.getByText("No hay partidos que coincidan con los filtros seleccionados.", { exact: true })).toBeVisible();
});

test("CP04 · muestra contador contextual y limpia cada filtro o todos (CA04)", async ({ page }) => {
  const estado = { cuenta: "cuenta-a", partidos: { "cuenta-a": partidos }, listados: 0 };
  await abrirListado(page, estado, partidos.length);
  const desde = page.getByLabel("Desde", { exact: true });
  const hasta = page.getByLabel("Hasta", { exact: true });
  const campo = page.getByRole("searchbox", buscador());
  const tarjetas = page.locator(".mis-partidos-tarjeta");

  await expect(page.getByText("4 partidos registrados", { exact: true })).toBeVisible();
  await desde.fill("2026-03-10");
  await hasta.fill("2026-03-10");
  await expect(tarjetas).toHaveCount(2);
  await expect(page.getByText("Mostrando 2 de 4 partidos", { exact: true })).toBeVisible();
  await campo.fill("Atlético");
  await expect(tarjetas).toHaveCount(1);
  await expect(page.getByText("Mostrando 1 de 4 partidos", { exact: true })).toBeVisible();

  await page.getByRole("button", { name: "Limpiar búsqueda", exact: true }).click();
  await expect(campo).toHaveValue("");
  await expect(desde).toHaveValue("2026-03-10");
  await expect(tarjetas).toHaveCount(2);

  await campo.fill("Atlético");
  await expect(tarjetas).toHaveCount(1);
  await page.getByRole("button", { name: "Limpiar fechas", exact: true }).click();
  await expect(desde).toHaveValue("");
  await expect(hasta).toHaveValue("");
  await expect(campo).toHaveValue("Atlético");
  await expect(tarjetas).toHaveCount(1);

  await page.getByRole("button", { name: "Limpiar filtros", exact: true }).click();
  await expect(campo).toHaveValue("");
  await expect(tarjetas).toHaveCount(4);
  await expect(page.getByText("4 partidos registrados", { exact: true })).toBeVisible();

  estado.partidos[estado.cuenta] = [partidos[1]];
  await page.reload();
  await expect(page.locator(".mis-partidos-seccion")).toHaveAttribute("aria-busy", "false");
  await expect(tarjetas).toHaveCount(1);
  await expect(page.getByText("1 partido registrado", { exact: true })).toBeVisible();
  await desde.fill("2026-03-10");
  await hasta.fill("2026-03-10");
  await expect(tarjetas).toHaveCount(1);
  await expect(page.getByText("Mostrando 1 de 1 partido", { exact: true })).toBeVisible();
  await campo.fill("Waterpolo");
  await expect(tarjetas).toHaveCount(0);
  await expect(page.getByText("Mostrando 0 de 1 partido", { exact: true })).toBeVisible();
  await expect(page.getByText("No hay partidos que coincidan con los filtros seleccionados.", { exact: true })).toBeVisible();
  await expect(page.locator(".mis-partidos-sin-coincidencias button")).toBeVisible();
});

test("CP05 · conserva orden, detalle, aislamiento, logout y solicitudes (CA05)", async ({ page }) => {
  const logoutIniciado = diferida();
  const liberarLogout = diferida();
  const estado = {
    cuenta: "cuenta-a",
    partidos: {
      "cuenta-a": [
        { ...partidos[0], equipoLocal: "Privado A Local", equipoVisitante: "Privado A Visitante" },
        ...partidos.slice(1),
      ],
      "cuenta-b": [{ ...partidos[2], id: "000000000000000000000005", equipoLocal: "Privado B Local", equipoVisitante: "Privado B Visitante" }],
    },
    listados: 0,
    logout: async (route) => {
      logoutIniciado.resolver();
      await liberarLogout.promesa;
      estado.cuenta = "cuenta-b";
      return respuestaJson(route, 503, { mensaje: "Error de red." });
    },
  };
  await abrirListado(page, estado, 4);
  const tarjetas = page.locator(".mis-partidos-tarjeta");
  const ordenInicial = await tarjetas.evaluateAll((enlaces) => enlaces.map((enlace) => enlace.getAttribute("href")));
  expect(ordenInicial).toEqual(estado.partidos["cuenta-a"].map(({ id }) => `/app/partidos/${id}`));

  let solicitudesListado = 0;
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (request.method() === "GET" && url.pathname === rutaPartidos) solicitudesListado += 1;
  });
  await page.getByLabel("Desde", { exact: true }).fill("2026-03-10");
  await page.getByLabel("Hasta", { exact: true }).fill("2026-03-10");
  await expect(tarjetas).toHaveCount(2);
  await page.getByRole("searchbox", buscador()).fill("Atlético");
  await expect(tarjetas).toHaveCount(1);
  expect(solicitudesListado).toBe(0);
  await page.getByRole("button", { name: "Limpiar filtros", exact: true }).click();
  await expect(tarjetas).toHaveCount(4);
  expect(solicitudesListado).toBe(0);

  const tarjeta = page.locator(`a.mis-partidos-tarjeta[href="${ordenInicial[0]}"]`);
  await expect(tarjeta).toBeVisible();
  await tarjeta.click();
  await expect(page).toHaveURL(`${frontend.url}${ordenInicial[0]}`);
  await expect(page.getByRole("heading", { name: "Detalle del partido", exact: true })).toBeVisible();
  await expect(page.getByText("Privado A Local", { exact: true })).toBeVisible();

  estado.partidos["cuenta-a"] = [];
  await page.goto(`${frontend.url}/app/partidos`);
  await expect(page.locator(".mis-partidos-seccion")).toHaveAttribute("aria-busy", "false");
  await expect(tarjetas).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Aún no tienes partidos", exact: true })).toBeVisible();
  await expect(page.getByRole("searchbox", buscador())).toHaveCount(0);

  estado.partidos["cuenta-a"] = [
    { ...partidos[0], equipoLocal: "Privado A Local", equipoVisitante: "Privado A Visitante" },
    ...partidos.slice(1),
  ];
  await page.reload();
  await expect(page.locator(".mis-partidos-seccion")).toHaveAttribute("aria-busy", "false");
  await expect(tarjetas).toHaveCount(4);
  await page.getByLabel("Desde", { exact: true }).fill("2026-03-12");
  await page.getByLabel("Hasta", { exact: true }).fill("2026-03-12");
  await expect(tarjetas).toHaveCount(1);
  await expect(tarjetas).toContainText("Privado A Local");
  await page.getByRole("searchbox", buscador()).fill("Privado A");
  await expect(tarjetas).toHaveCount(1);
  await expect(tarjetas).toContainText("Privado A Local");

  await page.getByRole("button", { name: "Cerrar sesión", exact: true }).click();
  await logoutIniciado.promesa;
  await expect(page.getByText("Cierre de sesión en curso.", { exact: true })).toBeVisible();
  await expect(page.getByText("Privado A Local", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("searchbox", buscador())).toHaveCount(0);
  await expect(page.getByLabel("Desde", { exact: true })).toHaveCount(0);
  await expect(page.getByLabel("Hasta", { exact: true })).toHaveCount(0);
  liberarLogout.resolver();
  await expect(page.getByText("No se pudo cerrar tu sesión. Inténtalo de nuevo.", { exact: true })).toBeVisible();
  await expect(page.locator(".mis-partidos-seccion")).toHaveAttribute("aria-busy", "false");
  await expect(tarjetas).toHaveCount(1);
  await expect(page.getByText("Privado A Local", { exact: true })).toHaveCount(0);
  await expect(page.getByText("Privado B Local", { exact: true })).toBeVisible();
  await expect(page.getByRole("searchbox", buscador())).toHaveValue("");
  await expect(page.getByLabel("Desde", { exact: true })).toHaveValue("");
  await expect(page.getByLabel("Hasta", { exact: true })).toHaveValue("");
});

test("CP06 · usa teclado y verifica accesibilidad, calendario y distribución responsive (CA06)", async ({ page }) => {
  const estado = { cuenta: "cuenta-a", partidos: { "cuenta-a": partidos }, listados: 0 };
  await abrirListado(page, estado, partidos.length);
  const tarjetas = page.locator(".mis-partidos-tarjeta");
  const campo = page.getByRole("searchbox", buscador());
  const desde = page.getByLabel("Desde", { exact: true });
  const hasta = page.getByLabel("Hasta", { exact: true });

  await campo.focus();
  await page.keyboard.type("ATLETICO");
  await expect(campo).toHaveValue("ATLETICO");
  await expect(tarjetas).toHaveCount(1);
  await page.keyboard.press("Tab");
  const limpiarBusqueda = page.getByRole("button", { name: "Limpiar búsqueda", exact: true });
  await expect(limpiarBusqueda).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(campo).toHaveValue("");
  await expect(tarjetas).toHaveCount(4);

  await desde.focus();
  await expect(desde).toBeFocused();
  await desde.fill("2026-03-10");
  await desde.focus();
  const fechaAntesDeTecla = await desde.inputValue();
  await page.keyboard.press("ArrowUp");
  await expect(desde).not.toHaveValue(fechaAntesDeTecla);
  await desde.fill("2026-03-10");
  await hasta.fill("2026-03-10");
  await expect(tarjetas).toHaveCount(2);
  const tiempo = page.locator('.mis-partidos-tarjeta time[datetime="2026-03-10"]').first();
  await expect(tiempo).toContainText("10 de marzo de 2026");
  await expect(tiempo).toHaveAttribute("datetime", "2026-03-10");

  await desde.fill("2026-03-12");
  await expect(page.locator(".mis-partidos-error-intervalo")).toHaveText("La fecha inicial no puede ser posterior a la fecha final.");
  await expect(desde).toHaveAttribute("aria-describedby", "error-intervalo-fechas");
  await expect(hasta).toHaveAttribute("aria-describedby", "error-intervalo-fechas");
  await hasta.fill("2026-03-12");
  await expect(tarjetas).toHaveCount(1);

  await page.setViewportSize({ width: 1920, height: 1080 });
  await expect(tarjetas).toHaveCount(1);
  let dimensiones = await page.evaluate(() => ({
    viewport: window.innerWidth,
    contenido: document.documentElement.scrollWidth,
  }));
  expect(dimensiones).toEqual({ viewport: 1920, contenido: expect.any(Number) });
  expect(dimensiones.contenido).toBeLessThanOrEqual(dimensiones.viewport);

  await page.getByRole("button", { name: "Limpiar filtros", exact: true }).click();
  await expect(tarjetas).toHaveCount(4);
  await page.setViewportSize({ width: 1120, height: 1080 });
  await expect(tarjetas).toHaveCount(4);
  dimensiones = await page.evaluate(() => {
    const campoBuscar = document.querySelector(".mis-partidos-busqueda-campo").getBoundingClientRect();
    const campoDesde = document.querySelector("#fecha-desde-partidos").getBoundingClientRect();
    return {
      viewport: window.innerWidth,
      contenido: document.documentElement.scrollWidth,
      buscarTop: Math.round(campoBuscar.top),
      desdeTop: Math.round(campoDesde.top),
      columnas: getComputedStyle(document.querySelector(".mis-partidos-filtros")).gridTemplateColumns.split(" ").length,
    };
  });
  expect(dimensiones.contenido).toBeLessThanOrEqual(dimensiones.viewport);
  expect(dimensiones.buscarTop).toBe(dimensiones.desdeTop);
  expect(dimensiones.columnas).toBe(3);

  await page.setViewportSize({ width: 1080, height: 1080 });
  await expect(tarjetas).toHaveCount(4);
  dimensiones = await page.evaluate(() => {
    const campoBuscar = document.querySelector(".mis-partidos-busqueda-campo").getBoundingClientRect();
    const campoDesde = document.querySelector("#fecha-desde-partidos").getBoundingClientRect();
    return {
      viewport: window.innerWidth,
      contenido: document.documentElement.scrollWidth,
      buscarBottom: Math.round(campoBuscar.bottom),
      desdeTop: Math.round(campoDesde.top),
      columnas: getComputedStyle(document.querySelector(".mis-partidos-filtros")).gridTemplateColumns.split(" ").length,
    };
  });
  expect(dimensiones.contenido).toBeLessThanOrEqual(dimensiones.viewport);
  expect(dimensiones.buscarBottom).toBeLessThan(dimensiones.desdeTop);
  expect(dimensiones.columnas).toBe(1);

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(tarjetas).toHaveCount(4);
  dimensiones = await page.evaluate(() => ({
    viewport: window.innerWidth,
    contenido: document.documentElement.scrollWidth,
  }));
  expect(dimensiones.viewport).toBe(390);
  expect(dimensiones.contenido).toBeLessThanOrEqual(dimensiones.viewport);
  await expect(desde).toBeVisible();
  await expect(hasta).toBeVisible();
});
