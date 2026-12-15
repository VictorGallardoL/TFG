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
  primero: "000000000000000000000003",
  segundo: "000000000000000000000002",
  tercero: "000000000000000000000001",
};
const partidosOrdenados = [
  {
    id: ids.primero,
    equipoLocal: "Atlético de Málaga",
    equipoVisitante: "Balonmano Águilas",
    fecha: "2026-03-10",
  },
  {
    id: ids.segundo,
    equipoLocal: "Club Unión Deportiva",
    equipoVisitante: "Balonmano Ciudad Real",
    fecha: "2026-03-10",
  },
  {
    id: ids.tercero,
    equipoLocal: "Élite Logroño",
    equipoVisitante: "Deportivo Gijón",
    fecha: "2026-02-10",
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
      return respuestaJson(route, 200, { partidos: estado.partidos[estado.cuenta] ?? estado.partidos });
    }
    if (pathname === "/api/v1/auth/logout" && request.method() === "POST") {
      if (estado.logout) return estado.logout(route);
      return route.fulfill({ status: 204, headers: { "Cache-Control": "no-store" } });
    }
    const idDetalle = /^\/api\/v1\/partidos\/([a-f\d]{24})$/i.exec(pathname);
    if (idDetalle && request.method() === "GET") {
      const partido = Object.values(estado.partidos).flat().find(({ id }) => id === idDetalle[1]);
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
  await expect(page.getByRole("heading", { name: "Mis partidos", exact: true })).toBeVisible();
  await expect(page.locator(".mis-partidos-seccion")).toHaveAttribute("aria-busy", "false");
  if (numeroPartidos === 0) {
    await expect(page.getByRole("heading", { name: "Aún no tienes partidos", exact: true })).toBeVisible();
  } else {
    await expect(page.getByRole("searchbox", buscador())).toBeVisible();
  }
  await expect(page.locator(".mis-partidos-tarjeta")).toHaveCount(numeroPartidos);
}

async function registrarCuentaYPartidos(page, url, partidos) {
  const correo = `hu15-${randomUUID()}@example.test`;
  await page.goto(`${url}/registro`);
  const formulario = await rellenarRegistro(page, {
    nombre: "Cuenta ficticia HU-15",
    correo,
    clave: claveFicticia,
  });
  const registro = page.waitForResponse((response) =>
    new URL(response.url()).pathname === "/api/v1/auth/registro"
    && response.request().method() === "POST");
  await formulario.enviar.click();
  expect((await registro).status()).toBe(201);
  await expect(page.getByRole("status")).toContainText("Tu cuenta se ha creado correctamente.");

  await page.goto(`${url}/login`);
  await page.getByLabel("Correo electrónico", { exact: true }).fill(correo);
  await page.getByLabel("Contraseña", { exact: true }).fill(claveFicticia);
  const inicioSesion = page.waitForResponse((response) =>
    new URL(response.url()).pathname === "/api/v1/auth/login"
    && response.request().method() === "POST");
  await page.getByRole("button", { name: "Iniciar sesión", exact: true }).click();
  expect((await inicioSesion).status()).toBe(200);
  await expect(page).toHaveURL(`${url}/app`);

  const estados = await page.evaluate(async (datos) => {
    const csrf = await fetch("/api/v1/auth/csrf", { cache: "no-store" });
    if (!csrf.ok) throw new Error(`CSRF respondió ${csrf.status}`);
    const { token } = await csrf.json();
    const resultados = [];
    for (const partido of datos) {
      const respuesta = await fetch("/api/v1/partidos", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-CSRF-Token": token },
        body: JSON.stringify(partido),
      });
      resultados.push(respuesta.status);
    }
    return resultados;
  }, partidos);
  expect(estados).toEqual(partidos.map(() => 201));
}

test.beforeAll(async () => { frontend = await iniciarFrontendAislado(); });
test.afterAll(async () => { await frontend?.cerrar(); });

test("CP01 · filtra por equipo local y visitante sin otra consulta GET (CA01)", async ({ page }) => {
  const stack = await iniciarStackLogin();
  const partidosReales = [
    { equipoLocal: "Atlético de Málaga", equipoVisitante: "Balonmano Águilas", fecha: "2026-03-10" },
    { equipoLocal: "Club Unión Deportiva", equipoVisitante: "Balonmano Ciudad Real", fecha: "2026-02-10" },
  ];
  try {
    await aislarNavegacion(page, stack.url);
    await registrarCuentaYPartidos(page, stack.url, partidosReales);
    let solicitudesListado = 0;
    page.on("request", (request) => {
      const url = new URL(request.url());
      if (request.method() === "GET" && url.pathname === rutaPartidos) solicitudesListado += 1;
    });
    await page.goto(`${stack.url}/app/partidos`);
    await expect(page.getByRole("heading", { name: "Mis partidos", exact: true })).toBeVisible();
    await expect(page.locator(".mis-partidos-seccion")).toHaveAttribute("aria-busy", "false");
    const campo = page.getByRole("searchbox", buscador());
    await expect(campo).toBeVisible();
    await expect(page.locator(".mis-partidos-tarjeta")).toHaveCount(2);

    const solicitudesIniciales = solicitudesListado;
    await campo.fill("Málaga");
    await expect(page.locator(".mis-partidos-tarjeta")).toHaveCount(1);
    await expect(page.locator(".mis-partidos-tarjeta")).toContainText("Atlético de Málaga");
    expect(solicitudesListado).toBe(solicitudesIniciales);

    await campo.fill("Ciudad");
    await expect(page.locator(".mis-partidos-tarjeta")).toHaveCount(1);
    await expect(page.locator(".mis-partidos-tarjeta")).toContainText("Balonmano Ciudad Real");
    expect(solicitudesListado).toBe(solicitudesIniciales);
  } finally {
    await stack.cerrar();
  }
});

test("CP02 · normaliza mayúsculas, acentos y espacios exteriores (CA02)", async ({ page }) => {
  await abrirListado(page, { cuenta: "cuenta-a", partidos: partidosOrdenados }, partidosOrdenados.length);
  const campo = page.getByRole("searchbox", buscador());
  await campo.fill("  ATLETICO  ");
  await expect(page.locator(".mis-partidos-tarjeta")).toHaveCount(1);
  await expect(page.locator(".mis-partidos-tarjeta")).toContainText("Atlético de Málaga");
  await campo.fill("  balonmano CIUDAD real  ");
  await expect(page.locator(".mis-partidos-tarjeta")).toHaveCount(1);
  await expect(page.locator(".mis-partidos-tarjeta")).toContainText("Balonmano Ciudad Real");
});

test("CP03 · informa cero resultados y ofrece limpiar la consulta (CA03)", async ({ page }) => {
  await abrirListado(page, { cuenta: "cuenta-a", partidos: partidosOrdenados }, partidosOrdenados.length);
  await page.getByRole("searchbox", buscador()).fill("Waterpolo");
  await expect(page.getByText("0 resultados encontrados", { exact: true })).toBeVisible();
  await expect(page.getByText("No hay partidos que coincidan con tu búsqueda.", { exact: true })).toBeVisible();
  await expect(page.locator(".mis-partidos-sin-coincidencias button")).toBeVisible();
});

test("CP04 · distingue cuenta sin partidos de una búsqueda vacía (CA04)", async ({ page }) => {
  const estado = { cuenta: "cuenta-a", partidos: [] };
  await abrirListado(page, estado, 0);
  await expect(page.getByRole("searchbox", buscador())).toHaveCount(0);

  estado.partidos = partidosOrdenados;
  await page.reload();
  await expect(page.locator(".mis-partidos-seccion")).toHaveAttribute("aria-busy", "false");
  await expect(page.getByRole("searchbox", buscador())).toBeVisible();
  await expect(page.locator(".mis-partidos-tarjeta")).toHaveCount(partidosOrdenados.length);
  await page.getByRole("searchbox", buscador()).fill("Sin coincidencias");
  await expect(page.locator(".mis-partidos-tarjeta")).toHaveCount(0);
  await expect(page.getByText("No hay partidos que coincidan con tu búsqueda.", { exact: true })).toBeVisible();
  await expect(page.getByRole("searchbox", buscador())).toBeVisible();
});

test("CP05 · limpia la búsqueda y conserva el orden original (CA05)", async ({ page }) => {
  await abrirListado(page, { cuenta: "cuenta-a", partidos: partidosOrdenados }, partidosOrdenados.length);
  const tarjetas = page.locator(".mis-partidos-tarjeta");
  const ordenInicial = await tarjetas.evaluateAll((enlaces) => enlaces.map((enlace) => enlace.getAttribute("href")));
  expect(ordenInicial).toEqual(partidosOrdenados.map((partido) => `/app/partidos/${partido.id}`));

  const campo = page.getByRole("searchbox", buscador());
  await campo.fill("Atlético");
  await expect(tarjetas).toHaveCount(1);
  await page.getByRole("button", { name: "Limpiar búsqueda", exact: true }).click();
  await expect(campo).toHaveValue("");
  await expect(tarjetas).toHaveCount(partidosOrdenados.length);
  const ordenRestaurado = await tarjetas.evaluateAll((enlaces) => enlaces.map((enlace) => enlace.getAttribute("href")));
  expect(ordenRestaurado).toEqual(ordenInicial);
});

test("CP06 · conserva privacidad, reinicia búsqueda y permite teclado y responsive (CA06)", async ({ page }) => {
  const logoutIniciado = diferida();
  const liberarLogout = diferida();
  const estado = {
    cuenta: "cuenta-a",
    partidos: {
      "cuenta-a": [{ ...partidosOrdenados[0], equipoLocal: "Privado A Local", equipoVisitante: "Privado A Visitante" }],
      "cuenta-b": [{ ...partidosOrdenados[1], equipoLocal: "Privado B Local", equipoVisitante: "Privado B Visitante" }],
    },
    logout: async (route) => {
      logoutIniciado.resolver();
      await liberarLogout.promesa;
      estado.cuenta = "cuenta-b";
      return respuestaJson(route, 503, { mensaje: "Error de red." });
    },
  };
  await abrirListado(page, estado, 1);

  await page.setViewportSize({ width: 1920, height: 1080 });
  await expect(page.locator(".mis-partidos-seccion")).toHaveAttribute("aria-busy", "false");
  await expect(page.locator(".mis-partidos-tarjeta")).toHaveCount(1);
  const tarjetaA = page.locator(".mis-partidos-tarjeta");
  await tarjetaA.focus();
  await expect(tarjetaA).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(`${frontend.url}/app/partidos/${ids.primero}`);
  await expect(page.getByRole("heading", { name: "Detalle del partido", exact: true })).toBeVisible();
  await page.getByRole("link", { name: "Volver a Mis partidos", exact: true }).click();
  await expect(page).toHaveURL(`${frontend.url}/app/partidos`);
  await expect(page.locator(".mis-partidos-seccion")).toHaveAttribute("aria-busy", "false");
  await expect(page.locator(".mis-partidos-tarjeta")).toHaveCount(1);

  const campo = page.getByRole("searchbox", buscador());
  await campo.focus();
  await page.keyboard.type("Privado A");
  await expect(campo).toHaveValue("Privado A");
  await expect(page.locator(".mis-partidos-tarjeta")).toHaveCount(1);
  const limpiar = page.getByRole("button", { name: "Limpiar búsqueda", exact: true });
  await page.keyboard.press("Tab");
  await expect(limpiar).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(campo).toHaveValue("");
  await expect(page.locator(".mis-partidos-tarjeta")).toHaveCount(1);
  await campo.fill("Privado A");
  await expect(page.locator(".mis-partidos-tarjeta")).toHaveCount(1);
  await page.getByRole("button", { name: "Cerrar sesión", exact: true }).click();
  await logoutIniciado.promesa;
  await expect(page.getByText("Cierre de sesión en curso.", { exact: true })).toBeVisible();
  await expect(page.getByText("Privado A Local", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("searchbox", buscador())).toHaveCount(0);
  liberarLogout.resolver();
  await expect(page.getByText("No se pudo cerrar tu sesión. Inténtalo de nuevo.", { exact: true })).toBeVisible();
  await expect(page.locator(".mis-partidos-seccion")).toHaveAttribute("aria-busy", "false");
  await expect(page.getByText("Privado A Local", { exact: true })).toHaveCount(0);
  await expect(page.getByText("Privado B Local", { exact: true })).toBeVisible();
  await expect(page.getByRole("searchbox", buscador())).toHaveValue("");
  await expect(page.locator(".mis-partidos-tarjeta")).toHaveCount(1);

  const dimensionesEscritorio = await page.evaluate(() => ({
    viewport: window.innerWidth,
    contenido: document.documentElement.scrollWidth,
  }));
  expect(dimensionesEscritorio.viewport).toBe(1920);
  expect(dimensionesEscritorio.contenido).toBeLessThanOrEqual(dimensionesEscritorio.viewport);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator(".mis-partidos-seccion")).toHaveAttribute("aria-busy", "false");
  await expect(page.locator(".mis-partidos-tarjeta")).toHaveCount(1);
  const dimensionesMovil = await page.evaluate(() => ({
    viewport: window.innerWidth,
    contenido: document.documentElement.scrollWidth,
  }));
  expect(dimensionesMovil.viewport).toBe(390);
  expect(dimensionesMovil.contenido).toBeLessThanOrEqual(dimensionesMovil.viewport);
});
