import { randomUUID } from "node:crypto";
import { chromium, expect, test } from "@playwright/test";
import { iniciarStackLogin } from "./fixture-login.mjs";
import { aislarNavegacion, claveFicticia, rellenarRegistro } from "./fixture-registro.mjs";

const rutaSesion = "/api/v1/auth/sesion";
const rutaLogout = "/api/v1/auth/logout";
let app;

test.beforeAll(async () => { app = await iniciarStackLogin(); });
test.afterAll(async () => { await app?.cerrar(); });

async function registrar(page) {
  const correo = "cierre-" + randomUUID() + "@example.test";
  await page.goto(app.url + "/registro");
  const { enviar } = await rellenarRegistro(page, { correo });
  const alta = page.waitForResponse((response) =>
    new URL(response.url()).pathname === "/api/v1/auth/registro");
  await enviar.click();
  expect((await alta).status()).toBe(201);
  await expect(page.getByText("Tu cuenta se ha creado correctamente.")).toBeVisible();
  return correo;
}

async function iniciarSesion(page, correo) {
  await page.goto(app.url + "/login");
  await page.getByLabel("Correo electrónico", { exact: true }).fill(correo);
  await page.getByLabel("Contraseña", { exact: true }).fill(claveFicticia);
  const login = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/v1/auth/login");
  await page.getByRole("button", { name: "Iniciar sesión", exact: true }).click();
  expect((await login).status()).toBe(200);
  await expect(page).toHaveURL(app.url + "/app");
  await expect(page.getByRole("heading", { name: "Panel principal", exact: true })).toBeVisible();
}

async function cerrarSesion(page) {
  const respuesta = page.waitForResponse((response) => new URL(response.url()).pathname === rutaLogout);
  await page.getByRole("button", { name: "Cerrar sesión", exact: true }).click();
  const cierre = await respuesta;
  expect(cierre.request().method()).toBe("POST");
  expect(cierre.status()).toBe(204);
  expect(cierre.headers()["cache-control"]).toBe("no-store");
  expect(cierre.headers()["content-length"] ?? "0").toBe("0");
  await expect(page).toHaveURL(app.url + "/");
}

async function comprobarLoginSinPanel(page) {
  await expect(page).toHaveURL(app.url + "/login");
  await expect(page.getByRole("heading", { name: "Iniciar sesión", exact: true })).toBeVisible();
  await expect(page.locator(".panel-layout")).toHaveCount(0);
}

test("CE2E01 revoca el contexto actual y conserva la segunda sesión, historial y nuevo login", async ({
  page, context, browser,
}) => {
  await aislarNavegacion(page, app.url);
  const segundoContexto = await browser.newContext({ serviceWorkers: "block" });
  try {
    const segundo = await segundoContexto.newPage();
    await aislarNavegacion(segundo, app.url);
    const correo = await registrar(page);
    await iniciarSesion(page, correo);
    await iniciarSesion(segundo, correo);
    expect((await context.cookies(app.url)).some(({ name }) => name === "bmvision_sesion")).toBe(true);
    expect((await segundoContexto.cookies(app.url)).some(({ name }) => name === "bmvision_sesion")).toBe(true);

    await page.getByRole("link", { name: "Mis partidos", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Mis partidos", exact: true })).toBeVisible();
    await page.getByRole("link", { name: "Mi perfil", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Mi perfil", exact: true })).toBeVisible();
    await cerrarSesion(page);
    expect((await context.cookies(app.url)).some(({ name }) => name === "bmvision_sesion")).toBe(false);

    await page.evaluate(() => {
      window.hu05PanelRestaurado = false;
      new MutationObserver((mutaciones) => {
        for (const { addedNodes } of mutaciones) {
          for (const nodo of addedNodes) {
            if (nodo instanceof Element && (nodo.matches(".panel-layout") || nodo.querySelector(".panel-layout"))) {
              window.hu05PanelRestaurado = true;
            }
          }
        }
      }).observe(document.body, { childList: true, subtree: true });
    });
    const rechazoAlVolver = page.waitForResponse((response) =>
      new URL(response.url()).pathname === rutaSesion && response.status() === 401);
    await page.goBack();
    await rechazoAlVolver;
    await comprobarLoginSinPanel(page);
    expect(await page.evaluate(() => window.hu05PanelRestaurado)).toBe(false);

    const rechazoDirecto = page.waitForResponse((response) =>
      new URL(response.url()).pathname === rutaSesion && response.status() === 401);
    await page.goto(app.url + "/app");
    await rechazoDirecto;
    await comprobarLoginSinPanel(page);

    const sesionConservada = segundo.waitForResponse((response) =>
      new URL(response.url()).pathname === rutaSesion && response.status() === 200);
    await segundo.reload();
    await sesionConservada;
    await expect(segundo).toHaveURL(app.url + "/app");
    await expect(segundo.getByRole("heading", { name: "Panel principal", exact: true })).toBeVisible();

    await iniciarSesion(page, correo);
    expect((await context.cookies(app.url)).some(({ name }) => name === "bmvision_sesion")).toBe(true);
  } finally {
    await segundoContexto.close();
  }
});

test("CE2E02 navegación entre documentos y restauración BFCache real si el motor la realiza", async ({
  browser, browserName,
}, testInfo) => {
  // Playwright deshabilita BFCache por defecto en Chromium.
  const navegadorPropio = browserName === "chromium"
    ? await chromium.launch({ ignoreDefaultArgs: ["--disable-back-forward-cache"] })
    : null;
  const contexto = await (navegadorPropio ?? browser).newContext({ serviceWorkers: "block" });
  try {
    const original = await contexto.newPage();
    await aislarNavegacion(original, app.url);
    await original.addInitScript(() => {
      window.addEventListener("pageshow", ({ persisted }) => {
        window.hu05RestauracionDocumento = {
          ruta: location.pathname,
          persisted,
          panelPresente: document.querySelector(".panel-layout") !== null,
        };
      });
    });
    const correo = await registrar(original);
    await iniciarSesion(original, correo);
    await original.goto(app.url + "/");
    const auxiliar = await contexto.newPage();
    await auxiliar.goto(app.url + "/app");
    await expect(auxiliar.getByRole("heading", { name: "Panel principal", exact: true })).toBeVisible();
    await cerrarSesion(auxiliar);
    await auxiliar.close();

    const rechazo = original.waitForResponse((response) =>
      new URL(response.url()).pathname === rutaSesion && response.status() === 401);
    await original.goBack({ waitUntil: "commit" });
    await rechazo;
    await comprobarLoginSinPanel(original);
    const restauracion = await original.waitForFunction(() => window.hu05RestauracionDocumento);
    const resultado = await restauracion.jsonValue();
    await testInfo.attach("restauracion-documento.json", {
      body: JSON.stringify(resultado),
      contentType: "application/json",
    });
    expect(resultado.ruta).toBe("/app");
    expect(resultado.panelPresente).toBe(false);
    testInfo.annotations.push({
      type: "BFCache real",
      description: resultado.persisted ? "pageshow.persisted=true" : "No observada; el motor recargó el documento.",
    });
  } finally {
    try {
      await contexto.close();
    } finally {
      await navegadorPropio?.close();
    }
  }
});
