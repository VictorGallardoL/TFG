import { expect, test } from "@playwright/test";
import { aislarNavegacion, iniciarFrontendAislado } from "./fixture-registro.mjs";

const rutaSesion = "/api/v1/auth/sesion";
const rutaLogout = "/api/v1/auth/logout";
const identidad = { usuario: { id: "usuario-ficticio-logout", rol: "USER" } };
const mensajeError = "No se pudo cerrar tu sesión. Inténtalo de nuevo.";
let app;

test.beforeAll(async () => { app = await iniciarFrontendAislado(); });
test.afterAll(async () => { await app?.cerrar(); });
test.beforeEach(async ({ page }) => {
  await aislarNavegacion(page, app.url);
  await page.route(app.url + rutaSesion, (route) => route.fulfill({ status: 200, json: identidad }));
});

function botonCerrar(page) {
  return page.getByRole("button", { name: "Cerrar sesión", exact: true });
}

function botonCerrando(page) {
  return page.getByRole("button", { name: "Cerrando sesión...", exact: true });
}

async function irAlPanel(page) {
  await page.goto(app.url + "/app");
  await expect(page.getByRole("heading", { name: "Panel principal", exact: true })).toBeVisible();
  await expect(botonCerrar(page)).toBeEnabled();
}

test("CFE01 teclado, foco visible, carga y un solo POST al cambiar de sección", async ({ page }) => {
  const liberar = Promise.withResolvers();
  const recibida = Promise.withResolvers();
  let peticiones = 0;
  await page.route(app.url + rutaLogout, async (route) => {
    peticiones++;
    recibida.resolve(route.request());
    await liberar.promise;
    await route.fulfill({ status: 204 });
  });

  try {
    await irAlPanel(page);
    await page.getByRole("link", { name: "Página de inicio", exact: true }).focus();
    await page.keyboard.press("Tab");
    const boton = botonCerrar(page);
    await expect(boton).toBeFocused();
    await expect(boton).toHaveAccessibleName("Cerrar sesión");
    expect(await boton.evaluate((nodo) => nodo.matches(":focus-visible"))).toBe(true);
    await expect(boton).toHaveCSS("outline-style", "solid");
    await page.keyboard.press("Enter");
    const peticion = await recibida.promise;
    expect(peticion.method()).toBe("POST");
    expect(peticion.postData() === null).toBe(true);
    await expect(botonCerrando(page)).toBeDisabled();
    await expect(page.getByRole("status")).toHaveText("Cierre de sesión en curso.");
    await botonCerrando(page).dispatchEvent("click");

    await page.getByRole("link", { name: "Mis partidos", exact: true }).click();
    await expect(page).toHaveURL(app.url + "/app/partidos");
    await expect(page.getByRole("heading", { name: "Mis partidos", exact: true })).toBeVisible();
    await expect(botonCerrando(page)).toBeDisabled();
    await botonCerrando(page).dispatchEvent("click");
    liberar.resolve();

    await expect(page).toHaveURL(app.url + "/");
    await expect(page.getByRole("link", { name: "Iniciar sesión", exact: true })).toBeVisible();
    await expect(botonCerrar(page)).toHaveCount(0);
    expect(peticiones).toBe(1);
  } finally {
    liberar.resolve();
  }
});

test("CFE02 un 401 intermedio no adelanta la redirección al login mientras el cierre está pendiente", async ({ page }) => {
  const liberar = Promise.withResolvers();
  const recibida = Promise.withResolvers();
  let sesionVigente = true;
  await page.route(app.url + rutaSesion, (route) => route.fulfill(sesionVigente
    ? { status: 200, json: identidad }
    : { status: 401 }));
  await page.route(app.url + rutaLogout, async (route) => {
    sesionVigente = false;
    recibida.resolve();
    await liberar.promise;
    await route.fulfill({ status: 204 });
  });

  try {
    await irAlPanel(page);
    await botonCerrar(page).click();
    await recibida.promise;
    const sesion = page.waitForResponse((response) =>
      new URL(response.url()).pathname === rutaSesion && response.status() === 401);
    await page.getByRole("link", { name: "Mi perfil", exact: true }).click();
    await sesion;
    await expect(page).toHaveURL(app.url + "/app/perfil");
    await expect(page.getByRole("status")).toHaveText("Comprobando tu sesión…");
    await expect(page.getByRole("heading", { name: "Mi perfil", exact: true })).toHaveCount(0);
    liberar.resolve();
    await expect(page).toHaveURL(app.url + "/");
  } finally {
    liberar.resolve();
  }
});

for (const [caso, intentarOtroCierre] of [
  ["evita otro POST al pulsar de nuevo", true],
  ["completa el POST original sin nueva interacción", false],
]) {
  test(`CFE07 regreso al panel con cierre pendiente: ${caso}`, async ({ page }) => {
    const liberar = Promise.withResolvers();
    const recibida = Promise.withResolvers();
    await page.addInitScript(() => {
      const fetchOriginal = window.fetch;
      window.hu05Peticiones = 0;
      window.fetch = (input, init) => {
        if (new URL(input, location.href).pathname === "/api/v1/auth/logout") {
          window.hu05Peticiones++;
        }
        return fetchOriginal(input, init);
      };
    });
    await page.route(app.url + rutaLogout, async (route) => {
      recibida.resolve();
      await liberar.promise;
      await route.fulfill({ status: 204 });
    });

    try {
      await irAlPanel(page);
      await botonCerrar(page).click();
      await recibida.promise;
      await page.getByRole("link", { name: "Página de inicio", exact: true }).click();
      await expect(page).toHaveURL(app.url + "/");
      await page.goBack();
      await expect(page).toHaveURL(app.url + "/app");
      await expect(page.getByRole("heading", { name: "Panel principal", exact: true })).toBeVisible();
      if (intentarOtroCierre) {
        await botonCerrar(page).or(botonCerrando(page)).press("Enter");
      }
      expect(await page.evaluate(() => window.hu05Peticiones)).toBe(1);
      await expect(botonCerrando(page)).toBeDisabled();
      liberar.resolve();
      await expect(page).toHaveURL(app.url + "/");
      expect(await page.evaluate(() => window.hu05Peticiones)).toBe(1);
    } finally {
      liberar.resolve();
    }
  });
}

for (const [caso, responder] of [
  ["HTTP 200 inesperado", (route) => route.fulfill({ status: 200, json: { mensaje: "DETALLE_FICTICIO" } })],
  ["HTTP 400", (route) => route.fulfill({ status: 400, json: { mensaje: "DETALLE_FICTICIO" } })],
  ["HTTP 500", (route) => route.fulfill({ status: 500, json: { mensaje: "DETALLE_FICTICIO" } })],
  ["error de conexión", (route) => route.abort("connectionfailed")],
]) {
  test(`CFE03 ${caso}: muestra error y permite reintentar`, async ({ page }) => {
    let fase = "error";
    await page.route(app.url + rutaLogout, (route) => fase === "error"
      ? responder(route)
      : route.fulfill({ status: 204 }));

    await irAlPanel(page);
    await botonCerrar(page).click();
    await expect(page.getByRole("alert")).toHaveText(mensajeError);
    await expect(page.getByRole("alert")).not.toContainText("DETALLE_FICTICIO");
    await expect(page).toHaveURL(app.url + "/app");
    await expect(page.getByRole("heading", { name: "Panel principal", exact: true })).toBeVisible();
    await expect(botonCerrar(page)).toBeEnabled();

    fase = "reintento";
    const respuesta = page.waitForResponse((response) => new URL(response.url()).pathname === rutaLogout);
    await botonCerrar(page).click();
    expect((await respuesta).status()).toBe(204);
    await expect(page).toHaveURL(app.url + "/");
  });
}

test("CFE04 plazo nativo de 15 segundos, error y reintento", async ({ page }) => {
  const liberar = Promise.withResolvers();
  const recibida = Promise.withResolvers();
  let fase = "sin-respuesta";
  await page.addInitScript(() => {
    const fetchOriginal = window.fetch;
    const timeoutOriginal = AbortSignal.timeout;
    const plazos = new WeakMap();
    AbortSignal.timeout = (plazo) => {
      const signal = timeoutOriginal.call(AbortSignal, plazo);
      plazos.set(signal, plazo);
      return signal;
    };
    window.fetch = (input, init) => {
      if (new URL(input, location.href).pathname === "/api/v1/auth/logout") {
        const inicio = performance.now();
        init.signal.addEventListener("abort", () => {
          window.hu05Abort = {
            plazo: plazos.get(init.signal),
            duracion: performance.now() - inicio,
            motivo: init.signal.reason.name,
          };
        }, { once: true });
      }
      return fetchOriginal(input, init);
    };
  });
  await page.route(app.url + rutaLogout, async (route) => {
    if (fase === "reintento") {
      await route.fulfill({ status: 204 });
      return;
    }

    recibida.resolve();
    await liberar.promise;
    await route.abort().catch(() => {});
  });

  try {
    await irAlPanel(page);
    await botonCerrar(page).click();
    await recibida.promise;
    await expect(botonCerrando(page)).toBeDisabled();
    await expect(page.getByRole("alert")).toBeEmpty();

    // El reloj virtual no adelanta el plazo interno de AbortSignal.timeout().
    const aborto = await page.waitForFunction(() => window.hu05Abort, null, { timeout: 20_000 });
    const { plazo, duracion, motivo } = await aborto.jsonValue();
    expect(plazo).toBe(15_000);
    expect(motivo).toBe("TimeoutError");
    expect(duracion).toBeGreaterThanOrEqual(14_500);
    await expect(page.getByRole("alert")).toHaveText(mensajeError);
    await expect(page).toHaveURL(app.url + "/app");
    await expect(botonCerrar(page)).toBeEnabled();

    fase = "reintento";
    liberar.resolve();
    await botonCerrar(page).click();
    await expect(page).toHaveURL(app.url + "/");
  } finally {
    liberar.resolve();
  }
});

test("CFE05 eventos BFCache simulados: la vista espera una comprobación nueva", async ({ page }) => {
  const liberar = Promise.withResolvers();
  const recibida = Promise.withResolvers();
  let fase = "sesion-vigente";
  await page.route(app.url + rutaSesion, async (route) => {
    if (fase === "sesion-vigente") {
      await route.fulfill({ status: 200, json: identidad });
      return;
    }
    recibida.resolve();
    await liberar.promise;
    await route.fulfill({ status: 401 });
  });

  try {
    await irAlPanel(page);
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true })));
    await expect(botonCerrar(page)).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "Panel principal", exact: true })).toHaveCount(0);
    fase = "sesion-revocada";
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })));
    await recibida.promise;
    await expect(page.getByRole("status")).toHaveText("Comprobando tu sesión…");
    await expect(botonCerrar(page)).toHaveCount(0);
    liberar.resolve();
    await expect(page).toHaveURL(app.url + "/login");
    await expect(page.getByRole("heading", { name: "Iniciar sesión", exact: true })).toBeVisible();
  } finally {
    liberar.resolve();
  }
});

test("CFE06 botón visible y panel sin desplazamiento horizontal", async ({ page }) => {
  for (const width of [320, 360, 768, 1280]) {
    await page.setViewportSize({ width, height: 640 });
    await irAlPanel(page);
    await expect(botonCerrar(page)).toBeInViewport({ ratio: 1 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    if (width <= 760) {
      await page.getByRole("button", { name: "Abrir navegación", exact: true }).click();
    }
    await page.getByRole("link", { name: "Mi perfil", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Mi perfil", exact: true })).toBeVisible();
    await expect(botonCerrar(page)).toBeInViewport({ ratio: 1 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
});
