import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { iniciarStackLogin } from "./fixture-login.mjs";

const clave = "BmvisionHU09!2026";
let stack;

function correoAleatorio() {
  return `hu09-${randomUUID()}@example.test`;
}

async function abrirCuenta(browser, correo = correoAleatorio()) {
  const context = await browser.newContext({ locale: "es-ES", viewport: { width: 1920, height: 1080 } });
  const page = await context.newPage();
  await page.goto(`${stack.url}/registro`);
  await page.locator('input[name="nombre"]').fill("Cuenta ficticia HU09");
  await page.locator('input[name="correo"]').fill(correo);
  await page.locator('input[name="contrasena"]').fill(clave);
  await page.locator('input[name="confirmacion"]').fill(clave);
  await page.getByRole("button", { name: "Crear cuenta" }).click();
  await expect(page.getByRole("status")).toContainText("Tu cuenta se ha creado correctamente.");
  await iniciarSesion(page, correo);
  return { context, page, correo };
}

async function iniciarSesion(page, correo) {
  await page.goto(`${stack.url}/login`);
  await page.locator('input[name="correo"]').fill(correo);
  await page.locator('input[name="contrasena"]').fill(clave);
  await page.getByRole("button", { name: "Iniciar sesión" }).click();
  await page.waitForURL((url) => url.pathname === "/app");
  await expect(page.getByRole("heading", { name: "Partidos recientes" })).toBeVisible();
}

async function registrarPartidos(page, partidos) {
  const estados = await page.evaluate(async (datos) => {
    const csrf = await fetch("/api/v1/auth/csrf", { cache: "no-store" });
    if (!csrf.ok) throw new Error(`CSRF respondió ${csrf.status}`);
    const { token } = await csrf.json();
    const respuestas = [];
    for (const partido of datos) {
      const response = await fetch("/api/v1/partidos", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-CSRF-Token": token },
        body: JSON.stringify(partido),
      });
      respuestas.push(response.status);
    }
    return respuestas;
  }, partidos);
  expect(estados).toEqual(partidos.map(() => 201));
}

function datosPartido(nombre, fecha, extras = {}) {
  return {
    equipoLocal: `${nombre} Local`,
    equipoVisitante: `${nombre} Visitante`,
    fecha,
    ...extras,
  };
}

async function esperarPanel(page) {
  await page.goto(`${stack.url}/app`);
  await expect(page.getByRole("heading", { name: "Partidos recientes" })).toBeVisible();
}

test.beforeAll(async () => { stack = await iniciarStackLogin(); });
test.afterAll(async () => { await stack?.cerrar(); });

test("CP01 muestra tres partidos propios por fecha y desempate determinista", async ({ browser }) => {
  const cuentaA = await abrirCuenta(browser);
  const cuentaB = await abrirCuenta(browser);
  try {
    await registrarPartidos(cuentaA.page, [
      datosPartido("Antiguo", "2026-02-20"),
      datosPartido("Empate inferior", "2026-03-20"),
      datosPartido("Empate superior", "2026-03-20"),
      datosPartido("Más reciente", "2026-03-25"),
    ]);
    await registrarPartidos(cuentaB.page, [datosPartido("Privado de otra cuenta", "2026-03-28")]);

    const listadoReal = await cuentaA.page.evaluate(async () => {
      const respuesta = await fetch("/api/v1/partidos", { cache: "no-store" });
      const cuerpo = await respuesta.json();
      return {
        cacheControl: respuesta.headers.get("cache-control"),
        ids: cuerpo.partidos.slice(0, 3).map((partido) => partido.id),
      };
    });
    expect(listadoReal.cacheControl).toBe("no-store");
    await esperarPanel(cuentaA.page);
    const tarjetas = cuentaA.page.locator(".mis-partidos-tarjeta");
    await expect(tarjetas).toHaveCount(3);
    await expect(tarjetas.nth(0)).toContainText("Más reciente Local");
    await expect(tarjetas.nth(1)).toContainText("Empate superior Local");
    await expect(tarjetas.nth(2)).toContainText("Empate inferior Local");
    await expect(cuentaA.page.getByText("Antiguo Local")).toHaveCount(0);
    await expect(cuentaA.page.getByText("Privado de otra cuenta Local")).toHaveCount(0);
    const idsTarjetas = await tarjetas.evaluateAll((links) => links.map((link) => link.href.split("/").at(-1)));
    expect(idsTarjetas).toEqual(listadoReal.ids);
  } finally {
    await cuentaA.context.close();
    await cuentaB.context.close();
  }
});

test("CP02 presenta cero, uno y dos partidos con registro en estado vacío", async ({ browser }) => {
  const vacia = await abrirCuenta(browser);
  const una = await abrirCuenta(browser);
  const dos = await abrirCuenta(browser);
  try {
    await registrarPartidos(una.page, [datosPartido("Único", "2026-03-12")]);
    await registrarPartidos(dos.page, [
      datosPartido("Primero", "2026-03-12"),
      datosPartido("Segundo", "2026-03-10"),
    ]);

    await esperarPanel(vacia.page);
    await expect(vacia.page.getByRole("heading", { name: "Aún no tienes partidos" })).toBeVisible();
    await expect(vacia.page.getByRole("link", { name: "Registrar partido" })).toHaveAttribute("href", "/app/partidos/nuevo");
    await esperarPanel(una.page);
    await expect(una.page.locator(".mis-partidos-tarjeta")).toHaveCount(1);
    await esperarPanel(dos.page);
    await expect(dos.page.locator(".mis-partidos-tarjeta")).toHaveCount(2);
  } finally {
    await Promise.all([vacia.context.close(), una.context.close(), dos.context.close()]);
  }
});

test("CP03 navega desde tarjetas al detalle y al listado completo", async ({ browser }) => {
  const cuenta = await abrirCuenta(browser);
  try {
    await registrarPartidos(cuenta.page, [
      datosPartido("Navegación A", "2026-03-12"),
      datosPartido("Navegación B", "2026-03-10"),
    ]);
    await esperarPanel(cuenta.page);
    const tarjetas = cuenta.page.locator(".mis-partidos-tarjeta");
    for (const [indice, nombre] of ["Navegación A", "Navegación B"].entries()) {
      const tarjeta = tarjetas.nth(indice);
      const href = await tarjeta.getAttribute("href");
      await tarjeta.click();
      await expect(cuenta.page).toHaveURL(`${stack.url}${href}`);
      await expect(cuenta.page.getByRole("heading", { name: "Detalle del partido" })).toBeVisible();
      await expect(cuenta.page.getByText(`${nombre} Local`)).toBeVisible();
      await cuenta.page.getByRole("link", { name: "Volver a Mis partidos" }).click();
      await expect(cuenta.page.getByRole("heading", { name: "Mis partidos" })).toBeVisible();
      await cuenta.page.getByRole("link", { name: "Panel principal" }).click();
      await expect(cuenta.page.getByRole("heading", { name: "Partidos recientes" })).toBeVisible();
    }
    await cuenta.page.getByRole("link", { name: "Ver todos los partidos" }).click();
    await expect(cuenta.page).toHaveURL(`${stack.url}/app/partidos`);
    await expect(cuenta.page.getByRole("heading", { name: "Mis partidos" })).toBeVisible();
    await expect(cuenta.page.locator(".mis-partidos-tarjeta")).toHaveCount(2);
  } finally {
    await cuenta.context.close();
  }
});

test("CP04 refleja edición y eliminación al volver al panel tras una nueva consulta", async ({ browser }) => {
  const cuenta = await abrirCuenta(browser);
  try {
    await registrarPartidos(cuenta.page, [
      datosPartido("Editar", "2026-03-12"),
      datosPartido("Eliminar", "2026-03-10"),
    ]);
    await esperarPanel(cuenta.page);
    await cuenta.page.locator(".mis-partidos-tarjeta").filter({ hasText: "Editar Local" }).click();
    await cuenta.page.getByRole("link", { name: "Editar partido" }).click();
    await cuenta.page.getByLabel("Equipo local", { exact: true }).fill("Editado Local");
    await cuenta.page.getByRole("button", { name: "Guardar cambios" }).click();
    await expect(cuenta.page.getByRole("heading", { name: "Detalle del partido" })).toBeVisible();
    await cuenta.page.getByRole("link", { name: "Volver a Mis partidos" }).click();
    await cuenta.page.getByRole("link", { name: "Panel principal" }).click();
    await expect(cuenta.page.locator(".mis-partidos-tarjeta").filter({ hasText: "Editado Local" })).toHaveCount(1);

    await cuenta.page.locator(".mis-partidos-tarjeta").filter({ hasText: "Eliminar Local" }).click();
    await cuenta.page.getByRole("button", { name: "Eliminar partido" }).click();
    await expect(cuenta.page.getByRole("alertdialog")).toBeVisible();
    await cuenta.page.getByRole("alertdialog").getByRole("button", { name: "Eliminar partido" }).click();
    await expect(cuenta.page.getByRole("heading", { name: "Mis partidos" })).toBeVisible();
    await cuenta.page.getByRole("link", { name: "Panel principal" }).click();
    await expect(cuenta.page.locator(".mis-partidos-tarjeta")).toHaveCount(1);
    await expect(cuenta.page.getByText("Eliminar Local")).toHaveCount(0);
    await expect(cuenta.page.getByText("Editado Local")).toBeVisible();
  } finally {
    await cuenta.context.close();
  }
});

test("CP05 reintenta errores, revalida 401 y descarta datos tras logout/cambio de cuenta", async ({ browser }) => {
  const cuentaA = await abrirCuenta(browser);
  const cuentaB = await abrirCuenta(browser);
  let liberacionAntigua;
  let errorEntregaObsoleta;
  try {
    await registrarPartidos(cuentaA.page, [datosPartido("Privado A", "2026-03-12")]);
    await registrarPartidos(cuentaB.page, [datosPartido("Privado B", "2026-03-11")]);

    let fallar = true;
    await cuentaA.page.route(`${stack.url}/api/v1/partidos`, async (route) => {
      if (route.request().method() === "GET" && fallar) {
        await route.abort("failed");
        return;
      }
      await route.continue();
    });
    await cuentaA.page.goto(`${stack.url}/app/partidos`);
    await expect(cuentaA.page.locator(".partido-mensaje-error")).toContainText("No se pudo cargar");
    fallar = false;
    await cuentaA.page.getByRole("button", { name: "Comprobar sesión de nuevo" }).click();
    await expect(cuentaA.page.locator(".mis-partidos-tarjeta")).toContainText("Privado A Local");
    await cuentaA.page.unroute(`${stack.url}/api/v1/partidos`);

    let respuestaAntiguaLista;
    const retenerAntigua = new Promise((resolver) => { respuestaAntiguaLista = resolver; });
    const bloqueoAntiguo = new Promise((resolver) => { liberacionAntigua = resolver; });
    let retuvoUna = false;
    await cuentaA.page.route(`${stack.url}/api/v1/partidos`, async (route) => {
      if (route.request().method() !== "GET" || retuvoUna) {
        await route.continue();
        return;
      }
      retuvoUna = true;
      const response = await route.fetch();
      respuestaAntiguaLista();
      await bloqueoAntiguo;
      try { await route.fulfill({ response }); } catch (error) { errorEntregaObsoleta = error; }
    });
    await cuentaA.page.goto(`${stack.url}/app`);
    await retenerAntigua;
    await cuentaA.page.getByRole("button", { name: "Cerrar sesión" }).click();
    await expect(cuentaA.page.getByText("Privado A Local")).toHaveCount(0);
    await cuentaA.page.waitForURL(`${stack.url}/`);
    await iniciarSesion(cuentaA.page, cuentaB.correo);
    await expect(cuentaA.page.getByText("Privado B Local")).toBeVisible();
    liberacionAntigua();
    await expect(cuentaA.page.getByText("Privado A Local")).toHaveCount(0);

    await cuentaA.page.unroute(`${stack.url}/api/v1/partidos`);
    const sesiones = [];
    const respuestasLista = [];
    cuentaA.page.on("request", (request) => {
      if (new URL(request.url()).pathname === "/api/v1/auth/sesion" && request.method() === "GET") sesiones.push(request);
    });
    cuentaA.page.on("response", (response) => {
      if (new URL(response.url()).pathname === "/api/v1/partidos" && response.request().method() === "GET") respuestasLista.push(response.status());
    });
    let expirado = false;
    await cuentaA.page.route(`${stack.url}/api/v1/partidos`, async (route) => {
      if (route.request().method() === "GET" && !expirado) {
        expirado = true;
        await stack.caducarSesiones(cuentaB.correo);
      }
      await route.continue();
    });
    const sesionesAntes = sesiones.length;
    await cuentaA.page.reload();
    await expect(cuentaA.page).toHaveURL(`${stack.url}/login`);
    expect(respuestasLista).toContain(401);
    expect(sesiones.length - sesionesAntes).toBeGreaterThanOrEqual(2);
    await expect(cuentaA.page.getByText("Privado B Local")).toHaveCount(0);
  } finally {
    liberacionAntigua?.();
    await Promise.all([cuentaA.context.close(), cuentaB.context.close()]);
    if (errorEntregaObsoleta) console.warn("La petición obsoleta abortada se descartó:", errorEntregaObsoleta.message);
  }
});

test("CP06 adapta escritorio/móvil, permite teclado y distingue 0-0 de marcador desconocido", async ({ browser }) => {
  const cuenta = await abrirCuenta(browser);
  try {
    await registrarPartidos(cuenta.page, [
      datosPartido("Cero", "2026-03-12", { marcador: { local: 0, visitante: 0 } }),
      datosPartido("Desconocido", "2026-03-10"),
      datosPartido("Resultado", "2026-03-08", { marcador: { local: 2, visitante: 1 } }),
    ]);
    await esperarPanel(cuenta.page);
    await expect(cuenta.page.locator(".mis-partidos-tarjeta")).toHaveCount(3);
    const escritorio = await cuenta.page.evaluate(() => {
      const tarjetas = [...document.querySelectorAll(".mis-partidos-tarjeta")].map((elemento) => {
        const rect = elemento.getBoundingClientRect();
        return { x: rect.x, y: rect.y, width: rect.width };
      });
      return { ancho: innerWidth, alto: innerHeight, scroll: document.documentElement.scrollWidth, tarjetas };
    });
    expect(escritorio.ancho).toBe(1920);
    expect(escritorio.alto).toBe(1080);
    expect(escritorio.scroll).toBeLessThanOrEqual(1920);
    expect(new Set(escritorio.tarjetas.map(({ y }) => y)).size).toBe(1);
    await expect(cuenta.page.getByLabel("Marcador: 0 a 0")).toBeVisible();
    await expect(cuenta.page.getByText("Sin marcador")).toBeVisible();

    await cuenta.page.keyboard.press("Control+Home");
    let tarjetaEnFoco = false;
    for (let intento = 0; intento < 30 && !tarjetaEnFoco; intento += 1) {
      await cuenta.page.keyboard.press("Tab");
      tarjetaEnFoco = await cuenta.page.locator(".mis-partidos-tarjeta").first()
        .evaluate((elemento) => elemento === document.activeElement);
    }
    expect(tarjetaEnFoco).toBe(true);
    await cuenta.page.keyboard.press("Enter");
    await expect(cuenta.page).toHaveURL(/\/app\/partidos\/[a-f\d]{24}$/i);

    await esperarPanel(cuenta.page);
    await cuenta.page.setViewportSize({ width: 390, height: 844 });
    await expect(cuenta.page.locator(".mis-partidos-tarjeta")).toHaveCount(3);
    const movil = await cuenta.page.evaluate(() => {
      const tarjetas = [...document.querySelectorAll(".mis-partidos-tarjeta")].map((elemento) => {
        const rect = elemento.getBoundingClientRect();
        return { x: rect.x, y: rect.y, width: rect.width };
      });
      return { ancho: innerWidth, alto: innerHeight, scroll: document.documentElement.scrollWidth, tarjetas };
    });
    expect([movil.ancho, movil.alto]).toEqual([390, 844]);
    expect(movil.scroll).toBeLessThanOrEqual(390);
    expect(new Set(movil.tarjetas.map(({ y }) => y)).size).toBe(3);
  } finally {
    await cuenta.context.close();
  }
});
