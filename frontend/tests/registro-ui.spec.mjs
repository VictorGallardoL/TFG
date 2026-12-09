import { expect, test } from "@playwright/test";
import {
  aislarNavegacion, camposRegistro, claveFicticia, esPeticionRegistro,
  iniciarFrontendAislado, rellenarRegistro, rutaRegistro,
} from "./fixture-registro.mjs";

let app;

test.beforeAll(async () => { app = await iniciarFrontendAislado(); });
test.afterAll(async () => { await app?.cerrar(); });
test.beforeEach(async ({ page }) => { await aislarNavegacion(page, app.url); });

async function irAlRegistro(page) {
  await page.goto(app.url + "/registro");
  await expect(page.getByRole("heading", { name: "Crear cuenta" })).toBeVisible();
}

function interceptarRegistro(page, handler) {
  return page.route(app.url + rutaRegistro, (route) => {
    return esPeticionRegistro(route.request()) ? handler(route) : route.fallback();
  });
}

function responder(route, status) {
  return route.fulfill({ status, json: { mensaje: "Respuesta ficticia de la prueba." } });
}

async function comprobarCamposConservados(campos, correo = "prueba@example.test") {
  await expect(campos.nombre).toHaveValue("Cuenta ficticia");
  await expect(campos.correo).toHaveValue(correo);
  await expect(campos.clave).toHaveValue(claveFicticia);
  await expect(campos.confirmacion).toHaveValue(claveFicticia);
}

test("FE01 acceso desde Inicio y retorno por logotipo y enlace", async ({ page }) => {
  await page.goto(app.url);
  await page.getByRole("navigation", { name: "Navegación principal" })
    .getByRole("link", { name: "Crear cuenta" }).click();
  await expect(page).toHaveURL(app.url + "/registro");
  await page.getByRole("banner").getByRole("link", { name: "BMVISION" }).click();
  await expect(page).toHaveURL(app.url + "/");
  await page.getByRole("link", { name: "Crear cuenta" }).click();
  await page.getByRole("link", { name: "Volver al inicio" }).click();
  await expect(page).toHaveURL(app.url + "/");
});

test("FE02 cuatro campos inválidos, foco y corrección sin envío", async ({ page }) => {
  let peticiones = 0;
  await interceptarRegistro(page, (route) => {
    peticiones++;
    return responder(route, 201);
  });
  await irAlRegistro(page);
  const campos = camposRegistro(page);
  for (const campo of [campos.nombre, campos.correo, campos.clave, campos.confirmacion]) {
    await expect(campo).toHaveAttribute("aria-invalid", "false");
  }
  await campos.nombre.fill("   ");
  await campos.correo.fill("sin-arroba");
  await campos.clave.fill("abc");
  await campos.enviar.click();
  await expect(campos.nombre).toBeFocused();
  for (const [campo, mensaje] of [
    [campos.nombre, "Introduce tu nombre."],
    [campos.correo, "Introduce un correo electrónico válido."],
    [campos.clave, "La contraseña no cumple los requisitos."],
    [campos.confirmacion, "Confirma tu contraseña."],
  ]) {
    await expect(campo).toHaveAttribute("aria-invalid", "true");
    await expect(campo).toHaveAccessibleDescription(new RegExp(mensaje));
  }
  expect(peticiones).toBe(0);
  await rellenarRegistro(page);
  for (const campo of [campos.nombre, campos.correo, campos.clave, campos.confirmacion]) {
    await expect(campo).toHaveAttribute("aria-invalid", "false");
  }
});

test("FE03 lista dinámica de requisitos y límite de contraseña", async ({ page }) => {
  await irAlRegistro(page);
  const clave = camposRegistro(page).clave;
  const requisito = (texto) => page.getByRole("listitem").filter({ hasText: texto });
  const minimo = requisito("Al menos 12 caracteres");
  const mayuscula = requisito("Una letra mayúscula");
  const minuscula = requisito("Una letra minúscula");
  const numeroOEspecial = requisito("Un número o un carácter especial");
  for (const linea of [minimo, mayuscula, minuscula, numeroOEspecial]) {
    await expect(linea).toContainText("Pendiente");
  }
  await clave.fill("a");
  await expect(minuscula).toContainText("Cumplido");
  await expect(minimo).toContainText("Pendiente");
  await clave.fill("Abcdefghijkl");
  for (const linea of [minimo, mayuscula, minuscula]) {
    await expect(linea).toContainText("Cumplido");
  }
  await expect(numeroOEspecial).toContainText("Pendiente");
  await clave.fill("Ábcdefghijkl!");
  await expect(numeroOEspecial).toContainText("Cumplido");
  await clave.fill("A1" + "a".repeat(127));
  await expect(clave).toHaveAttribute("aria-invalid", "true");
  await expect(clave).toHaveAccessibleDescription(/hasta 128 caracteres/);
  await clave.fill("A1" + "a".repeat(126));
  await expect(clave).toHaveAttribute("aria-invalid", "false");
  await expect(page.getByText("La contraseña admite hasta 128 caracteres.")).toHaveCount(0);
});

test("FE04 mostrar y ocultar contraseñas independientes y corregir discrepancia", async ({ page }) => {
  await irAlRegistro(page);
  const { clave, confirmacion } = await rellenarRegistro(page, { confirmacion: "OtraClave12!" });
  await expect(confirmacion).toHaveAccessibleDescription(/no coinciden/);
  await expect(clave).toHaveAttribute("type", "password");
  await expect(confirmacion).toHaveAttribute("type", "password");
  const mostrarClave = page.getByRole("button", { name: "Mostrar contraseña", exact: true });
  await expect(mostrarClave).toHaveAttribute("type", "button");
  await expect(mostrarClave).toHaveAttribute("aria-controls", "registro-contrasena");
  await mostrarClave.focus();
  await page.keyboard.press("Enter");
  await expect(clave).toHaveAttribute("type", "text");
  await expect(confirmacion).toHaveAttribute("type", "password");
  const mostrarConfirmacion = page.getByRole("button", { name: "Mostrar confirmación de contraseña" });
  await expect(mostrarConfirmacion).toHaveAttribute("aria-controls", "registro-confirmacion");
  await mostrarConfirmacion.click();
  await page.getByRole("button", { name: "Ocultar contraseña", exact: true }).click();
  await expect(clave).toHaveAttribute("type", "password");
  await expect(confirmacion).toHaveAttribute("type", "text");
  await page.getByRole("button", { name: "Ocultar confirmación de contraseña" }).click();
  await expect(confirmacion).toHaveAttribute("type", "password");
  await confirmacion.fill(claveFicticia);
  await expect(confirmacion).toHaveAccessibleDescription(/Las contraseñas coinciden/);
});

test("FE05 teclado, nombres accesibles e indicaciones de autocompletado", async ({ page }) => {
  const solicitado = Promise.withResolvers();
  await interceptarRegistro(page, (route) => {
    solicitado.resolve(route.request().postDataJSON());
    return responder(route, 201);
  });
  await irAlRegistro(page);
  const campos = camposRegistro(page);
  const atributos = [
    [campos.nombre, "name"], [campos.correo, "email"],
    [campos.clave, "new-password"], [campos.confirmacion, "new-password"],
  ];
  for (const [campo, autocompletar] of atributos) {
    await expect(campo).toHaveAttribute("autocomplete", autocompletar);
    await expect(campo).toHaveAttribute("required", "");
  }
  await page.getByRole("link", { name: "Volver al inicio" }).focus();
  for (const control of [
    campos.nombre, campos.correo, campos.clave,
    page.getByRole("button", { name: "Mostrar contraseña", exact: true }),
    campos.confirmacion, page.getByRole("button", { name: "Mostrar confirmación de contraseña" }),
    campos.enviar,
  ]) {
    await page.keyboard.press("Tab");
    await expect(control).toBeFocused();
  }
  // Simula un gestor que modifica el DOM sin disparar eventos de React.
  await page.locator("form").evaluate((formulario, valores) => {
    for (const [nombre, valor] of Object.entries(valores)) {
      formulario.elements.namedItem(nombre).value = valor;
    }
  }, {
    nombre: "Cuenta autocompletada", correo: "autocompletado@example.test",
    contrasena: claveFicticia, confirmacion: claveFicticia,
  });
  await page.keyboard.press("Enter");
  await expect(page.getByRole("status").filter({ hasText: "Tu cuenta se ha creado correctamente." })).toBeVisible();
  expect(await solicitado.promise).toEqual({
    nombre: "Cuenta autocompletada", correo: "autocompletado@example.test", contrasena: claveFicticia,
  });
});

test("FE06 carga, envío único, payload y limpieza al confirmar", async ({ page }) => {
  let peticiones = 0;
  let enviado;
  const retener = Promise.withResolvers();
  await interceptarRegistro(page, async (route) => {
    peticiones++;
    enviado = route.request().postDataJSON();
    await retener.promise;
    await responder(route, 201);
  });
  try {
    await irAlRegistro(page);
    const campos = await rellenarRegistro(page, { nombre: "  Cuenta ficticia  ", correo: "PRUEBA@example.test" });
    await campos.enviar.click();
    await expect(page.getByRole("button", { name: /Creando cuenta/ })).toBeDisabled();
    await expect(page.getByRole("status").filter({ hasText: "Creando cuenta" })).toHaveCount(1);
    await expect(page.locator("form")).toHaveAttribute("aria-busy", "true");
    await page.locator("form").dispatchEvent("submit", { bubbles: true, cancelable: true });
    await expect.poll(() => peticiones).toBe(1);
    expect(enviado).toEqual({ nombre: "Cuenta ficticia", correo: "prueba@example.test", contrasena: claveFicticia });
    retener.resolve();
    await expect(page.getByText("Tu cuenta se ha creado correctamente.")).toBeVisible();
    await expect(campos.clave).toHaveCount(0);
    await expect(campos.confirmacion).toHaveCount(0);
    expect(peticiones).toBe(1);
    await page.getByRole("link", { name: "Volver al inicio" }).click();
    await page.getByRole("link", { name: "Crear cuenta" }).click();
    await expect(campos.clave).toHaveValue("");
    await expect(campos.confirmacion).toHaveValue("");
  } finally {
    retener.resolve();
  }
});

for (const [id, codigo, mensaje] of [
  ["FE07", 400, /no pudo validar los datos/],
  ["FE09", 500, /no está disponible/],
  ["FE10", 504, /tardó demasiado/],
]) {
  test(id + " error HTTP " + codigo + " conserva los cuatro valores", async ({ page }) => {
    await interceptarRegistro(page, (route) => responder(route, codigo));
    await irAlRegistro(page);
    const campos = await rellenarRegistro(page);
    await campos.enviar.click();
    await expect(page.getByRole("alert")).toContainText(mensaje);
    await expect(page.getByRole("alert")).not.toContainText("Respuesta ficticia");
    await expect(campos.enviar).toBeEnabled();
    await comprobarCamposConservados(campos);
  });
}

test("FE08 HTTP 409 se asocia al correo normalizado y desaparece al cambiarlo", async ({ page }) => {
  let peticiones = 0;
  await interceptarRegistro(page, (route) => {
    peticiones++;
    return responder(route, 409);
  });
  await irAlRegistro(page);
  const campos = await rellenarRegistro(page);
  await campos.enviar.click();
  await expect(campos.correo).toHaveAccessibleDescription(/No pudimos registrar ese correo/);
  await comprobarCamposConservados(campos);
  await campos.correo.fill("PRUEBA@EXAMPLE.TEST");
  await campos.enviar.click();
  await expect(campos.correo).toBeFocused();
  expect(peticiones).toBe(1);
  await campos.correo.fill("otra-cuenta@example.test");
  await expect(campos.correo).toHaveAttribute("aria-invalid", "false");
  await expect(campos.correo).not.toHaveAccessibleDescription(/No pudimos registrar ese correo/);
});

test("FE11 fallo de conexión y reintento sin perder los valores", async ({ page }) => {
  let peticiones = 0;
  await interceptarRegistro(page, (route) => {
    peticiones++;
    return peticiones === 1 ? route.abort("connectionfailed") : responder(route, 201);
  });
  await irAlRegistro(page);
  const campos = await rellenarRegistro(page);
  await campos.enviar.click();
  await expect(page.getByRole("alert")).toContainText("No se pudo conectar con el servidor");
  await comprobarCamposConservados(campos);
  await campos.enviar.click();
  await expect(page.getByText("Tu cuenta se ha creado correctamente.")).toBeVisible();
  expect(peticiones).toBe(2);
});

test("FE12 se aborta la espera a 15 segundos y se conserva el formulario", async ({ page }) => {
  const recibida = Promise.withResolvers();
  const liberar = Promise.withResolvers();
  await page.clock.install();
  await interceptarRegistro(page, async (route) => {
    recibida.resolve();
    await liberar.promise;
    await responder(route, 201).catch(() => {});
  });
  try {
    await irAlRegistro(page);
    const campos = await rellenarRegistro(page);
    await campos.enviar.click();
    await recibida.promise;
    await expect(page.getByRole("button", { name: /Creando cuenta/ })).toBeDisabled();
    await page.clock.fastForward(14_000);
    await expect(page.getByRole("button", { name: /Creando cuenta/ })).toBeDisabled();
    await page.clock.fastForward(1_000);
    await expect(page.getByRole("alert")).toContainText("El registro tardó demasiado");
    await expect(campos.enviar).toBeEnabled();
    await comprobarCamposConservados(campos);
  } finally {
    liberar.resolve();
  }
});

test("FE13 regresión de anclas, panel, secciones y ruta inexistente", async ({ page }) => {
  const identidad = { usuario: { id: "usuario-ficticio-fe13", rol: "USER" } };
  let autenticado = false;
  await page.route(app.url + "/api/v1/auth/sesion", (route) => route.fulfill(autenticado
    ? { status: 200, json: identidad }
    : { status: 401, json: { mensaje: "Sesión inválida." } }));
  await page.route(app.url + "/api/v1/auth/login", (route) => {
    expect(route.request().method()).toBe("POST");
    autenticado = true;
    return route.fulfill({ status: 200, json: identidad });
  });
  await page.goto(app.url);
  const navegacion = page.getByRole("navigation", { name: "Navegación principal" });
  await expect(page.getByRole("heading", { level: 1 })).toContainText("partidos de balonmano");
  await navegacion.getByRole("link", { name: "Funcionalidades" }).click();
  await expect(page).toHaveURL(app.url + "/#funcionalidades");
  await navegacion.getByRole("link", { name: "Cómo funciona" }).click();
  await expect(page).toHaveURL(app.url + "/#como-funciona");
  await navegacion.getByRole("link", { name: "Inicio" }).click();
  await expect(page).toHaveURL(app.url + "/#inicio");
  await navegacion.getByRole("link", { name: "Iniciar sesión" }).click();
  await expect(page).toHaveURL(app.url + "/login");
  await expect(page.getByRole("heading", { name: "Iniciar sesión" })).toBeVisible();
  for (const ruta of ["/app", "/app/partidos", "/app/perfil"]) {
    await page.goto(app.url + ruta);
    await expect(page).toHaveURL(app.url + "/login");
    await expect(page.getByRole("heading", { name: "Iniciar sesión" })).toBeVisible();
  }
  await page.getByLabel("Correo electrónico", { exact: true }).fill("cuenta-fe13@example.test");
  await page.getByLabel("Contraseña", { exact: true }).fill(claveFicticia);
  await page.getByRole("button", { name: "Iniciar sesión" }).click();
  await expect(page).toHaveURL(app.url + "/app");
  await expect(page.getByRole("heading", { name: "Panel principal" })).toBeVisible();
  for (const [ruta, titulo] of [
    ["/app/partidos", "Mis partidos"], ["/app/perfil", "Mi perfil"], ["/no-existe", "Página no encontrada"],
  ]) {
    await page.goto(app.url + ruta);
    await expect(page.getByRole("heading", { name: titulo })).toBeVisible();
  }
});

test("FE14 regresión responsive y cabecera sticky en móvil, tableta y escritorio", async ({ page }) => {
  for (const width of [360, 768, 1280]) {
    await page.setViewportSize({ width, height: 640 });
    await page.goto(app.url);
    const cabecera = page.getByRole("banner");
    await expect.poll(() => cabecera.evaluate((elemento) => getComputedStyle(elemento).position)).toBe("sticky");
    await page.evaluate(() => window.scrollTo({ top: 500, behavior: "instant" }));
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
    await expect.poll(() => cabecera.evaluate((elemento) =>
      Math.abs(elemento.getBoundingClientRect().top))).toBeLessThan(2);
    const botonMenu = page.getByRole("button", { name: "Abrir menú" });
    const enlace = page.getByRole("link", { name: "Crear cuenta" });
    if (width === 360) {
      await expect(botonMenu).toBeVisible();
      await expect(enlace).toBeHidden();
      await botonMenu.focus();
      await page.keyboard.press("Enter");
      await expect(page.getByRole("button", { name: "Cerrar menú" })).toHaveAttribute("aria-expanded", "true");
      await page.keyboard.press("Tab");
      await expect(page.getByRole("link", { name: "Inicio", exact: true })).toBeFocused();
    }
    await expect(enlace).toBeVisible();
    await enlace.click();
    await expect(page).toHaveURL(app.url + "/registro");
    await expect.poll(() => page.evaluate(() =>
      document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await expect(camposRegistro(page).enviar).toBeVisible();
  }
});
