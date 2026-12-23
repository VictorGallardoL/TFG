import { request as enviarHttp } from "node:http";
import { expect, test } from "@playwright/test";
import { iniciarConsultaUsuario } from "./fixture-detalle-usuario.mjs";
import { aislarNavegacion } from "./fixture-registro.mjs";

const rutaListado = "/app/usuarios";
const rutaApi = "/api/v1/usuarios";
const rutaLogout = "/api/v1/auth/logout";
const encabezado = "Detalle de usuario";
const mensajeError = "No se pudo consultar el detalle del usuario. Inténtalo de nuevo.";
let entorno;

test.beforeAll(async () => { entorno = await iniciarConsultaUsuario(); });
test.afterAll(async () => { await entorno?.cerrar(); });

function enlaceUsuarios(page) {
  return page.getByRole("link", { name: "Usuarios", exact: true });
}

function volver(page) {
  return page.getByRole("link", { name: "Volver al listado de usuarios", exact: true });
}

function detalle(page) {
  return page.getByRole("region", { name: encabezado });
}

function llamar(ruta, opciones = {}) {
  return fetch(entorno.url + ruta, { signal: AbortSignal.timeout(5000), ...opciones });
}

async function iniciarSesionApi(cuenta) {
  const respuesta = await llamar("/api/v1/auth/login", {
    method: "POST",
    headers: { Origin: entorno.url, "Content-Type": "application/json" },
    body: JSON.stringify({ correo: cuenta.correo, contrasena: entorno.contrasena }),
  });
  expect(respuesta.status).toBe(200);
  expect(await respuesta.json()).toEqual({ usuario: { id: cuenta.id, rol: cuenta.rol } });
  const cookie = respuesta.headers.get("set-cookie")?.split(";", 1)[0];
  expect(cookie?.startsWith("bmvision_sesion=")).toBe(true);
  return cookie;
}

async function iniciarSesion(page, cuenta = entorno.admin) {
  await aislarNavegacion(page, entorno.url);
  await page.goto(entorno.url + "/login");
  await page.getByLabel("Correo electrónico", { exact: true }).fill(cuenta.correo);
  await page.getByLabel("Contraseña", { exact: true }).fill(entorno.contrasena);
  await page.getByRole("button", { name: "Iniciar sesión", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Panel principal", exact: true })).toBeVisible();
}

function consultar(id, cookie, sufijo = "") {
  return llamar(`${rutaApi}/${id}${sufijo}`, cookie ? { headers: { Cookie: cookie } } : {});
}

function consultarConCuerpo(id, cookie) {
  const cuerpo = JSON.stringify({ dato: "ficticio" });
  return new Promise((resolver, rechazar) => {
    const peticion = enviarHttp(entorno.url + rutaApi + "/" + id, {
      method: "GET",
      headers: {
        Cookie: cookie,
        "Content-Type": "application/json",
        "Content-Length": Buffer.byteLength(cuerpo),
      },
      signal: AbortSignal.timeout(5000),
    }, (respuesta) => {
      const partes = [];
      respuesta.on("data", (parte) => partes.push(parte));
      respuesta.on("error", rechazar);
      respuesta.on("end", () => resolver(new Response(Buffer.concat(partes), {
        status: respuesta.statusCode,
        headers: respuesta.headers,
      })));
    });
    peticion.on("error", rechazar);
    peticion.end(cuerpo);
  });
}

async function comprobarJson(respuesta, estado) {
  expect(respuesta.status).toBe(estado);
  expect(respuesta.headers.get("cache-control")).toBe("no-store");
  const cuerpo = await respuesta.json();
  if (estado >= 400) {
    expect(cuerpo).toEqual({ mensaje: expect.any(String) });
    expect(cuerpo.mensaje).not.toContain(entorno.marcadorInterno);
    expect(cuerpo.mensaje).not.toContain(entorno.alba.correo);
  }
  return cuerpo;
}

async function comprobarCuenta(page, cuenta) {
  const region = detalle(page);
  await expect(region.getByText(cuenta.nombre, { exact: true })).toBeVisible();
  await expect(region.getByText(cuenta.correo, { exact: true })).toBeVisible();
  await expect(region.getByText(cuenta.rol, { exact: true })).toBeVisible();
}

async function abrirDesdeTabla(page, cuenta) {
  await page.getByRole("table", { name: "Gestión de usuarios" })
    .getByRole("link", { name: cuenta.nombre, exact: true }).click();
}

test("HU18-C01 consulta ADMIN y respuesta de cuatro campos públicos", async () => {
  const cookie = await iniciarSesionApi(entorno.admin);
  for (const cuenta of [entorno.admin, entorno.alba]) {
    expect(await comprobarJson(await consultar(cuenta.id, cookie), 200)).toEqual(cuenta);
  }
});

test("HU18-C02 identificador y entrada inválidos, y usuario inexistente", async ({ page }) => {
  const cookie = await iniciarSesionApi(entorno.admin);
  const invalido = "g".repeat(24);
  await comprobarJson(await consultar(entorno.alba.id.slice(1), cookie), 400);
  const errorId = await comprobarJson(await consultar(invalido, cookie), 400);
  await comprobarJson(await consultar(entorno.alba.id, cookie, "?filtro=rol"), 400);
  await comprobarJson(await consultarConCuerpo(entorno.alba.id, cookie), 400);
  const noEncontrado = await comprobarJson(await consultar(entorno.idInexistente, cookie), 404);

  await iniciarSesion(page);
  await page.goto(entorno.url + rutaListado + "/" + invalido);
  await expect(detalle(page).getByRole("alert")).toHaveText(errorId.mensaje);
  await expect(volver(page)).toBeVisible();
  await page.goto(entorno.url + rutaListado + "/" + entorno.idInexistente);
  await expect(detalle(page).getByRole("status")).toHaveText(noEncontrado.mensaje);
  await expect(volver(page)).toBeVisible();
});

test("HU18-C03 autorización administrativa y vigencia de sesión", async ({ page }) => {
  const { alba, admin, cambioRol, ObjectId, sesiones, usuarios } = entorno;
  const normal = await iniciarSesionApi(alba);
  await comprobarJson(await consultar(admin.id, normal), 403);
  await comprobarJson(await consultar(alba.id), 401);
  await comprobarJson(await consultar(alba.id, "bmvision_sesion=invalida"), 401);

  const id = new ObjectId(cambioRol.id);
  const caducada = await iniciarSesionApi(cambioRol);
  const expiracion = await sesiones.updateOne({ idUsuario: id }, {
    $set: { fechaExpiracion: new Date(Date.now() - 60_000) },
  });
  expect(expiracion.modifiedCount).toBe(1);
  await comprobarJson(await consultar(alba.id, caducada), 401);

  const revocada = await iniciarSesionApi(cambioRol);
  const logout = await llamar(rutaLogout, {
    method: "POST", headers: { Origin: entorno.url, Cookie: revocada },
  });
  expect(logout.status).toBe(204);
  await comprobarJson(await consultar(alba.id, revocada), 401);

  const antesDelCambio = await iniciarSesionApi(cambioRol);
  await comprobarJson(await consultar(alba.id, antesDelCambio), 200);
  const cambio = await usuarios.updateOne({ _id: id }, { $set: { rol: "USER" } });
  expect(cambio.modifiedCount).toBe(1);
  await comprobarJson(await consultar(alba.id, antesDelCambio), 403);

  await iniciarSesion(page, alba);
  await page.goto(entorno.url + rutaListado + "/" + admin.id);
  await expect(page).toHaveURL(entorno.url + "/app");
  await expect(detalle(page)).toHaveCount(0);
});

test("HU18-C04 carga, fallo de persistencia y reintento", async ({ page }) => {
  const cookie = await iniciarSesionApi(entorno.admin);
  await iniciarSesion(page);
  const liberar = Promise.withResolvers();
  entorno.control.antesDeResponder = async () => {
    await liberar.promise;
    throw new Error(entorno.marcadorInterno);
  };
  try {
    await page.goto(entorno.url + rutaListado + "/" + entorno.alba.id);
    await expect(detalle(page).getByRole("status")).toHaveText("Cargando usuario…");
    liberar.resolve();
    const respuesta = await consultar(entorno.alba.id, cookie);
    expect(await comprobarJson(respuesta, 500)).toEqual({ mensaje: mensajeError });
    await expect(detalle(page).getByRole("alert")).toHaveText("No se pudo cargar el detalle del usuario. Inténtalo de nuevo.");
    delete entorno.control.antesDeResponder;
    await detalle(page).getByRole("button", { name: "Reintentar", exact: true }).click();
    await comprobarCuenta(page, entorno.alba);
  } finally {
    liberar.resolve();
    delete entorno.control.antesDeResponder;
  }
});

test("HU18-C05 navegación, acceso directo, recarga y regreso", async ({ page }) => {
  await iniciarSesion(page);
  await enlaceUsuarios(page).click();
  await abrirDesdeTabla(page, entorno.alba);
  await comprobarCuenta(page, entorno.alba);
  await expect(enlaceUsuarios(page)).toHaveAttribute("aria-current", "page");

  const urlDirecta = entorno.url + rutaListado + "/" + entorno.alba.id;
  await page.goto(urlDirecta);
  await comprobarCuenta(page, entorno.alba);
  await page.reload();
  await comprobarCuenta(page, entorno.alba);
  await expect(enlaceUsuarios(page)).toHaveAttribute("aria-current", "page");
  await volver(page).click();
  await expect(page).toHaveURL(entorno.url + rutaListado);
  await expect(page.getByRole("table", { name: "Gestión de usuarios" })).toBeVisible();
});

test.describe("vista móvil", () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test("HU18-C06 foco visible, teclado y ancho móvil", async ({ page }) => {
    await iniciarSesion(page);
    await page.goto(entorno.url + rutaListado);
    const enlace = page.getByRole("table", { name: "Gestión de usuarios" })
      .getByRole("link", { name: entorno.alba.nombre, exact: true });
    await expect(enlace).toBeVisible();
    await expect(page.locator("#panel-sidebar")).toBeHidden();
    for (let paso = 0; paso < 8; paso++) {
      await page.keyboard.press("Tab");
      expect(await page.evaluate(() => document.activeElement?.closest("#panel-sidebar") !== null)).toBe(false);
      if (await enlace.evaluate((elemento) => elemento === document.activeElement)) break;
    }
    await expect(enlace).toBeFocused();
    expect(await enlace.evaluate((elemento) => {
      const estilo = getComputedStyle(elemento);
      return elemento.matches(":focus-visible") && estilo.outlineStyle !== "none" && parseFloat(estilo.outlineWidth) > 0;
    })).toBe(true);
    await page.keyboard.press("Enter");
    await comprobarCuenta(page, entorno.alba);
    expect(await page.evaluate(() => ({
      ventana: window.innerWidth, documento: document.documentElement.scrollWidth,
    }))).toEqual({ ventana: 390, documento: 390 });

    for (let paso = 0; paso < 5; paso++) {
      await page.keyboard.press("Tab");
      if (await volver(page).evaluate((elemento) => elemento === document.activeElement)) break;
    }
    await expect(volver(page)).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("table", { name: "Gestión de usuarios" })).toBeVisible();
  });
});

async function conRespuestaRetenida(page, cuenta, salir) {
  const lista = Promise.withResolvers();
  const liberar = Promise.withResolvers();
  const envio = Promise.withResolvers();
  const patron = entorno.url + rutaApi + "/" + cuenta.id;
  const retener = async (route) => {
    try {
      const respuesta = await route.fetch();
      lista.resolve(respuesta);
      await liberar.promise;
      await route.fulfill({ response: respuesta });
    } catch (error) {
      lista.reject(error);
      throw error;
    } finally {
      envio.resolve();
    }
  };
  await page.route(patron, retener);
  try {
    await abrirDesdeTabla(page, cuenta);
    await expect(detalle(page).getByRole("status")).toHaveText("Cargando usuario…");
    const respuesta = await lista.promise;
    expect(respuesta.status()).toBe(200);
    expect(await respuesta.json()).toEqual(cuenta);
    await salir(async () => {
      liberar.resolve();
      await envio.promise;
    });
    liberar.resolve();
    await envio.promise;
    await expect(detalle(page).getByText(cuenta.correo, { exact: true })).toHaveCount(0);
  } finally {
    liberar.resolve();
    await page.unroute(patron, retener);
  }
}

test("HU18-C07 respuestas obsoletas y aislamiento de partidos", async ({ page }) => {
  await iniciarSesion(page);
  await enlaceUsuarios(page).click();
  await conRespuestaRetenida(page, entorno.alba, async () => {
    await volver(page).click();
    await abrirDesdeTabla(page, entorno.zoe);
    await comprobarCuenta(page, entorno.zoe);
  });
  await comprobarCuenta(page, entorno.zoe);

  await volver(page).click();
  const terminarLogout = Promise.withResolvers();
  const patronLogout = entorno.url + rutaLogout;
  const retenerLogout = async (route) => {
    await terminarLogout.promise;
    await route.continue();
  };
  await page.route(patronLogout, retenerLogout);
  try {
    await conRespuestaRetenida(page, entorno.alba, async (liberarDetalle) => {
      const cierre = page.waitForResponse((respuesta) => respuesta.url() === patronLogout);
      await page.getByRole("button", { name: "Cerrar sesión", exact: true }).click();
      await expect(page.getByRole("button", { name: "Cerrando sesión...", exact: true })).toBeVisible();
      await liberarDetalle();
      await expect(detalle(page).getByText(entorno.alba.correo, { exact: true })).toHaveCount(0);
      await expect(detalle(page).getByText("Cargando usuario…", { exact: true })).toHaveCount(0);
      terminarLogout.resolve();
      expect((await cierre).status()).toBe(204);
      await expect(page).toHaveURL(entorno.url + "/");
    });
  } finally {
    terminarLogout.resolve();
    await page.unroute(patronLogout, retenerLogout);
  }

  const cookie = await iniciarSesionApi(entorno.admin);
  expect(await comprobarJson(await consultar(entorno.alba.id, cookie), 200)).toEqual(entorno.alba);
  const opciones = { headers: { Cookie: cookie } };
  const ajeno = await llamar("/api/v1/partidos/" + entorno.partidoAjeno, opciones);
  const inexistente = await llamar("/api/v1/partidos/" + entorno.idInexistente, opciones);
  expect(await comprobarJson(ajeno, 404)).toEqual(await comprobarJson(inexistente, 404));
});
